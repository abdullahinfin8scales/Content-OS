import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from '../lib/env';
import { uid } from '../lib/ids';
import { displayName, type ShareRole } from '../lib/types';
import { SyncError, type Change, type PushReply, type ServerRow, type ShareRow, type SyncServer } from './engine';

/** Where the browser keeps the sign-in session. */
export const AUTH_STORAGE_KEY = 'infin8-content-os-auth';

/** This page, so it can tell its own uploads from everyone else's (see src/live/pings.ts). */
export const DEVICE_ID = uid(12);

let client: SupabaseClient | null = null;

export function supabase(): SupabaseClient {
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: {
        // Links in emails come back as ?code=… (not #…), so they never clash with the app's #routes.
        flowType: 'pkce',
        storageKey: AUTH_STORAGE_KEY,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return client;
}

interface RpcFailure {
  message?: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
}

/** Sorts a failed request into: offline, signed out, refused content, or a server problem. */
export function toSyncError(status: number, error: RpcFailure): SyncError {
  const message = error.message || 'Unknown error';
  const code = error.code ?? '';
  if (status === 0 || /failed to fetch|networkerror|load failed|fetch failed|network request failed/i.test(message)) {
    return new SyncError('Can’t reach the cloud — check the connection.', 'network');
  }
  if (status === 401 || status === 403 || code === '28000' || code === 'PGRST301' || code === 'PGRST302' || /jwt|not signed in/i.test(message)) {
    return new SyncError('Your sign-in has expired.', 'auth');
  }
  if (status === 413 || code === '54000' || code === '22P02' || code === '22023' || /too large|payload/i.test(message)) {
    return new SyncError(`The cloud refused this item: ${message}`, 'payload');
  }
  if (status >= 500 || status === 429) {
    return new SyncError('The cloud isn’t answering right now (a free Supabase project pauses after a week without use).', 'server');
  }
  return new SyncError(message, 'server');
}

async function currentUserId(): Promise<string> {
  const { data } = await supabase().auth.getSession();
  const id = data.session?.user.id;
  if (!id) throw new SyncError('Your sign-in has expired.', 'auth');
  return id;
}

/** The cloud copy, reached through the database functions in supabase/migrations (0003: teams). */
export const supabaseServer: SyncServer = {
  async push(changes: Change[]): Promise<PushReply> {
    const { data, error, status } = await supabase().rpc('push_changes', { changes }).setHeader('x-device', DEVICE_ID);
    if (error) throw toSyncError(status, error);
    const reply = (data ?? {}) as Partial<PushReply>;
    return { kept: reply.kept ?? [], refused: reply.refused ?? [] };
  },
  async pull(since: string, afterOwner: string | null, afterKind: string, afterId: string, pageSize: number): Promise<ServerRow[]> {
    const { data, error, status } = await supabase().rpc('pull_changes', {
      since,
      after_owner: afterOwner,
      after_kind: afterKind,
      after_id: afterId,
      page_size: pageSize,
    });
    if (error) throw toSyncError(status, error);
    return (data ?? []) as ServerRow[];
  },
  async shares(): Promise<ShareRow[]> {
    const me = await currentUserId();
    const sb = supabase();
    const { data, error, status } = await sb.from('space_members').select('space_id, owner_id, role').eq('member_id', me);
    if (error) throw toSyncError(status, error);
    const rows = (data ?? []) as { space_id: string; owner_id: string; role: ShareRole }[];
    if (!rows.length) return [];
    const owners = [...new Set(rows.map((r) => r.owner_id))];
    const people = await sb.from('profiles').select('id, name, email').in('id', owners);
    if (people.error) throw toSyncError(people.status, people.error);
    const byId = new Map(((people.data ?? []) as { id: string; name: string; email: string }[]).map((p) => [p.id, p]));
    return rows.map((r) => ({ spaceId: r.space_id, ownerId: r.owner_id, ownerName: displayName(byId.get(r.owner_id)), role: r.role }));
  },
  async pullSpace(ownerId: string, spaceId: string): Promise<ServerRow[]> {
    const { data, error, status } = await supabase().rpc('pull_space', { p_owner: ownerId, p_space: spaceId });
    if (error) throw toSyncError(status, error);
    return (data ?? []) as ServerRow[];
  },
  async spaceIndex(ownerId: string, spaceId: string): Promise<{ kind: string; id: string }[]> {
    const { data, error, status } = await supabase().rpc('space_index', { p_owner: ownerId, p_space: spaceId });
    if (error) throw toSyncError(status, error);
    return (data ?? []) as { kind: string; id: string }[];
  },
};
