import { create } from 'zustand';
import { toISODate } from '../lib/dates';
import { SYNC_ENABLED } from '../lib/env';
import { RepoError, VIEW_ONLY } from '../lib/repo';
import type { Doc, ID } from '../lib/types';
import { instagramShortcode, knownViews } from '../metrics/numbers';
import type { AudienceKind, AudienceSlice, IgAccount, IgAudience, IgDay, IgKind, IgPoint, IgPost, IgStats, IgStatus } from '../metrics/types';
import { getMeta, sameData } from '../sync/engine';
import { supabase } from '../sync/supabase';
import { useAuth } from './auth';
import { db, repo } from './repo';
import type { Workspace } from './workspace';

/**
 * Instagram posts and their numbers. The `instagram` Edge Function fills the
 * tables (migration 0005); this reads them, keeps the last copy on the device
 * so Posts opens at once and offline, and finds the document a post came from
 * through the document's Post link.
 */

export interface MetricsState {
  /** Something to show has been loaded (from this device's cache or the cloud). */
  loaded: boolean;
  /** The cloud couldn't be read; what is shown is the last copy. */
  error: string | null;
  /** Your own Instagram connection; null when you never made one (only the team's admin does). */
  account: IgAccount | null;
  /** The account whose numbers are shown: the admin's, for everyone on the team (your own if you are the admin). */
  board: IgAccount | null;
  /** Its posts, plus others you may see. Newest first. */
  posts: IgPost[];
  /** The board account day by day, oldest first. Empty until the first daily numbers are in. */
  days: IgDay[];
  /** Who follows the board account; null when Instagram hasn't said. */
  audience: IgAudience | null;
  /** Numbers are being fetched from Instagram right now. */
  updating: boolean;
}

const EMPTY: MetricsState = { loaded: false, error: null, account: null, board: null, posts: [], days: [], audience: null, updating: false };

export const useMetrics = create<MetricsState>(() => EMPTY);

const me = () => useAuth.getState().user?.id ?? null;

/** Whose numbers are in memory. */
let owner: string | null = null;
/** Counts sign-outs: an answer asked for before the last one is dropped. */
let session = 0;
/** Counts changes in the cloud: a load that started before one reads again, or it would show the old state when it lands. */
let changes = 0;
let running: Promise<void> | null = null;

/* -------------------------------- errors -------------------------------- */

const OFFLINE = 'Can’t reach the server. Check your internet connection and try again.';
const FAILED = 'Something went wrong. Please try again.';

/** A failed request in plain words (the server's own wording is for developers). */
function plain(err: unknown, fallback = FAILED): string {
  const e = (err && typeof err === 'object' ? err : {}) as { message?: unknown; code?: unknown; name?: unknown };
  const text = typeof e.message === 'string' ? e.message : '';
  const code = typeof e.code === 'string' ? e.code : '';
  if (e.name === 'FunctionsFetchError' || /fetch|network|load failed/i.test(text)) return OFFLINE;
  if (['28000', '42501', 'PGRST301', 'PGRST302', 'PGRST303'].includes(code) || /jwt/i.test(text)) return 'Your sign-in has expired. Sign out, then sign in again.';
  if (['42P01', 'PGRST205'].includes(code)) return 'Instagram numbers aren’t set up for this app yet.';
  return fallback;
}

/* ------------------------------ reading rows ------------------------------ */

const ACCOUNT_COLUMNS = 'owner_id, ig_id, username, name, followers, media_count, status, status_note, token_expires_at, last_synced_at, syncing_since';
const STAT_COLUMNS = 'views, reach, likes, comments, shares, saves, avg_watch_ms, total_watch_ms';
const POST_COLUMNS = `owner_id, id, shortcode, permalink, kind, caption, posted_at, thumb_path, gone, ${STAT_COLUMNS}, skip_rate, reposts, follows, profile_visits, stats_at, note`;
const DAY_COLUMNS = 'day, views, viewers, reach, followers, new_followers, likes, comments, shares, saves, reposts, interactions, profile_views, link_taps';
const THUMBS = 'ig-thumbs';

