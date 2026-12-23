// Instagram numbers: everything the `instagram` Edge Function does, apart from its
// wiring (index.ts). No Deno and no npm imports, and the outside world (network,
// clock, database, storage, token vault) comes in through `Deps`, so the tests run
// it against a fake Instagram.
//
// The token
// * Two kinds, told apart by how they start: `EAA…` (unified login, every Meta app
//   made since October 2026) talks to graph.facebook.com and usually never expires;
//   `IG…` (Instagram login, older apps) talks to graph.instagram.com, lives 60 days
//   and is renewed here.
// * It travels as the `access_token` parameter in the address. That is the only way
//   Meta documents for these two hosts; an Authorization header isn't mentioned. So an
//   address, or an error text from `fetch` (which quotes the address), is never logged,
//   stored or returned, and `paging.next` (which holds the token) is only looked at to
//   see whether there is a next page. Everything that is logged goes through `scrub`.
//
// Which connection a run belongs to
// * `token_set_at` changes with every new token, so it names the connection. A run
//   writes to the account row only while it is still the same, and stops soon after it
//   changed. That is how a run that is still going can't undo a reconnect, a
//   disconnect or an erase.

/* --------------------------------- rows --------------------------------- */

export type Status = 'connected' | 'needs_token' | 'no_permission' | 'disconnected';
export type TokenKind = 'unified' | 'instagram';
export type Kind = 'reel' | 'video' | 'image' | 'carousel';
export type Note = 'before_professional' | 'unavailable';

/** A row of `ig_accounts`. Times are ISO text, as the database returns them. */
export interface AccountRow {
  owner_id: string;
  ig_id: string;
  username: string | null;
  name: string | null;
  followers: number | null;
  media_count: number | null;
  status: Status;
  status_note: string | null;
  token_kind: TokenKind | null;
  token_set_at: string | null;
  token_expires_at: string | null;
  connected_at: string | null;
  last_synced_at: string | null;
  last_listed_at: string | null;
  /** Where the full list goes on, when the last run had no time for all of it. */
  list_after: string | null;
  syncing_since: string | null;
}

/** The numbers kept over time (`ig_post_stats`). Null: Instagram gave no number. */
const HISTORY = ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'avg_watch_ms', 'total_watch_ms'] as const;
/** Every number on a post. */
const NUMBERS = [...HISTORY, 'reposts', 'follows', 'profile_visits', 'skip_rate'] as const;
export type HistoryNumbers = Record<(typeof HISTORY)[number], number | null>;
export type Numbers = Record<(typeof NUMBERS)[number], number | null>;

/** What `savePosts` always sends: the columns a row can't be inserted without. */
interface PostIdentity {
  owner_id: string;
  id: string;
  shortcode: string;
  permalink: string;
  kind: Kind;
  posted_at: string;
}
/** A post as the media list describes it. */
export interface ListedRow extends PostIdentity {
  caption: string;
  gone: boolean;
  likes: number | null;
  comments: number | null;
}
/** A post's numbers after reading them. */
export interface NumbersRow extends PostIdentity, Numbers {
  gone: boolean;
  note: Note | null;
  stats_at: string | null;
  next_sync_at: string;
}
export interface PostRow extends NumbersRow {
  thumb_path: string | null;
  /** Its newest row in `ig_post_stats`. */
  last: HistoryNumbers | null;
}
export interface HistoryRow extends HistoryNumbers {
  owner_id: string;
  post_id: string;
  at: string;
}

/** Everything counted per day (`ig_days`). Null: Instagram gave no number. */
const AMOUNTS = ['views', 'viewers', 'reach', 'likes', 'comments', 'shares', 'saves', 'reposts', 'interactions', 'profile_views', 'link_taps', 'new_followers'] as const;
/** The ones that show that Instagram has counted a day. Followers are counted on their own, a day or two ahead of the rest. */
const COUNTED = AMOUNTS.filter((c) => c !== 'new_followers');
/** And how many followers there were. */
const DAY_NUMBERS = [...AMOUNTS, 'followers'] as const;
export type DayNumbers = Record<(typeof DAY_NUMBERS)[number], number | null>;
/** The whole account on one of Meta's days. A row without numbers: asked for, and Instagram has none. */
export interface DayRow extends DayNumbers {
  owner_id: string;
  day: string;
  /** When the day itself was last asked for. */
  read_at: string;
}

const AUDIENCE = ['age', 'gender', 'country', 'city'] as const;
export type AudienceKind = (typeof AUDIENCE)[number];
/** Who follows the account (`ig_audience`), largest first; `share` in percent. Empty: Instagram gave nothing. */
export interface AudienceRow {
  owner_id: string;
  kind: AudienceKind;
  slices: { key: string; share: number }[];
  read_at: string;
}

/* ------------------------------ the outside ----------------------------- */

export interface Db {
  /** Whether this person is an admin of the team (and still on it). */
  isAdmin(owner: string): Promise<boolean>;
  account(owner: string): Promise<AccountRow | null>;
  /** Everyone whose status is `connected`, longest ago updated first (never updated before all). */
  connectedOwners(): Promise<string[]>;
  /** Adds or replaces the account row (columns not given stay as they are). */
  saveConnection(row: Partial<AccountRow> & { owner_id: string; ig_id: string }): Promise<void>;
  /** With `setAt`: only while `token_set_at` is still that. False when no row was changed. */
  updateAccount(owner: string, patch: Partial<AccountRow>, setAt?: string | null): Promise<boolean>;
  deleteAccount(owner: string): Promise<void>;
  /** `ig_claim_sync`: false when another run is at it. */
  claim(owner: string): Promise<boolean>;
  posts(owner: string): Promise<PostRow[]>;
  post(owner: string, id: string): Promise<PostRow | null>;
  /** Adds or updates posts; all rows of one call have the same columns. */
  savePosts(rows: (ListedRow | NumbersRow)[]): Promise<void>;
  markGone(owner: string, ids: string[]): Promise<void>;
  /** Sets the cover's path if the post is still there and has none. False otherwise. */
  setThumb(owner: string, id: string, path: string): Promise<boolean>;
  thumbPaths(owner: string): Promise<string[]>;
  saveHistory(rows: HistoryRow[]): Promise<void>;
  saveFollowers(owner: string, day: string, followers: number): Promise<void>;
  /** The days from this one on, in any order. */
  days(owner: string, from: string): Promise<DayRow[]>;
  saveDays(rows: DayRow[]): Promise<void>;
  audience(owner: string): Promise<AudienceRow[]>;
  saveAudience(rows: AudienceRow[]): Promise<void>;
  /** The days, the follower counts and the audience. Nothing to do while those tables don't exist yet (migration 0006). */
  deleteDays(owner: string): Promise<void>;
  /** Posts, their history, the follower counts, the days and the audience; not the account row. */
  deleteNumbers(owner: string): Promise<void>;
}

export interface Vault {
  get(owner: string): Promise<string | null>;
  set(owner: string, token: string): Promise<void>;
  remove(owner: string): Promise<void>;
}

export interface Covers {
  put(path: string, bytes: Uint8Array, type: string): Promise<void>;
  remove(paths: string[]): Promise<void>;
}

export interface Deps {
  fetch(url: string, init: RequestInit): Promise<Response>;
  now(): number;
  uuid(): string;
  log(line: string): void;
  /** The server is about to end this worker: start nothing new. */
  stopping?(): boolean;
  db: Db;
  vault: Vault;
  covers: Covers;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
  /** Work to do after answering. Never throws. */
  later?: () => Promise<void>;
}

/* -------------------------------- limits -------------------------------- */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const VERSION = 'v27.0';
const HOST: Record<TokenKind, string> = { unified: 'https://graph.facebook.com', instagram: 'https://graph.instagram.com' };

/** A run starts no new work after this (the server ends it at 150 s). */
const WORK_MS = 100_000;
/** With several accounts, each gets its share of that, but at least this. */
const MIN_SHARE_MS = 25_000;
const REQUEST_MS = 15_000;
const AT_ONCE = 4;
const PAGE = 50;
const SMALL_PAGE = 15;
/** Instagram lists the newest 10,000 posts only. */
const LIST_MAX = 10_000;
/** A little under a day, so that a run a few seconds early still counts. */
const LIST_EVERY = 23.5 * HOUR;
/** The hourly job never starts at exactly the same second: a post due in a moment is due. */
const DUE_SLACK = 5 * MIN;
const SAVE_EVERY = 20;
/** How often a run checks that it wasn't disconnected or replaced. */
const CHECK_EVERY = 5_000;
const REFRESH_EVERY = MIN;
/** Instagram can take up to 48 hours to have numbers for a new post. */
const NUMBERS_DELAY = 2 * DAY;
const TOKEN_LIFE = 60 * DAY;
const RENEW_UNDER = 50 * DAY;
/** The same limit as the bucket (migration 0006). */
const COVER_MAX = 8 * 1024 * 1024;
const COVER_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** How far back the days go. */
const DAYS_BACK = 365;
/** The newest finished days are read again on every run: numbers can come up to 48 hours late. */
const RECENT_DAYS = 3;
/**
 * Days read per run, one request each. 60 on the first run is the last 30 days and the
 * 30 before them, so the dashboard can compare at once; the whole year is in after 7
 * hourly runs. It takes 10 to 20 seconds and few of the requests Meta allows: 4,800 a
 * day for every time the account's content was seen that day.
 */
const DAYS_PER_RUN = 60;
/** Meta refuses more than 30 days at once, and 30 days over the autumn clock change are an hour more than that. */
const WINDOW = 29;
/** Earlier days wait while this much (percent) of what Meta allows is used up: the posts need the rest. */
const BUSY = 50;
/** So many days in a row that Instagram didn't answer for, and the rest waits for the next run. */
const DAYS_MISSED = 3;
/** Under this, Instagram says nothing about the followers. */
const ENOUGH_FOLLOWERS = 100;
const AUDIENCE_MAX = 45;

const iso = (ms: number) => new Date(ms).toISOString();
const sameTime = (a: string | null, b: string | null) => a === b || (a !== null && b !== null && Date.parse(a) === Date.parse(b));

