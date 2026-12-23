import 'fake-indexeddb/auto';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { beforeEach, describe, expect, it } from 'vitest';
import type * as Y from 'yjs';
import { toPlainText } from '../src/lib/content';
import { clearAllData, ContentDB } from '../src/lib/db';
import { nnTaskId, PersonalRepo } from '../src/lib/personalRepo';
import { CROSS_OWNER, OWNER_ONLY, PURGE_OWNER_ONLY, Repo, VIEW_ONLY } from '../src/lib/repo';
import type { DocContent, RichNode } from '../src/lib/types';
import { encode, FIELD, open, toJSON } from '../src/live/ydoc';
import {
  applyRows,
  clearLocal,
  OWNER_KEY,
  prepareForUser,
  pullChanges,
  pushPending,
  reconcileShared,
  sameData,
  SyncError,
  syncShares,
  type Change,
  type PushReply,
  type Refusal,
  type ServerRow,
  type ShareRow,
  type SyncServer,
} from '../src/sync/engine';
import { trackChanges, type RecordKind } from '../src/sync/outbox';
import type { ShareRole } from '../src/lib/types';

/** The kinds the `records_kind_check` constraint allows (supabase/migrations/0002). */
const ALLOWED_KINDS = new Set(['space', 'folder', 'doc', 'content', 'platform', 'nonneg', 'task', 'goal', 'journal', 'note']);
const SHAREABLE = new Set(['space', 'folder', 'doc', 'content']);
const EDITABLE = new Set(['folder', 'doc', 'content']);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

interface Row extends ServerRow {
  user_id: string;
  space_id: string | null;
}
interface Member {
  owner: string;
  space: string;
  member: string;
  role: ShareRole;
}

/**
 * Behaves like the SQL in supabase/migrations (0001–0003): rows per account,
 * last write wins, keyset pages, `space_id` worked out by the server, and the
 * row-level security rules for shared spaces (editors write folders/docs/content
 * under the owner, never delete for good; viewers only read).
 */
class FakeCloud {
  /** account → `kind:id` → row. */
  store = new Map<string, Map<string, Row>>();
  members: Member[] = [];
  names = new Map<string, string>();
  private tick = 0;
  failNext: SyncError | null = null;
  refuse: ((c: Change) => boolean) | null = null;
  duringPush: (() => Promise<void>) | null = null;

  now() {
    this.tick += 1;
    return new Date(Date.UTC(2026, 0, 1) + this.tick * 1000).toISOString();
  }
  rowsOf(user: string) {
    let m = this.store.get(user);
    if (!m) this.store.set(user, (m = new Map()));
    return m;
  }
  share(owner: string, space: string, member: string, role: ShareRole) {
    this.members = this.members.filter((m) => !(m.owner === owner && m.space === space && m.member === member));
    this.members.push({ owner, space, member, role });
  }
  unshare(owner: string, space: string, member: string) {
    this.members = this.members.filter((m) => !(m.owner === owner && m.space === space && m.member === member));
  }
  isMember(me: string, owner: string, space: string | null) {
    return !!space && this.members.some((m) => m.owner === owner && m.space === space && m.member === me);
  }
  canEdit(me: string, owner: string, space: string | null) {
    return !!space && this.members.some((m) => m.owner === owner && m.space === space && m.member === me && m.role === 'editor');
  }
  canSee(me: string, r: Row) {
    return r.user_id === me || (SHAREABLE.has(r.kind) && this.isMember(me, r.user_id, r.space_id));
  }
  /** Rows of `kind:id` this account can see, its own first. */
  visible(me: string, kind: string, id: string): Row[] {
    const out: Row[] = [];
    for (const rows of this.store.values()) {
      const r = rows.get(`${kind}:${id}`);
      if (r && this.canSee(me, r)) out.push(r);
    }
    return out.sort((a, b) => Number(b.user_id === me) - Number(a.user_id === me));
  }
  /** The `records_space` trigger. */
  spaceIdFor(owner: string, kind: string, id: string, data: unknown, old: Row | undefined): string | null {
    const d = data as { spaceId?: string } | null;
    if (kind === 'space') return id;
    if (kind === 'folder' || kind === 'doc') return d ? (d.spaceId ?? null) : (old?.space_id ?? null);
    if (kind === 'content') return this.rowsOf(owner).get(`doc:${id}`)?.space_id ?? old?.space_id ?? null;
    return null;
  }

  as(me: string): FakeServer {
    return new FakeServer(this, me);
  }
}

/** One account's connection to the fake cloud (`push_changes`, `pull_changes`, …). */
class FakeServer implements SyncServer {
  constructor(
    readonly cloud: FakeCloud,
    readonly me: string,
  ) {}