interface AccountRow {
  owner_id: string;
  ig_id: string;
  username: string | null;
  name: string | null;
  followers: number | null;
  media_count: number | null;
  status: IgStatus;
  status_note: string | null;
  token_expires_at: string | null;
  last_synced_at: string | null;
  syncing_since: string | null;
}

interface StatsRow {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  avg_watch_ms: number | null;
  total_watch_ms: number | null;
}

interface PostRow extends StatsRow {
  owner_id: string;
  id: string;
  shortcode: string;
  permalink: string;
  kind: IgKind;
  caption: string | null;
  posted_at: string;
  thumb_path: string | null;
  gone: boolean | null;
  skip_rate: number | null;
  reposts: number | null;
  follows: number | null;
  profile_visits: number | null;
  stats_at: string | null;
  note: IgPost['note'];
}

type DayRow = { day: string } & Record<
  'views' | 'viewers' | 'reach' | 'followers' | 'new_followers' | 'likes' | 'comments' | 'shares' | 'saves' | 'reposts' | 'interactions' | 'profile_views' | 'link_taps',
  number | null
>;

/** A server time in ms; null when there is none. */
function ms(value: string | null | undefined): number | null {
  const at = value ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? null : at;
}

const toAccount = (r: AccountRow): IgAccount => ({
  ownerId: r.owner_id,
  igId: r.ig_id,
  username: r.username ?? '',
  name: r.name ?? '',
  followers: r.followers ?? null,
  mediaCount: r.media_count ?? null,
  status: r.status,
  statusNote: r.status_note ?? null,
  tokenExpiresAt: ms(r.token_expires_at),
  lastSyncedAt: ms(r.last_synced_at),
  syncingSince: ms(r.syncing_since),
});

const toStats = (r: StatsRow): IgStats => ({
  views: knownViews(r.views, r.reach),
  reach: r.reach ?? null,
  likes: r.likes ?? null,
  comments: r.comments ?? null,
  shares: r.shares ?? null,
  saves: r.saves ?? null,
  avgWatchMs: r.avg_watch_ms ?? null,
  totalWatchMs: r.total_watch_ms ?? null,
});

const toPost = (r: PostRow): IgPost => ({
  ownerId: r.owner_id,
  id: r.id,
  shortcode: r.shortcode,
  permalink: r.permalink,
  kind: r.kind,
  caption: r.caption ?? '',
  postedAt: ms(r.posted_at) ?? 0,
  thumbUrl: r.thumb_path ? supabase().storage.from(THUMBS).getPublicUrl(r.thumb_path).data.publicUrl : null,
  gone: !!r.gone,
  ...toStats(r),
  skipRate: r.skip_rate ?? null,
  reposts: r.reposts ?? null,
  follows: r.follows ?? null,
  profileVisits: r.profile_visits ?? null,
  statsAt: ms(r.stats_at),
  note: r.note ?? null,
});

const toDay = (r: DayRow): IgDay => ({
  day: r.day,
  views: r.views ?? null,
  viewers: r.viewers ?? null,
  reach: r.reach ?? null,
  followers: r.followers ?? null,
  newFollowers: r.new_followers ?? null,
  likes: r.likes ?? null,
  comments: r.comments ?? null,
  shares: r.shares ?? null,
  saves: r.saves ?? null,
  reposts: r.reposts ?? null,
  interactions: r.interactions ?? null,
  profileViews: r.profile_views ?? null,
  linkTaps: r.link_taps ?? null,
});

const noDay = (day: string): IgDay => toDay({ day } as DayRow);