/** How long until a post is read again: the younger, the sooner. */
export function readAgainIn(postedAt: number, now: number): number {
  const age = now - postedAt;
  if (age < DAY) return HOUR;
  if (age < 7 * DAY) return 3 * HOUR;
  if (age < 30 * DAY) return DAY;
  return 7 * DAY;
}

/* --------------------------------- token -------------------------------- */

/** A pasted token without the spaces, line breaks and quotes that come along when copying. */
export function cleanToken(pasted: unknown): string {
  // Far too long to be one (and trimming a very long text takes the server seconds).
  if (typeof pasted !== 'string' || pasted.length > 5000) return '';
  return pasted.replace(/^[\s\u200b\ufeff"'`“”‘’]+|[\s\u200b\ufeff"'`“”‘’]+$/g, '').replace(/\s*[\r\n]+\s*/g, '');
}

/** Which kind of token it is, or null when it can't be one. */
export function tokenKind(token: string): TokenKind | null {
  if (!/^[\w.-]{20,4000}$/.test(token)) return null;
  if (token.startsWith('EAA')) return 'unified';
  if (token.startsWith('IG')) return 'instagram';
  return null;
}

/** Takes tokens out of a text. Used on everything that is logged, and on Instagram's own error texts. */
export function scrub(text: string, token = ''): string {
  let out = text;
  if (token) out = out.replaceAll(token, '[token]').replaceAll(encodeURIComponent(token), '[token]');
  return out
    .replace(/(access_token["']?\s*(?:=|:|%3D)\s*["']?)[^&\s"'<>]+/gi, '$1[token]')
    .replace(/(?:EAA|IG)[\w.-]{17,}/g, '[token]');
}

/* ------------------------------- Instagram ------------------------------ */

type Json = Record<string, unknown>;
const asObject = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const asList = (v: unknown): Json[] => (Array.isArray(v) ? v.map(asObject) : []);
const asText = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const asNumber = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** A time as Instagram writes it: "+0000" without a colon is not a date everywhere. NaN when it isn't one. */
const asTime = (v: unknown): number => Date.parse(asText(v).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
const asCount = (v: unknown): number | null => (asNumber(v) === null ? null : Math.round(v as number));

/**
 * - `token`: the token is dead.
 * - `permission`: the token may not do this.
 * - `rate`: too many requests; asking on makes the wait longer.
 * - `offline`: no answer, or trouble at Instagram; try again later.
 * - `missing`: what was asked for doesn't exist (or the token can't see it).
 * - `too_early`: a post from before the account became professional.
 * - `no_numbers`: Instagram has nothing to show (too few viewers).
 * - `refused`: anything else it said no to.
 */
type Trouble = 'token' | 'permission' | 'rate' | 'offline' | 'missing' | 'too_early' | 'no_numbers' | 'refused';

class IgError extends Error {
  constructor(
    readonly trouble: Trouble,
    /** Instagram's own words, without tokens. Empty when there was no answer. */
    readonly said = '',
    readonly code: number | null = null,
    readonly subcode: number | null = null,
  ) {
    super(`Instagram: ${trouble}`);
  }
}

const RATE_CODES = new Set([4, 17, 32, 613, 80002]);
const PASSING_CODES = new Set([1, 2, -1, -2]);
const NOT_ENOUGH_USERS = 3006;

function troubleFrom(status: number, error: Json, token: string): IgError {
  const code = asNumber(error.code);
  const subcode = asNumber(error.error_subcode);
  const said = scrub(asText(error.message), token).slice(0, 300);
  const make = (trouble: Trouble) => new IgError(trouble, said, code, subcode);

  if (code === 190 || code === 102) return make('token');
  if ((code !== null && RATE_CODES.has(code)) || status === 429) return make('rate');
  if (code === 100 && subcode === 2108006) return make('too_early');
  if (code === 100 && /requires the .{0,60}permission/i.test(said)) return make('permission');
  if (code === NOT_ENOUGH_USERS) return make('no_numbers');
  if (code === 803 || (code === 100 && (subcode === 33 || /does not exist|cannot be loaded/i.test(said)))) return make('missing');
  // Code 10 also stands for "Not enough viewers", so the words decide.
  if (code === 10 || code === 3 || (code !== null && code >= 200 && code < 300)) {
    if (/permission|capability|not authorized/i.test(said)) return make('permission');
    return make(/not enough/i.test(said) ? 'no_numbers' : 'refused');
  }
  if (error.is_transient === true || status >= 500 || (code !== null && PASSING_CODES.has(code))) return make('offline');
  return make('refused');
}

/** Runs `work` with a time limit, also when it doesn't listen to the signal. */
async function timed<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stop.abort();
      reject(new Error('Too slow'));
    }, ms);
  });
  try {
    return await Promise.race([work(stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

interface Client {
  d: Deps;
  token: string;
  kind: TokenKind;
  /** No request may take longer than until then. */
  end: number;
  /** How much of what Meta allows was used up at the last answer, in percent. */
  used?: number;
}

/** Meta says so itself with most answers, as call_count, total_cputime and total_time; the highest counts. */
function usedUp(headers: Headers): number | undefined {
  const said = ['x-business-use-case-usage', 'x-app-usage'].map((name) => headers.get(name) ?? '').join();
  const numbers = [...said.matchAll(/"(?:call_count|total_cputime|total_time)"\s*:\s*(\d+)/g)].map((m) => Number(m[1]));
  return numbers.length ? Math.max(...numbers) : undefined;
}

/** One request. Throws only `IgError`, never with the address or the token in it. */
async function ask(c: Client, path: string, params: Record<string, string>, version = `${VERSION}/`): Promise<Json> {
  const url = `${HOST[c.kind]}/${version}${path}?${new URLSearchParams({ ...params, access_token: c.token })}`;
  const ms = Math.min(REQUEST_MS, Math.max(1_000, c.end - c.d.now()));
  let status: number;
  let text: string;
  try {
    // A redirect would send the token somewhere else, so it counts as a failure.
    [status, text] = await timed(ms, async (signal) => {
      const res = await c.d.fetch(url, { method: 'GET', redirect: 'error', signal, headers: { Accept: 'application/json' } });
      c.used = usedUp(res.headers) ?? c.used;
      return [res.status, await res.text()];
    });
  } catch {
    throw new IgError('offline'); // the original error quotes the address
  }
  let body: Json;
  try {
    body = asObject(JSON.parse(text));
  } catch {
    throw new IgError(status === 429 ? 'rate' : 'offline', `HTTP ${status}, not JSON`);
  }
  if (body.error !== undefined) throw troubleFrom(status, asObject(body.error), c.token);
  if (status < 200 || status >= 300) throw troubleFrom(status, {}, c.token);
  return body;
}

const idPath = (id: string) => encodeURIComponent(id);

interface AccountInfo {
  username: string;
  name: string;
  followers: number | null;
  mediaCount: number | null;
}

async function readAccount(c: Client, igId: string): Promise<AccountInfo> {
  const body = await ask(c, idPath(igId), { fields: 'username,name,followers_count,media_count' });
  return {
    username: asText(body.username),
    name: asText(body.name),
    followers: asCount(body.followers_count),
    mediaCount: asCount(body.media_count),
  };
}

/**
 * Whether the token may read insights at all, asked about the account instead of a
 * post. Null when the answer doesn't tell.
 */
async function mayReadInsights(c: Client, igId: string): Promise<boolean | null> {
  try {
    await ask(c, `${idPath(igId)}/insights`, { metric: 'reach', period: 'day', metric_type: 'total_value' });
    return true;
  } catch (e) {
    if (!(e instanceof IgError) || e.trouble === 'token' || e.trouble === 'rate' || e.trouble === 'offline') throw e;
    return e.trouble === 'permission' ? false : null;
  }
}

/** A renewed 60-day token, or null when Instagram won't (younger than a day, for one). `IG…` tokens only. */
async function renewed(c: Client): Promise<{ token: string; expiresAt: number } | null> {
  try {
    const body = await ask(c, 'refresh_access_token', { grant_type: 'ig_refresh_token' }, '');
    const token = cleanToken(body.access_token);
    if (tokenKind(token) !== 'instagram') return null;
    const seconds = asNumber(body.expires_in);
    return { token, expiresAt: c.d.now() + (seconds !== null && seconds > 0 ? seconds * 1000 : TOKEN_LIFE) };
  } catch (e) {
    c.d.log(scrub(`instagram: token not renewed (${describe(e)})`, c.token));
    return null;
  }
}

/* --------------------------------- posts -------------------------------- */

const MEDIA_FIELDS = [
  'id',
  'caption',
  'media_type',
  'media_product_type',
  'timestamp',
  'permalink',
  'shortcode',
  'thumbnail_url',
  'media_url',
  'like_count',
  'comments_count',
  'children{media_type,media_url,thumbnail_url}',
];

interface Listed {
  id: string;
  shortcode: string;
  permalink: string;
  kind: Kind;
  caption: string;
  posted_at: string;
  likes: number | null;
  comments: number | null;
  /** Where its cover is right now (the address stops working after a few days). */
  cover: string | null;
}

/** One entry of the media list, or null when it can't be shown (a story, or no link or date). */
export function parseMedia(m: Json): Listed | null {
  const id = asText(m.id);
  const link = asText(m.permalink);
  const shortcode = asText(m.shortcode) || (/\/(?:p|reels?|tv)\/([\w-]+)/.exec(link)?.[1] ?? '');
  const posted = asTime(m.timestamp);
  const product = asText(m.media_product_type);
  if (!id || !shortcode || Number.isNaN(posted) || product === 'STORY') return null;

  const type = asText(m.media_type);
  const reel = product ? product === 'REELS' : /\/reels?\//.test(link);
  const kind: Kind = type === 'CAROUSEL_ALBUM' ? 'carousel' : type === 'VIDEO' ? (reel ? 'reel' : 'video') : 'image';
  const image = (x: Json) => asText(x.media_type) === 'VIDEO' ? asText(x.thumbnail_url) : asText(x.media_url);
  const first = asList(asObject(m.children).data)[0];
  return {
    id,
    shortcode,
    permalink: link.startsWith('https://') ? link : `https://www.instagram.com/${kind === 'reel' ? 'reel' : 'p'}/${shortcode}/`,
    kind,
    caption: asText(m.caption),
    posted_at: iso(posted),
    likes: asCount(m.like_count),
    comments: asCount(m.comments_count),
    cover: (first && image(first)) || image(m) || null,
  };
}

/** A request that asks for the media fields; a field this token can't have is left out from then on. */
async function askMedia(run: Pick<Run, 'c' | 'fields'>, path: string, params: Record<string, string>): Promise<Json> {
  for (;;) {
    try {
      return await ask(run.c, path, { ...params, fields: run.fields.join(',') });
    } catch (e) {
      const name = e instanceof IgError && e.trouble === 'refused' ? /field \((\w+)\)/i.exec(e.said)?.[1] : undefined;
      const left = run.fields.filter((f) => f !== name && !f.startsWith(`${name}{`));
      if (!name || name === 'id' || left.length === run.fields.length) throw e;
      run.fields = left;
    }
  }
}

interface Listing {
  posts: Map<string, Listed>;
  /** Every id seen, also of entries that can't be shown. */
  ids: Set<string>;
  /** The list was read to its end. */
  end: boolean;
  /** Read from start to end in one go, so what is missing from it is no longer on Instagram. */
  complete: boolean;
  /** Not at its end: where the next run goes on. */
  after?: string;
  /** What stopped it after the first page. */
  error?: unknown;
}

/**
 * The newest page, or every page; `from`: the newest page, then on from where an
 * earlier run stopped. Throws only when the first page can't be read.
 */
async function listPosts(run: Run, all: boolean, from: string | null = null): Promise<Listing> {
  const out: Listing = { posts: new Map(), ids: new Set(), end: false, complete: false };
  // Reading a very long list must leave time for the numbers.
  const until = run.d.now() + (run.until - run.d.now()) * 0.6;
  const seen = new Set<string>();
  let after = '';
  let limit = PAGE;
  for (;;) {
    if (seen.size > 0 && !(await mayGoOn(run, until))) {
      out.after = after;
      return out;
    }
    let body: Json;
    try {
      body = await askMedia(run, `${idPath(run.igId)}/media`, { limit: String(limit), ...(after ? { after } : {}) });
    } catch (e) {
      // Instagram answers with an error when a page would be too big for it.
      if (e instanceof IgError && e.trouble === 'offline' && e.code !== null && limit > SMALL_PAGE) {
        limit = SMALL_PAGE;
        continue;
      }
      if (seen.size === 0) throw e;
      out.error = e;
      // The next run goes on from here, unless Instagram refused this very place in the list.
      if (e instanceof IgError && e.trouble !== 'refused' && e.trouble !== 'missing') out.after = after;
      return out;
    }
    for (const m of asList(body.data)) {
      const id = asText(m.id);
      if (id) out.ids.add(id);
      const post = parseMedia(m);
      if (post) out.posts.set(post.id, post);
    }
    const paging = asObject(body.paging);
    if (!paging.next) {
      // An empty list for an account that has posts is a hiccup, not a cleared account.
      out.end = out.ids.size > 0 || !run.mediaCount;
      out.complete = out.end && !(all && from && seen.size) && out.ids.size < LIST_MAX;
      return out;
    }
    after = (all && !seen.size && from) || asText(asObject(paging.cursors).after);
    if (!all || !after || seen.has(after)) return out;
    seen.add(after);
  }
}

/* -------------------------------- numbers ------------------------------- */

const COLUMN: Record<string, (typeof NUMBERS)[number]> = {
  views: 'views',
  reach: 'reach',
  likes: 'likes',
  comments: 'comments',
  shares: 'shares',
  saved: 'saves',
  reposts: 'reposts',
  follows: 'follows',
  profile_visits: 'profile_visits',
  ig_reels_avg_watch_time: 'avg_watch_ms',
  ig_reels_video_view_total_time: 'total_watch_ms',
  reels_skip_rate: 'skip_rate',
};

function metricsFor(kind: Kind, token: TokenKind): string[] {
  const both = ['views', 'reach', 'likes', 'comments', 'shares', 'saved', ...(token === 'unified' ? ['reposts'] : [])];
  return kind === 'reel'
    ? [...both, 'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time', 'reels_skip_rate']
    : [...both, 'follows', 'profile_visits'];
}

/** The metric an error is about, so the rest can be asked for again. `sure`: null when it could be about several. */
function refusedMetric(said: string, asked: string[], sure = false): string | null {
  const named = /support the (\w+) metric/i.exec(said)?.[1];
  if (named && asked.includes(named)) return named;
  const at = /metric\[(\d+)\]/i.exec(said)?.[1];
  if (at !== undefined && asked[Number(at)]) return asked[Number(at)];
  const mentioned = asked.filter((m) => new RegExp(`\\b${m}\\b`).test(said));
  return sure && mentioned.length > 1 ? null : (mentioned[0] ?? null);
}

/** A post's numbers; only the ones Instagram gave. */
async function readNumbers(run: Run, post: PostRow): Promise<Partial<Numbers>> {
  let metrics = metricsFor(post.kind, run.c.kind).filter((m) => !run.refused.has(`${post.kind} ${m}`));
  while (metrics.length) {
    let body: Json;
    try {
      body = await ask(run.c, `${idPath(post.id)}/insights`, { metric: metrics.join(',') });
    } catch (e) {
      // One metric it doesn't have makes the whole request fail.
      const bad = e instanceof IgError && e.trouble === 'refused' && e.code === 100 ? refusedMetric(e.said, metrics) : null;
      if (!bad) throw e;
      metrics = metrics.filter((m) => m !== bad);
      if (/this media product type/i.test((e as IgError).said)) run.refused.add(`${post.kind} ${bad}`);
      continue;
    }
    run.insightsWork = true;
    const got: Partial<Numbers> = {};
    for (const item of asList(body.data)) {
      const column = COLUMN[asText(item.name)];
      const value = asNumber(asList(item.values)[0]?.value) ?? asNumber(asObject(item.total_value).value);
      if (column && value !== null) got[column] = column === 'skip_rate' ? value : Math.round(value);
    }
    return got;
  }
  return {};
}

/* ---------------------------------- run --------------------------------- */

interface Stop {
  /** What the account becomes; none when it should just stop for now. */
  status?: Status;
  note?: string;
}

interface Run {
  d: Deps;
  owner: string;
  igId: string;
  c: Client;
  /** `token_set_at` of the connection this run belongs to. */
  setAt: string | null;
  checkedAt: number;
  until: number;
  mediaCount: number | null;
  followers: number | null;
  posts: Map<string, PostRow>;
  listed: Map<string, Listed>;
  fields: string[];
  /** Metrics a kind of post doesn't have ("reel follows"), or the account ("time_series viewers"). */
  refused: Set<string>;
  /** Insights could be read, so a "no permission" is about one post, not the token. */
  insightsWork: boolean;
  secondOpinion?: Promise<boolean>;
  stop?: Stop;
  /** Written in batches: the server allows little computing time per run. */
  out: Map<string, NumbersRow>;
  history: HistoryRow[];
  /** The database refused something. */
  unsaved: boolean;
  /** Disconnected, erased or connected anew since the run began. */
  replaced: boolean;
}

function newRun(d: Deps, account: AccountRow, token: string, kind: TokenKind, until: number): Run {
  return {
    d,
    owner: account.owner_id,
    igId: account.ig_id,
    c: { d, token, kind, end: until + 25_000 },
    setAt: account.token_set_at,
    checkedAt: d.now(),
    until,
    mediaCount: account.media_count,
    followers: account.followers,
    posts: new Map(),
    listed: new Map(),
    fields: MEDIA_FIELDS,
    refused: new Set(),
    insightsWork: false,
    out: new Map(),
    history: [],
    unsaved: false,
    replaced: false,
  };
}

/** For the log: what went wrong, without tokens or addresses. */
function describe(e: unknown): string {
  if (e instanceof IgError) return [e.trouble, e.code, e.subcode, e.said].filter((x) => x !== null && x !== '').join(' ');
  return e instanceof Error ? scrub(e.message).slice(0, 300) : 'unknown';
}

function logFor(run: Run, line: string) {
  run.d.log(scrub(`instagram ${run.owner}: ${line}`, run.c.token));
}

const insightsPermission = (kind: TokenKind) => (kind === 'unified' ? 'instagram_manage_insights' : 'instagram_business_manage_insights');
const basicPermission = (kind: TokenKind) => (kind === 'unified' ? 'instagram_basic' : 'instagram_business_basic');

const TOKEN_DEAD = 'Instagram no longer accepts the saved token. Make a new one and connect again.';
const TOKEN_LOST = 'The saved token is missing. Connect Instagram again.';
const ACCOUNT_LOST = 'The saved token can no longer open your Instagram account. Make a new one and connect again.';
const noPosts = (kind: TokenKind) => `This token can’t read your posts. Make a new one with ${basicPermission(kind)} ticked.`;
const noInsights = (kind: TokenKind) => `This token can’t read the numbers. Make a new one with ${insightsPermission(kind)} ticked.`;

/** Ends the run. The first reason counts, but one that says something about the account wins. */
function stop(run: Run, why: Stop) {
  if (!run.stop || (!run.stop.status && why.status)) run.stop = why;
}

/** Ends the run when an error means that nothing else will work either. */
function stopFor(run: Run, e: unknown): boolean {
  if (!(e instanceof IgError)) return false;
  if (e.trouble === 'token') stop(run, { status: 'needs_token', note: TOKEN_DEAD });
  else if (e.trouble === 'rate') stop(run, {});
  else return false;
  logFor(run, `stopped (${describe(e)})`);
  return true;
}

/**
 * Whether this is still the connection the run began with. Asked before every save:
 * after a disconnect, an erase or a new connection, what this run read is dropped.
 */
async function sameConnection(run: Run): Promise<boolean> {
  if (run.replaced) return false;
  run.checkedAt = run.d.now();
  try {
    const account = await run.d.db.account(run.owner);
    if (!account || !sameTime(account.token_set_at, run.setAt)) {
      run.replaced = true;
      stop(run, {});
    }
  } catch (e) {
    logFor(run, `account not checked (${describe(e)})`);
  }
  return !run.replaced;
}

/** False once it is time to stop, or the account was disconnected or connected anew. */
async function mayGoOn(run: Run, until: number): Promise<boolean> {
  const now = run.d.now();
  if (run.stop || run.d.stopping?.() || now >= until) return false;
  if (now - run.checkedAt >= CHECK_EVERY) await sameConnection(run);
  return !run.stop;
}

/** Works through a list, a few at a time. What isn't reached stays in the list. */
async function each<T>(run: Run, queue: T[], until: number, work: (item: T) => Promise<void>): Promise<void> {
  const one = async () => {
    while (queue.length && (await mayGoOn(run, until))) {
      const item = queue.shift();
      if (item === undefined) return;
      try {
        await work(item);
      } catch (e) {
        logFor(run, `skipped one (${describe(e)})`); // one post never stops the others
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, one));
}

/** Saves rows together, and one by one when that fails, so a bad row doesn't take the others with it. */
async function saveRows<T>(run: Run, what: string, rows: T[], save: (rows: T[]) => Promise<void>): Promise<void> {
  if (!rows.length) return;
  try {
    await save(rows);
  } catch (e) {
    logFor(run, `${what} not saved together (${describe(e)})`);
    if (rows.length === 1) {
      run.unsaved = true;
      return;
    }
    for (const row of rows) {
      try {
        await save([row]);
      } catch (e2) {
        run.unsaved = true;
        logFor(run, `${what}: one not saved (${describe(e2)})`);
      }
    }
  }
}

async function saveNumbers(run: Run): Promise<void> {
  const posts = [...run.out.values()];
  const history = run.history;
  run.out = new Map();
  run.history = [];
  if (!posts.length || !(await sameConnection(run))) return;
  await saveRows(run, 'posts', posts, (rows) => run.d.db.savePosts(rows));
  await saveRows(run, 'history', history, (rows) => run.d.db.saveHistory(rows));
}

/** Puts a post in line to be saved: its numbers only, so a new caption or cover isn't undone. */
async function keep(run: Run, p: PostRow): Promise<void> {
  const { owner_id, id, shortcode, permalink, kind, posted_at, gone, note, stats_at, next_sync_at } = p;
  const numbers = Object.fromEntries(NUMBERS.map((column) => [column, p[column]])) as Numbers;
  run.out.set(id, { owner_id, id, shortcode, permalink, kind, posted_at, gone, ...numbers, note, stats_at, next_sync_at });
  if (run.out.size >= SAVE_EVERY) await saveNumbers(run);
}

/**
 * Notes what was read for a post: the latest numbers, and a history row when one changed.
 * `asked`: its insights were asked for, so it isn't due for a while. Numbers that only
 * come from the list don't count, or a post without insights would never be asked again.
 */
async function record(run: Run, p: PostRow, got: Partial<Numbers>, why: Note | null, asked = true): Promise<void> {
  const now = run.d.now();
  let any = false;
  for (const column of NUMBERS) {
    const value = got[column];
    // A number Instagram doesn't give this time keeps its last value.
    if (value === undefined || value === null) continue;
    p[column] = value;
    any = true;
  }
  p.note = why === 'unavailable' && (p.views !== null || p.reach !== null) ? null : why;
  if (asked) p.next_sync_at = iso(now + readAgainIn(Date.parse(p.posted_at), now));
  if (any) {
    p.stats_at = iso(now);
    const last = p.last;
    if (!last || HISTORY.some((column) => p[column] !== last[column])) {
      const numbers = Object.fromEntries(HISTORY.map((column) => [column, p[column]])) as HistoryNumbers;
      run.history.push({ owner_id: run.owner, post_id: p.id, at: p.stats_at, ...numbers });
      p.last = numbers;
    }
  }
  await keep(run, p);
}

/** Likes and comments also come with the media list; used where insights give none. */
const fromList = (l: Listed | undefined): Partial<Numbers> => (l ? { likes: l.likes, comments: l.comments } : {});

/** Whether a "no permission" is only about one post. */
async function onlyThisPost(run: Run): Promise<boolean> {
  if (run.insightsWork) return true;
  run.secondOpinion ??= mayReadInsights(run.c, run.igId).then((yes) => yes === true);
  return run.secondOpinion;
}

/** Reads one post. Whatever goes wrong is dealt with here; the error is returned for a caller that has to answer. */
async function readPost(run: Run, p: PostRow): Promise<IgError | null> {
  const listed = run.listed.get(p.id);
  const now = run.d.now();
  const none: Note | null = now - Date.parse(p.posted_at) > NUMBERS_DELAY ? 'unavailable' : null;
  try {
    const got = await readNumbers(run, p);
    await record(run, p, { ...fromList(listed), ...got }, Object.keys(got).length ? null : none);
    return null;
  } catch (e) {
    if (!(e instanceof IgError)) throw e;
    if (stopFor(run, e)) return e;
    if (e.trouble === 'offline') return e; // still due: the next run tries again
    if (e.trouble === 'too_early') {
      await record(run, p, fromList(listed), 'before_professional');
      return null;
    }
    if (e.trouble === 'permission') {
      try {
        if (!(await onlyThisPost(run))) {
          stop(run, { status: 'no_permission', note: noInsights(run.c.kind) });
          logFor(run, `stopped (${describe(e)})`);
          return e;
        }
      } catch (e2) {
        if (!stopFor(run, e2)) return e2 instanceof IgError ? e2 : e;
        return e2 as IgError;
      }
    }
    // The list just showed it, so it does exist; otherwise it was deleted.
    if (e.trouble === 'missing' && !listed) {
      p.gone = true;
      await keep(run, p);
      return null;
    }
    logFor(run, `post ${p.id}: no numbers (${describe(e)})`);
    await record(run, p, fromList(listed), e.trouble === 'refused' ? p.note : none);
    return null;
  }
}

/** Adds new posts and brings the listed ones up to date, also the ones that came back. */
async function saveListed(run: Run, listing: Listing): Promise<void> {
  const now = iso(run.d.now());
  const rows: ListedRow[] = [];
  for (const l of listing.posts.values()) {
    run.listed.set(l.id, l);
    const old = run.posts.get(l.id);
    const p: PostRow = old ?? {
      owner_id: run.owner,
      id: l.id,
      shortcode: l.shortcode,
      permalink: l.permalink,
      kind: l.kind,
      posted_at: l.posted_at,
      thumb_path: null,
      gone: false,
      ...(Object.fromEntries(NUMBERS.map((column) => [column, null])) as Numbers),
      note: null,
      stats_at: null,
      next_sync_at: now,
      last: null,
    };
    if (p.gone) p.next_sync_at = now; // back on Instagram: read it now
    Object.assign(p, { shortcode: l.shortcode, permalink: l.permalink, kind: l.kind, posted_at: l.posted_at, gone: false });
    // Until its first reading, a post at least shows the likes and comments from the list.
    // After that its numbers all come from one reading, so they fit together.
    if (!p.stats_at) {
      p.likes = l.likes ?? p.likes;
      p.comments = l.comments ?? p.comments;
    }
    run.posts.set(l.id, p);
    rows.push({
      owner_id: run.owner,
      id: l.id,
      shortcode: l.shortcode,
      permalink: l.permalink,
      kind: l.kind,
      caption: l.caption,
      posted_at: l.posted_at,
      gone: false,
      likes: p.likes,
      comments: p.comments,
    });
  }
  for (let i = 0; i < rows.length; i += 200) {
    if (!(await sameConnection(run))) return;
    await saveRows(run, 'listed posts', rows.slice(i, i + 200), (part) => run.d.db.savePosts(part));
  }
}

async function markMissing(run: Run, ids: Set<string>): Promise<void> {
  const missing = [...run.posts.values()].filter((p) => !p.gone && !ids.has(p.id));
  if (!missing.length || !(await sameConnection(run))) return;
  for (let i = 0; i < missing.length; i += 100) {
    await run.d.db.markGone(run.owner, missing.slice(i, i + 100).map((p) => p.id));
  }
  for (const p of missing) p.gone = true;
}

/** Renews an `IG…` token in good time. If it can't, the run goes on with the one it has. */
async function renew(run: Run, account: AccountRow): Promise<void> {
  if (run.c.kind !== 'instagram') return;
  const now = run.d.now();
  const setAt = account.token_set_at ? Date.parse(account.token_set_at) : 0;
  const expires = account.token_expires_at ? Date.parse(account.token_expires_at) : setAt + TOKEN_LIFE;
  if (expires - now >= RENEW_UNDER || now - setAt < DAY) return;
  const fresh = await renewed(run.c);
  if (!fresh) return;

  const { db, vault } = run.d;
  const before = await db.account(run.owner);
  if (!before || !sameTime(before.token_set_at, run.setAt)) return stop(run, {});
  await vault.set(run.owner, fresh.token);
  run.c.token = fresh.token;
  const next = iso(now);
  if (await db.updateAccount(run.owner, { token_set_at: next, token_expires_at: iso(fresh.expiresAt) }, run.setAt)) {
    run.setAt = next;
    return;
  }
  // Disconnected in that very moment: the token must not come back.
  stop(run, {});
  const after = await db.account(run.owner);
  if (!after || after.status === 'disconnected') await vault.remove(run.owner);
}

async function refreshAccount(run: Run): Promise<void> {
  const info = await readAccount(run.c, run.igId);
  run.mediaCount = info.mediaCount ?? run.mediaCount;
  run.followers = info.followers ?? run.followers;
  const same = await run.d.db.updateAccount(
    run.owner,
    {
      ...(info.username ? { username: info.username } : {}),
      name: info.name,
      ...(info.followers !== null ? { followers: info.followers } : {}),
      ...(info.mediaCount !== null ? { media_count: info.mediaCount } : {}),
    },
    run.setAt,
  );
  if (!same) {
    run.replaced = true;
    return stop(run, {});
  }
  if (info.followers !== null) await run.d.db.saveFollowers(run.owner, iso(run.d.now()).slice(0, 10), info.followers);
}

export interface SyncOptions {
  /** Start nothing new after this. */
  until: number;
  /** Also read every post younger than 30 days, due or not. */
  fresh?: boolean;
  /** The caller already holds the claim. */
  claimed?: boolean;
}

/** Brings one account up to date. Never throws; always gives the claim back. */
export async function syncAccount(d: Deps, owner: string, o: SyncOptions): Promise<void> {
  let run: Run | null = null;
  let through = false;
  let setAt: string | null | undefined;
  try {
    if (!o.claimed && !(await d.db.claim(owner))) return;
  } catch (e) {
    d.log(`instagram ${owner}: not started (${describe(e)})`);
    return;
  }
  try {
    const account = await d.db.account(owner);
    if (!account) return;
    setAt = account.token_set_at;
    if (account.status !== 'connected') return;
    const token = (await d.vault.get(owner)) ?? '';
    const kind = tokenKind(token);
    run = newRun(d, account, token, kind ?? 'unified', o.until);
    if (!kind) return stop(run, { status: 'needs_token', note: TOKEN_LOST });
    await renew(run, account);
    if (!run.stop) through = await update(run, account, o.fresh === true);
  } catch (e) {
    if (!run || !stopFor(run, e)) d.log(scrub(`instagram ${owner}: stopped (${describe(e)})`, run?.c.token));
  } finally {
    await finish(d, owner, run, run ? run.setAt : setAt, through);
  }
}

/** The steps of one run. True when it got as far as reading the list of posts. */
async function update(run: Run, account: AccountRow, fresh: boolean): Promise<boolean> {
  const { d } = run;
  try {
    await refreshAccount(run);
  } catch (e) {
    if (!(e instanceof IgError)) logFor(run, `account not saved (${describe(e)})`);
    else if (e.trouble === 'permission') stop(run, { status: 'no_permission', note: noPosts(run.c.kind) });
    else if (e.trouble === 'missing') stop(run, { status: 'needs_token', note: ACCOUNT_LOST });
    else if (!stopFor(run, e)) stop(run, {});
    if (run.stop) {
      logFor(run, `account not read (${describe(e)})`);
      return false;
    }
  }

  if (run.stop) return false;
  for (const p of await d.db.posts(run.owner)) run.posts.set(p.id, p);

  const allDue = !account.last_listed_at || d.now() - Date.parse(account.last_listed_at) >= LIST_EVERY;
  let listing: Listing;
  try {
    listing = await listPosts(run, allDue, account.list_after);
  } catch (e) {
    logFor(run, `posts not listed (${describe(e)})`);
    if (stopFor(run, e) || !(e instanceof IgError)) return false;
    if (e.trouble === 'permission') stop(run, { status: 'no_permission', note: noPosts(run.c.kind) });
    if (e.trouble === 'permission' || e.trouble === 'offline') return false;
    listing = { posts: new Map(), ids: new Set(), end: false, complete: false }; // the posts already known can still be read
  }
  await saveListed(run, listing);
  if (listing.complete) await markMissing(run, listing.ids);
  // Too long for one run: the next one goes on from there. (Posts deleted from such an
  // account are noticed when their numbers are read.)
  if (listing.end) await d.db.updateAccount(run.owner, { last_listed_at: iso(d.now()), list_after: null }, run.setAt);
  else if (allDue && (listing.after ?? null) !== account.list_after) await d.db.updateAccount(run.owner, { list_after: listing.after ?? null }, run.setAt);
  if (listing.error !== undefined) {
    logFor(run, `list not complete (${describe(listing.error)})`);
    if (stopFor(run, listing.error)) return true;
  }

  const newest = (a: { posted_at: string }, b: { posted_at: string }) => Date.parse(b.posted_at) - Date.parse(a.posted_at);
  const now = d.now();
  const due = [...run.posts.values()]
    .filter((p) => !p.gone && p.note !== 'before_professional')
    .filter((p) => Date.parse(p.next_sync_at) <= now + DUE_SLACK || (fresh && now - Date.parse(p.posted_at) < 30 * DAY))
    .sort(newest);
  const dueIds = new Set(due.map((p) => p.id));

  // Posts without insights: the likes and comments in the list are all there is.
  for (const l of run.listed.values()) {
    const p = run.posts.get(l.id);
    if (p?.note && !dueIds.has(p.id)) await record(run, p, fromList(l), p.note, false);
  }

  // Covers first, but not for long: on the first run of a big account the numbers matter more.
  const covers = [...run.listed.values()].filter((l) => l.cover && !run.posts.get(l.id)?.thumb_path).sort(newest);
  await each(run, covers, d.now() + (run.until - d.now()) / 3, (l) => storeCover(run, l));
  await each(run, due, run.until, async (p) => void (await readPost(run, p)));
  await each(run, covers, run.until, (l) => storeCover(run, l));

  // The account as a whole comes last, with the time that is left. What was read for the
  // posts is safe by then, whatever happens.
  await saveNumbers(run);
  await extra(run, 'audience', () => updateAudience(run));
  await extra(run, 'daily numbers', () => updateDays(run, account));
  return true;
}

/**
 * A part of the run that may fail without anything else changing: it is logged, once,
 * and tried again next time. Only what stops every run (a dead token, too many
 * requests) stops this one too.
 */
async function extra(run: Run, what: string, work: () => Promise<void>): Promise<void> {
  if (!(await mayGoOn(run, run.until))) return;
  try {
    await work();
  } catch (e) {
    if (!stopFor(run, e)) logFor(run, `${what} not brought up to date (${describe(e)})`);
  }
}

/** Saves what is left, gives the claim back and says how it went. */
async function finish(d: Deps, owner: string, run: Run | null, setAt: string | null | undefined, through: boolean): Promise<void> {
  const say = (line: string) => d.log(scrub(`instagram ${owner}: ${line}`, run?.c.token));
  if (run) await saveNumbers(run).catch((e) => say(`numbers not saved (${describe(e)})`));
  const now = iso(d.now());
  const end: Partial<AccountRow> = {
    syncing_since: null,
    // Last, so the open apps hear about it when everything is in.
    ...(through && !run?.stop?.status ? { last_synced_at: now } : {}),
    ...(run?.stop?.status ? { status: run.stop.status, status_note: run.stop.note ?? null } : {}),
  };
  try {
    await d.db.updateAccount(owner, end, setAt);
  } catch (e) {
    say(`claim not given back (${describe(e)}), trying once more`);
    try {
      await d.db.updateAccount(owner, { syncing_since: null }, setAt);
    } catch (e2) {
      say(`claim not given back (${describe(e2)}); it lets go by itself after 3 minutes`);
    }
  }
}

/* ---------------------------- the whole account --------------------------- */

// Meta's days
// * Meta counts per day, from midnight to midnight in Los Angeles: 07:00 UTC in summer,
//   08:00 in winter, and 23 or 25 hours long when the clocks change. That is `day` in
//   `ig_days`. Only finished days are read: half of today would look like a drop.
// * A day's total (`total_value`) is asked for from its first to its last second. Meta's
//   docs call `since` and `until` inclusive, so with the next midnight as `until` the
//   day after could count too.
// * A series (`time_series`) has an `end_time` with each value, which in spite of its name
//   is the midnight at which the day began: 2026-08-01T07:00:00+0000 stands for August 1.
//   (Measured on the real account on 2026-12-23: a reel's first viewers came with the
//   midnight before it was posted, and `reach` only matched the days' totals this way.
//   Mistake 024.) Twelve hours later is the middle of that day, so the day is right even
//   if Meta is an hour off around a clock change.
// * `reach` comes both ways, for the same price. Should the two not match, one of these
//   readings is wrong, and the log says so (`updateDays`).
//
// What there is (Meta's reference, and what others measured on a real account)
// * At most 30 days per request, two years back (the docs say 90 days; asking for more
//   than there is only leaves days empty). `viewers`: 200 days. `active_follower_count`:
//   since July 7, 2026. `follower_count`: the last 30 days, refused for longer ago.
// * Not for `IG…` tokens: `viewers`, `active_follower_count`, `follower_demographics_percentage`.
// * Under 100 followers: nothing about followers.

type DayColumn = (typeof DAY_NUMBERS)[number];
const TOTALS: Record<string, DayColumn> = {
  views: 'views',
  reach: 'reach',
  likes: 'likes',
  comments: 'comments',
  shares: 'shares',
  saves: 'saves',
  reposts: 'reposts',
  total_interactions: 'interactions',
  profile_views: 'profile_views',
  profile_links_taps: 'link_taps',
};
const SERIES: Record<string, DayColumn> = {
  reach: 'reach',
  viewers: 'viewers',
  active_follower_count: 'followers',
  follower_count: 'new_followers',
};

const LOS_ANGELES = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Meta's day at a moment: "2026-12-22". */
export function metaDay(at: number): string {
  const part = Object.fromEntries(LOS_ANGELES.formatToParts(at).map((p) => [p.type, p.value]));
  return `${part.year}-${part.month}-${part.day}`;
}

/** The day `by` days later. */
export const dayAfter = (day: string, by = 1): string => iso(Date.parse(day) + by * DAY).slice(0, 10);

/** When one of Meta's days begins. The clocks change at 2 am, so midnight still has the time from before. */
export function dayStart(day: string): number {
  const summer = Date.parse(`${day}T07:00:00Z`);
  return metaDay(summer) === day ? summer : summer + HOUR;
}

const seconds = (ms: number) => String(Math.round(ms / 1000));
/** Instagram said that it doesn't have this. Not a "no" to everything, and not trouble that passes. */
const isNo = (e: unknown): e is IgError => e instanceof IgError && (e.trouble === 'no_numbers' || (e.trouble === 'refused' && e.code === 100));
const isOffline = (e: unknown) => e instanceof IgError && e.trouble === 'offline';

/**
 * Insights about the account. A metric this token or account can't have makes the whole
 * request fail; it is left out from then on in this run. `apart`: when the error doesn't
 * say which one it is, each is asked for on its own to find out.
 */
async function askAccount(run: Run, metrics: string[], params: Record<string, string>, apart: boolean): Promise<Json[]> {
  const get = async (some: string[]) => asList((await ask(run.c, `${idPath(run.igId)}/insights`, { metric: some.join(','), period: 'day', ...params })).data);
  const name = (metric: string) => `${params.metric_type} ${metric}`;
  let left = metrics.filter((m) => !run.refused.has(name(m)));
  let why: unknown = null;
  while (left.length) {
    try {
      return await get(left);
    } catch (e) {
      // ("Not enough viewers" isn't about `viewers`.)
      const bad = isNo(e) && e.trouble !== 'no_numbers' ? refusedMetric(e.said, left, true) : null;
      if (bad) {
        why = e;
        run.refused.add(name(bad));
        left = left.filter((m) => m !== bad);
        continue;
      }
      // Code 1 ("an unknown error") is also how Meta refuses metrics it can't combine.
      if (!apart || left.length < 2 || !(isNo(e) || (e instanceof IgError && e.code === 1))) throw e;
      const found: Json[] = [];
      const without: string[] = [];
      for (const m of left) {
        if (!(await mayGoOn(run, run.until))) throw e;
        try {
          found.push(...(await get([m])));
        } catch (e2) {
          if (!isNo(e2) && !(e2 instanceof IgError && e2.code === 1)) throw e2;
          without.push(m);
        }
      }
      if (without.length === left.length) throw e; // then it isn't about one of them
      for (const m of without) run.refused.add(name(m));
      return found;
    }
  }
  if (why) throw why; // none is left
  return [];
}

interface Days {
  /** What is known, by day. */
  rows: Map<string, DayRow>;
  /** The ones to save. */
  changed: Set<string>;
  series: Map<string, Partial<DayNumbers>>;
  /** Instagram was counting for this account by then at the latest. */
  countedSince: string;
  /** Days whose reach came both ways, and those where it didn't match. */
  compared: number;
  unequal: number;
  /** Days in a row without an answer. */
  missed: number;
  /** What went wrong, and whether to ask on. */
  trouble: unknown;
  over: boolean;
}

/** The numbers that come as a series, for at most `WINDOW` days (both included). */
async function readSeries(run: Run, days: Days, from: string, to: string): Promise<void> {
  const enough = run.followers === null || run.followers >= ENOUGH_FOLLOWERS;
  const metrics = ['reach'];
  if (run.c.kind === 'unified') metrics.push('viewers', ...(enough ? ['active_follower_count'] : []));
  const today = metaDay(run.d.now());
  if (enough && from >= dayAfter(today, -30)) metrics.push('follower_count');
  // Up to the end of the last day (what comes along for the day after is left out below),
  // but never into today: `follower_count` refuses that.
  const until = Math.min(dayStart(dayAfter(to)), dayStart(today) - 1000);
  let data: Json[];
  try {
    data = await askAccount(run, metrics, { metric_type: 'time_series', since: seconds(dayStart(from)), until: seconds(until) }, true);
  } catch (e) {
    if (isNo(e)) return; // nothing of this for this account
    throw e;
  }
  for (const item of data) {
    const column = SERIES[asText(item.name)];
    for (const v of asList(item.values)) {
      const start = asTime(v.end_time); // the day's first moment, whatever it is called
      const value = asCount(v.value);
      if (!column || value === null || Number.isNaN(start)) continue;
      const day = metaDay(start + DAY / 2);
      if (day >= from && day <= to) days.series.set(day, { ...days.series.get(day), [column]: value });
    }
  }
}

/** One day's totals; only the ones Instagram gave. */
async function readDay(run: Run, day: string, apart = false): Promise<Partial<DayNumbers>> {
  const range = { since: seconds(dayStart(day)), until: seconds(dayStart(dayAfter(day)) - 1000) };
  const got: Partial<DayNumbers> = {};
  for (const item of await askAccount(run, Object.keys(TOTALS), { metric_type: 'total_value', ...range }, apart)) {
    const column = TOTALS[asText(item.name)];
    const value = asCount(asObject(item.total_value).value);
    if (column && value !== null) got[column] = value;
  }
  return got;
}

/**
 * Notes what came in for a day: its totals (null: they weren't asked for) and what the
 * series say about it. A number Instagram doesn't give this time keeps its last value.
 */
function noteDay(run: Run, days: Days, day: string, totals: Partial<DayNumbers> | null): void {
  const now = run.d.now();
  const series = days.series.get(day) ?? {};
  const old = days.rows.get(day);
  const row = old ? { ...old } : ({ owner_id: run.owner, day, ...Object.fromEntries(DAY_NUMBERS.map((c) => [c, null])), read_at: iso(now) } as DayRow);
  const got: Partial<DayNumbers> = { ...totals, ...series };
  const complete = now - dayStart(dayAfter(day)) >= NUMBERS_DELAY;

  if (complete && typeof totals?.reach === 'number' && typeof series.reach === 'number') {
    days.compared++;
    // Meta calls reach an estimate, so the two may differ a little.
    if (Math.abs(totals.reach - series.reach) > Math.max(totals.reach, series.reach) * 0.1) days.unequal++;
  }

  // Nothing but zeros is what Instagram also says about days it didn't count: before the
  // account existed or was professional, and the last two days while their numbers are
  // still on the way. They are only real once the day is complete, and the account was
  // being counted by then: an earlier day has numbers, or an earlier post has insights
  // (which posts from before "professional" never get), or its followers were counted.
  if (COUNTED.some((c) => got[c])) {
    if (day < days.countedSince) days.countedSince = day;
  } else {
    const real = COUNTED.some((c) => row[c]) || (complete && (day >= days.countedSince || !!got.followers));
    for (const c of AMOUNTS) if (!got[c] && (!real || row[c] !== null)) delete got[c];
  }
  // Somebody saw something, so there were views; Instagram just didn't count them.
  if (got.views === 0 && (got.reach || got.viewers)) delete got.views;
  // The same the other way round, for days from before Instagram had these two.
  if (got.viewers === 0 && (got.reach || got.views)) delete got.viewers;
  // Only asked for from 100 followers on, so 0 is never the real count. (Old days aren't
  // read again, so a wrong 0 would stay.)
  if (got.followers === 0) delete got.followers;

  let changed = totals !== null;
  for (const c of DAY_NUMBERS) {
    const value = got[c];
    if (value === undefined || value === null || value === row[c]) continue;
    row[c] = value;
    changed = true;
  }
  if (totals) row.read_at = iso(now);
  if (!changed) return;
  days.rows.set(day, row);
  days.changed.add(day);
}

async function saveDays(run: Run, days: Days): Promise<void> {
  const rows = [...days.changed].map((day) => days.rows.get(day)!);
  days.changed.clear();
  if (rows.length && (await sameConnection(run))) await run.d.db.saveDays(rows);
}

/** Reads and saves some days, a few at a time. `spare`: only while Meta allows plenty more. */
async function readDays(run: Run, days: Days, list: string[], spare: boolean): Promise<void> {
  await each(run, [...list], run.until, async (day) => {
    if (days.over || (spare && (run.c.used ?? 0) >= BUSY)) return;
    let totals: Partial<DayNumbers> = {};
    try {
      totals = await readDay(run, day);
      days.missed = 0;
    } catch (e) {
      // A "no" is about this day, for one because it is too long ago: the metrics
      // themselves were fine a moment ago. It is noted without numbers, so it isn't
      // asked for again every hour. Anything else: the day is still to be read.
      if (!isNo(e)) {
        if (!days.trouble || !isOffline(e)) days.trouble = e;
        if (!isOffline(e) || ++days.missed >= DAYS_MISSED) days.over = true;
        return;
      }
    }
    noteDay(run, days, day, totals);
  });
  await saveDays(run, days);
}

/** Since when Instagram has been counting for this account, as far as is known. */
function countedSince(run: Run, account: AccountRow, rows: Iterable<DayRow>): string {
  let first = account.connected_at ? metaDay(Date.parse(account.connected_at)) : '9999-12-31';
  let post = Infinity;
  for (const p of run.posts.values()) if (p.views !== null || p.reach !== null) post = Math.min(post, Date.parse(p.posted_at));
  if (post < Infinity && metaDay(post) < first) first = metaDay(post);
  for (const r of rows) if (r.day < first && AMOUNTS.some((c) => r[c])) first = r.day;
  return first;
}

/** The newest finished days, then the ones that are missing, newest first, as many as fit. */
async function updateDays(run: Run, account: AccountRow): Promise<void> {
  const { d } = run;
  const today = metaDay(d.now());
  const oldest = dayAfter(today, -DAYS_BACK);
  const rows = new Map((await d.db.days(run.owner, oldest)).map((r) => [r.day, r]));
  const days: Days = {
    rows,
    changed: new Set(),
    series: new Map(),
    countedSince: countedSince(run, account, rows.values()),
    compared: 0,
    unequal: 0,
    missed: 0,
    trouble: null,
    over: false,
  };

  const recent = Array.from({ length: RECENT_DAYS }, (_, i) => dayAfter(today, -1 - i));
  const from = dayAfter(today, -WINDOW);
  try {
    await readSeries(run, days, from, recent[0]);
  } catch (e) {
    if (!isOffline(e)) throw e;
    days.trouble = e; // the totals can do without: the next run reads the series of these days again
  }
  // The oldest of them first, by itself: its numbers are complete, and it shows which
  // metrics this account has.
  const [settled] = recent.splice(-1);
  if (!(await mayGoOn(run, run.until))) return;
  noteDay(run, days, settled, await readDay(run, settled, true));
  // The series cover more days for the same price: whatever is new about those is kept too.
  for (const day of [...rows.keys()]) if (day >= from && day < settled) noteDay(run, days, day, null);
  await readDays(run, days, recent, false);

  const missing: string[] = [];
  for (let day = dayAfter(settled, -1); day >= oldest && missing.length < DAYS_PER_RUN - RECENT_DAYS; day = dayAfter(day, -1)) {
    const row = rows.get(day);
    // Also a day last read before its numbers were complete (the job stood still for a while).
    if (!row || Date.parse(row.read_at) < dayStart(dayAfter(day)) + NUMBERS_DELAY) missing.push(day);
  }
  while (missing.length && !days.over && (run.c.used ?? 0) < BUSY && (await mayGoOn(run, run.until))) {
    const to = missing[0];
    const start = dayAfter(to, 1 - WINDOW);
    const some = missing.splice(0, missing.filter((day) => day >= start).length);
    await readSeries(run, days, some[some.length - 1], to);
    await readDays(run, days, some, true);
  }

  if (days.compared >= 5 && days.unequal * 2 > days.compared) {
    logFor(run, `daily numbers: reach per day and reach as a series don’t match on ${days.unequal} of ${days.compared} days, so one of them may be about another day`);
  }
  if (days.trouble) throw days.trouble;
}

/* who follows it */

/** Percent per group, largest first. `followers`: what was given are numbers of people, of so many followers. */
function parseAudience(body: Json, kind: AudienceKind, counts: boolean, followers: number | null): AudienceRow['slices'] {
  const groups = new Map<string, number>();
  for (const item of asList(body.data)) {
    for (const part of asList(asObject(item.total_value).breakdowns)) {
      const at = Array.isArray(part.dimension_keys) ? part.dimension_keys.indexOf(kind) : -1;
      for (const result of asList(part.results)) {
        const names = Array.isArray(result.dimension_values) ? result.dimension_values : [];
        const key = asText(at < 0 ? names[names.length - 1] : names[at]);
        const value = asNumber(result.value);
        if (key && value !== null && value > 0) groups.set(key, (groups.get(key) ?? 0) + value);
      }
    }
  }
  let whole = 100;
  if (counts) {
    // As in the app, and in Meta's own percentages: of those whose gender is known.
    if (kind === 'gender') groups.delete('U');
    whole = [...groups.values()].reduce((a, b) => a + b, 0);
    // Only the 45 largest places come, so together they are less than everybody.
    if (kind === 'country' || kind === 'city') whole = Math.max(whole, followers ?? 0);
  }
  return [...groups]
    .map(([key, value]) => ({ key, share: Math.round((value / whole) * 10_000) / 100 }))
    .sort((a, b) => b.share - a.share)
    .slice(0, AUDIENCE_MAX);
}

async function readAudience(run: Run, kind: AudienceKind): Promise<AudienceRow['slices']> {
  const path = `${idPath(run.igId)}/insights`;
  const params = { period: 'lifetime', metric_type: 'total_value', breakdown: kind };
  const percent = 'follower_demographics_percentage';
  if (run.c.kind === 'unified' && !run.refused.has(percent)) {
    try {
      return parseAudience(await ask(run.c, path, { metric: percent, ...params }), kind, false, null);
    } catch (e) {
      if (!isNo(e) || e.trouble === 'no_numbers') throw e;
      run.refused.add(percent); // quite new: the older one tells the same in people
    }
  }
  return parseAudience(await ask(run.c, path, { metric: 'follower_demographics', timeframe: 'this_month', ...params }), kind, true, run.followers);
}

/** Once a day. */
async function updateAudience(run: Run): Promise<void> {
  if (run.followers !== null && run.followers < ENOUGH_FOLLOWERS) return;
  const { d } = run;
  const known = new Map((await d.db.audience(run.owner)).map((r) => [r.kind, r]));
  const out: AudienceRow[] = [];
  let trouble: unknown = null;
  for (const kind of AUDIENCE) {
    const old = known.get(kind);
    if (old && d.now() - Date.parse(old.read_at) < LIST_EVERY) continue;
    if (!(await mayGoOn(run, run.until))) break;
    let slices: AudienceRow['slices'] = [];
    try {
      slices = await readAudience(run, kind);
    } catch (e) {
      if (!isNo(e)) {
        trouble = e;
        break;
      }
    }
    // Nothing this time: what was there stays, and it is asked for again tomorrow.
    out.push({ owner_id: run.owner, kind, slices: slices.length ? slices : (old?.slices ?? []), read_at: iso(d.now()) });
  }
  if (out.length && (await sameConnection(run))) await d.db.saveAudience(out);
  if (trouble) throw trouble;
}

/* --------------------------------- covers ------------------------------- */

/** Whether a cover may be fetched from there: only Instagram's own image servers. */
export function coverHostOk(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  return url.hostname.endsWith('.cdninstagram.com') || url.hostname.endsWith('.fbcdn.net');
}

/** Why a cover was left out. The text is ours, so it can be logged. */
class CoverError extends Error {}

async function fetchCover(d: Deps, address: string): Promise<{ bytes: Uint8Array; type: string }> {
  return timed(REQUEST_MS, async (signal) => {
    let url = address;
    for (let hop = 0; hop < 4; hop++) {
      if (!coverHostOk(url)) throw new CoverError('not one of Instagram’s image servers');
      // Redirects are followed by hand, so every address is checked.
      const res = await d.fetch(url, { method: 'GET', redirect: 'manual', signal });
      const to = res.status >= 300 && res.status < 400 ? res.headers.get('Location') : null;
      if (to) {
        await res.body?.cancel();
        url = new URL(to, url).href;
        continue;
      }
      const type = (res.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
      if (!res.ok || !res.body || !Object.hasOwn(COVER_TYPES, type)) {
        await res.body?.cancel();
        throw new CoverError(res.ok ? 'not a JPEG, PNG or WebP image' : `HTTP ${res.status}`);
      }
      return { bytes: await readUpTo(res.body, COVER_MAX), type };
    }
    throw new CoverError('too many redirects');
  });
}

/** Reads a body, but gives up as soon as it is too long (its stated length can't be trusted). */
async function readUpTo(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new CoverError('too big');
    }
    parts.push(value);
  }
  if (!size) throw new CoverError('empty');
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

/** Keeps our own copy of a cover: Instagram's address for it stops working after a few days. */
async function storeCover(run: Run, l: Listed): Promise<void> {
  const { d } = run;
  if (!l.cover) return;
  let image: { bytes: Uint8Array; type: string };
  try {
    image = await fetchCover(d, l.cover);
  } catch (e) {
    return logFor(run, `post ${l.id}: no cover (${e instanceof CoverError ? e.message : 'no answer'})`);
  }
  const path = `${d.uuid()}.${COVER_TYPES[image.type]}`;
  await d.covers.put(path, image.bytes, image.type);
  let used = false;
  try {
    // Not after a disconnect: an erase may have read already which covers there are.
    used = (await sameConnection(run)) && (await d.db.setThumb(run.owner, l.id, path));
  } finally {
    if (!used) await d.covers.remove([path]); // the post was erased, or has a cover by now
  }
  if (!used) return;
  const p = run.posts.get(l.id);
  if (p) p.thumb_path = path;
}

/* --------------------------------- actions ------------------------------ */

const fail = (status: number, error: string, code?: string, more: Json = {}): Reply => ({ status, body: { error, ...(code ? { code } : {}), ...more } });

const TOO_BUSY = 'Instagram is asking for a break. Try again in an hour.';
const NO_ANSWER = 'Instagram didn’t answer. Try again in a minute.';
const NOT_CONNECTED = 'Connect Instagram first.';
const ADMIN_ONLY = 'Only your team’s admin connects Instagram. You see the numbers as soon as they are in.';

/**
 * The signed-in person's own Instagram: `connect`, `refresh` or `disconnect`. Never
 * throws. There is one Instagram for the whole team, the admin's. A connection somebody
 * else still has from before can always be removed, and until then the hourly job goes on with it.
 */
export async function handleUser(d: Deps, owner: string, body: Record<string, unknown>): Promise<Reply> {
  const start = d.now();
  try {
    if ((body.action === 'connect' || body.action === 'refresh') && !(await d.db.isAdmin(owner))) return fail(403, ADMIN_ONLY, 'other');
    if (body.action === 'connect') return await connect(d, owner, body, start);
    if (body.action === 'refresh') return body.postId === undefined ? await refreshAll(d, owner, start) : await refreshOne(d, owner, body.postId, start);
    if (body.action === 'disconnect') return await disconnect(d, owner, body.erase === true);
    return fail(400, 'Unknown action.');
  } catch (e) {
    const token = cleanToken(body.token);
    d.log(scrub(`instagram ${owner}: ${asText(body.action)} failed (${describe(e)})`, token));
    return fail(500, 'Something went wrong on our side. Try again in a minute.', body.action === 'connect' ? 'other' : undefined);
  }
}

/** The hourly job: every connected account, the one waiting longest first. */
export function handleJob(d: Deps): Reply {
  const end = d.now() + WORK_MS;
  const later = async () => {
    try {
      const owners = await d.db.connectedOwners();
      for (let i = 0; i < owners.length; i++) {
        const now = d.now();
        if (now >= end || d.stopping?.()) return;
        // An account with a lot to do doesn't use up the time of the others.
        const share = Math.max((end - now) / (owners.length - i), MIN_SHARE_MS);
        await syncAccount(d, owners[i], { until: Math.min(end, now + share) });
      }
    } catch (e) {
      d.log(`instagram: hourly update stopped (${describe(e)})`);
    }
  };
  return { status: 202, body: { started: true }, later };
}

async function connect(d: Deps, owner: string, body: Record<string, unknown>, start: number): Promise<Reply> {
  const token = cleanToken(body.token);
  const kind = tokenKind(token);
  if (!kind) return fail(400, 'That isn’t an Instagram token. It is one long code that starts with EAA (or IG, for an older app). Copy all of it and try again.', 'bad_token');
  const typedId = asText(body.igId).trim();
  if (typedId && !/^\d{5,25}$/.test(typedId)) return fail(400, 'The account ID is a number with about 17 digits, not your username.', 'need_id');

  const c: Client = { d, token, kind, end: start + 60_000 };
  let igId = typedId;
  let info: AccountInfo;
  try {
    if (kind === 'instagram') {
      // The token belongs to one account. `id` is only this app's own number for it.
      const me = await ask(c, 'me', { fields: 'user_id,username' });
      const one = asList(me.data)[0] ?? me;
      igId = asText(one.user_id) || asText(one.id);
      if (!igId) return fail(400, NO_ANSWER, 'other');
    } else if (!igId) {
      const accounts = await assignedAccounts(c);
      if (accounts.length > 1) return fail(409, 'This token opens several Instagram accounts. Pick yours.', 'pick_account', { accounts });
      if (!accounts.length) return fail(409, 'Instagram doesn’t say which account this token is for. Enter the account ID from Meta’s page.', 'need_id');
      igId = accounts[0].id;
    }
    info = await readAccount(c, igId);
    const run = { c, fields: MEDIA_FIELDS };
    const list = await askMedia(run, `${idPath(igId)}/media`, { limit: '5' });
    if (!(await insightsWork(c, igId, asList(list.data).map((m) => asText(m.id)).filter(Boolean)))) {
      return fail(403, `${noInsights(kind)} Meta leaves it out unless you add it.`, 'no_insights');
    }
  } catch (e) {
    if (!(e instanceof IgError)) throw e;
    d.log(scrub(`instagram ${owner}: connect refused (${describe(e)})`, token));
    if (e.trouble === 'token') return fail(400, 'Instagram doesn’t accept this token. It may be cut off or no longer valid. Make a new one and paste all of it.', 'bad_token');
    if (e.trouble === 'missing') return fail(409, 'This token can’t open that Instagram account. Check the account ID, or make a new token for that account.', 'need_id');
    if (e.trouble === 'permission') return fail(403, noPosts(kind), 'other');
    if (e.trouble === 'rate') return fail(400, TOO_BUSY, 'other');
    if (e.trouble === 'offline' || !e.said) return fail(400, NO_ANSWER, 'other');
    return fail(400, `Instagram said no: “${e.said.slice(0, 200)}”`, 'other');
  }

  // Renewing right away gives the full 60 days and the exact end date. A token made
  // today can't be renewed yet, but then it has its 60 days anyway.
  const fresh = kind === 'instagram' ? await renewed(c) : null;
  const now = d.now();
  const known = await d.db.account(owner);
  await d.vault.set(owner, fresh?.token ?? token);
  try {
    await d.db.saveConnection({
      owner_id: owner,
      ig_id: igId,
      username: info.username,
      name: info.name,
      followers: info.followers,
      media_count: info.mediaCount,
      status: 'connected',
      status_note: null,
      token_kind: kind,
      token_set_at: iso(now),
      token_expires_at: kind === 'instagram' ? iso(fresh?.expiresAt ?? now + TOKEN_LIFE) : null,
      connected_at: iso(now),
      last_listed_at: null, // list everything again, from the start
      list_after: null,
      syncing_since: iso(now), // the claim, for the first update below
    });
  } catch (e) {
    if (!known) await d.vault.remove(owner).catch(() => undefined);
    throw e;
  }
  // Another account than before: its days would never replace the old one's.
  const other = !!known && known.ig_id !== igId;
  const startOver = () => d.db.deleteDays(owner).catch((e) => d.log(scrub(`instagram ${owner}: days of the account before not deleted (${describe(e)})`, token)));
  if (other) await startOver();
  return {
    status: 200,
    body: { ok: true, username: info.username },
    later: async () => {
      // Once more: a run of the old account that was just saving may have put some back.
      if (other) await startOver();
      await syncAccount(d, owner, { until: start + WORK_MS, fresh: true, claimed: true });
    },
  };
}

/** The accounts a unified token opens. None when Instagram won't list them. */
async function assignedAccounts(c: Client): Promise<{ id: string; username: string }[]> {
  try {
    const body = await ask(c, 'me/assigned_instagram_accounts', { fields: 'id,username', limit: '50' });
    return asList(body.data).map((a) => ({ id: asText(a.id), username: asText(a.username) })).filter((a) => a.id);
  } catch (e) {
    // Some tokens can't use this list but work once you give the account's id.
    if (e instanceof IgError && (e.trouble === 'permission' || e.trouble === 'missing' || e.trouble === 'refused')) return [];
    throw e;
  }
}

/** Tries insights on the newest posts, and on the account when those don't tell. */
async function insightsWork(c: Client, igId: string, postIds: string[]): Promise<boolean> {
  let refused = false;
  for (const id of postIds.slice(0, 3)) {
    try {
      await ask(c, `${idPath(id)}/insights`, { metric: 'reach' });
      return true;
    } catch (e) {
      if (!(e instanceof IgError) || e.trouble === 'token' || e.trouble === 'rate' || e.trouble === 'offline') throw e;
      if (e.trouble === 'permission') {
        refused = true;
        break;
      }
    }
  }
  const allowed = await mayReadInsights(c, igId);
  return allowed === null ? !refused : allowed;
}

async function refreshAll(d: Deps, owner: string, start: number): Promise<Reply> {
  const account = await d.db.account(owner);
  if (!account || account.status !== 'connected') return fail(409, account?.status_note ?? NOT_CONNECTED);
  if (account.last_synced_at && start - Date.parse(account.last_synced_at) < REFRESH_EVERY) {
    return fail(429, 'The numbers were updated less than a minute ago.');
  }
  const started: Reply = { status: 202, body: { started: true } };
  // Taken before answering, so the app sees that an update is running. When another
  // run has it, an update is running too.
  if (!(await d.db.claim(owner))) return started;
  return { ...started, later: () => syncAccount(d, owner, { until: start + WORK_MS, fresh: true, claimed: true }) };
}

/** One post, while the person waits. Doesn't need the claim: it touches nothing but this post. */
async function refreshOne(d: Deps, owner: string, postId: unknown, start: number): Promise<Reply> {
  const p = typeof postId === 'string' && postId ? await d.db.post(owner, postId) : null;
  if (!p) return fail(404, 'That post isn’t here.');
  const account = await d.db.account(owner);
  if (!account || account.status !== 'connected') return fail(409, account?.status_note ?? NOT_CONNECTED);
  // Just read: asking Instagram again would give the same numbers.
  if (p.stats_at && start - Date.parse(p.stats_at) < REFRESH_EVERY) return { status: 200, body: { ok: true } };

  const token = (await d.vault.get(owner)) ?? '';
  const kind = tokenKind(token);
  const run = newRun(d, account, token, kind ?? 'unified', start + 30_000);
  let error: unknown = null;
  if (!kind) stop(run, { status: 'needs_token', note: TOKEN_LOST });
  else error = await readOne(run, p);
  await saveNumbers(run);
  if (run.replaced) return fail(409, 'Your Instagram connection changed in the meantime. Try again.');
  if (run.stop?.status) {
    await d.db.updateAccount(owner, { status: run.stop.status, status_note: run.stop.note ?? null }, run.setAt);
    return fail(409, run.stop.note ?? NOT_CONNECTED);
  }
  if (error instanceof IgError) return error.trouble === 'rate' ? fail(429, TOO_BUSY) : fail(502, NO_ANSWER);
  if (run.unsaved) return fail(500, 'The numbers came in but couldn’t be saved. Try again in a minute.');
  return { status: 200, body: { ok: true } };
}

async function readOne(run: Run, p: PostRow): Promise<IgError | null> {
  run.posts.set(p.id, p);
  try {
    // The post itself first: its text, likes and comments, and whether it still exists.
    const l = parseMedia(await askMedia(run, idPath(p.id), {}));
    if (l && l.id === p.id) await saveListed(run, { posts: new Map([[l.id, l]]), ids: new Set([l.id]), end: false, complete: false });
  } catch (e) {
    if (!(e instanceof IgError)) throw e;
    if (stopFor(run, e) || e.trouble === 'offline') return e;
    if (e.trouble === 'permission') {
      stop(run, { status: 'no_permission', note: noPosts(run.c.kind) });
      return e;
    }
    if (e.trouble === 'missing') {
      // Deleted, or the token can't open the account any more?
      try {
        await readAccount(run.c, run.igId);
      } catch (e2) {
        if (!(e2 instanceof IgError)) throw e2;
        if (e2.trouble === 'missing') stop(run, { status: 'needs_token', note: ACCOUNT_LOST });
        else stopFor(run, e2);
        return e2;
      }
      p.gone = true;
      await keep(run, p);
      return null;
    }
  }
  const l = run.listed.get(p.id);
  if (p.note === 'before_professional') await record(run, p, fromList(l), p.note, false);
  else {
    const error = await readPost(run, p);
    if (error) return error;
  }
  if (l && !p.thumb_path) {
    await storeCover(run, l).catch((e) => logFor(run, `post ${p.id}: cover not kept (${describe(e)})`));
  }
  return null;
}

async function disconnect(d: Deps, owner: string, alsoErase: boolean): Promise<Reply> {
  await d.vault.remove(owner);
  // Without `token_set_at`, a run that is still going notices and stops.
  await d.db.updateAccount(owner, { status: 'disconnected', status_note: null, token_set_at: null, token_expires_at: null, syncing_since: null });
  if (alsoErase) {
    await erase(d, owner);
    // After the rest, so a failure above can be tried again. Whatever a run that was
    // still going added meanwhile goes with it, and nothing can be added any more.
    await d.db.deleteAccount(owner);
  }
  return { status: 200, body: { ok: true } };
}

/** Deletes a person's posts, history, follower counts, days, audience and covers. */
async function erase(d: Deps, owner: string): Promise<void> {
  // The covers first: their paths are only known from the posts. Twice, for one that a
  // run was just saving.
  const done = new Set<string>();
  for (let pass = 0; pass < 2; pass++) {
    const paths = (await d.db.thumbPaths(owner)).filter((path) => !done.has(path));
    for (let i = 0; i < paths.length; i += 100) await d.covers.remove(paths.slice(i, i + 100));
    for (const path of paths) done.add(path);
  }
  await d.db.deleteNumbers(owner);
}
