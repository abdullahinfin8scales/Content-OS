import { toPlainText } from '../lib/content';
import type { ContentDB, OutboxEntry } from '../lib/db';
import type { DocContent, Share } from '../lib/types';
import { mergeContent } from '../live/ydoc';
import { outboxKey, SYNC_TABLE_NAMES, SYNCED_TABLES, TABLE_OF, withoutUpload, type RecordKind } from './outbox';

/**
 * Two-way sync between this laptop's database and the cloud copy.
 *
 * - Upload: every queued change (see outbox.ts) is sent with the time it was
 *   made. The server keeps whichever version is newer (last write wins) and
 *   returns its copy when it kept its own, so this laptop takes it. A change in
 *   a teammate's space goes to their row (the server works out whose).
 * - Download: rows the server stored since the last download are applied,
 *   unless this laptop has a newer change of its own waiting to upload. That
 *   includes rows of spaces teammates shared with this account.
 * - Document text is the exception to "the newer one wins": two copies with the
 *   same edit history are merged (see src/live/ydoc.ts), so nobody's typing is lost.
 * - Shares: a space newly shared with this account is downloaded whole; one no
 *   longer shared is removed from this laptop (nothing is uploaded).
 * - Records are sent whole, as the app stores them. Permanent deletes are sent
 *   as "deleted" markers so other devices remove them too.
 */

/** One change on its way up. */
export interface Change {
  kind: RecordKind;
  id: string;
  data: unknown | null;
  deleted: boolean;
  /** When the change was made (ms). */
  updated_at: number;
}

/** One row as the server stores it. */
export interface ServerRow extends Change {
  /** When the server stored it (ISO timestamp, set by the server). */
  server_updated_at: string;
  /** Whose row it is (yours, or the owner of a space shared with you). */
  user_id?: string;
}

/**
 * A change the server would not store:
 * - `access`: no edit access (a view-only space, or no longer shared);
 * - `owner`: moved into a space with a different owner;
 * - `invalid`: the server doesn't accept it (e.g. a kind it doesn't know yet).
 * `row` is the stored row you can see, if any: the device takes it back.
 */
export interface Refusal {
  kind: RecordKind;
  id: string;
  reason: 'access' | 'owner' | 'invalid';
  row: ServerRow | null;
}

export interface PushReply {
  /** Rows the server kept because they were newer. */
  kept: ServerRow[];
  refused: Refusal[];
}

/** A space shared with this account, as the server lists it. */
export type ShareRow = Share;

export type SyncErrorKind = 'network' | 'auth' | 'payload' | 'server';

export class SyncError extends Error {
  constructor(
    message: string,
    readonly kind: SyncErrorKind,
  ) {
    super(message);
    this.name = 'SyncError';
  }
}

/** What the engine needs from the cloud (supabase/migrations/0003: push_changes, pull_changes, …). */
export interface SyncServer {
  /** Stores changes; returns rows it kept as newer and changes it refused. */
  push(changes: Change[]): Promise<PushReply>;
  /** Rows you can see stored after (since, afterOwner, afterKind, afterId), oldest first. */
  pull(since: string, afterOwner: string | null, afterKind: string, afterId: string, pageSize: number): Promise<ServerRow[]>;
  /** Spaces shared with this account. */
  shares(): Promise<ShareRow[]>;
  /** Every live row of a space shared with you. */
  pullSpace(ownerId: string, spaceId: string): Promise<ServerRow[]>;
  /** What a shared space holds now (kind and id only). */
  spaceIndex(ownerId: string, spaceId: string): Promise<{ kind: string; id: string }[]>;
}

/* --------------------------------- meta --------------------------------- */

/** The account this laptop's data belongs to. */
export const OWNER_KEY = 'sync.owner';
/** Server time of the newest row downloaded. */
export const CURSOR_KEY = 'sync.cursor';
/** When this laptop last finished a sync (ms). */
export const LAST_SYNC_KEY = 'sync.lastSyncedAt';