/** Days from Instagram, with the follower count this app noted down itself where Instagram gave none. */
function joinDays(rows: DayRow[], counted: { day: string; followers: number | null }[]): IgDay[] {
  const days = new Map(rows.map((r) => [r.day, toDay(r)]));
  for (const c of counted) {
    const day = days.get(c.day) ?? noDay(c.day);
    if (day.followers === null && c.followers !== null) days.set(c.day, { ...day, followers: c.followers });
  }
  return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

function toAudience(rows: { kind: AudienceKind; slices: unknown }[]): IgAudience | null {
  const out: IgAudience = {};
  for (const r of rows) {
    const slices = (Array.isArray(r.slices) ? r.slices : []).filter((s): s is AudienceSlice => typeof s?.key === 'string' && typeof s?.share === 'number' && s.share > 0);
    if (slices.length) out[r.kind] = slices.map(({ key, share }) => ({ key, share })).sort((a, b) => b.share - a.share);
  }
  return Object.keys(out).length ? out : null;
}

/** Supabase returns at most this many rows per request. */
const PAGE = 1000;

async function readPages<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    const got = (data ?? []) as T[];
    rows.push(...got);
    if (got.length < PAGE) return rows;
  }
}

const postKey = (p: Pick<IgPost, 'ownerId' | 'id'>) => `${p.ownerId}:${p.id}`;

type Shown = Pick<MetricsState, 'account' | 'board' | 'posts' | 'days' | 'audience'>;

/** True when the table isn't there: this app can be newer than the database (migration 0006). */
const noTable = (err: unknown) => ['42P01', 'PGRST205'].includes((err as { code?: string } | null)?.code ?? '');

async function readDays(owner: string): Promise<Pick<Shown, 'days' | 'audience'>> {
  const sb = supabase();
  const [days, counted, audience] = await Promise.all([
    readPages<DayRow>((from, to) => sb.from('ig_days').select(DAY_COLUMNS).eq('owner_id', owner).order('day').range(from, to)).catch((err) => {
      if (noTable(err)) return [];
      throw err;
    }),
    readPages<{ day: string; followers: number | null }>((from, to) => sb.from('ig_followers').select('day, followers').eq('owner_id', owner).order('day').range(from, to)),
    sb.from('ig_audience').select('kind, slices').eq('owner_id', owner),
  ]);
  if (audience.error && !noTable(audience.error)) throw audience.error;
  return { days: joinDays(days, counted), audience: toAudience((audience.data ?? []) as { kind: AudienceKind; slices: unknown }[]) };
}

async function readCloud(uid: string): Promise<Shown> {
  const sb = supabase();
  const [accounts, rows] = await Promise.all([
    // Your own, and the admin's, which everyone on the team may read.
    sb.from('ig_accounts').select(ACCOUNT_COLUMNS).order('connected_at'),
    // Owner and id break ties, so a page never starts in a different order than the last one ended.
    readPages<PostRow>((from, to) =>
      sb.from('ig_posts').select(POST_COLUMNS).order('posted_at', { ascending: false }).order('owner_id').order('id').range(from, to),
    ),
  ]);
  if (accounts.error) throw accounts.error;
  const list = ((accounts.data ?? []) as unknown as AccountRow[]).map(toAccount);
  const account = list.find((a) => a.ownerId === uid) ?? null;
  // Besides your own, only the admin's can be read: everyone looks at that one, also someone with an old connection.
  const board = list.find((a) => a.ownerId !== uid) ?? account;
  // A post added while the pages were read moves one row onto the next page, where it comes a second time.
  const posts = new Map(rows.map((r) => [postKey({ ownerId: r.owner_id, id: r.id }), toPost(r)]));
  return { account, board, posts: [...posts.values()], ...(board ? await readDays(board.ownerId) : { days: [], audience: null }) };
}

/* ------------------------- the copy on this device ------------------------- */

/** In Dexie's `meta` table, one copy per account of this app: nobody sees the numbers of whoever signed in here before. */
const COPY = 'metrics.copy:';
interface SavedCopy extends Shown {
  v: 2;
}

