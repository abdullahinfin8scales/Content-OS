// Team admin: invite links, new sign-in links, taking someone off the team.
//
// Only the admin (profiles.is_admin, the first account) may call it. Nothing is
// emailed: it returns a link the admin copies and sends. The link opens the app at
// `/?invite=<token>` (new teammate) or `/?reset=<token>` (new sign-in link), where
// the app verifies the token and asks for a password (src/state/auth.ts).
//
// POST { action: 'invite', email, name, origin }   -> { link }
// POST { action: 'link', userId, origin }          -> { link }
// POST { action: 'remove', userId }                -> { ok: true }
//
// Deployed with JWT verification off at the gateway; the caller's session is
// checked here instead (works with any Supabase key type).
import { createClient } from 'npm:@supabase/supabase-js@2';

const LIVE = 'https://infin8-content-os.netlify.app';
// The live app, the dev servers, and the production-build simulator (scripts/netlify-sim.cjs).
const ORIGINS = new Set([LIVE, 'http://localhost:5173', 'http://localhost:5174', 'http://localhost:4600']);

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ORIGINS.has(origin) ? origin : LIVE,
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

function reply(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });
}

const appOrigin = (origin: unknown) => (typeof origin === 'string' && ORIGINS.has(origin) ? origin : LIVE);
const cleanEmail = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 80) : '');

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return reply(req, 405, { error: 'Use POST.' });

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Who is calling?
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: caller } = jwt ? await admin.auth.getUser(jwt) : { data: { user: null } };
  if (!caller?.user) return reply(req, 401, { error: 'Sign in again.' });
  const { data: me } = await admin.from('profiles').select('is_admin').eq('id', caller.user.id).maybeSingle();
  if (!me?.is_admin) return reply(req, 403, { error: 'Only the team admin can do this.' });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return reply(req, 400, { error: 'Bad request.' });
  }
  const origin = appOrigin(body.origin);

  if (body.action === 'invite') {
    const email = cleanEmail(body.email);
    const name = cleanName(body.name);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(req, 400, { error: 'That email address doesn’t look right.' });

    const { data: existing } = await admin.from('profiles').select('id, removed').eq('email', email).maybeSingle();
    if (existing && !existing.removed) {
      return reply(req, 409, { error: 'This email is already on the team. Use “New sign-in link” for them instead.' });
    }
    if (existing?.removed) {
      // Back on the team: allow sign-in again and send a sign-in link.
      // Both must have worked: with only the first, they could sign in but would see nothing of the team.
      const unbanned = await admin.auth.admin.updateUserById(existing.id, { ban_duration: 'none' });
      const back = unbanned.error ? unbanned : await admin.from('profiles').update({ removed: false, ...(name ? { name } : {}) }).eq('id', existing.id);
      if (back.error) return reply(req, 500, { error: 'Could not bring them back on the team. Try once more.' });
      const { data, error } = await admin.auth.admin.generateLink({ type: 'recovery', email });
      if (error || !data.properties?.hashed_token) return reply(req, 500, { error: error?.message ?? 'Could not make a link.' });
      return reply(req, 200, { link: `${origin}/?reset=${encodeURIComponent(data.properties.hashed_token)}`, restored: true });
    }

    const { data, error } = await admin.auth.admin.generateLink({ type: 'invite', email, options: { data: { name } } });
    if (error || !data.properties?.hashed_token) return reply(req, 500, { error: error?.message ?? 'Could not make an invite.' });
    return reply(req, 200, { link: `${origin}/?invite=${encodeURIComponent(data.properties.hashed_token)}` });
  }

  if (body.action === 'link' || body.action === 'remove') {
    const userId = typeof body.userId === 'string' ? body.userId : '';
    if (!userId || userId === caller.user.id) return reply(req, 400, { error: 'Pick a teammate.' });
    const { data: target } = await admin.from('profiles').select('id, email, removed').eq('id', userId).maybeSingle();
    if (!target) return reply(req, 404, { error: 'That teammate no longer exists.' });

    if (body.action === 'link') {
      if (target.removed) return reply(req, 409, { error: 'They were taken off the team. Invite them again to bring them back.' });
      const { data, error } = await admin.auth.admin.generateLink({ type: 'recovery', email: target.email });
      if (error || !data.properties?.hashed_token) return reply(req, 500, { error: error?.message ?? 'Could not make a link.' });
      return reply(req, 200, { link: `${origin}/?reset=${encodeURIComponent(data.properties.hashed_token)}` });
    }

    // Remove: they can no longer sign in, spaces shared with them are unshared;
    // their own data stays (invite them again to bring them back).
    const { error } = await admin.auth.admin.updateUserById(userId, { ban_duration: '876000h' });
    if (error) return reply(req, 500, { error: error.message });
    // A session they still have open works for up to an hour, so both of these must have
    // worked: the shares, and `removed`, which takes the team's numbers away (0006). It
    // goes last: until it is set, the app still offers "Remove", to try again.
    const unshared = await admin.from('space_members').delete().eq('member_id', userId);
    const off = unshared.error ? unshared : await admin.from('profiles').update({ removed: true }).eq('id', userId);
    if (off.error) return reply(req, 500, { error: 'They can’t sign in any more, but not everything could be taken away. Please remove them once more.' });
    return reply(req, 200, { ok: true });
  }

  return reply(req, 400, { error: 'Unknown action.' });
});