  /** This account's own rows, keyed `kind:id`. */
  get rows() {
    return this.cloud.rowsOf(this.me);
  }
  set failNext(e: SyncError | null) {
    this.cloud.failNext = e;
  }
  set refuse(f: ((c: Change) => boolean) | null) {
    this.cloud.refuse = f;
  }
  set duringPush(f: (() => Promise<void>) | null) {
    this.cloud.duringPush = f;
  }

  async push(changes: Change[]): Promise<PushReply> {
    const cloud = this.cloud;
    const me = this.me;
    if (cloud.failNext) {
      const e = cloud.failNext;
      cloud.failNext = null;
      throw e;
    }
    if (cloud.refuse && changes.some(cloud.refuse)) throw new SyncError('Request too large', 'payload');
    if (cloud.duringPush) {
      const f = cloud.duringPush;
      cloud.duringPush = null;
      await f();
    }
    const latest = new Map<string, Change>();
    for (const c of changes) {
      const k = `${c.kind}:${c.id}`;
      const prev = latest.get(k);
      if (!prev || c.updated_at > prev.updated_at) latest.set(k, c);
    }
    const order = (k: string) => ({ space: 0, folder: 1, doc: 2, content: 3 })[k] ?? 4;
    const list = [...latest.values()].sort((a, b) => order(a.kind) - order(b.kind));
    const ts = cloud.now();
    const kept: ServerRow[] = [];
    const refused: Refusal[] = [];
    const blocked = new Set<string>();
    const refuse = (c: Change, reason: Refusal['reason'], row: Row | undefined) => {
      refused.push({ kind: c.kind as RecordKind, id: c.id, reason, row: row && cloud.canSee(me, row) ? clone(row) : null });
      if (c.kind === 'doc') blocked.add(c.id);
    };
    for (const c of list) {
      const data = c.deleted || c.data == null ? null : clone(c.data);
      let owner = me;
      if (c.kind === 'content' && blocked.has(c.id)) {
        refuse(c, 'access', undefined);
        continue;
      }
      if (EDITABLE.has(c.kind)) {
        const ownerRow = cloud.visible(me, c.kind, c.id)[0]?.user_id;
        const spaceOwner =
          c.kind === 'content'
            ? cloud.visible(me, 'doc', c.id)[0]?.user_id
            : data
              ? cloud.visible(me, 'space', (data as { spaceId: string }).spaceId)[0]?.user_id
              : undefined;
        if (ownerRow && spaceOwner && ownerRow !== spaceOwner) {
          refuse(c, 'owner', cloud.rowsOf(ownerRow).get(`${c.kind}:${c.id}`));
          continue;
        }
        owner = ownerRow ?? spaceOwner ?? me;
      }
      const rows = cloud.rowsOf(owner);
      const k = `${c.kind}:${c.id}`;
      const cur = rows.get(k);
      if (!ALLOWED_KINDS.has(c.kind)) {
        refuse(c, 'invalid', cur);
        continue;
      }
      const spaceId = cloud.spaceIdFor(owner, c.kind, c.id, data, cur);
      // Row-level security (insert check, update using + check).
      if (owner !== me) {
        const allowedNew = EDITABLE.has(c.kind) && !c.deleted && cloud.canEdit(me, owner, spaceId);
        const allowedOld = !cur || (EDITABLE.has(c.kind) && cloud.canEdit(me, owner, cur.space_id));
        if (!allowedNew || !allowedOld) {
          refuse(c, 'access', cur);
          continue;
        }
      }
      if (cur && cur.updated_at > c.updated_at) {
        kept.push(clone(cur));
        continue;
      }
      rows.set(k, { kind: c.kind, id: c.id, data, deleted: c.deleted, updated_at: c.updated_at, server_updated_at: ts, user_id: owner, space_id: spaceId });
      // The `records_follow` trigger: content follows its doc's space; a space deleted for good stops being shared.
      if (c.kind === 'doc' && cur?.space_id !== spaceId) {
        const content = rows.get(`content:${c.id}`);
        if (content && content.space_id !== spaceId) rows.set(`content:${c.id}`, { ...content, space_id: spaceId, server_updated_at: ts });
      }
      if (c.kind === 'space' && c.deleted) cloud.members = cloud.members.filter((m) => !(m.owner === owner && m.space === c.id));
    }
    return { kept, refused };
  }

  async pull(since: string, afterOwner: string | null, afterKind: string, afterId: string, pageSize: number): Promise<ServerRow[]> {
    type K = readonly [number, string, string, string];
    const key = (r: Row): K => [Date.parse(r.server_updated_at), r.user_id, r.kind, r.id];
    const s = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const cmp = (a: K, b: K) => a[0] - b[0] || s(a[1], b[1]) || s(a[2], b[2]) || s(a[3], b[3]);
    const from: K = [Date.parse(since), afterOwner ?? '', afterKind, afterId];
    const all = [...this.cloud.store.values()].flatMap((m) => [...m.values()]).filter((r) => this.cloud.canSee(this.me, r));
    return all
      .filter((r) => cmp(key(r), from) > 0)
      .sort((a, b) => cmp(key(a), key(b)))
      .slice(0, pageSize)
      .map(clone);
  }