async function saveCopy(uid: string, here: () => boolean) {
  const { account, board, posts, days, audience } = useMetrics.getState();
  const value: SavedCopy = { v: 2, account, board, posts, days, audience };
  try {
    // Checked inside the transaction: after a sign-out has removed the copy, a late save must not bring it back.
    await db.transaction('rw', db.meta, async () => {
      if (here()) await db.meta.put({ key: COPY + uid, value });
    });
  } catch {
    // No room on the device: the numbers are still in the cloud.
  }
}

/** Removes every copy but the signed-in account's own (all of them once signed out). */
async function dropCopies() {
  const own = me();
  try {
    await db.meta
      .where('key')
      .startsWith(COPY)
      .filter((m) => m.key !== COPY + own)
      .delete();
  } catch {
    // Copies are kept per account, so one left behind is never shown to anyone else.
  }
}

/* -------------------------------- loading -------------------------------- */

/** Puts what was read on screen. A post that didn't change stays the same object, so nothing about it is drawn or fetched again. */
function show(next: Shown) {
  const now = useMetrics.getState();
  const before = new Map(now.posts.map((p) => [postKey(p), p]));
  const posts = next.posts.map((p) => {
    const old = before.get(postKey(p));
    return old && sameData(old, p) ? old : p;
  });
  useMetrics.setState({
    loaded: true,
    error: null,
    account: sameData(now.account, next.account) ? now.account : next.account,
    board: sameData(now.board, next.board) ? now.board : next.board,
    days: sameData(now.days, next.days) ? now.days : next.days,
    audience: sameData(now.audience, next.audience) ? now.audience : next.audience,
    posts: posts.length === now.posts.length && posts.every((p, i) => p === now.posts[i]) ? now.posts : posts,
  });
  settle();
}

/** How long after a failed load a change that arrived meanwhile is looked at. */
const RETRY_AFTER = 5_000;

/** Loads account and posts (cache first, then the cloud). Safe to call often; concurrent calls share one run. */
export function loadMetrics(): Promise<void> {
  const uid = me();
  if (!SYNC_ENABLED || !uid) return Promise.resolve();
  if (owner && owner !== uid) clearMetrics();
  owner = uid;
  if (running) return running;
  const own = session;
  const here = () => session === own && me() === uid;
  let started = changes;
  running = (async () => {
    try {
      if (!useMetrics.getState().loaded) {
        const saved = await getMeta<SavedCopy>(db, COPY + uid).catch(() => undefined);
        if (here() && saved?.v === 2) show(saved);
      }
      do {
        started = changes;
        const read = await readCloud(uid);
        if (!here()) return;
        if (changes !== started) continue;
        show(read);
        await saveCopy(uid, here);
      } while (here() && changes !== started);
    } catch (err) {
      if (!here()) return;
      useMetrics.setState({ error: plain(err, 'Couldn’t load your posts. Please try again.') });
      settle();
      // Something changed while this failed: nobody will tell us about it again, so look once more soon.
      if (changes !== started) setTimeout(() => here() && void loadMetrics(), RETRY_AFTER);
    } finally {
      if (session === own) running = null;
    }
  })();
  return running;
}

/** Something changed in the cloud: reads it again, also when a load is already on its way. */
export function reloadMetrics(): Promise<void> {
  changes++;
  return loadMetrics();
}

/**
 * Forgets everything in memory (sign-out), and any copy on the device that
 * isn't the signed-in account's.
 */
export function clearMetrics(): void {
  session++;
  owner = null;
  running = null;
  actions = 0;
  asked = null;
  syncing = null;
  if (timer) clearTimeout(timer);
  timer = null;
  useMetrics.setState(EMPTY);
  if (SYNC_ENABLED) void dropCopies();
}

/* ------------------------------- "updating" ------------------------------- */

/** An update that takes longer than this has died (the server lets the next one start then, too). */
const UPDATE_LIMIT = 3 * 60_000;
/** While an update runs, look this often, in case the message that it finished is missed. */
const LOOK_AGAIN = 15_000;

