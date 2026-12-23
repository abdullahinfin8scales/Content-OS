import { create } from 'zustand';
import { SYNC_ENABLED } from '../lib/env';
import { navigate, parseHash, paths } from '../lib/router';
import type { ID, ShareRole, Teammate } from '../lib/types';
import { supabase } from '../sync/supabase';
import { useAuth } from './auth';
import { confirmDialog, toast } from './feedback';
import { useSettings } from './settings';
import { syncNow } from './sync';
import type { Workspace } from './workspace';

/**
 * The team: everyone with an account (sign-up is closed; the admin invites
 * people), and who your spaces are shared with. Read from Supabase (`profiles`,
 * `space_members`, migration 0003); invites go through the `invite` Edge Function.
 * Spaces shared *with* you live on the device (`db.shares`, kept by sync).
 */

export interface OutgoingShare {
  spaceId: ID;
  memberId: string;
  role: ShareRole;
}

interface TeamState {
  teammates: Teammate[];
  /** Your spaces you shared, and with whom. */
  outgoing: OutgoingShare[];
  loaded: boolean;
}

export const useTeam = create<TeamState>(() => ({ teammates: [], outgoing: [], loaded: false }));

const me = () => useAuth.getState().user?.id ?? null;

/** You, as the team knows you. */
export function useMe(): Teammate | null {
  const id = useAuth((s) => s.user?.id);
  return useTeam((s) => s.teammates.find((t) => t.id === id) ?? null);
}