  async shares(): Promise<ShareRow[]> {
    return this.cloud.members
      .filter((m) => m.member === this.me)
      .map((m) => ({ spaceId: m.space, ownerId: m.owner, ownerName: this.cloud.names.get(m.owner) ?? m.owner, role: m.role }));
  }

  async pullSpace(owner: string, space: string): Promise<ServerRow[]> {
    return [...this.cloud.rowsOf(owner).values()].filter((r) => r.space_id === space && !r.deleted && this.cloud.canSee(this.me, r)).map(clone);
  }

  async spaceIndex(owner: string, space: string): Promise<{ kind: string; id: string }[]> {
    return (await this.pullSpace(owner, space)).map((r) => ({ kind: r.kind, id: r.id }));
  }
}

let n = 0;
function device() {
  const db = new ContentDB(`sync-${++n}-${Math.random()}`);
  trackChanges(db);
  return { db, repo: new Repo(db), personal: new PersonalRepo(db) };
}

const text = (s: string): RichNode => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: s }] }] });
const outboxKeys = async (db: ContentDB) => (await db.outbox.toArray()).map((e) => e.key).sort();

let cloud: FakeCloud;
let server: FakeServer;
beforeEach(() => {
  cloud = new FakeCloud();
  server = cloud.as('me');
});

describe('change tracking', () => {
  it('queues every kind of write for upload, and nothing device-only', async () => {
    const { db, repo } = device();
    const space = await repo.createSpace({ name: 'Brand' });
    const doc = await repo.createDoc({ spaceId: space.id, title: 'Hello', content: text('Hi') });
    const platform = { id: 'custom-bsky', name: 'Bluesky', url: 'https://bsky.app', domain: 'bsky.app', icon: { kind: 'monogram' as const, text: 'B' }, limit: 300, createdAt: 1, updatedAt: 1 };
    await db.platforms.add(platform); // from older versions, which could add platforms
    await db.meta.put({ key: 'something', value: 1 });
    expect(await outboxKeys(db)).toEqual([`content:${doc.id}`, `doc:${doc.id}`, `platform:${platform.id}`, `space:${space.id}`].sort());

    await db.outbox.clear();
    await repo.ensureThread(doc.id); // thread order etc. don't touch updatedAt everywhere
    await db.platforms.clear(); // range delete
    const keys = await outboxKeys(db);
    expect(keys).toContain(`doc:${doc.id}`);
    expect(keys).toContain(`platform:${platform.id}`);
    expect(keys.some((k) => k.startsWith('folder:'))).toBe(true);
    expect(keys.some((k) => k.startsWith('text'))).toBe(false);
  });
});