/** Requests to the function that are under way. */
let actions = 0;
/** An update asked for here. It starts a moment after the answer, so the account may not say so yet. */
let asked: { lastSyncedAt: number | null; seen: boolean; until: number } | null = null;
/** The update the account says is running. */
let syncing: { since: number; until: number } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

const askedNow = (lastSyncedAt: number | null) => ({ lastSyncedAt, seen: false, until: Date.now() + UPDATE_LIMIT });

/** Works out `updating` again, and looks again later while it is on: it always ends, even offline. */
function settle() {
  const now = Date.now();
  const { account, updating } = useMetrics.getState();
  if (account?.syncingSince && account.status !== 'disconnected') {
    // A device clock that is behind must not stretch it: count from now at the latest.
    if (syncing?.since !== account.syncingSince) syncing = { since: account.syncingSince, until: Math.min(account.syncingSince, now) + UPDATE_LIMIT };
  } else syncing = null;
  if (asked && account) {
    if (account.syncingSince) asked.seen = true;
    const done = account.lastSyncedAt !== asked.lastSyncedAt || (asked.seen && !account.syncingSince) || account.status !== 'connected';
    if (done) asked = null;
  }
  const until = Math.max(syncing?.until ?? 0, asked?.until ?? 0);
  const next = actions > 0 || until > now;
  if (next !== updating) useMetrics.setState({ updating: next });
  if (timer) clearTimeout(timer);
  timer = null;
  if (until > now) {
    timer = setTimeout(() => {
      settle();
      void loadMetrics();
    }, Math.min(LOOK_AGAIN, until - now));
  }
}

/* -------------------------------- actions -------------------------------- */

export interface ConnectResult {
  ok: boolean;
  /** Plain-language reason it failed. */
  error?: string;
  /** `pick_account`: the token reaches several Instagram accounts; ask which. `need_id`: it lists none; ask for the account id. */
  code?: 'bad_token' | 'pick_account' | 'need_id' | 'no_insights' | 'other';
  accounts?: { id: string; username: string }[];
}

const CODES: readonly unknown[] = ['bad_token', 'pick_account', 'need_id', 'no_insights'];
const NO_ACCOUNT = 'Sign in to your account first.';
/** The function stops by itself after 150 s; without a limit here a lost answer would leave the page waiting. */
const CALL_LIMIT = 160_000;

type Reply = Pick<ConnectResult, 'error' | 'code' | 'accounts'>;

/** Calls the `instagram` Edge Function. `error` is the function's own plain-language message. */
async function callInstagram(body: Record<string, unknown>): Promise<Reply> {
  let failed: unknown;
  let answer: unknown;
  try {
    const { data, error } = await supabase().functions.invoke('instagram', { body, timeout: CALL_LIMIT });
    failed = error;
    answer = data;
    const ctx = (error as { context?: Response } | null)?.context;
    if (ctx && typeof ctx.json === 'function') answer = await ctx.json().catch(() => null);
  } catch (err) {
    failed = err;
  }
  const said = (answer && typeof answer === 'object' ? answer : {}) as { error?: unknown; code?: unknown; accounts?: unknown };
  if (typeof said.error === 'string' && said.error) {
    return {
      error: said.error,
      code: CODES.includes(said.code) ? (said.code as ConnectResult['code']) : 'other',
      ...(Array.isArray(said.accounts) ? { accounts: said.accounts as ConnectResult['accounts'] } : {}),
    };
  }
  return failed ? { error: plain(failed), code: 'other' } : {};
}

/** Runs a request with `updating` on, whatever happens to it. */
async function whileUpdating<T>(run: () => Promise<T>): Promise<T> {
  const own = session;
  actions++;
  settle();
  try {
    return await run();
  } finally {
    if (session === own) {
      actions--;
      settle();
    }
  }
}