function message(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    if (/fetch|network|load failed/i.test(err.message)) return 'Can’t reach the server. Check your internet connection and try again.';
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

/**
 * Counts share changes made here. A load that started before one would show the
 * old access when it lands (picking a role right after opening Share, it sprang
 * back to "No access"), so such a load reads again instead.
 */
let shareWrites = 0;

/** Loads the team and your outgoing shares (quietly keeps the old list when offline). */
export async function loadTeam(): Promise<void> {
  const uid = me();
  if (!SYNC_ENABLED || !uid) return;
  const started = shareWrites;
  const sb = supabase();
  const [people, shares] = await Promise.all([
    sb.from('profiles').select('id, email, name, is_admin, removed').order('created_at'),
    sb.from('space_members').select('space_id, member_id, role').eq('owner_id', uid),
  ]);
  if (people.error || shares.error) return;
  if (shareWrites !== started) return loadTeam();
  const teammates: Teammate[] = (people.data ?? []).map((p) => ({ id: p.id, email: p.email, name: p.name, isAdmin: p.is_admin, removed: p.removed }));
  useTeam.setState({
    loaded: true,
    teammates,
    outgoing: (shares.data ?? []).map((s) => ({ spaceId: s.space_id, memberId: s.member_id, role: s.role as ShareRole })),
  });
  // Teammates see your name: take the one from Settings if the team doesn't have one yet.
  const local = useSettings.getState().displayName.trim();
  if (local && !teammates.find((t) => t.id === uid)?.name) void saveMyName(local);
}

export function clearTeam() {
  useTeam.setState({ teammates: [], outgoing: [], loaded: false });
}

/** Shares one of your spaces with a teammate (`null` stops sharing it with them). */
export async function setShare(spaceId: ID, memberId: string, role: ShareRole | null): Promise<boolean> {
  const uid = me();
  if (!uid) return false;
  const sb = supabase();
  const key = { owner_id: uid, space_id: spaceId, member_id: memberId };
  const existing = useTeam.getState().outgoing.some((s) => s.spaceId === spaceId && s.memberId === memberId);
  shareWrites++;
  // Only `role` may be updated (column grant), so no upsert: insert, or change the role.
  let { error } = !role
    ? await sb.from('space_members').delete().match(key)
    : existing
      ? await sb.from('space_members').update({ role }).match(key)
      : await sb.from('space_members').insert({ ...key, role });
  // Already shared (this screen hadn't heard yet): change the role instead.
  if (error?.code === '23505' && role) ({ error } = await sb.from('space_members').update({ role }).match(key));
  shareWrites++;
  if (error) {
    toast(/row-level security/i.test(error.message) ? 'Only your own spaces can be shared. Sync first if you just made it.' : message(error), { tone: 'error' });
    return false;
  }
  const rest = useTeam.getState().outgoing.filter((s) => !(s.spaceId === spaceId && s.memberId === memberId));
  useTeam.setState({ outgoing: role ? [...rest, { spaceId, memberId, role }] : rest });
  return true;
}

/** Takes a space someone shared with you off your list (they can share it again). */
export async function leaveSpace(spaceId: ID, ws: Workspace): Promise<void> {
  const uid = me();
  const share = ws.shares.get(spaceId);
  const space = ws.spaceById.get(spaceId);
  if (!uid || !share) return;
  const ok = await confirmDialog({
    title: `Leave “${space?.name ?? 'this space'}”?`,
    message: `It disappears from your sidebar. Nothing in it is deleted: it stays with ${share.ownerName}, who can share it with you again.`,
    confirmLabel: 'Leave space',
    danger: true,
  });
  if (!ok) return;
  const { error } = await supabase().from('space_members').delete().match({ owner_id: share.ownerId, space_id: spaceId, member_id: uid });
  if (error) {
    toast(message(error), { tone: 'error' });
    return;
  }
  const route = parseHash(window.location.hash);
  const inside =
    (route.name === 'space' && route.id === spaceId) ||
    (route.name === 'folder' && ws.folderById.get(route.id)?.spaceId === spaceId) ||
    (route.name === 'doc' && ws.docById.get(route.id)?.spaceId === spaceId);
  if (inside) navigate(paths.content(), { replace: true });
  await syncNow(); // removes it from this laptop
  toast(`Left “${space?.name ?? 'the space'}”`);
}

async function callInvite(body: Record<string, unknown>): Promise<{ link?: string; restored?: boolean; error?: string }> {
  const { data, error } = await supabase().functions.invoke('invite', { body: { ...body, origin: window.location.origin } });
  if (!error) return data as { link?: string; restored?: boolean };
  const ctx = (error as { context?: Response }).context;
  if (ctx && typeof ctx.json === 'function') {
    try {
      const j = (await ctx.json()) as { error?: string };
      if (j.error) return { error: j.error };
    } catch {
      // fall through
    }
  }
  return { error: message(error) };
}

/** Admin: makes an invite link for a new teammate (or brings back a removed one). */
export async function inviteTeammate(name: string, email: string) {
  const res = await callInvite({ action: 'invite', name, email });
  if (!res.error) void loadTeam();
  return res;
}

/** Admin: a one-time link that lets a teammate set a new password and sign in. */
export async function signInLink(userId: string) {
  return callInvite({ action: 'link', userId });
}

/** Admin: takes someone off the team (can't sign in; their data is kept). */
export async function removeTeammate(person: Teammate): Promise<boolean> {
  const ok = await confirmDialog({
    title: `Remove ${person.name || person.email} from the team?`,
    message: 'They can no longer sign in or see your Instagram numbers, and spaces you shared with them are unshared. Their own data is kept: invite the same email again to bring them back.',
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!ok) return false;
  const res = await callInvite({ action: 'remove', userId: person.id });
  if (res.error) {
    toast(res.error, { tone: 'error' });
    return false;
  }
  await loadTeam();
  toast(`${person.name || person.email} was removed from the team`);
  return true;
}

/** Your name, as teammates see it. */
export async function saveMyName(name: string): Promise<void> {
  const uid = me();
  if (!uid) return;
  const clean = name.trim().slice(0, 80);
  const { error } = await supabase().from('profiles').update({ name: clean }).eq('id', uid);
  if (!error) useTeam.setState((s) => ({ teammates: s.teammates.map((t) => (t.id === uid ? { ...t, name: clean } : t)) }));
}