describe('two devices', () => {
  it('uploads, downloads, edits both ways and passes deletes on', async () => {
    const a = device();
    const b = device();
    const space = await a.repo.createSpace({ name: 'Brand' });
    const doc = await a.repo.createDoc({ spaceId: space.id, title: 'Draft', content: text('First line') });

    expect(await pushPending(a.db, server)).toEqual({ pushed: 3, failed: 0 });
    expect(await a.db.outbox.count()).toBe(0);

    await pullChanges(b.db, server);
    expect((await b.db.docs.get(doc.id))?.title).toBe('Draft');
    expect((await b.db.texts.get(doc.id))?.text).toBe('First line');
    expect(await b.db.outbox.count()).toBe(0); // downloads are not echoed back

    await b.repo.updateDoc(doc.id, { title: 'Edited on B' });
    await b.repo.saveContent(doc.id, text('Second line'));
    await pushPending(b.db, server);
    await pullChanges(a.db, server);
    expect((await a.db.docs.get(doc.id))?.title).toBe('Edited on B');
    expect((await a.db.texts.get(doc.id))?.text).toBe('Second line');

    await a.repo.trash('doc', doc.id);
    await a.repo.purge('doc', doc.id);
    await pushPending(a.db, server);
    expect(server.rows.get(`doc:${doc.id}`)).toMatchObject({ deleted: true, data: null });
    await pullChanges(b.db, server);
    expect(await b.db.docs.get(doc.id)).toBeUndefined();
    expect(await b.db.contents.get(doc.id)).toBeUndefined();
    expect(await b.db.texts.get(doc.id)).toBeUndefined();
  });

  it('keeps a newer local change over an older download', async () => {
    const a = device();
    const b = device();
    const space = await a.repo.createSpace({ name: 'Brand' });
    await pushPending(a.db, server);
    await pullChanges(b.db, server);

    await b.repo.updateSpace(space.id, { name: 'From B' });
    await pushPending(b.db, server);
    await new Promise((r) => setTimeout(r, 5));
    await a.repo.updateSpace(space.id, { name: 'From A, later' }); // not uploaded yet
    await pullChanges(a.db, server);
    expect((await a.db.spaces.get(space.id))?.name).toBe('From A, later');

    await pushPending(a.db, server);
    await pullChanges(b.db, server);
    expect((await b.db.spaces.get(space.id))?.name).toBe('From A, later');
  });

  it('takes the server copy when the server has a newer one', async () => {
    const a = device();
    const space = await a.repo.createSpace({ name: 'Old' });
    await pushPending(a.db, server);
    const row = server.rows.get(`space:${space.id}`)!;
    server.rows.set(`space:${space.id}`, { ...row, data: { ...(row.data as object), name: 'Newer elsewhere' }, updated_at: Date.now() + 60_000 });

    await a.repo.updateSpace(space.id, { name: 'Stale edit' });
    await pushPending(a.db, server);
    expect((await a.db.spaces.get(space.id))?.name).toBe('Newer elsewhere');
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('uploads a change made while an upload was in flight', async () => {
    const a = device();
    const space = await a.repo.createSpace({ name: 'One' });
    server.duringPush = async () => {
      await new Promise((r) => setTimeout(r, 5));
      await a.repo.updateSpace(space.id, { name: 'Two' });
    };
    await pushPending(a.db, server);
    expect(await a.db.outbox.count()).toBe(1);
    await pushPending(a.db, server);
    expect((server.rows.get(`space:${space.id}`)!.data as { name: string }).name).toBe('Two');
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('downloads more than one page, even when rows share a timestamp', async () => {
    const b = device();
    const ts = new Date(Date.UTC(2026, 0, 2)).toISOString();
    for (let i = 0; i < 1203; i++) {
      const id = `p${String(i).padStart(4, '0')}`;
      server.rows.set(`platform:${id}`, {
        kind: 'platform',
        id,
        data: { id, name: `P${i}`, url: '', domain: '', icon: { kind: 'monogram', text: 'P' }, limit: null, createdAt: 1, updatedAt: 1 },
        deleted: false,
        updated_at: 1,
        server_updated_at: ts,
        user_id: 'me',
        space_id: null,
      });
    }
    await pullChanges(b.db, server);
    expect(await b.db.platforms.count()).toBe(1203);
    expect(await b.db.outbox.count()).toBe(0);
  });
});

describe('teams: shared spaces', () => {
  /** The owner's laptop with a space, a folder and a doc, uploaded; the space shared with `member`. */
  async function sharedSetup(role: ShareRole) {
    const owner = device();
    const asOwner = cloud.as('owner');
    const space = await owner.repo.createSpace({ name: 'Client' });
    const folder = await owner.repo.createFolder({ spaceId: space.id, name: 'Reels' });
    const doc = await owner.repo.createDoc({ spaceId: space.id, folderId: folder.id, title: 'Hook ideas', content: text('Original') });
    const privateSpace = await owner.repo.createSpace({ name: 'Private' });
    const secret = await owner.repo.createDoc({ spaceId: privateSpace.id, title: 'Secret' });
    await pushPending(owner.db, asOwner);
    cloud.names.set('owner', 'Sara');
    cloud.share('owner', space.id, 'member', role);
    const member = device();
    const asMember = cloud.as('member');
    return { owner, asOwner, member, asMember, space, folder, doc, privateSpace, secret };
  }

  it('a newly shared space downloads whole, even though its rows are older than the download cursor', async () => {
    const t = await sharedSetup('editor');
    // The member's laptop has synced before the share (its cursor is past the owner's rows).
    const mine = await t.member.repo.createSpace({ name: 'Mine' });
    await pushPending(t.member.db, t.asMember);
    await pullChanges(t.member.db, t.asMember);

    expect(await syncShares(t.member.db, t.asMember)).toEqual({ added: [t.space.id], removed: [] });
    expect(await t.member.db.shares.get(t.space.id)).toEqual({ spaceId: t.space.id, ownerId: 'owner', ownerName: 'Sara', role: 'editor' });
    expect((await t.member.db.docs.get(t.doc.id))?.title).toBe('Hook ideas');
    expect((await t.member.db.folders.get(t.folder.id))?.name).toBe('Reels');
    expect((await t.member.db.texts.get(t.doc.id))?.text).toBe('Original');
    expect(await t.member.db.docs.get(t.secret.id)).toBeUndefined(); // the private space stays private
    expect(await t.member.db.spaces.get(t.privateSpace.id)).toBeUndefined();
    expect(await t.member.db.outbox.count()).toBe(0); // downloads are not echoed back
    expect(await t.member.repo.access(t.space.id)).toBe('editor');
    expect(await t.member.repo.access(mine.id)).toBe('owner');
  });

  it('an editor’s edits and new docs are stored under the owner, and reach the owner', async () => {
    const t = await sharedSetup('editor');
    await syncShares(t.member.db, t.asMember);
    await t.member.repo.updateDoc(t.doc.id, { title: 'Edited by Ali' });
    await t.member.repo.saveContent(t.doc.id, text('Better hook'));
    const added = await t.member.repo.createDoc({ spaceId: t.space.id, folderId: t.folder.id, title: 'New from Ali', content: text('Draft') });
    expect(await pushPending(t.member.db, t.asMember)).toEqual({ pushed: 4, failed: 0 });

    expect(t.asOwner.rows.get(`doc:${added.id}`)?.user_id).toBe('owner');
    expect(t.asOwner.rows.get(`content:${added.id}`)?.space_id).toBe(t.space.id);
    expect(t.asMember.rows.size).toBe(0); // nothing stored under the member

    await pullChanges(t.owner.db, t.asOwner);
    expect((await t.owner.db.docs.get(t.doc.id))?.title).toBe('Edited by Ali');
    expect((await t.owner.db.texts.get(t.doc.id))?.text).toBe('Better hook');
    expect((await t.owner.db.docs.get(added.id))?.title).toBe('New from Ali');
  });

  it('a viewer can’t change anything; a change that slips through is undone or kept back', async () => {
    const t = await sharedSetup('viewer');
    await syncShares(t.member.db, t.asMember);
    await expect(t.member.repo.updateDoc(t.doc.id, { title: 'Nope' })).rejects.toThrow(VIEW_ONLY);
    await expect(t.member.repo.saveContent(t.doc.id, text('Nope'))).rejects.toThrow(VIEW_ONLY);
    await expect(t.member.repo.createDoc({ spaceId: t.space.id })).rejects.toThrow(VIEW_ONLY);
    await expect(t.member.repo.createFolder({ spaceId: t.space.id })).rejects.toThrow(VIEW_ONLY);
    await expect(t.member.repo.trash('doc', t.doc.id)).rejects.toThrow(VIEW_ONLY);
    await expect(t.member.repo.moveDoc(t.doc.id, { spaceId: t.space.id, folderId: null })).rejects.toThrow(VIEW_ONLY);

    // Written past the repo (e.g. an older app version): the server refuses and sends its copy back.
    await t.member.db.docs.update(t.doc.id, { title: 'Sneaky', updatedAt: Date.now() });
    await pushPending(t.member.db, t.asMember);
    expect((await t.member.db.docs.get(t.doc.id))?.title).toBe('Hook ideas');
    expect(await t.member.db.outbox.count()).toBe(0);
    expect((t.asOwner.rows.get(`doc:${t.doc.id}`)?.data as { title: string }).title).toBe('Hook ideas');

    // A new doc the server has no copy of stays on this laptop, marked failed.
    const t0 = Date.now();
    await t.member.db.docs.add({ ...(await t.member.db.docs.get(t.doc.id))!, id: 'sneaky-new', createdAt: t0, updatedAt: t0 });
    expect(await pushPending(t.member.db, t.asMember)).toEqual({ pushed: 0, failed: 1 });
    expect((await t.member.db.outbox.get('doc:sneaky-new'))?.error).toMatch(/view only/);
    expect(t.asOwner.rows.get('doc:sneaky-new')).toBeUndefined();
  });

  it('unsharing removes the space from the teammate’s laptop and never touches the owner’s copy', async () => {
    const t = await sharedSetup('editor');
    await syncShares(t.member.db, t.asMember);
    const before = JSON.stringify([...t.asOwner.rows.values()]);
    cloud.unshare('owner', t.space.id, 'member');
    expect(await syncShares(t.member.db, t.asMember)).toEqual({ added: [], removed: [t.space.id] });
    expect(await t.member.db.spaces.get(t.space.id)).toBeUndefined();
    expect(await t.member.db.docs.get(t.doc.id)).toBeUndefined();
    expect(await t.member.db.contents.get(t.doc.id)).toBeUndefined();
    expect(await t.member.db.folders.get(t.folder.id)).toBeUndefined();
    expect(await t.member.db.shares.count()).toBe(0);
    await pushPending(t.member.db, t.asMember);
    expect(JSON.stringify([...t.asOwner.rows.values()])).toBe(before);
  });

  it('a doc the owner moves out of the shared space leaves the teammate’s laptop', async () => {
    const t = await sharedSetup('viewer');
    await syncShares(t.member.db, t.asMember);
    await t.owner.repo.moveDoc(t.doc.id, { spaceId: t.privateSpace.id, folderId: null });
    await pushPending(t.owner.db, t.asOwner);
    expect(t.asOwner.rows.get(`content:${t.doc.id}`)?.space_id).toBe(t.privateSpace.id); // content follows its doc

    await pullChanges(t.member.db, t.asMember); // the move is invisible to the member…
    expect(await t.member.db.docs.get(t.doc.id)).toBeDefined();
    expect(await reconcileShared(t.member.db, t.asMember)).toBe(1); // …so the copy is dropped
    expect(await t.member.db.docs.get(t.doc.id)).toBeUndefined();
    expect(await t.member.db.contents.get(t.doc.id)).toBeUndefined();
    expect(await t.member.db.folders.get(t.folder.id)).toBeDefined();
  });

  it('only the owner deletes for good, renames or deletes the space; nothing moves between owners', async () => {
    const t = await sharedSetup('editor');
    await syncShares(t.member.db, t.asMember);
    const mine = await t.member.repo.createSpace({ name: 'Mine' });
    await expect(t.member.repo.moveDoc(t.doc.id, { spaceId: mine.id, folderId: null })).rejects.toThrow(CROSS_OWNER);
    await expect(t.member.repo.moveFolder(t.folder.id, { spaceId: mine.id, parentId: null })).rejects.toThrow(CROSS_OWNER);
    await expect(t.member.repo.updateSpace(t.space.id, { name: 'Renamed' })).rejects.toThrow(OWNER_ONLY);
    await expect(t.member.repo.trash('space', t.space.id)).rejects.toThrow(OWNER_ONLY);

    await t.member.repo.trash('doc', t.doc.id); // editors may move to Trash…
    await expect(t.member.repo.purge('doc', t.doc.id)).rejects.toThrow(PURGE_OWNER_ONLY); // …not delete for good
    const own = await t.member.repo.createDoc({ spaceId: mine.id, title: 'Own draft' });
    await t.member.repo.trash('doc', own.id);
    await t.member.repo.emptyTrash();
    expect(await t.member.db.docs.get(own.id)).toBeUndefined();
    expect(await t.member.db.docs.get(t.doc.id)).toBeDefined(); // the shared one stays theirs

    await t.member.repo.reorderSpace(mine.id, -1); // your order never touches a shared space
    await t.member.repo.reorderSpace(t.space.id, 1);
    expect(await t.member.db.outbox.get(`space:${t.space.id}`)).toBeUndefined();
    await pushPending(t.member.db, t.asMember);
    expect((t.asOwner.rows.get(`doc:${t.doc.id}`)?.data as { deletedAt: number | null }).deletedAt).not.toBeNull();
  });

  it('“Erase everything” erases only your own data', async () => {
    const t = await sharedSetup('editor');
    await syncShares(t.member.db, t.asMember);
    const mine = await t.member.repo.createSpace({ name: 'Mine' });
    await clearAllData(t.member.db);
    expect(await t.member.db.spaces.get(mine.id)).toBeUndefined();
    expect(await t.member.db.spaces.get(t.space.id)).toBeDefined();
    expect(await t.member.db.docs.get(t.doc.id)).toBeDefined();
  });

  it('pages through rows of several owners that share a timestamp', async () => {
    const ts = new Date(Date.UTC(2026, 0, 3)).toISOString();
    for (const owner of ['o1', 'o2']) {
      const rows = cloud.rowsOf(owner);
      rows.set('space:s', { kind: 'space', id: 's', data: { id: 's' }, deleted: false, updated_at: 1, server_updated_at: ts, user_id: owner, space_id: 's' });
      for (let i = 0; i < 300; i++) {
        const id = `${owner}-f${String(i).padStart(3, '0')}`;
        rows.set(`folder:${id}`, { kind: 'folder', id, data: { id, spaceId: 's', parentId: null, name: id }, deleted: false, updated_at: 1, server_updated_at: ts, user_id: owner, space_id: 's' });
      }
      cloud.share(owner, 's', 'member', 'viewer');
    }
    const m = device();
    await pullChanges(m.db, cloud.as('member'));
    expect(await m.db.folders.count()).toBe(600);
  });
});

describe('personal records', () => {
  it('syncs non-negotiables, tasks, goals, journal and notes between devices', async () => {
    const a = device();
    const b = device();
    const nn = await a.personal.createNonNeg({ title: 'Gym', time: '06:00' });
    const goal = await a.personal.createGoal({ title: 'Launch', targetDate: '2026-12-31' }, '2026-11-20');
    const task = await a.personal.createTask({ date: '2026-11-20', title: 'Outline', time: '09:00', goalId: goal.id });
    await a.personal.saveJournal('2026-11-20', text('Calm day'));
    const note = await a.personal.createNote({ title: 'Ideas' });

    await pushPending(a.db, server);
    await pullChanges(b.db, server);
    expect((await b.db.nonnegs.get(nn.id))?.time).toBe('06:00');
    expect((await b.db.tasks.get(task.id))?.goalId).toBe(goal.id);
    expect((await b.db.journal.get('2026-11-20'))?.excerpt).toBe('Calm day');
    expect((await b.db.notes.get(note.id))?.title).toBe('Ideas');
  });

  it('a tick on one device survives the other device building the same day later', async () => {
    const a = device();
    const b = device();
    const nn = await a.personal.createNonNeg({ title: 'Gym', time: '06:00' });
    await pushPending(a.db, server);
    await pullChanges(b.db, server);

    // A builds today and ticks Gym; B, not yet synced, builds today too.
    await a.personal.ensureDay('2026-11-20', '2026-11-20');
    await a.personal.setDone(nnTaskId(nn.id, '2026-11-20'), true);
    await b.personal.ensureDay('2026-11-20', '2026-11-20');

    await pushPending(b.db, server); // B's copy is derived: nothing to upload
    await pushPending(a.db, server);
    await pullChanges(b.db, server);
    expect((await b.db.tasks.get(nnTaskId(nn.id, '2026-11-20')))?.done).toBe(true);
    expect(await b.db.tasks.where('date').equals('2026-11-20').count()).toBe(1);
  });
});

describe('failures', () => {
  it('keeps changes queued when the network fails', async () => {
    const a = device();
    await a.repo.createSpace({ name: 'Brand' });
    server.failNext = new SyncError('Failed to fetch', 'network');
    await expect(pushPending(a.db, server)).rejects.toMatchObject({ kind: 'network' });
    expect(await a.db.outbox.count()).toBe(1);
    await pushPending(a.db, server);
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('a record the server refuses does not block the others, and is retried after the next edit', async () => {
    const a = device();
    const space = await a.repo.createSpace({ name: 'Brand' });
    const big = await a.repo.createDoc({ spaceId: space.id, title: 'Huge' });
    server.refuse = (c) => c.id === big.id && c.kind === 'content';
    expect(await pushPending(a.db, server)).toEqual({ pushed: 2, failed: 1 });
    const stuck = await a.db.outbox.toArray();
    expect(stuck.map((e) => e.key)).toEqual([`content:${big.id}`]);
    expect(stuck[0].error).toBe('Request too large');
    expect(await pushPending(a.db, server)).toEqual({ pushed: 0, failed: 0 }); // not retried on its own

    server.refuse = null;
    await a.repo.saveContent(big.id, text('Smaller now'));
    await pushPending(a.db, server);
    expect(await a.db.outbox.count()).toBe(0);
  });
});

describe('accounts on this laptop', () => {
  it('claims data from before accounts, then recognises its owner', async () => {
    const a = device();
    const space = await a.repo.createSpace({ name: 'Old posts' });
    await a.db.outbox.clear(); // as if written before change tracking existed
    expect(await prepareForUser(a.db, 'user-1')).toBe('claimed');
    expect(await outboxKeys(a.db)).toEqual([`space:${space.id}`]);
    expect(await prepareForUser(a.db, 'user-1')).toBe('same');
    expect(await prepareForUser(a.db, 'user-2')).toBe('other');
    expect((await a.db.meta.get(OWNER_KEY))?.value).toBe('user-1');

    const empty = device();
    expect(await prepareForUser(empty.db, 'user-1')).toBe('fresh');
  });

  it('signing out clears this laptop but never deletes the cloud copy', async () => {
    const a = device();
    const space = await a.repo.createSpace({ name: 'Brand' });
    await a.repo.createDoc({ spaceId: space.id, title: 'Keep me' });
    await prepareForUser(a.db, 'user-1');
    await pushPending(a.db, server);
    const before = JSON.stringify([...server.rows.values()]);

    await clearLocal(a.db);
    expect(await a.db.docs.count()).toBe(0);
    expect(await a.db.outbox.count()).toBe(0);
    expect(await a.db.meta.get(OWNER_KEY)).toBeUndefined();
    await pushPending(a.db, server);
    expect(JSON.stringify([...server.rows.values()])).toBe(before);

    expect(await prepareForUser(a.db, 'user-1')).toBe('fresh');
    await pullChanges(a.db, server);
    expect((await a.db.docs.toArray()).map((d) => d.title)).toEqual(['Keep me']);
  });
});

describe('helpers', () => {
  it('compares data the way JSON stores it', () => {
    expect(sameData({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(sameData({ a: 1, position: undefined }, { a: 1 })).toBe(true);
    expect(sameData({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameData([1, 2], { 0: 1, 1: 2 })).toBe(false);
    expect(sameData(null, {})).toBe(false);
  });

  it('ignores unknown kinds and malformed rows', async () => {
    const b = device();
    const rows = [
      { kind: 'mystery', id: 'x', data: { id: 'x' }, deleted: false, updated_at: 1, server_updated_at: '2026-01-01T00:00:00Z' },
      { kind: 'space', id: 'y', data: { id: 'not-y' }, deleted: false, updated_at: 1, server_updated_at: '2026-01-01T00:00:00Z' },
    ] as unknown as ServerRow[];
    expect(await applyRows(b.db, rows)).toBe(0);
    expect(await b.db.spaces.count()).toBe(0);
  });
});

describe('document text typed in two places', () => {
  const schema = getSchema([StarterKit]);
  /** Adds text to a saved document the way the editor does: on its live form, then saved. */
  async function write(d: ReturnType<typeof device>, id: string, at: 'start' | 'end', what: string) {
    const content = (await d.db.contents.get(id))!;
    const live = open(schema, content);
    const line = live.ydoc.getXmlFragment(FIELD).get(0) as Y.XmlElement;
    const t = line.get(0) as Y.XmlText;
    t.insert(at === 'start' ? 0 : t.length, what);
    await d.repo.saveContent(id, toJSON(live.ydoc), encode(live));
  }
  const textOf = async (d: ReturnType<typeof device>, id: string) => (await d.db.texts.get(id))?.text;
  const sync = async (d: ReturnType<typeof device>, s: FakeServer) => {
    await pushPending(d.db, s);
    await pullChanges(d.db, s);
  };

  async function two() {
    const a = device();
    const b = device();
    const space = await a.repo.createSpace({ name: 'Brand' });
    const doc = await a.repo.createDoc({ spaceId: space.id, title: 'Draft', content: text('Hello') });
    await sync(a, server);
    await sync(b, server);
    return { a, b, doc };
  }

  it('is merged on every device, whoever uploads first, and then settles', async () => {
    const { a, b, doc } = await two();
    await write(a, doc.id, 'end', ' from A');
    await write(b, doc.id, 'start', 'B says ');
    for (let i = 0; i < 3; i++) {
      await sync(a, server);
      await sync(b, server);
    }
    expect(await textOf(a, doc.id)).toBe('B says Hello from A');
    expect(await textOf(b, doc.id)).toBe('B says Hello from A');
    expect(toPlainText((server.rows.get(`content:${doc.id}`)!.data as DocContent).json)).toBe('B says Hello from A');
    expect([await a.db.outbox.count(), await b.db.outbox.count()]).toEqual([0, 0]);
    const stored = JSON.stringify(server.rows.get(`content:${doc.id}`));
    await sync(a, server);
    await sync(b, server);
    expect(JSON.stringify(server.rows.get(`content:${doc.id}`))).toBe(stored); // nothing goes back and forth
  });

  it('is not lost when this device’s clock is far behind', async () => {
    const { a, b, doc } = await two();
    await write(a, doc.id, 'end', ' from A');
    await a.db.outbox.toCollection().modify((e) => void (e.at += 3_600_000));
    await write(b, doc.id, 'start', 'B says ');
    for (let i = 0; i < 3; i++) {
      await sync(a, server);
      await sync(b, server);
    }
    expect(await textOf(a, doc.id)).toBe('B says Hello from A');
    expect(await b.db.outbox.count()).toBe(0);
  });

  it('typing saved while an upload runs stays queued', async () => {
    const { a, b, doc } = await two();
    await write(a, doc.id, 'end', ' one');
    server.duringPush = () => write(a, doc.id, 'end', ' two');
    await sync(a, server);
    expect(await outboxKeys(a.db)).toContain(`content:${doc.id}`);
    await sync(a, server);
    await sync(b, server);
    expect(await textOf(b, doc.id)).toBe('Hello one two');
  });

  it('an app version without live editing still wins or loses as a whole', async () => {
    const { a, b, doc } = await two();
    await write(a, doc.id, 'end', ' from A');
    await sync(a, server);
    await sync(b, server);
    await b.repo.saveContent(doc.id, text('Rewritten by an old app'));
    await b.db.outbox.toCollection().modify((e) => void (e.at += 1000));
    await sync(b, server);
    await sync(a, server);
    expect(await textOf(a, doc.id)).toBe('Rewritten by an old app');
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('typing refused by the server is undone, not merged back in', async () => {
    const owner = device();
    const member = device();
    const asOwner = cloud.as('owner');
    const asMember = cloud.as('ali');
    const space = await owner.repo.createSpace({ name: 'Clients' });
    const doc = await owner.repo.createDoc({ spaceId: space.id, content: text('Hello') });
    await write(owner, doc.id, 'end', ' there');
    await pushPending(owner.db, asOwner);
    cloud.share('owner', space.id, 'ali', 'editor');
    await syncShares(member.db, asMember);
    await write(member, doc.id, 'end', ' (Ali)');
    cloud.share('owner', space.id, 'ali', 'viewer'); // switched to view only before it was uploaded
    await pushPending(member.db, asMember);
    await syncShares(member.db, asMember);
    await pullChanges(member.db, asMember);
    expect(await textOf(member, doc.id)).toBe('Hello there');
    expect(await member.db.outbox.count()).toBe(0);
  });
});