/** Connects (or reconnects) your Instagram account with a pasted token. The token is sent once and never kept in the browser. */
export async function connectInstagram(token: string, igId?: string): Promise<ConnectResult> {
  if (!SYNC_ENABLED || !me()) return { ok: false, code: 'other', error: NO_ACCOUNT };
  const own = session;
  const before = useMetrics.getState().account?.lastSyncedAt ?? null;
  return whileUpdating(async () => {
    const id = igId?.trim();
    const res = await callInstagram({ action: 'connect', token: token.trim(), ...(id ? { igId: id } : {}) });
    if (res.error) return { ok: false, ...res };
    if (session === own) {
      asked = askedNow(before); // the first update starts now
      await reloadMetrics();
    }
    return { ok: true };
  });
}

/** Fetches fresh numbers from Instagram: everything recent, or one post. Returns an error message, or null. */
export async function refreshMetrics(postId?: string): Promise<string | null> {
  if (!SYNC_ENABLED || !me()) return NO_ACCOUNT;
  const own = session;
  const before = useMetrics.getState().account?.lastSyncedAt ?? null;
  return whileUpdating(async () => {
    const { error } = await callInstagram({ action: 'refresh', ...(postId ? { postId } : {}) });
    if (session !== own) return null;
    if (error) {
      void reloadMetrics(); // it may be why the account needs attention
      return error;
    }
    if (!postId) asked = askedNow(before);
    await reloadMetrics();
    return null;
  });
}

/** Stops updating. With `erase`, also deletes the posts and their history from the cloud. Returns an error message, or null. */
export async function disconnectInstagram(erase: boolean): Promise<string | null> {
  const uid = me();
  if (!SYNC_ENABLED || !uid) return NO_ACCOUNT;
  const own = session;
  const { error } = await callInstagram({ action: 'disconnect', erase });
  if (session !== own) return null;
  if (error) return error;
  // Shown (and saved) at once: erased numbers must be gone from this device even if the connection drops now.
  changes++;
  asked = null;
  useMetrics.setState(({ account, board, posts, days, audience }) => {
    const mine = !!board && board.ownerId === uid;
    if (erase) return { account: null, posts: posts.filter((p) => p.ownerId !== uid), ...(mine ? { board: null, days: [], audience: null } : { board, days, audience }) };
    const off = account && { ...account, status: 'disconnected' as const, statusNote: null, syncingSince: null };
    return { account: off, board: mine ? off : board };
  });
  settle();
  await saveCopy(uid, () => session === own && me() === uid);
  await reloadMetrics();
  return null;
}

/** A post's numbers over time, oldest first (ends with its latest numbers). Throws a plain-language Error when it can't be read. */
export async function loadHistory(post: IgPost): Promise<IgPoint[]> {
  if (!SYNC_ENABLED || !me()) return [];
  let rows: (StatsRow & { at: string })[];
  try {
    rows = await readPages((from, to) =>
      supabase().from('ig_post_stats').select(`at, ${STAT_COLUMNS}`).eq('owner_id', post.ownerId).eq('post_id', post.id).order('at').range(from, to),
    );
  } catch (err) {
    throw new Error(plain(err, 'Couldn’t load this post’s numbers over time. Please try again.'));
  }
  const points: IgPoint[] = rows.map((r) => ({ at: ms(r.at) ?? 0, ...toStats(r) }));
  // The history only has moments when a number changed: end with the last time they were read.
  const { views, reach, likes, comments, shares, saves, avgWatchMs, totalWatchMs, statsAt } = post;
  const latest: IgStats = { views, reach, likes, comments, shares, saves, avgWatchMs, totalWatchMs };
  const last = points[points.length - 1];
  if (statsAt && (!last || statsAt > last.at) && Object.values(latest).some((n) => n !== null)) points.push({ at: statsAt, ...latest });
  return points;
}

/* --------------------------- posts and documents --------------------------- */

/** How the workspace calls the post's owner (`ws.ownerOf`): `me`, or a teammate's account id. */
const ownerOfPost = (post: Pick<IgPost, 'ownerId'>) => (post.ownerId === me() ? 'me' : post.ownerId);