export async function getMeta<T>(db: ContentDB, key: string): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined;
}

export async function setMeta(db: ContentDB, key: string, value: unknown) {
  await db.meta.put({ key, value });
}

/* ------------------------------ comparison ------------------------------ */

/** Deep equality for JSON-like data; a missing key equals an `undefined` one (JSON drops them). */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => sameData(v, bb[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  for (const k of keys) if (!sameData(ao[k], bo[k])) return false;
  return true;
}

function laterTimestamp(a: string | null | undefined, b: string): string {
  if (!a) return b;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb > ta ? b : a;
  return b > a ? b : a;
}

/* -------------------------------- apply --------------------------------- */

/** Whether this account may change a document (it can't in a space shared as view only). */
async function mayEdit(db: ContentDB, docId: string): Promise<boolean> {
  const doc = await db.docs.get(docId);
  return !doc || (await db.shares.get(doc.spaceId))?.role !== 'viewer';
}

/**
 * Merges a downloaded copy of a document's text into this laptop's. When this
 * laptop had typing the cloud lacks, the merged text is queued for upload.
 * Returns whether the local copy changed, or null when the two can't be merged.
 */
async function applyContent(db: ContentDB, row: ServerRow): Promise<boolean | null> {
  const current = await db.contents.get(row.id);
  const merged = current && mergeContent(current, row.data as DocContent);
  if (!merged || (merged.ahead && !(await mayEdit(db, row.id)))) return null;
  const key = outboxKey('content', row.id);
  const pending = await db.outbox.get(key);
  if (merged.ahead) {
    // Later than the cloud's copy even if this laptop's clock is behind, or it would be turned down.
    if (!pending || pending.error || pending.at <= row.updated_at) {
      await db.outbox.put({ key, kind: 'content', id: row.id, at: Math.max(Date.now(), row.updated_at + 1) });
    }
  } else if (pending) {
    await db.outbox.delete(key);
  }
  if (!merged.behind) return false;
  await db.contents.put(merged.content);
  await db.texts.put({ id: row.id, text: toPlainText(merged.content.json) });
  return true;
}

/**
 * Applies rows from the server. A row is skipped when this laptop has a newer
 * change to the same record waiting to upload; otherwise it replaces the local
 * copy and any older waiting change is dropped. Document text is merged instead
 * when it can be. With `replace` (this laptop may not change these records, or
 * its change was refused) the server's copy is always taken as it is. Returns how
 * many records changed.
 */
export async function applyRows(db: ContentDB, rows: ServerRow[], opts: { replace?: boolean } = {}): Promise<number> {
  if (!rows.length) return 0;
  let changed = 0;
  await withoutUpload(db, async () => {
    for (const row of rows) {
      const tableName = TABLE_OF[row.kind];
      if (!tableName) continue; // a kind this version doesn't know
      const key = outboxKey(row.kind, row.id);
      if (row.kind === 'content' && !opts.replace && !row.deleted && row.data != null) {
        const merged = await applyContent(db, row);
        if (merged !== null) {
          if (merged) changed++;
          continue;
        }
      }
      const pending = await db.outbox.get(key);
      if (pending && !opts.replace && pending.at > row.updated_at) continue;
      if (pending) await db.outbox.delete(key);

      const table = db.table(tableName);
      if (row.deleted || row.data == null) {
        if (await table.get(row.id)) {
          await table.delete(row.id);
          changed++;
        }
        if (row.kind === 'content') await db.texts.delete(row.id);
        continue;
      }
      const data = row.data as { id?: unknown };
      if (typeof data !== 'object' || data.id !== row.id) continue;
      const current = await table.get(row.id);
      if (current && sameData(current, data)) continue;
      await table.put(data);
      if (row.kind === 'content') await db.texts.put({ id: row.id, text: toPlainText((data as DocContent).json) });
      changed++;
    }
  });
  return changed;
}

/* --------------------------------- push --------------------------------- */

const MAX_BATCH_CHARS = 900_000;
const MAX_BATCH_ROWS = 200;

function batches(changes: Change[]): Change[][] {
  const out: Change[][] = [];
  let current: Change[] = [];
  let size = 0;
  for (const c of changes) {
    const n = JSON.stringify(c).length;
    if (current.length && (size + n > MAX_BATCH_CHARS || current.length >= MAX_BATCH_ROWS)) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(c);
    size += n;
  }
  if (current.length) out.push(current);
  return out;
}

/** Why a refused change can't reach the cloud, for Settings. */
export function refusalMessage(reason: Refusal['reason']): string {
  if (reason === 'access') return 'You can’t edit this space: it’s view only, or no longer shared with you.';
  if (reason === 'owner') return 'Documents can’t move between your spaces and a teammate’s.';
  return 'The cloud doesn’t accept this item yet.';
}

/**
 * Handles changes the server refused. When it sent back the stored row, this
 * laptop takes it (undoing the refused edit). Otherwise the change stays here,
 * marked failed (shown in Settings). Returns how many were marked failed.
 */
async function handleRefused(db: ContentDB, batch: Change[], refused: Refusal[]): Promise<number> {
  let failed = 0;
  for (const r of refused) {
    const c = batch.find((x) => x.kind === r.kind && x.id === r.id);
    if (!c) continue;
    const key = outboxKey(c.kind, c.id);
    if (r.row) {
      const entry = await db.outbox.get(key);
      if (entry && entry.at !== c.updated_at) continue; // edited again since: try that next time
      await db.outbox.delete(key);
      await applyRows(db, [r.row], { replace: true });
    } else {
      await markFailed(db, c, refusalMessage(r.reason));
      failed++;
    }
  }
  return failed;
}

async function settle(db: ContentDB, batch: Change[], kept: ServerRow[]) {
  if (kept.length) await applyRows(db, kept);
  await db.transaction('rw', db.outbox, async () => {
    for (const c of batch) {
      const key = outboxKey(c.kind, c.id);
      const entry = await db.outbox.get(key);
      // Only clear it if it wasn't changed again while uploading.
      if (entry && entry.at === c.updated_at) await db.outbox.delete(key);
    }
  });
}

async function markFailed(db: ContentDB, c: Change, message: string) {
  const key = outboxKey(c.kind, c.id);
  await db.transaction('rw', db.outbox, async () => {
    const entry = await db.outbox.get(key);
    if (entry && entry.at === c.updated_at) await db.outbox.put({ ...entry, error: message });
  });
}

export interface PushResult {
  pushed: number;
  failed: number;
}

/** Uploads every waiting change. Network and sign-in problems are thrown; a change the server refuses is marked failed and skipped. */
export async function pushPending(db: ContentDB, server: SyncServer): Promise<PushResult> {
  const entries = (await db.outbox.toArray()).filter((e) => !e.error).sort((a, b) => a.at - b.at);
  if (!entries.length) return { pushed: 0, failed: 0 };

  const tables = SYNC_TABLE_NAMES.map((n) => db.table(n));
  const changes: Change[] = await db.transaction('r', tables, () =>
    Promise.all(
      entries.map(async (e: OutboxEntry): Promise<Change> => {
        const record = await db.table(TABLE_OF[e.kind]).get(e.id);
        return record
          ? { kind: e.kind, id: e.id, data: record, deleted: false, updated_at: e.at }
          : { kind: e.kind, id: e.id, data: null, deleted: true, updated_at: e.at };
      }),
    ),
  );

  let pushed = 0;
  let failed = 0;
  /** Sends one batch; returns how many changes the server took. */
  const send = async (batch: Change[]) => {
    const reply = await server.push(batch);
    const refusedKeys = new Set(reply.refused.map((r) => outboxKey(r.kind, r.id)));
    const lost = await handleRefused(db, batch, reply.refused);
    failed += lost;
    await settle(db, batch.filter((c) => !refusedKeys.has(outboxKey(c.kind, c.id))), reply.kept);
    return batch.length - lost;
  };
  for (const batch of batches(changes)) {
    try {
      pushed += await send(batch);
    } catch (err) {
      if (!(err instanceof SyncError) || err.kind !== 'payload') throw err;
      // Find the change the server refuses; send the others.
      for (const c of batch) {
        try {
          pushed += await send([c]);
        } catch (e) {
          if (!(e instanceof SyncError) || e.kind !== 'payload') throw e;
          await markFailed(db, c, e.message);
          failed++;
        }
      }
    }
  }
  return { pushed, failed };
}

/* --------------------------------- pull --------------------------------- */

const PAGE_SIZE = 500;
/** Re-read the last minute each time, in case a slow upload landed just before the cursor. */
const OVERLAP_MS = 60_000;
const EPOCH = '1970-01-01T00:00:00.000Z';

/** Downloads and applies everything stored since the last download. Returns how many records changed. */
export async function pullChanges(db: ContentDB, server: SyncServer, onProgress?: (rows: number) => void): Promise<number> {
  const cursor = await getMeta<string>(db, CURSOR_KEY);
  const t = cursor ? Date.parse(cursor) : NaN;
  let since = Number.isFinite(t) ? new Date(t - OVERLAP_MS).toISOString() : EPOCH;
  let afterOwner: string | null = null;
  let afterKind = '';
  let afterId = '';
  let newest = cursor ?? null;
  let changed = 0;
  let seen = 0;
  for (;;) {
    const rows = await server.pull(since, afterOwner, afterKind, afterId, PAGE_SIZE);
    if (rows.length) {
      changed += await applyRows(db, rows);
      seen += rows.length;
      onProgress?.(seen);
      const last = rows[rows.length - 1];
      since = last.server_updated_at;
      afterOwner = last.user_id ?? null;
      afterKind = last.kind;
      afterId = last.id;
      newest = laterTimestamp(newest, last.server_updated_at);
      await setMeta(db, CURSOR_KEY, newest);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return changed;
}

/* -------------------------------- shares -------------------------------- */

/** Removes this laptop's copy of a space and everything in it, without uploading anything. */
export async function dropSpace(db: ContentDB, spaceId: string) {
  await withoutUpload(db, async () => {
    const folders = (await db.folders.where('spaceId').equals(spaceId).primaryKeys()).map(String);
    const docs = (await db.docs.where('spaceId').equals(spaceId).primaryKeys()).map(String);
    await db.spaces.delete(spaceId);
    await db.folders.bulkDelete(folders);
    await db.docs.bulkDelete(docs);
    await db.contents.bulkDelete(docs);
    await db.texts.bulkDelete(docs);
    await db.outbox.bulkDelete([
      outboxKey('space', spaceId),
      ...folders.map((id) => outboxKey('folder', id)),
      ...docs.flatMap((id) => [outboxKey('doc', id), outboxKey('content', id)]),
    ]);
    await db.shares.delete(spaceId);
  });
}

export interface ShareChanges {
  added: string[];
  removed: string[];
}

/**
 * Brings the spaces shared with this account up to date: a new one is downloaded
 * whole (its rows are older than the download cursor), one no longer shared is
 * removed from this laptop, a changed role or name is saved. One that became view
 * only is downloaded again, undoing changes made here that can no longer upload.
 */
export async function syncShares(db: ContentDB, server: SyncServer): Promise<ShareChanges> {
  const remote = await server.shares();
  const local = await db.shares.toArray();
  const remoteById = new Map(remote.map((s) => [s.spaceId, s]));
  const localById = new Map(local.map((s) => [s.spaceId, s]));
  const out: ShareChanges = { added: [], removed: [] };

  for (const s of local) {
    if (remoteById.has(s.spaceId)) continue;
    await dropSpace(db, s.spaceId);
    out.removed.push(s.spaceId);
  }
  for (const s of remote) {
    const current = localById.get(s.spaceId);
    if (current) {
      if (current.role !== s.role || current.ownerName !== s.ownerName || current.ownerId !== s.ownerId) await db.shares.put(s);
      if (current.role !== s.role && s.role === 'viewer') await applyRows(db, await server.pullSpace(s.ownerId, s.spaceId), { replace: true });
      continue;
    }
    const rows = await server.pullSpace(s.ownerId, s.spaceId);
    await db.shares.put(s); // first, so the space never shows up as one of yours
    await applyRows(db, rows);
    out.added.push(s.spaceId);
  }
  return out;
}

/**
 * Drops this laptop's copies of rows that left a shared space (moved to a space
 * of the owner's that isn't shared, or deleted while this laptop was away). Rows
 * with a change still waiting to upload are kept.
 */
export async function reconcileShared(db: ContentDB, server: SyncServer): Promise<number> {
  let dropped = 0;
  for (const share of await db.shares.toArray()) {
    const index = await server.spaceIndex(share.ownerId, share.spaceId);
    const live = new Set(index.map((r) => `${r.kind}:${r.id}`));
    await withoutUpload(db, async () => {
      const waiting = new Set((await db.outbox.toArray()).filter((e) => !e.error).map((e) => e.key));
      const stale = (kind: RecordKind, id: string) => !live.has(outboxKey(kind, id)) && !waiting.has(outboxKey(kind, id));
      const folders = (await db.folders.where('spaceId').equals(share.spaceId).toArray()).filter((f) => stale('folder', f.id));
      const docs = (await db.docs.where('spaceId').equals(share.spaceId).toArray()).filter((d) => stale('doc', d.id));
      const docIds = docs.map((d) => d.id);
      await db.folders.bulkDelete(folders.map((f) => f.id));
      await db.docs.bulkDelete(docIds);
      await db.contents.bulkDelete(docIds);
      await db.texts.bulkDelete(docIds);
      await db.outbox.bulkDelete([...folders.map((f) => outboxKey('folder', f.id)), ...docIds.flatMap((id) => [outboxKey('doc', id), outboxKey('content', id)])]);
      dropped += folders.length + docIds.length;
    });
  }
  return dropped;
}

/* ------------------------------ ownership ------------------------------- */

export async function hasLocalData(db: ContentDB): Promise<boolean> {
  for (const n of SYNC_TABLE_NAMES) if ((await db.table(n).count()) > 0) return true;
  return false;
}

/**
 * Ties this laptop's data to the signed-in account.
 * - `same`: it already belongs to this account.
 * - `claimed`: data from before accounts existed; all of it is queued for upload.
 * - `fresh`: nothing here yet.
 * - `other`: it belongs to a different account; nothing is changed.
 */
export async function prepareForUser(db: ContentDB, userId: string): Promise<'same' | 'claimed' | 'fresh' | 'other'> {
  return withoutUpload(db, async () => {
    const owner = await getMeta<string>(db, OWNER_KEY);
    if (owner === userId) return 'same';
    if (owner) return 'other';
    let any = false;
    const at = Date.now();
    for (const n of SYNC_TABLE_NAMES) {
      const kind = SYNCED_TABLES[n];
      const ids = (await db.table(n).toCollection().primaryKeys()).map(String);
      if (!ids.length) continue;
      any = true;
      await db.outbox.bulkPut(ids.map((id) => ({ key: outboxKey(kind, id), kind, id, at })));
    }
    await setMeta(db, OWNER_KEY, userId);
    return any ? 'claimed' : 'fresh';
  });
}

/** Removes this laptop's copy and sync state without touching the cloud copy (signing out). */
export async function clearLocal(db: ContentDB) {
  await withoutUpload(db, async () => {
    await Promise.all([
      ...SYNC_TABLE_NAMES.map((n) => db.table(n).clear()),
      db.texts.clear(),
      db.outbox.clear(),
      db.shares.clear(),
      db.meta.bulkDelete([OWNER_KEY, CURSOR_KEY, LAST_SYNC_KEY]),
      // The device's copy of the Instagram numbers (src/state/metrics.ts).
      db.meta.where('key').startsWith('metrics.copy:').delete(),
    ]);
  });
}
