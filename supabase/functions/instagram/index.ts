// Instagram numbers for the metrics center. This file is only the wiring (who is
// calling, the database, storage, the token vault); what happens is in core.ts.
//
// With a session, for the caller's own Instagram:
// POST { action: 'connect', token, igId? }     -> { ok: true, username } or { error, code, accounts? }
// POST { action: 'refresh' }                   -> 202 { started: true }
// POST { action: 'refresh', postId }           -> { ok: true }
// POST { action: 'disconnect', erase? }        -> { ok: true }
// `connect` and `refresh` are for the team's admin only (403 for everyone else).
// With the header `x-job-secret` (the hourly job in the database, migration 0005):
// POST { action: 'sync' }                      -> 202 { started: true }
//
// Deployed with JWT verification off at the gateway; the caller's session, or the
// job's secret, is checked here instead (works with any Supabase key type).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleJob, handleUser, type AccountRow, type AudienceRow, type Covers, type DayRow, type Db, type Deps, type PostRow, type Reply, type Vault } from './core.ts';

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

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

/** The project's secret key; the older service-role key where there is none yet. */
function serverKey(): string {
  try {
    const key = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}').default;
    if (typeof key === 'string' && key) return key;
  } catch {
    // Not set, or not JSON: use the older key.
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
}