// Lists ask for every row, so links are read once per list of posts and once per version of the workspace.
const postsByCode = new WeakMap<IgPost[], Map<string, IgPost>>();
const docsByCode = new WeakMap<Workspace, Map<string, Doc>>();

/** A post of the account whose numbers the whole team sees: anyone's script may belong to it. */
const isTeams = (post: Pick<IgPost, 'ownerId'>) => post.ownerId === useMetrics.getState().board?.ownerId;

/** The tracked post a document's Post link points to: one of the document's owner, or else one of the team's account. */
export function postForDoc(doc: Pick<Doc, 'postUrl' | 'spaceId'>, posts: IgPost[], ws: Workspace): IgPost | null {
  // A document in the trash isn't linked, as on the server (teammates stop seeing its post).
  const code = (doc as Partial<Doc>).deletedAt ? null : instagramShortcode(doc.postUrl);
  if (!code) return null;
  let index = postsByCode.get(posts);
  if (!index) {
    index = new Map();
    for (const p of posts) {
      const key = `${p.ownerId}:${p.shortcode}`;
      if (!index.has(key) || index.get(key)!.gone) index.set(key, p);
    }
    postsByCode.set(posts, index);
  }
  const who = ws.ownerOf(doc.spaceId);
  return index.get(`${who === 'me' ? me() : who}:${code}`) ?? index.get(`${useMetrics.getState().board?.ownerId}:${code}`) ?? null;
}

/** The live document linked to a post: its owner's first, then a teammate's; the most recently edited one if several are. */
export function docForPost(post: IgPost, ws: Workspace): Doc | null {
  let index = docsByCode.get(ws);
  if (!index) {
    index = new Map();
    for (const d of ws.docs) {
      const code = d.deletedAt ? null : instagramShortcode(d.postUrl);
      if (!code) continue;
      for (const key of [`${ws.ownerOf(d.spaceId)}:${code}`, `anyone:${code}`]) {
        const other = index.get(key);
        if (!other || d.updatedAt > other.updatedAt) index.set(key, d);
      }
    }
    docsByCode.set(ws, index);
  }
  return index.get(`${ownerOfPost(post)}:${post.shortcode}`) ?? (isTeams(post) ? (index.get(`anyone:${post.shortcode}`) ?? null) : null);
}

/**
 * The post with this id. When you and a teammate both connected the same
 * Instagram account there are two copies of it: yours comes first.
 */
export function postById(posts: IgPost[], id: string | null | undefined): IgPost | undefined {
  if (!id) return undefined;
  const own = me();
  return posts.find((p) => p.id === id && p.ownerId === own) ?? posts.find((p) => p.id === id);
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Links a document to a post: sets its Post link, marks it posted on the day and
 * time it went out, and adds Instagram to its platforms.
 */
export async function linkDocToPost(docId: ID, post: IgPost, ws: Workspace): Promise<void> {
  const doc = ws.docById.get(docId);
  if (!doc || doc.deletedAt) throw new RepoError('This document isn’t there any more.');
  if (!ws.canEdit(doc.spaceId)) throw new RepoError(VIEW_ONLY);
  // The link would never be found again: other posts are matched within one owner.
  if (!isTeams(post) && ws.ownerOf(doc.spaceId) !== ownerOfPost(post)) throw new RepoError('A post can only be linked to a document of the same person.');
  const at = new Date(post.postedAt);
  await repo.updateDoc(docId, {
    postUrl: instagramShortcode(post.permalink) === post.shortcode ? post.permalink : `https://www.instagram.com/p/${post.shortcode}/`,
    status: 'posted',
    publishDate: toISODate(at),
    publishTime: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
    platforms: doc.platforms.includes('instagram') ? doc.platforms : [...doc.platforms, 'instagram'],
  });
}

/** Removes the link (clears the document's Post link; everything else stays). */
export async function unlinkDoc(docId: ID): Promise<void> {
  await repo.updateDoc(docId, { postUrl: '' });
}