const admin = createClient(Deno.env.get('SUPABASE_URL')!, serverKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

/* ------------------------------- database ------------------------------- */

type DbError = { message: string; code?: string } | null;
function check(what: string, error: DbError) {
  if (error) throw new Error(`${what}: ${error.code ?? ''} ${error.message}`);
}

/** The table isn't there: this function can be newer than the database (migration 0006). */
const noTable = (error: DbError) => error?.code === '42P01' || error?.code === 'PGRST205';

/** The server answers with at most this many rows. */
const ROWS = 1000;
const HISTORY = 'views, reach, likes, comments, shares, saves, avg_watch_ms, total_watch_ms';
// Each post with its newest history row. Captions stay behind: nothing here needs them.
const POST = `owner_id, id, shortcode, permalink, kind, posted_at, thumb_path, gone, ${HISTORY}, reposts, follows, profile_visits, skip_rate, note, stats_at, next_sync_at, ig_post_stats(${HISTORY})`;

const DAY = 'owner_id, day, views, viewers, reach, likes, comments, shares, saves, reposts, interactions, profile_views, link_taps, new_followers, followers, read_at';

const postQuery = (owner: string) =>
  admin
    .from('ig_posts')
    .select(POST)
    .eq('owner_id', owner)
    .order('at', { referencedTable: 'ig_post_stats', ascending: false })
    .limit(1, { referencedTable: 'ig_post_stats' });

function toPost(row: Record<string, unknown>): PostRow {
  const { ig_post_stats: history, ...post } = row;
  return { ...post, last: (Array.isArray(history) ? history[0] : null) ?? null } as unknown as PostRow;
}

const db: Db = {
  async isAdmin(owner) {
    const { data, error } = await admin.from('profiles').select('is_admin, removed').eq('id', owner).maybeSingle();
    check('profile', error);
    return data?.is_admin === true && data.removed === false;
  },
  async account(owner) {
    const { data, error } = await admin.from('ig_accounts').select('*').eq('owner_id', owner).maybeSingle();
    check('account', error);
    return data as AccountRow | null;
  },
  async connectedOwners() {
    const { data, error } = await admin
      .from('ig_accounts')
      .select('owner_id')
      .eq('status', 'connected')
      .order('last_synced_at', { ascending: true, nullsFirst: true });
    check('accounts', error);
    return (data ?? []).map((row: { owner_id: string }) => row.owner_id);
  },
  async saveConnection(row) {
    const { error } = await admin.from('ig_accounts').upsert(row, { onConflict: 'owner_id' });
    check('save account', error);
  },
  async updateAccount(owner, patch, setAt) {
    let query = admin.from('ig_accounts').update(patch).eq('owner_id', owner);
    if (setAt !== undefined) query = setAt === null ? query.is('token_set_at', null) : query.eq('token_set_at', setAt);
    const { data, error } = await query.select('owner_id');
    check('update account', error);
    return (data ?? []).length > 0;
  },
  async deleteAccount(owner) {
    const { error } = await admin.from('ig_accounts').delete().eq('owner_id', owner);
    check('delete account', error);
  },
  async claim(owner) {
    const { data, error } = await admin.rpc('ig_claim_sync', { p_owner: owner });
    check('claim', error);
    return data === true;
  },
  async posts(owner) {
    const out: PostRow[] = [];
    for (;;) {
      const { data, error } = await postQuery(owner).order('id').range(out.length, out.length + ROWS - 1);
      check('posts', error);
      out.push(...((data ?? []) as Record<string, unknown>[]).map(toPost));
      if ((data ?? []).length < ROWS) return out;
    }
  },
  async post(owner, id) {
    const { data, error } = await postQuery(owner).eq('id', id).maybeSingle();
    check('post', error);
    return data ? toPost(data as Record<string, unknown>) : null;
  },
  async savePosts(rows) {
    const { error } = await admin.from('ig_posts').upsert(rows, { onConflict: 'owner_id,id' });
    check('save posts', error);
  },
  async markGone(owner, ids) {
    const { error } = await admin.from('ig_posts').update({ gone: true }).eq('owner_id', owner).in('id', ids);
    check('mark gone', error);
  },
  async setThumb(owner, id, path) {
    const { data, error } = await admin.from('ig_posts').update({ thumb_path: path }).eq('owner_id', owner).eq('id', id).is('thumb_path', null).select('id');
    check('save cover', error);
    return (data ?? []).length > 0;
  },
  async thumbPaths(owner) {
    const out: string[] = [];
    for (;;) {
      const { data, error } = await admin
        .from('ig_posts')
        .select('thumb_path')
        .eq('owner_id', owner)
        .not('thumb_path', 'is', null)
        .order('id')
        .range(out.length, out.length + ROWS - 1);
      check('covers', error);
      out.push(...(data ?? []).map((row: { thumb_path: string }) => row.thumb_path));
      if ((data ?? []).length < ROWS) return out;
    }
  },
  async saveHistory(rows) {
    const { error } = await admin.from('ig_post_stats').upsert(rows, { onConflict: 'owner_id,post_id,at' });
    check('save history', error);
  },
  async saveFollowers(owner, day, followers) {
    const { error } = await admin.from('ig_followers').upsert({ owner_id: owner, day, followers }, { onConflict: 'owner_id,day' });
    check('save followers', error);
  },
  async days(owner, from) {
    // At most a year of them, so they fit in one answer.
    const { data, error } = await admin.from('ig_days').select(DAY).eq('owner_id', owner).gte('day', from);
    check('days', error);
    return (data ?? []) as unknown as DayRow[];
  },
  async saveDays(rows) {
    const { error } = await admin.from('ig_days').upsert(rows, { onConflict: 'owner_id,day' });
    check('save days', error);
  },
  async audience(owner) {
    const { data, error } = await admin.from('ig_audience').select('owner_id, kind, slices, read_at').eq('owner_id', owner);
    check('audience', error);
    return (data ?? []) as unknown as AudienceRow[];
  },
  async saveAudience(rows) {
    const { error } = await admin.from('ig_audience').upsert(rows, { onConflict: 'owner_id,kind' });
    check('save audience', error);
  },
  async deleteDays(owner) {
    for (const table of ['ig_days', 'ig_audience', 'ig_followers']) {
      const { error } = await admin.from(table).delete().eq('owner_id', owner);
      if (!noTable(error)) check(`delete ${table}`, error);
    }
  },
  async deleteNumbers(owner) {
    await db.deleteDays(owner);
    for (const table of ['ig_post_stats', 'ig_posts']) {
      const { error } = await admin.from(table).delete().eq('owner_id', owner);
      check(`delete ${table}`, error);
    }
  },
};

/* --------------------------- token and covers --------------------------- */

// Only the error's code: a database message can quote the values it was given.
function checkVault(what: string, error: DbError) {
  if (error) throw new Error(`${what} failed (${error.code ?? 'no code'})`);
}

const vault: Vault = {
  async get(owner) {
    const { data, error } = await admin.rpc('ig_token_get', { p_owner: owner });
    checkVault('reading the token', error);
    return typeof data === 'string' ? data : null;
  },
  async set(owner, token) {
    const { error } = await admin.rpc('ig_token_set', { p_owner: owner, p_token: token });
    checkVault('saving the token', error);
  },
  async remove(owner) {
    const { error } = await admin.rpc('ig_token_delete', { p_owner: owner });
    checkVault('deleting the token', error);
  },
};

const covers: Covers = {
  async put(path, bytes, type) {
    // The path is never used again for another picture, so browsers may keep it for a year.
    const { error } = await admin.storage.from('ig-thumbs').upload(path, bytes, { contentType: type, cacheControl: '31536000' });
    if (error) throw new Error(`save cover: ${error.message}`);
  },
  async remove(paths) {
    const { error } = await admin.storage.from('ig-thumbs').remove(paths);
    if (error) throw new Error(`delete covers: ${error.message}`);
  },
};

/* -------------------------------- calls --------------------------------- */

// Fired shortly before the server ends this worker (out of time, computing time or
// memory): a run then saves what it has and gives its claim back.
let stopping = false;
addEventListener('beforeunload', () => {
  stopping = true;
});

const deps: Deps = {
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  uuid: () => crypto.randomUUID(),
  log: (line) => console.log(line),
  stopping: () => stopping,
  db,
  vault,
  covers,
};

function send(req: Request, r: Reply) {
  if (r.later) EdgeRuntime.waitUntil(r.later());
  return reply(req, r.status, r.body);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return reply(req, 405, { error: 'Use POST.' });

  // Only read once it is clear who is calling.
  const read = (): Promise<Record<string, unknown> | null> => req.json().catch(() => null);

  // The hourly job?
  const secret = req.headers.get('x-job-secret');
  if (secret !== null) {
    const { data: ok } = /^[0-9a-f]{64}$/.test(secret) ? await admin.rpc('job_secret_ok', { p_secret: secret }) : { data: false };
    if (ok !== true) return reply(req, 401, { error: 'Not allowed.' });
    return (await read())?.action === 'sync' ? send(req, handleJob(deps)) : reply(req, 400, { error: 'Unknown action.' });
  }

  // Otherwise: who is calling?
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: caller } = jwt ? await admin.auth.getUser(jwt) : { data: { user: null } };
  if (!caller?.user) return reply(req, 401, { error: 'Sign in again.' });
  const { data: me } = await admin.from('profiles').select('removed').eq('id', caller.user.id).maybeSingle();
  if (!me || me.removed) return reply(req, 403, { error: 'Your account is no longer on the team.' });

  const body = await read();
  if (!body || typeof body !== 'object') return reply(req, 400, { error: 'Bad request.' });
  return send(req, await handleUser(deps, caller.user.id, body));
});
