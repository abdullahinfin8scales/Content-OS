import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanToken,
  coverHostOk,
  dayAfter,
  dayStart,
  handleJob,
  handleUser,
  metaDay,
  parseMedia,
  readAgainIn,
  scrub,
  syncAccount,
  tokenKind,
  type AccountRow,
  type AudienceRow,
  type DayRow,
  type Deps,
  type HistoryNumbers,
  type HistoryRow,
  type PostRow,
  type Reply,
} from '../supabase/functions/instagram/core';

/*
 * The `instagram` Edge Function against a fake Instagram and a fake database, with
 * a clock that only moves when a test (or a fake request) moves it.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-23T10:07:00Z');

const ME = 'owner-1';
const IG = '17841400000000001';
const EAA = `EAA${'Qx7'.repeat(20)}ZD`;
const IGT = `IGAA${'Zk9_'.repeat(15)}-a`;
const TOKENS = [EAA, IGT, `${EAA}2`, `${IGT}2`];

const iso = (ms: number) => new Date(ms).toISOString();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const graphError = (code: number, message: string, more: object = {}, status = 400) => json({ error: { message, type: 'OAuthException', code, fbtrace_id: 'x', ...more } }, status);

const NO_PERMISSION = () => graphError(10, '(#10) Application does not have permission for this action', {}, 403);
const RATE = () => graphError(80002, '(#80002) There have been too many calls to this Instagram account.');
const MISSING = (id: string) => graphError(100, `Unsupported get request. Object with ID '${id}' does not exist, cannot be loaded due to missing permissions`, { error_subcode: 33 });
const TOO_EARLY = () => graphError(100, 'Invalid parameter', { error_subcode: 2108006 });
const DOWN = () => graphError(2, 'An unexpected error has occurred. Please retry your request later.', { is_transient: true }, 500);

type Type = 'reel' | 'image' | 'carousel';
interface Media {
  id: string;
  type: Type;
  at: number;
  likes: number;
  comments: number;
  numbers: Record<string, number>;
  cover: string | null;
  caption: string;
}

/* Los Angeles' clock, from the published dates and not from what the function uses. */
const SUMMERS = [['2025-03-09', '2025-11-02'], ['2026-03-08', '2026-11-01'], ['2027-03-14', '2027-11-07']].map(([from, to]) => [Date.parse(`${from}T10:00:00Z`), Date.parse(`${to}T09:00:00Z`)]);
const laDay = (ms: number) => iso(ms - (SUMMERS.some(([from, to]) => ms >= from && ms < to) ? 7 : 8) * HOUR).slice(0, 10);
const laMidnight = (day: string) => {
  const summer = Date.parse(`${day}T07:00:00Z`);
  return laDay(summer) === day ? summer : summer + HOUR;
};
const plus = (day: string, by: number) => iso(Date.parse(day) + by * DAY).slice(0, 10);

const AS_TOTAL = ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'reposts', 'total_interactions', 'profile_views', 'profile_links_taps', 'viewers', 'active_follower_count'];
const AS_SERIES = ['reach', 'viewers', 'active_follower_count', 'follower_count'];
const ABOUT_FOLLOWERS = ['active_follower_count', 'follower_count', 'follower_demographics', 'follower_demographics_percentage'];
const NOT_FOR_IG_LOGIN = ['viewers', 'active_follower_count', 'follower_demographics_percentage'];
/** A different number for every metric and day, so a mix-up shows. */
const number = (metric: string, day: string) => (Date.parse(day) / DAY - 20_000) * 100 + [...AS_TOTAL, 'follower_count'].indexOf(metric);

const REEL_ONLY = ['ig_reels_avg_watch_time', 'ig_reels_video_view_total_time', 'reels_skip_rate'];
const FEED_ONLY = ['follows', 'profile_visits'];

class World {
  now = T0;
  /** How long each request to Instagram takes. */
  latency = 0;
  logs: string[] = [];
  replies: Reply[] = [];
  /** Every request, without the token: "graph.facebook.com 178…/media limit=50". */
  asked: string[] = [];
  imageRequests: { url: string; init: RequestInit }[] = [];
  atOnce = 0;
  most = 0;
  stopping = false;

  /* Instagram */
  validToken = EAA;
  assigned: { id: string; username: string }[] = [{ id: IG, username: 'creator' }];
  followers = 1200;
  mediaCount: number | null = null;
  media: Media[] = [];
  /** Answers instead of the normal ones; `undefined` means the normal one. */
  special: (path: string, query: URLSearchParams) => Response | undefined | Promise<Response | undefined> = () => undefined;
  /** The account's number for a metric on one of Meta's days; undefined: it has none. */
  daily: (metric: string, day: string) => number | undefined = () => undefined;
  /** Followers per group: percent, or people for `follower_demographics`. */
  groups: (breakdown: string, metric: string) => Record<string, number> = () => ({});
  /** What Meta says is used up, in percent. */
  used: number | null = null;
  /** Requests for a day's total that didn't start and end with it. */
  partDays: string[] = [];
  renewal: () => Response = () => graphError(100, 'Session key is too new');
  images = new Map<string, () => Response>();

  /* database, vault, storage */
  accounts = new Map<string, AccountRow>();
  rows = new Map<string, PostRow & { caption: string }>();
  history: HistoryRow[] = [];
  followerDays = new Map<string, number>();
  days = new Map<string, DayRow>();
  audience = new Map<string, AudienceRow>();
  admins = new Set([ME]);
  secrets = new Map<string, string>();
  files = new Map<string, { type: string; size: number }>();
  /** Throws from the database call of that name. */
  dbFails: (call: string, arg?: unknown) => void = () => undefined;

  add(id: string, age: number, more: Partial<Media> = {}): Media {
    const m: Media = {
      id,
      type: 'reel',
      at: this.now - age,
      likes: 10,
      comments: 2,
      numbers: { views: 500, reach: 400, likes: 10, comments: 2, shares: 3, saved: 4, reposts: 1, follows: 5, profile_visits: 6, ig_reels_avg_watch_time: 7400, ig_reels_video_view_total_time: 3_700_000, reels_skip_rate: 31.5 },
      cover: `https://scontent.cdninstagram.com/${id}.jpg?oe=1`,
      caption: `Post ${id}`,
      ...more,
    };
    this.media.push(m);
    this.media.sort((a, b) => b.at - a.at);
    return m;
  }

  private listed(m: Media, fields: string[]) {
    const isVideo = m.type === 'reel';
    const all: Record<string, unknown> = {
      id: m.id,
      caption: m.caption,
      media_type: isVideo ? 'VIDEO' : m.type === 'image' ? 'IMAGE' : 'CAROUSEL_ALBUM',
      media_product_type: isVideo ? 'REELS' : 'FEED',
      timestamp: iso(m.at).replace('.000Z', '+0000'),
      permalink: `https://www.instagram.com/${isVideo ? 'reel' : 'p'}/C${m.id}/`,
      shortcode: `C${m.id}`,
      like_count: m.likes,
      comments_count: m.comments,
      ...(isVideo && m.cover ? { thumbnail_url: m.cover } : {}),
      ...(m.type === 'image' && m.cover ? { media_url: m.cover } : {}),
      ...(m.type === 'carousel' && m.cover ? { children: { data: [{ id: 'c1', media_type: 'IMAGE', media_url: m.cover }, { id: 'c2', media_type: 'VIDEO' }] } } : {}),
    };
    return Object.fromEntries(Object.entries(all).filter(([k]) => fields.some((f) => f === k || f.startsWith(`${k}{`))));
  }

  /** Account insights, as strict as Meta is (or may be): both ends of a range count, with the whole day they are in. */
  private aboutAccount(q: URLSearchParams, host: string): Response {
    const metrics = (q.get('metric') ?? '').split(',');
    const [type, since, until] = [q.get('metric_type'), Number(q.get('since')) * 1000, Number(q.get('until')) * 1000];
    const own = metrics.find((m) => host === 'graph.instagram.com' && NOT_FOR_IG_LOGIN.includes(m));
    if (own) return graphError(100, `(#100) The metric ${own} is not available for this API`);

    if (metrics[0].startsWith('follower_demographics')) {
      const breakdown = q.get('breakdown') ?? '';
      if (metrics.length > 1 || q.get('period') !== 'lifetime' || type !== 'total_value' || !breakdown) return graphError(100, '(#100) Invalid parameter');
      if ((metrics[0] === 'follower_demographics') !== q.has('timeframe') || q.has('since')) return graphError(100, '(#100) Invalid timeframe');
      if (this.followers < 100) return graphError(3006, 'Not enough users');
      const results = Object.entries(this.groups(breakdown, metrics[0])).map(([key, value]) => ({ dimension_values: [...(q.has('timeframe') ? ['THIS_MONTH'] : []), key], value }));
      return json({ data: [{ name: metrics[0], period: 'lifetime', total_value: { breakdowns: [{ dimension_keys: [...(q.has('timeframe') ? ['timeframe'] : []), breakdown], results }] } }] });
    }

    if (q.get('period') !== 'day') return graphError(100, '(#100) The parameter period is wrong');
    if (!since) return json({ data: [] });
    const wrong = metrics.find((m) => !(type === 'total_value' ? AS_TOTAL : AS_SERIES).includes(m));
    if (wrong) return graphError(100, `(#100) The following metric (${wrong}) is incompatible with the metric type (${type})`);
    if (until - since > 30 * DAY) return graphError(100, '(#100) There cannot be more than 30 days (2592000 s) between since and until');
    if (!(until > since)) return graphError(100, '(#100) until must be after since');
    if (since < this.now - 730 * DAY) return graphError(100, '(#100) since param is not valid. Metrics data is available for the last 2 years');
    if (metrics.includes('follower_count') && (since < this.now - 30 * DAY || laDay(until) >= laDay(this.now))) return graphError(100, '(#100) (follower_count) metric only supports querying data for the last 30 days excluding the current day');

    const touched: string[] = [];
    for (let day = laDay(since); day <= laDay(until); day = plus(day, 1)) touched.push(day);
    const has = (m: string) => touched.filter((day) => this.daily(m, day) !== undefined && !(this.followers < 100 && ABOUT_FOLLOWERS.includes(m)));
    if (type === 'total_value') {
      if (since !== laMidnight(laDay(since)) || until !== laMidnight(plus(laDay(until), 1)) - 1000) this.partDays.push(`${iso(since)} ${iso(until)}`);
      const total = (m: string) => ({ value: has(m).reduce((n, day) => n + this.daily(m, day)!, 0) });
      return json({ data: metrics.map((m) => ({ name: m, period: 'day', id: `${IG}/insights/${m}/day`, ...(has(m).length ? { total_value: total(m) } : {}) })), paging: { next: `https://graph.facebook.com/?access_token=${this.validToken}` } });
    }
    return json({
      data: metrics
        .filter((m) => has(m).length)
        .map((m) => ({ name: m, period: 'day', values: has(m).map((day) => ({ value: this.daily(m, day), end_time: iso(laMidnight(day)).replace('.000Z', '+0000') })) })), // the day's start, as Meta really does
    });
  }

  private async graph(url: URL): Promise<Response> {
    const host = url.hostname;
    const q = url.searchParams;
    const token = q.get('access_token') ?? '';
    const path = url.pathname.replace(/^\/v27\.0\//, '').replace(/^\//, '');
    const shown = new URLSearchParams(q);
    shown.delete('access_token');
    this.asked.push(`${host} ${path} ${decodeURIComponent(shown.toString())}`.trim());

    const special = await this.special(path, q);
    if (special) return special;
    if (token !== this.validToken || host !== (token.startsWith('IG') ? 'graph.instagram.com' : 'graph.facebook.com')) {
      // Instagram really does quote what it was sent.
      return graphError(190, `Error validating access token ${token}: the session has expired. ${url.href}`, { error_subcode: 463 }, 401);
    }
    if (path === 'refresh_access_token') return this.renewal();
    if (path === 'me/assigned_instagram_accounts') return json({ data: this.assigned });
    if (path === 'me') return json(host === 'graph.instagram.com' ? { data: [{ user_id: IG, username: 'creator', id: '999' }] } : { id: '122', name: 'System user' });
    if (path === IG) return json({ id: IG, username: 'creator', name: 'The Creator', followers_count: this.followers, media_count: this.mediaCount ?? this.media.length });
    if (path === `${IG}/insights`) return this.aboutAccount(q, host);
    const fields = (q.get('fields') ?? '').split(/,(?![^{]*})/);
    if (path === `${IG}/media`) {
      const from = Number(q.get('after')?.slice(1) ?? 0);
      const to = from + Number(q.get('limit') ?? 25);
      const next = to < this.media.length;
      return json({
        data: this.media.slice(from, to).map((m) => this.listed(m, fields)),
        paging: { cursors: { before: 'b', after: `c${to}` }, ...(next ? { next: `${url.href}&after=c${to}` } : {}) },
      });
    }
    const [id, edge] = path.split('/');
    const m = this.media.find((x) => x.id === id);
    if (!m) return MISSING(id);
    if (!edge) return json(this.listed(m, fields));
    const metrics = (q.get('metric') ?? '').split(',');
    const wrong = metrics.find((x) => (m.type === 'reel' ? FEED_ONLY : REEL_ONLY).includes(x) || (host === 'graph.instagram.com' && x === 'reposts'));
    if (wrong) return graphError(100, `(#100) The Media Insights API does not support the ${wrong} metric for this media product type.`);
    return json({ data: metrics.filter((x) => x in m.numbers).map((x) => ({ name: x, period: 'lifetime', values: [{ value: m.numbers[x] }], id: `${id}/insights/${x}/lifetime` })) });
  }

  fetch = async (address: string, init: RequestInit): Promise<Response> => {
    const url = new URL(address);
    this.atOnce++;
    this.most = Math.max(this.most, this.atOnce);
    try {
      for (let i = 0; i < 4; i++) await Promise.resolve();
      if (url.hostname.startsWith('graph.')) {
        this.now += this.latency;
        const answer = await this.graph(url);
        if (this.used !== null) answer.headers.set('X-Business-Use-Case-Usage', JSON.stringify({ [IG]: [{ type: 'instagram', call_count: this.used, total_cputime: 1, total_time: 1, estimated_time_to_regain_access: 0 }] }));
        return answer;
      }
      this.imageRequests.push({ url: address, init });
      return this.images.get(address)?.() ?? new Response(new Uint8Array(1000), { headers: { 'Content-Type': 'image/jpeg' } });
    } finally {
      this.atOnce--;
    }
  };

  private newestHistory(owner: string, id: string): HistoryNumbers | null {
    const last = this.history.filter((h) => h.owner_id === owner && h.post_id === id).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (!last) return null;
    const { owner_id: _o, post_id: _p, at: _a, ...numbers } = last;
    return numbers;
  }

  private deleteDays(owner: string) {
    for (const rows of [this.days, this.audience, this.followerDays]) for (const k of rows.keys()) if (k.startsWith(`${owner} `)) rows.delete(k);
  }

  private deleteNumbers(owner: string) {
    this.deleteDays(owner);
    this.history = this.history.filter((h) => h.owner_id !== owner);
    for (const [k, p] of this.rows) if (p.owner_id === owner) this.rows.delete(k);
  }

  deps(): Deps {
    const call = <A extends unknown[], R>(name: string, work: (...args: A) => R) => async (...args: A): Promise<R> => {
      await Promise.resolve();
      this.dbFails(name, args[args.length - 1]);
      return structuredClone(work(...args));
    };
    const key = (owner: string, id: string) => `${owner} ${id}`;
    return {
      fetch: this.fetch,
      now: () => this.now,
      uuid: () => crypto.randomUUID(),
      log: (line) => void this.logs.push(line),
      stopping: () => this.stopping,
      vault: {
        get: call('vault.get', (owner: string) => this.secrets.get(owner) ?? null),
        set: call('vault.set', (owner: string, token: string) => void this.secrets.set(owner, token)),
        remove: call('vault.remove', (owner: string) => void this.secrets.delete(owner)),
      },
      covers: {
        put: call('covers.put', (path: string, bytes: Uint8Array, type: string) => void this.files.set(path, { type, size: bytes.byteLength })),
        remove: call('covers.remove', (paths: string[]) => paths.forEach((p) => this.files.delete(p))),
      },
      db: {
        isAdmin: call('isAdmin', (owner: string) => this.admins.has(owner)),
        days: call('days', (owner: string, from: string) => [...this.days.values()].filter((r) => r.owner_id === owner && r.day >= from)),
        saveDays: call('saveDays', (rows: DayRow[]) => {
          if (new Set(rows.map((r) => r.day)).size !== rows.length) throw new Error('ON CONFLICT DO UPDATE command cannot affect row a second time');
          for (const r of rows) {
            if (!this.accounts.has(r.owner_id)) throw new Error('violates foreign key constraint');
            // Rows of one call share their columns: one that is left out would be emptied.
            if (Object.keys(r).length !== 16 || Number.isNaN(Date.parse(r.read_at))) throw new Error('a column is missing');
            this.days.set(key(r.owner_id, r.day), structuredClone(r));
          }
        }),
        audience: call('audience', (owner: string) => [...this.audience.values()].filter((r) => r.owner_id === owner)),
        saveAudience: call('saveAudience', (rows: AudienceRow[]) => {
          for (const r of rows) {
            if (!this.accounts.has(r.owner_id)) throw new Error('violates foreign key constraint');
            this.audience.set(key(r.owner_id, r.kind), structuredClone(r));
          }
        }),
        deleteDays: call('deleteDays', (owner: string) => this.deleteDays(owner)),
        account: call('account', (owner: string) => this.accounts.get(owner) ?? null),
        connectedOwners: call('connectedOwners', () =>
          [...this.accounts.values()]
            .filter((a) => a.status === 'connected')
            .sort((a, b) => (a.last_synced_at ? Date.parse(a.last_synced_at) : 0) - (b.last_synced_at ? Date.parse(b.last_synced_at) : 0))
            .map((a) => a.owner_id),
        ),
        saveConnection: call('saveConnection', (row) => void this.accounts.set(row.owner_id, { ...account({ ig_id: row.ig_id }), last_synced_at: null, ...this.accounts.get(row.owner_id), ...row } as AccountRow)),
        updateAccount: call('updateAccount', (owner: string, patch: Partial<AccountRow>, setAt?: string | null) => {
          const a = this.accounts.get(owner);
          if (!a || (setAt !== undefined && a.token_set_at !== setAt)) return false;
          Object.assign(a, patch);
          return true;
        }),
        // Its posts, their history and the follower counts go with it (foreign keys), and the token (a trigger).
        deleteAccount: call('deleteAccount', (owner: string) => {
          this.accounts.delete(owner);
          this.secrets.delete(owner);
          this.deleteNumbers(owner);
        }),
        claim: call('claim', (owner: string) => {
          const a = this.accounts.get(owner);
          if (!a || (a.syncing_since && this.now - Date.parse(a.syncing_since) < 3 * MIN)) return false;
          a.syncing_since = iso(this.now);
          return true;
        }),
        posts: call('posts', (owner: string) => [...this.rows.values()].filter((p) => p.owner_id === owner).map((p) => ({ ...p, last: this.newestHistory(owner, p.id) }))),
        post: call('post', (owner: string, id: string) => {
          const p = this.rows.get(key(owner, id));
          return p ? { ...p, last: this.newestHistory(owner, id) } : null;
        }),
        savePosts: call('savePosts', (rows) => {
          if (new Set(rows.map((r) => r.id)).size !== rows.length) throw new Error('ON CONFLICT DO UPDATE command cannot affect row a second time');
          for (const r of rows) {
            if (!r.shortcode || !r.permalink || !r.kind || !r.posted_at) throw new Error('null value in column');
            if (!this.accounts.has(r.owner_id)) throw new Error('violates foreign key constraint');
            const old = this.rows.get(key(r.owner_id, r.id)) ?? { ...emptyPost(r.id), next_sync_at: iso(this.now), caption: '' };
            this.rows.set(key(r.owner_id, r.id), { ...old, ...structuredClone(r) });
          }
        }),
        markGone: call('markGone', (owner: string, ids: string[]) => ids.forEach((id) => (this.rows.get(key(owner, id))!.gone = true))),
        setThumb: call('setThumb', (owner: string, id: string, path: string) => {
          const p = this.rows.get(key(owner, id));
          if (!p || p.thumb_path) return false;
          p.thumb_path = path;
          return true;
        }),
        thumbPaths: call('thumbPaths', (owner: string) => [...this.rows.values()].filter((p) => p.owner_id === owner && p.thumb_path).map((p) => p.thumb_path!)),
        saveHistory: call('saveHistory', (rows: HistoryRow[]) => {
          for (const r of rows) if (!this.rows.has(key(r.owner_id, r.post_id))) throw new Error('violates foreign key constraint');
          this.history.push(...structuredClone(rows));
        }),
        saveFollowers: call('saveFollowers', (owner: string, day: string, n: number) => {
          if (!this.accounts.has(owner)) throw new Error('violates foreign key constraint');
          this.followerDays.set(`${owner} ${day}`, n);
        }),
        deleteNumbers: call('deleteNumbers', (owner: string) => this.deleteNumbers(owner)),
      },
    };
  }

  /* what the tests do and look at */

  async call(body: Record<string, unknown>, owner = ME): Promise<Reply> {
    const r = await handleUser(this.deps(), owner, body);
    this.replies.push(r);
    return r;
  }
  async callAndWait(body: Record<string, unknown>, owner = ME): Promise<Reply> {
    const r = await this.call(body, owner);
    await r.later?.();
    return r;
  }
  sync = (o: { fresh?: boolean; until?: number } = {}, owner = ME) => syncAccount(this.deps(), owner, { until: this.now + 100_000, ...o });
  async job(): Promise<Reply> {
    const r = handleJob(this.deps());
    this.replies.push(r);
    await r.later?.();
    return r;
  }
  /** Connected without going through the dialog. */
  connected(more: Partial<AccountRow> = {}, token = EAA) {
    const row = account(more);
    this.accounts.set(row.owner_id, row);
    this.secrets.set(row.owner_id, token);
    this.validToken = token;
    return this;
  }
  row = (id: string, owner = ME) => this.rows.get(`${owner} ${id}`)!;
  me = () => this.accounts.get(ME)!;
  historyOf = (id: string) => this.history.filter((h) => h.post_id === id);
  /** The posts whose insights were asked for since `asked` was last emptied. */
  read = () => this.asked.map((a) => / (\w+)\/insights metric=views/.exec(a)?.[1]).filter((x): x is string => !!x && x !== IG);
  /** The days whose totals were asked for since then, in order. */
  dayAsks = () => this.asked.flatMap((a) => /insights .*metric_type=total_value&since=(\d+)/.exec(a)?.[1] ?? []).map((s) => laDay(Number(s) * 1000));
  seriesAsks = () => this.asked.filter((a) => a.includes('metric_type=time_series'));
  audienceAsks = () => this.asked.filter((a) => a.includes('follower_demographics'));
  day = (day: string, owner = ME) => this.days.get(`${owner} ${day}`);
  /** Runs once an hour. */
  async hours(n: number) {
    for (let i = 0; i < n; i++) {
      this.now += HOUR;
      await this.job();
    }
  }
  pages = () => this.asked.filter((a) => a.includes(`${IG}/media`)).length;
}

function account(more: Partial<AccountRow> = {}): AccountRow {
  return {
    owner_id: ME,
    ig_id: IG,
    username: 'creator',
    name: null,
    followers: null,
    media_count: null,
    status: 'connected',
    status_note: null,
    token_kind: 'unified',
    token_set_at: iso(T0 - 5 * DAY),
    token_expires_at: null,
    connected_at: iso(T0 - 5 * DAY),
    last_synced_at: null,
    last_listed_at: null,
    list_after: null,
    syncing_since: null,
    ...more,
  };
}

function emptyPost(id: string): PostRow {
  return {
    owner_id: ME,
    id,
    shortcode: `C${id}`,
    permalink: `https://www.instagram.com/reel/C${id}/`,
    kind: 'reel',
    posted_at: iso(T0),
    thumb_path: null,
    gone: false,
    views: null,
    reach: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
    avg_watch_ms: null,
    total_watch_ms: null,
    reposts: null,
    follows: null,
    profile_visits: null,
    skip_rate: null,
    note: null,
    stats_at: null,
    next_sync_at: iso(T0),
    last: null,
  };
}

let w: World;
const start = () => (w = new World());

/** In every test: no token in anything that is logged, answered, kept outside Vault or sent to an image server. */
afterEach(() => {
  if (!w) return;
  const seen = JSON.stringify([w.logs, w.replies.map((r) => r.body), [...w.accounts.values()], [...w.rows.values()], [...w.days.values()], [...w.audience.values()], w.imageRequests.map((r) => [r.url, r.init.headers])]);
  for (const token of TOKENS) expect(seen).not.toContain(token);
  expect(seen).not.toMatch(/access_token=(?!\[token\])/);
});

describe('tokens', () => {
  it('drops what comes along when copying', () => {
    expect(cleanToken(`  “${EAA}”\n`)).toBe(EAA);
    expect(cleanToken(`"${EAA.slice(0, 30)}\r\n${EAA.slice(30)}"`)).toBe(EAA);
    expect(cleanToken(undefined)).toBe('');
  });

  it('a very long text is refused at once', () => {
    const from = performance.now();
    expect(cleanToken(`a${' '.repeat(500_000)}a`)).toBe('');
    expect(performance.now() - from).toBeLessThan(500);
    expect(cleanToken(` ${'E'.repeat(4000)} `)).toHaveLength(4000);
  });

  it('knows both kinds and nothing else', () => {
    expect(tokenKind(EAA)).toBe('unified');
    expect(tokenKind(IGT)).toBe('instagram');
    for (const other of ['', 'EAA', '1234567890123456', 'a'.repeat(60), `${EAA} ${EAA}`, `EAA${'/../me'.repeat(10)}`]) expect(tokenKind(other)).toBeNull();
  });

  it('takes tokens out of any text', () => {
    for (const text of [`x ${EAA} y`, `https://h/?a=1&access_token=${EAA}&b=2`, `{"access_token":"${IGT}"}`, `cut off ${EAA.slice(0, 25)}`, encodeURIComponent(`access_token=${IGT}`)]) {
      const out = scrub(text);
      expect(out).toContain('[token]');
      expect(out).not.toContain(EAA.slice(0, 25));
      expect(out).not.toContain(IGT.slice(0, 25));
    }
    expect(scrub('does not support the ig_reels_video_view_total_time metric')).toContain('ig_reels_video_view_total_time');
  });
});

describe('connect', () => {
  it('checks, saves and fetches everything in the background', async () => {
    start().add('1', 2 * HOUR);
    w.add('2', 3 * DAY, { type: 'image' });
    const r = await w.call({ action: 'connect', token: ` '${EAA}'\n` });
    expect(r).toMatchObject({ status: 200, body: { ok: true, username: 'creator' } });
    expect(Object.keys(r.body)).toEqual(['ok', 'username']);
    expect(w.secrets.get(ME)).toBe(EAA);
    expect(w.me()).toMatchObject({ ig_id: IG, status: 'connected', token_kind: 'unified', token_expires_at: null, syncing_since: iso(T0), last_synced_at: null });
    expect(w.rows.size).toBe(0);

    await r.later!();
    expect(w.me()).toMatchObject({ syncing_since: null, last_synced_at: iso(T0), last_listed_at: iso(T0), followers: 1200, media_count: 2, name: 'The Creator' });
    expect(w.row('1')).toMatchObject({ shortcode: 'C1', kind: 'reel', caption: 'Post 1', views: 500, reach: 400, saves: 4, reposts: 1, avg_watch_ms: 7400, total_watch_ms: 3_700_000, skip_rate: 31.5, follows: null, note: null, stats_at: iso(T0) });
    expect(w.row('2')).toMatchObject({ kind: 'image', follows: 5, profile_visits: 6, avg_watch_ms: null });
    expect(w.history).toHaveLength(2);
    expect(w.followerDays.get(`${ME} 2026-12-23`)).toBe(1200);
    expect(w.files.size).toBe(2);
    expect(w.asked.every((a) => a.startsWith('graph.facebook.com'))).toBe(true);
  });

  it.each([['nothing', undefined], ['an app id', '1234567890123456'], ['some words', 'my token please']])('bad_token without asking Instagram: %s', async (_name, token) => {
    start();
    expect(await w.call({ action: 'connect', token })).toMatchObject({ status: 400, body: { code: 'bad_token' } });
    expect(w.asked).toEqual([]);
  });

  it('bad_token when Instagram refuses it; nothing is saved', async () => {
    start().validToken = 'another';
    const r = await w.call({ action: 'connect', token: EAA });
    expect(r).toMatchObject({ status: 400, body: { code: 'bad_token' } });
    expect(w.secrets.size + w.accounts.size).toBe(0);
    expect(w.logs.join()).toContain('[token]');
  });

  it('a refused token doesn’t replace the one that works', async () => {
    start().connected();
    expect((await w.call({ action: 'connect', token: `${EAA}2` })).body.code).toBe('bad_token');
    expect(w.secrets.get(ME)).toBe(EAA);
    expect(w.me().status).toBe('connected');
  });

  it('pick_account with several accounts, then the picked one', async () => {
    start().assigned = [{ id: IG, username: 'creator' }, { id: '17841400000000002', username: 'other' }];
    const r = await w.call({ action: 'connect', token: EAA });
    expect(r).toMatchObject({ status: 409, body: { code: 'pick_account', accounts: w.assigned } });
    expect(await w.callAndWait({ action: 'connect', token: EAA, igId: IG })).toMatchObject({ status: 200, body: { username: 'creator' } });
  });

  it('need_id when Instagram lists none, or won’t list them', async () => {
    start().assigned = [];
    expect(await w.call({ action: 'connect', token: EAA })).toMatchObject({ status: 409, body: { code: 'need_id' } });
    w.special = (path) => (path === 'me/assigned_instagram_accounts' ? graphError(100, '(#100) Tried accessing nonexisting field (assigned_instagram_accounts)') : undefined);
    expect((await w.call({ action: 'connect', token: EAA })).body.code).toBe('need_id');
    expect((await w.call({ action: 'connect', token: EAA, igId: ` ${IG} ` })).status).toBe(200);
  });

  it('need_id for an id that isn’t one, or that the token can’t open', async () => {
    start();
    expect((await w.call({ action: 'connect', token: EAA, igId: '@creator' })).body.code).toBe('need_id');
    expect((await w.call({ action: 'connect', token: EAA, igId: '../me' })).body.code).toBe('need_id');
    expect(w.asked).toEqual([]);
    expect((await w.call({ action: 'connect', token: EAA, igId: '17841499999999999' })).body.code).toBe('need_id');
  });

  it('no_insights when the permission is missing', async () => {
    start().add('1', DAY);
    w.special = (path) => (path.endsWith('/insights') ? NO_PERMISSION() : undefined);
    const r = await w.call({ action: 'connect', token: EAA });
    expect(r).toMatchObject({ status: 403, body: { code: 'no_insights' } });
    expect(r.body.error).toContain('instagram_manage_insights');
    expect(w.secrets.size).toBe(0);
  });

  it('no_insights also without any posts, or only old ones', async () => {
    start().special = (path) => (path === `${IG}/insights` ? NO_PERMISSION() : path.endsWith('/insights') ? TOO_EARLY() : undefined);
    expect((await w.call({ action: 'connect', token: EAA })).body.code).toBe('no_insights');
    w.add('1', 900 * DAY);
    expect((await w.call({ action: 'connect', token: EAA })).body.code).toBe('no_insights');
    w.special = (path) => (path === '1/insights' ? TOO_EARLY() : undefined);
    expect((await w.call({ action: 'connect', token: EAA })).status).toBe(200);
  });

  it('other: no answer, too busy, can’t list posts, anything else', async () => {
    start().special = () => Promise.reject(new TypeError(`error sending request for url (https://graph.facebook.com/?access_token=${EAA})`));
    expect(await w.call({ action: 'connect', token: EAA })).toMatchObject({ status: 400, body: { code: 'other', error: expect.stringContaining('didn’t answer') } });
    w.special = RATE;
    expect((await w.call({ action: 'connect', token: EAA })).body).toMatchObject({ code: 'other', error: expect.stringContaining('in an hour') });
    w.special = (path) => (path === `${IG}/media` ? NO_PERMISSION() : undefined);
    expect((await w.call({ action: 'connect', token: EAA })).body).toMatchObject({ code: 'other', error: expect.stringContaining('instagram_basic') });
    w.special = (path, q) => (path === IG ? graphError(368, `Blocked: ${q.get('access_token')}`) : undefined);
    expect((await w.call({ action: 'connect', token: EAA })).body).toMatchObject({ code: 'other', error: 'Instagram said no: “Blocked: [token]”' });
    expect(w.secrets.size).toBe(0);
  });

  it('an Instagram-login token: its own host, 60 days, renewed when it can be', async () => {
    start().validToken = IGT;
    w.add('1', DAY);
    await w.callAndWait({ action: 'connect', token: IGT });
    expect(w.me()).toMatchObject({ ig_id: IG, token_kind: 'instagram', token_expires_at: iso(T0 + 60 * DAY), status: 'connected' });
    expect(w.asked.every((a) => a.startsWith('graph.instagram.com'))).toBe(true);
    expect(w.asked.filter((a) => a.includes(' 1/insights')).join()).not.toMatch(/reposts/);
    expect(w.row('1').views).toBe(500);

    w.renewal = () => ((w.validToken = `${IGT}2`), json({ access_token: `${IGT}2`, token_type: 'bearer', expires_in: 5_000_000 }));
    await w.callAndWait({ action: 'connect', token: IGT });
    expect(w.secrets.get(ME)).toBe(`${IGT}2`);
    expect(w.me().token_expires_at).toBe(iso(T0 + 5_000_000_000));
    expect(w.me().status).toBe('connected');
  });

  it('takes the token back out when the account can’t be saved', async () => {
    start().dbFails = (call) => {
      if (call === 'saveConnection') throw new Error(`Failing row contains (${EAA})`);
    };
    expect(await w.call({ action: 'connect', token: EAA })).toMatchObject({ status: 500, body: { code: 'other' } });
    expect(w.secrets.size).toBe(0);
  });
});

describe('listing posts', () => {
  const many = (n: number) => {
    for (let i = 0; i < n; i++) w.add(String(1000 + i), (i + 1) * 12 * HOUR);
  };

  it('reads all pages once a day and the newest page in between, 4 requests at a time', async () => {
    start().connected();
    many(120);
    await w.sync();
    expect(w.rows.size).toBe(120);
    expect(w.pages()).toBe(3);
    expect(w.history).toHaveLength(120);
    expect(w.most).toBe(4);
    expect(w.asked.some((a) => a.includes('after=c50'))).toBe(true);

    w.asked = [];
    w.now += HOUR;
    await w.sync();
    expect(w.pages()).toBe(1);
    w.asked = [];
    w.now += 23 * HOUR;
    await w.sync();
    expect(w.pages()).toBe(3);
  });

  it('adds a new post on the next run and reads it at once', async () => {
    start().connected();
    many(60);
    await w.sync();
    w.now += HOUR;
    w.add('9', 5 * MIN, { caption: 'New' });
    w.asked = [];
    await w.sync();
    expect(w.row('9')).toMatchObject({ caption: 'New', views: 500 });
    expect(w.read()).toContain('9');
  });

  it('marks a deleted post gone after a full list, and brings it back', async () => {
    start().connected();
    many(3);
    await w.sync();
    const [lost] = w.media.splice(1, 1);
    w.now += HOUR;
    await w.sync();
    expect(w.row(lost.id)).toMatchObject({ gone: true, views: 500 });
    w.asked = [];
    w.now += 8 * DAY;
    await w.sync();
    expect(w.read()).not.toContain(lost.id);
    w.media.push(lost);
    w.now += HOUR;
    await w.sync();
    expect(w.row(lost.id).gone).toBe(false);
    expect(w.read()).toContain(lost.id);
  });

  it('marks nothing gone when the list broke off, was cut short, or came back empty', async () => {
    start().connected();
    many(120);
    await w.sync();
    const gone = () => [...w.rows.values()].filter((p) => p.gone).length;
    const lost = w.media.pop()!;

    w.now += DAY;
    w.special = (path, q) => (path === `${IG}/media` && q.get('after') === 'c50' ? DOWN() : undefined);
    await w.sync();
    expect(gone()).toBe(0);
    expect(w.me().last_listed_at).toBe(iso(T0));
    expect(w.me().last_synced_at).toBe(iso(w.now));

    w.special = (path) => (path === `${IG}/media` ? json({ data: [] }) : undefined);
    await w.sync();
    expect(gone()).toBe(0);

    w.special = () => undefined;
    w.me().list_after = null;
    w.latency = 5_000;
    await w.sync({ until: w.now + 14_000 });
    expect(gone()).toBe(0);
    w.latency = 0;
    await w.sync(); // the rest of the list only
    expect(gone()).toBe(0);
    w.now += DAY;
    await w.sync();
    expect([...w.rows.values()].filter((p) => p.gone).map((p) => p.id)).toEqual([lost.id]);
  });

  it('a list too long for one run goes on in the next, always with the newest page first', async () => {
    start().connected();
    many(400);
    const lists = () => w.asked.filter((a) => a.includes(`${IG}/media`)).map((a) => /after=(\w+)/.exec(a)?.[1] ?? 'top');
    const run = async () => {
      w.asked = [];
      w.latency = 1_000;
      await w.sync({ until: w.now + 7_000 }); // time for the account and a few pages
      w.now += HOUR;
      return lists();
    };
    const first = await run();
    expect(first[0]).toBe('top');
    expect(w.rows.size).toBeLessThan(400);
    const stoppedAt = w.me().list_after;
    expect(stoppedAt).not.toBeNull();
    expect(w.me().last_listed_at).toBeNull();

    w.add('9', 5 * MIN, { caption: 'New meanwhile' });
    expect((await run()).slice(0, 2)).toEqual(['top', stoppedAt]);
    expect(w.row('9')).toBeDefined();
    for (let i = 0; i < 5 && !w.me().last_listed_at; i++) await run();
    expect(w.rows.size).toBe(401);
    expect(w.me().last_listed_at).not.toBeNull();
    expect(w.me().list_after).toBeNull();
    // Never seen in one go, so nothing may be called gone.
    expect([...w.rows.values()].filter((p) => p.gone)).toEqual([]);
    // Up to date: only the newest page, until the next day.
    expect(await run()).toEqual(['top']);
  });

  it('starts the list over when Instagram no longer knows the place where it stopped', async () => {
    start().connected({ list_after: 'cOLD' });
    many(120);
    w.special = (path, q) => (path === `${IG}/media` && q.get('after') === 'cOLD' ? graphError(100, 'Invalid cursor') : undefined);
    await w.sync();
    expect(w.rows.size).toBe(50);
    expect(w.me()).toMatchObject({ list_after: null, last_listed_at: null });
    w.now += HOUR;
    await w.sync();
    expect(w.rows.size).toBe(120);
    expect(w.me().last_listed_at).toBe(iso(w.now));
  });

  it('no answer, or a break asked for, halfway: the next run goes on from there', async () => {
    for (const trouble of [DOWN, RATE]) {
      start().connected();
      many(120);
      w.special = (path, q) => (path === `${IG}/media` && q.get('after') === 'c50' ? trouble() : undefined);
      await w.sync();
      expect(w.rows.size).toBe(50);
      expect(w.me()).toMatchObject({ list_after: 'c50', last_listed_at: null });
      // Every run gets a little further, however often it is interrupted.
      w.special = (path, q) => (path === `${IG}/media` && q.get('after') === 'c100' ? trouble() : undefined);
      w.now += HOUR;
      await w.sync();
      expect(w.rows.size).toBe(100);
      expect(w.me().list_after).toBe('c100');
      w.special = () => undefined;
      w.now += HOUR;
      await w.sync();
      expect(w.rows.size).toBe(120);
      expect(w.me()).toMatchObject({ list_after: null, last_listed_at: iso(w.now) });
    }
  });

  it('asks for smaller pages when Instagram finds them too big', async () => {
    start().connected();
    many(40);
    w.special = (path, q) => (path === `${IG}/media` && Number(q.get('limit')) > 20 ? graphError(1, 'Please reduce the amount of data you’re asking for', {}, 500) : undefined);
    await w.sync();
    expect(w.rows.size).toBe(40);
  });

  it('leaves out a field the token can’t have', async () => {
    start().connected();
    many(2);
    w.special = (_path, q) => (q.get('fields')?.includes('caption') ? graphError(100, '(#100) Tried accessing nonexisting field (caption) on node type (Media)') : undefined);
    await w.sync();
    expect(w.row('1000')).toMatchObject({ caption: '', views: 500 });
  });

  it('understands every kind of entry', () => {
    const base = { id: '1', permalink: 'https://www.instagram.com/p/Cab_-1/', timestamp: '2026-12-01T10:00:00+0000' };
    expect(parseMedia({ ...base, media_type: 'IMAGE', media_url: 'https://a/i.jpg' })).toMatchObject({ kind: 'image', shortcode: 'Cab_-1', cover: 'https://a/i.jpg', likes: null, posted_at: '2026-12-01T10:00:00.000Z' });
    expect(parseMedia({ ...base, media_type: 'VIDEO', media_product_type: 'FEED', media_url: 'https://a/v.mp4' })).toMatchObject({ kind: 'video', cover: null });
    expect(parseMedia({ ...base, media_type: 'VIDEO', permalink: 'https://www.instagram.com/reel/Cab/' })).toMatchObject({ kind: 'reel', shortcode: 'Cab' });
    expect(parseMedia({ ...base, media_type: 'CAROUSEL_ALBUM', children: { data: [{ media_type: 'VIDEO', thumbnail_url: 'https://a/t.jpg' }] } })).toMatchObject({ kind: 'carousel', cover: 'https://a/t.jpg' });
    expect(parseMedia({ ...base, media_type: 'IMAGE', media_product_type: 'STORY' })).toBeNull();
    expect(parseMedia({ ...base, timestamp: 'soon' })).toBeNull();
    expect(parseMedia({ id: '1' })).toBeNull();
  });
});

describe('when posts are read', () => {
  it('younger posts sooner', () => {
    const wait = (age: number) => readAgainIn(T0 - age, T0) / HOUR;
    expect([0, 23 * HOUR, DAY, 6 * DAY, 7 * DAY, 29 * DAY, 30 * DAY, 900 * DAY].map(wait)).toEqual([1, 1, 3, 3, 24, 24, 168, 168]);
  });

  it('newest first, and only what is due', async () => {
    start().connected();
    for (const [id, age] of [['c', 10 * DAY], ['a', HOUR], ['d', 60 * DAY], ['b', 2 * DAY]] as const) w.add(id, age);
    await w.sync();
    expect(w.read()).toEqual(['a', 'b', 'c', 'd']);
    expect(['a', 'b', 'c', 'd'].map((id) => (Date.parse(w.row(id).next_sync_at) - T0) / HOUR)).toEqual([1, 3, 24, 168]);
    const readAt = async (at: number) => {
      w.now = at;
      w.asked = [];
      await w.sync();
      return w.read();
    };
    expect(await readAt(T0 + 30 * MIN)).toEqual([]);
    // The hourly job a few seconds early still reads it.
    expect(await readAt(T0 + HOUR - 5_000)).toEqual(['a']);
    expect(await readAt(T0 + 3 * HOUR)).toEqual(['a', 'b']);
  });

  it('a refresh also reads everything younger than 30 days', async () => {
    start().connected();
    for (const [id, age] of [['a', 2 * DAY], ['b', 29 * DAY], ['c', 31 * DAY]] as const) w.add(id, age);
    await w.sync();
    w.now += 2 * MIN;
    w.asked = [];
    expect(await w.callAndWait({ action: 'refresh' })).toMatchObject({ status: 202, body: { started: true } });
    expect(w.read()).toEqual(['a', 'b']);
  });
});

describe('numbers', () => {
  it('a history row only when a number changed', async () => {
    start().connected();
    const m = w.add('1', HOUR);
    await w.sync();
    w.now += HOUR;
    await w.sync();
    expect(w.historyOf('1')).toHaveLength(1);
    expect(w.row('1').stats_at).toBe(iso(w.now));
    m.numbers.views = 650;
    w.now += HOUR;
    await w.sync();
    expect(w.historyOf('1').map((h) => [h.at, h.views])).toEqual([[iso(T0), 500], [iso(T0 + 2 * HOUR), 650]]);
    m.numbers.follows = 99; // not part of the history
    m.numbers.reposts = 7;
    w.now += HOUR;
    await w.sync();
    expect(w.historyOf('1')).toHaveLength(2);
    expect(w.row('1').reposts).toBe(7);
  });

  it('no number is null, never 0; and a real 0 stays 0', async () => {
    start().connected();
    w.add('1', HOUR, { numbers: { views: 0, reach: 3 } });
    await w.sync();
    expect(w.row('1')).toMatchObject({ views: 0, reach: 3, shares: null, saves: null, avg_watch_ms: null, likes: 10, note: null });
    expect(w.historyOf('1')[0]).toMatchObject({ views: 0, shares: null });
  });

  it('keeps the last value when Instagram gives none this time', async () => {
    start().connected();
    const m = w.add('1', 3 * DAY);
    await w.sync();
    m.numbers = {};
    w.now += 3 * HOUR;
    await w.sync();
    expect(w.row('1')).toMatchObject({ views: 500, reach: 400, note: null });
    expect(w.historyOf('1')).toHaveLength(1);
  });

  it('“unavailable” only once Instagram had time to count', async () => {
    start().connected();
    w.add('new', HOUR, { numbers: {} });
    w.add('old', 5 * DAY, { numbers: {} });
    await w.sync();
    expect(w.row('new')).toMatchObject({ note: null, likes: 10, views: null });
    expect(w.row('old')).toMatchObject({ note: 'unavailable', likes: 10, views: null });
    // Asked again when it is due, however often the list brings its likes in between.
    w.media[1].numbers = { views: 5 };
    w.media[1].likes = 12;
    for (const views of [null, null, 5]) {
      w.now += HOUR;
      await w.sync();
      expect(w.row('old')).toMatchObject({ note: views === null ? 'unavailable' : null, views, likes: 12 });
    }
  });

  it('drops a metric Instagram refuses, retries, and remembers it for that kind', async () => {
    start().connected();
    for (const id of ['1', '2', '3', '4', '5', '6']) w.add(id, Number(id) * DAY);
    w.special = (path, q) => {
      const metrics = q.get('metric')?.split(',') ?? [];
      if (metrics.includes('reels_skip_rate')) return graphError(100, '(#100) The Media Insights API does not support the reels_skip_rate metric for this media product type.');
      // Another way it says so.
      const at = metrics.indexOf('shares');
      return at >= 0 && path === '2/insights' ? graphError(100, `(#100) metric[${at}] must be one of the following values: views, reach`) : undefined;
    };
    await w.sync();
    expect(w.row('1')).toMatchObject({ views: 500, shares: 3, skip_rate: null, avg_watch_ms: 7400 });
    expect(w.row('2')).toMatchObject({ views: 500, shares: null, saves: 4 });
    // The first four find out for themselves, the others don't try it again.
    expect(w.asked.filter((a) => a.includes('reels_skip_rate'))).toHaveLength(4);
    expect(w.me().status).toBe('connected');
  });
});

describe('trouble', () => {
  const three = () => {
    start().connected();
    for (const id of ['1', '2', '3']) w.add(id, Number(id) * DAY);
    return w;
  };
  const onPost = (id: string, answer: () => Response) => {
    w.special = (path) => (path === `${id}/insights` ? answer() : undefined);
  };

  it('190: needs_token, stops, and isn’t tried again by itself', async () => {
    three().validToken = 'another';
    await w.sync();
    expect(w.me()).toMatchObject({ status: 'needs_token', syncing_since: null, last_synced_at: null });
    expect(w.me().status_note).toMatch(/no longer accepts/);
    expect(w.asked).toHaveLength(1);
    await w.job();
    expect(w.asked).toHaveLength(1);
  });

  it('190 halfway: what was read before is kept', async () => {
    three();
    for (let i = 4; i < 30; i++) w.add(String(i), i * DAY);
    onPost('9', () => graphError(190, 'Error validating access token'));
    await w.sync();
    expect(w.me().status).toBe('needs_token');
    expect(w.row('1').views).toBe(500);
    expect(w.row('29').views).toBeNull();
    expect(w.historyOf('1')).toHaveLength(1);
  });

  it('10 with a permission message: no_permission, and stops', async () => {
    three().special = (path) => (path.endsWith('/insights') ? NO_PERMISSION() : undefined);
    await w.sync();
    expect(w.me()).toMatchObject({ status: 'no_permission', syncing_since: null });
    expect(w.me().status_note).toContain('instagram_manage_insights');
    expect(w.rows.size).toBe(3);

    // The same, said the way other Graph calls do. It must not look like deleted posts.
    three().special = (path) => (path.endsWith('/insights') ? graphError(100, "(#100) Object does not exist, cannot be loaded due to missing permission. This endpoint requires the 'instagram_manage_insights' permission") : undefined);
    await w.sync();
    expect(w.me().status).toBe('no_permission');
    expect([...w.rows.values()].some((p) => p.gone)).toBe(false);
  });

  it('10 on a single post, while the token can read insights, is about that post', async () => {
    three();
    onPost('1', NO_PERMISSION);
    await w.sync();
    expect(w.me().status).toBe('connected');
    expect(w.row('2').views).toBe(500);
    expect(w.row('1').views).toBeNull();
  });

  it('10 “not enough viewers” isn’t a permission problem', async () => {
    three();
    onPost('3', () => graphError(10, '(#10) Not enough viewers for the media to show insights'));
    await w.sync();
    expect(w.me().status).toBe('connected');
    expect(w.row('3')).toMatchObject({ note: 'unavailable', likes: 10 });
  });

  it.each([4, 17, 32, 613, 80002])('rate limit %i: stops quietly and keeps the status', async (code) => {
    three();
    for (let i = 4; i < 30; i++) w.add(String(i), i * DAY);
    w.special = (path) => (path.endsWith('/insights') ? graphError(code, 'Too many calls') : undefined);
    await w.sync();
    expect(w.me()).toMatchObject({ status: 'connected', status_note: null, syncing_since: null });
    expect(w.read().length).toBeLessThanOrEqual(4);
    expect(Date.parse(w.row('1').next_sync_at)).toBe(T0); // still due
  });

  it('5xx, no answer or nonsense: still due, status as it was, others go on', async () => {
    three();
    w.special = (path) => {
      if (path === '1/insights') return DOWN();
      if (path === '2/insights') return Promise.reject(new TypeError(`failed: https://graph.facebook.com/?access_token=${EAA}`));
      return path === '3/insights' ? new Response('<html>502</html>', { status: 502 }) : undefined;
    };
    w.add('4', 4 * DAY);
    await w.sync();
    expect(w.me().status).toBe('connected');
    for (const id of ['1', '2', '3']) expect(w.row(id)).toMatchObject({ next_sync_at: iso(T0), stats_at: null, note: null });
    expect(w.row('4').views).toBe(500);
    w.special = () => undefined;
    w.now += HOUR;
    await w.sync();
    expect(w.row('1').views).toBe(500);
  });

  it('Instagram down from the start: nothing changes', async () => {
    three().special = DOWN;
    await w.sync();
    expect(w.me()).toMatchObject({ status: 'connected', status_note: null, last_synced_at: null, syncing_since: null });
    expect(w.asked).toHaveLength(1);
  });

  it('a post from before the account was professional: noted, not read again, likes from the list', async () => {
    three();
    const m = w.add('old', 900 * DAY, { likes: 40 });
    onPost('old', TOO_EARLY);
    await w.sync();
    expect(w.row('old')).toMatchObject({ note: 'before_professional', likes: 40, views: null });
    w.asked = [];
    m.likes = 41;
    w.now += 8 * DAY;
    await w.sync();
    expect(w.read()).not.toContain('old');
    expect(w.row('old')).toMatchObject({ note: 'before_professional', likes: 41 });
    expect(w.historyOf('old').map((h) => h.likes)).toEqual([40, 41]);
  });

  it('a post that no longer exists is gone; one the list just showed isn’t', async () => {
    three();
    onPost('3', () => MISSING('3'));
    await w.sync();
    expect(w.row('3')).toMatchObject({ gone: false, note: 'unavailable' });

    // Past the newest page, deleted since the last full list.
    for (let i = 10; i < 70; i++) w.add(String(i), i * DAY);
    w.now += DAY;
    w.special = () => undefined;
    await w.sync();
    w.media = w.media.filter((m) => m.id !== '69');
    w.now += 8 * DAY;
    w.me().last_listed_at = iso(w.now - HOUR);
    await w.sync();
    expect(w.row('69')).toMatchObject({ gone: true, views: 500 });
  });

  it('an account the token can no longer open needs a new token', async () => {
    three().special = (path) => (path === IG ? MISSING(IG) : undefined);
    await w.sync();
    expect(w.me().status).toBe('needs_token');
    expect([...w.rows.values()].filter((p) => p.gone)).toEqual([]);
  });

  it('a token missing from the vault', async () => {
    three().secrets.clear();
    await w.sync();
    expect(w.me()).toMatchObject({ status: 'needs_token', syncing_since: null });
    expect(w.asked).toEqual([]);
  });

  it('one row the database refuses doesn’t take the others with it', async () => {
    three().dbFails = (call, rows) => {
      if (call === 'savePosts' && (rows as PostRow[]).some((r) => r.id === '2' && r.views !== undefined)) throw new Error('out of range');
    };
    await w.sync();
    expect(w.row('1').views).toBe(500);
    expect(w.row('3').views).toBe(500);
    expect(w.me().last_synced_at).toBe(iso(T0));
  });

  it('a request that never answers is given up', async () => {
    vi.useFakeTimers();
    try {
      three().special = () => new Promise(() => undefined);
      const done = w.sync();
      await vi.advanceTimersByTimeAsync(16_000);
      await done;
      expect(w.me()).toMatchObject({ status: 'connected', syncing_since: null });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('covers', () => {
  const COVER = 'https://scontent.cdninstagram.com/1.jpg?oe=1';
  const one = (answer: () => Response, cover = COVER) => {
    start().connected();
    w.add('1', DAY, { cover });
    w.add('2', 2 * DAY);
    w.images.set(cover, answer);
    return w.sync();
  };
  const image = (size: number, type = 'image/jpeg', headers: Record<string, string> = {}) => () => new Response(new Uint8Array(size), { headers: { 'Content-Type': type, ...headers } });

  it('only Instagram’s own image servers', () => {
    for (const ok of [COVER, 'https://scontent-lhr8-1.xx.fbcdn.net/v/t51/1.jpg']) expect(coverHostOk(ok)).toBe(true);
    for (const bad of [
      'http://scontent.cdninstagram.com/1.jpg',
      'https://cdninstagram.com.evil.com/1.jpg',
      'https://evilcdninstagram.com/1.jpg',
      'https://cdninstagram.com/1.jpg',
      'https://evil.com/.cdninstagram.com',
      'https://a.cdninstagram.com@evil.com/',
      'https://user:pw@a.cdninstagram.com/',
      'https://a.cdninstagram.com:8443/',
      'https://169.254.169.254/latest',
      'file:///etc/passwd',
      'nonsense',
    ])
      expect(coverHostOk(bad)).toBe(false);
  });

  it('keeps a copy of the right picture for every kind, once', async () => {
    start().connected();
    w.add('1', DAY);
    w.add('2', 2 * DAY, { type: 'image' });
    w.add('3', 3 * DAY, { type: 'carousel' });
    await w.sync();
    expect(w.imageRequests.map((r) => r.url).sort()).toEqual(['1', '2', '3'].map((id) => `https://scontent.cdninstagram.com/${id}.jpg?oe=1`));
    expect(w.imageRequests.every((r) => r.init.redirect === 'manual')).toBe(true);
    for (const id of ['1', '2', '3']) {
      expect(w.row(id).thumb_path).toMatch(/^[0-9a-f-]{36}\.jpg$/);
      expect(w.files.get(w.row(id).thumb_path!)).toEqual({ type: 'image/jpeg', size: 1000 });
    }
    w.now += HOUR;
    await w.sync();
    expect(w.imageRequests).toHaveLength(3);
  });

  it.each<[string, () => Response]>([
    ['too big, whatever its stated length', image(8 * 1024 * 1024 + 1, 'image/jpeg', { 'Content-Length': '10' })],
    ['not an image', image(10, 'text/html')],
    ['an SVG', image(10, 'image/svg+xml')],
    ['no longer there', () => new Response('URL signature expired', { status: 403 })],
    ['empty', image(0)],
    ['sent elsewhere', () => new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/latest/meta-data' } })],
    ['sent to plain http', () => new Response(null, { status: 302, headers: { Location: 'http://scontent.cdninstagram.com/1.jpg' } })],
    ['sent round in circles', () => new Response(null, { status: 302, headers: { Location: COVER } })],
  ])('left out, without stopping the rest: %s', async (_name, answer) => {
    await one(answer);
    expect(w.row('1')).toMatchObject({ thumb_path: null, views: 500 });
    expect(w.row('2').thumb_path).not.toBeNull();
    expect(w.files.size).toBe(1);
    expect(w.imageRequests.every((r) => coverHostOk(r.url))).toBe(true);
    expect(w.me().last_synced_at).toBe(iso(T0));
  });

  it('follows a redirect to another of its servers', async () => {
    await one(() => new Response(null, { status: 302, headers: { Location: 'https://scontent.xx.fbcdn.net/1.webp' } }));
    expect(w.row('1').thumb_path).not.toBeNull();
  });

  it('accepts exactly 8 MB, PNG and WebP', async () => {
    await one(image(8 * 1024 * 1024, 'image/webp; charset=binary'));
    expect(w.row('1').thumb_path).toMatch(/\.webp$/);
  });

  it('never asks a server that isn’t Instagram’s, even when Instagram names it', async () => {
    await one(image(10), 'https://evil.example/1.jpg');
    expect(w.imageRequests.map((r) => r.url)).toEqual(['https://scontent.cdninstagram.com/2.jpg?oe=1']);
  });

  it('a failed upload is tried again next time; a file nobody points to is removed', async () => {
    start().connected();
    w.add('1', DAY);
    w.dbFails = (call) => {
      if (call === 'covers.put') throw new Error('storage is down');
    };
    await w.sync();
    expect(w.row('1')).toMatchObject({ thumb_path: null, views: 500 });
    w.dbFails = (call) => {
      if (call === 'setThumb') throw new Error('database is down');
    };
    w.now += HOUR;
    await w.sync();
    expect(w.files.size).toBe(0);
    w.dbFails = () => undefined;
    w.now += HOUR;
    await w.sync();
    expect(w.files.size).toBe(1);
  });
});

describe('renewing an Instagram-login token', () => {
  const renewable = (setAgo: number, left: number) => {
    start().connected({ token_kind: 'instagram', token_set_at: iso(T0 - setAgo), token_expires_at: iso(T0 + left) }, IGT);
    w.add('1', DAY);
    w.renewal = () => ((w.validToken = `${IGT}2`), json({ access_token: `${IGT}2`, token_type: 'bearer', expires_in: (60 * DAY) / 1000 }));
    return w;
  };
  const renewals = () => w.asked.filter((a) => a.includes('refresh_access_token')).length;

  it('under 50 days left: renewed, saved, and used from then on', async () => {
    await renewable(11 * DAY, 49 * DAY).sync();
    expect(w.asked[0]).toBe('graph.instagram.com refresh_access_token grant_type=ig_refresh_token');
    expect(w.secrets.get(ME)).toBe(`${IGT}2`);
    expect(w.me()).toMatchObject({ status: 'connected', token_set_at: iso(T0), token_expires_at: iso(T0 + 60 * DAY), last_synced_at: iso(T0), syncing_since: null });
    expect(w.row('1').views).toBe(500);
  });

  it('not with more left, not in its first day, never a unified one', async () => {
    await renewable(5 * DAY, 55 * DAY).sync();
    expect(renewals()).toBe(0);
    await renewable(2 * HOUR, 30 * DAY).sync();
    expect(renewals()).toBe(0);
    start().connected();
    await w.sync();
    expect(renewals()).toBe(0);
  });

  it('if it can’t be renewed, the run goes on with the old one', async () => {
    renewable(20 * DAY, 40 * DAY).renewal = DOWN;
    await w.sync();
    expect(w.secrets.get(ME)).toBe(IGT);
    expect(w.me()).toMatchObject({ status: 'connected', token_set_at: iso(T0 - 20 * DAY) });
    expect(w.row('1').views).toBe(500);
  });

  it('a disconnect at that moment wins: the token doesn’t come back', async () => {
    renewable(20 * DAY, 40 * DAY);
    const answer = w.renewal;
    w.special = async (path) => {
      if (path !== 'refresh_access_token') return undefined;
      await w.call({ action: 'disconnect' });
      return answer();
    };
    await w.sync();
    expect(w.secrets.size).toBe(0);
    expect(w.me().status).toBe('disconnected');

    // Even between the last look at the account and saving the new token.
    renewable(20 * DAY, 40 * DAY).dbFails = (call) => {
      if (call !== 'vault.set') return;
      w.secrets.clear();
      Object.assign(w.me(), { status: 'disconnected', token_set_at: null, syncing_since: null });
    };
    await w.sync();
    expect(w.secrets.size).toBe(0);
    expect(w.me()).toMatchObject({ status: 'disconnected', token_set_at: null, last_synced_at: null });
  });
});

describe('one run at a time, within its time', () => {
  it('leaves an account alone that another run is at', async () => {
    start().connected({ syncing_since: iso(T0 - MIN) });
    w.add('1', DAY);
    await w.sync();
    expect(w.asked).toEqual([]);
    expect(w.me().syncing_since).toBe(iso(T0 - MIN));
    w.now += 3 * MIN; // that run died
    await w.sync();
    expect(w.row('1').views).toBe(500);
  });

  it.each(['account', 'vault.get', 'posts', 'savePosts', 'markGone', 'saveFollowers', 'saveHistory'])('gives the claim back when %s fails', async (failing) => {
    start().connected();
    w.add('1', DAY);
    w.rows.set(`${ME} x`, { ...emptyPost('x'), caption: '' });
    w.dbFails = (call) => {
      if (call === failing) throw new Error(`${failing} is broken`);
    };
    await w.sync();
    w.dbFails = () => undefined;
    expect(w.me()).toMatchObject({ syncing_since: null, status: 'connected' });
    expect(w.logs.join('\n')).toContain('is broken');
  });

  it('gives the claim back on the second try when saving the result fails', async () => {
    start().connected();
    w.dbFails = (call, arg) => {
      if (call === 'updateAccount' && w.me().syncing_since && JSON.stringify(arg) !== undefined && !w.logs.some((l) => l.includes('trying once more')) && w.pages()) throw new Error('hiccup');
    };
    await w.sync();
    expect(w.me().syncing_since).toBeNull();
  });

  it('starts nothing new after 100 seconds; the rest stays due', async () => {
    start().connected();
    for (let i = 0; i < 150; i++) w.add(String(1000 + i), (i + 1) * DAY);
    w.latency = 1000; // one after the other on this clock
    await w.job();
    expect(w.now - T0).toBeGreaterThanOrEqual(100_000);
    expect(w.now - T0).toBeLessThanOrEqual(105_000);
    const done = [...w.rows.values()].filter((p) => p.stats_at);
    expect(done.length).toBeGreaterThan(60);
    expect(done.length).toBeLessThan(150);
    expect(w.row('1149').stats_at).toBeNull();
    expect(w.me()).toMatchObject({ syncing_since: null, last_synced_at: iso(w.now) });

    w.latency = 0;
    w.now = T0 + HOUR;
    await w.job();
    expect([...w.rows.values()].every((p) => p.stats_at)).toBe(true);
  });

  it('saves and lets go when the server is about to end it', async () => {
    start().connected();
    for (let i = 0; i < 40; i++) w.add(String(1000 + i), (i + 1) * DAY);
    w.special = (path) => {
      if (path === '1010/insights') w.stopping = true;
      return undefined;
    };
    await w.sync();
    const done = [...w.rows.values()].filter((p) => p.stats_at).length;
    expect(done).toBeGreaterThanOrEqual(10);
    expect(done).toBeLessThan(20);
    expect(w.me().syncing_since).toBeNull();
  });

  it('the hourly job: longest waiting first, a share of the time each, only connected ones', async () => {
    start();
    const order: string[] = [];
    for (const [owner, last, status] of [['b', T0 - HOUR, 'connected'], ['c', null, 'connected'], ['a', T0 - 5 * HOUR, 'connected'], ['x', null, 'needs_token'], ['y', null, 'disconnected']] as const) {
      w.connected({ owner_id: owner, status, last_synced_at: last === null ? null : iso(last) });
    }
    for (let i = 0; i < 60; i++) w.add(String(1000 + i), (i + 1) * DAY);
    w.latency = 1000;
    w.dbFails = (call, owner) => {
      if (call === 'claim') order.push(owner as string);
    };
    expect(await w.job()).toMatchObject({ status: 202, body: { started: true } });
    expect(order).toEqual(['c', 'a', 'b']);
    // The first has far more to do than fits, and still everyone got a turn.
    for (const owner of order) expect([...w.rows.values()].filter((p) => p.owner_id === owner && p.stats_at).length).toBeGreaterThan(15);
    expect(w.accounts.get('x')!.last_synced_at).toBeNull();
  });

  it('one account in trouble doesn’t stop the next', async () => {
    start().connected({ owner_id: 'a', last_synced_at: null });
    w.connected({ last_synced_at: iso(T0 - HOUR) });
    w.add('1', DAY);
    w.dbFails = (call, arg) => {
      if (call === 'vault.get' && arg === 'a') throw new Error('vault trouble');
    };
    await w.job();
    expect(w.accounts.get('a')).toMatchObject({ syncing_since: null, status: 'connected' });
    expect(w.row('1').views).toBe(500);
  });
});

describe('refresh', () => {
  it('409 when not connected, with the reason', async () => {
    start();
    expect((await w.call({ action: 'refresh' })).status).toBe(409);
    w.connected({ status: 'needs_token', status_note: 'Make a new one.' });
    expect(await w.call({ action: 'refresh' })).toMatchObject({ status: 409, body: { error: 'Make a new one.' } });
    w.connected({ status: 'disconnected' });
    expect(await w.call({ action: 'refresh' })).toMatchObject({ status: 409, body: { error: 'Connect Instagram first.' } });
  });

  it('429 within a minute of the last update', async () => {
    start().connected({ last_synced_at: iso(T0 - 59_000) });
    expect((await w.call({ action: 'refresh' })).status).toBe(429);
    expect(w.asked).toEqual([]);
    w.now += 1_000;
    expect((await w.callAndWait({ action: 'refresh' })).status).toBe(202);
    expect((await w.call({ action: 'refresh' })).status).toBe(429);
  });

  it('pressed twice: one run', async () => {
    start().connected();
    w.add('1', DAY);
    const [a, b] = [await w.call({ action: 'refresh' }), await w.call({ action: 'refresh' })];
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(b.later).toBeUndefined();
    expect(w.me().syncing_since).toBe(iso(T0));
    await a.later!();
    expect(w.read()).toEqual(['1']);
  });

  it('one post, right away, also while a run is going', async () => {
    start().connected();
    const m = w.add('1', 40 * DAY);
    w.add('2', DAY);
    await w.sync();
    m.numbers.views = 900;
    m.caption = 'Edited';
    w.now += 2 * MIN;
    w.me().syncing_since = iso(w.now);
    w.asked = [];
    const r = await w.call({ action: 'refresh', postId: '1' });
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(w.read()).toEqual(['1']);
    expect(w.row('1')).toMatchObject({ views: 900, caption: 'Edited', stats_at: iso(w.now) });
    expect(w.historyOf('1')).toHaveLength(2);
    expect(w.me().syncing_since).toBe(iso(w.now));

    // Again within the minute: nothing new to ask.
    w.asked = [];
    expect((await w.call({ action: 'refresh', postId: '1' })).status).toBe(200);
    expect(w.asked).toEqual([]);
  });

  it('one post: 404 for one that isn’t yours', async () => {
    start().connected();
    w.connected({ owner_id: 'other' });
    w.add('1', DAY);
    await w.sync({}, 'other');
    w.asked = [];
    for (const postId of ['1', 'nope', '', 5, null, { id: '1' }]) expect((await w.call({ action: 'refresh', postId })).status).toBe(404);
    expect(w.asked).toEqual([]);
  });

  it('one post: says what went wrong, and saves what that means', async () => {
    const again = async (special: World['special']) => {
      start().connected();
      w.add('1', DAY);
      await w.sync();
      w.now += 2 * MIN;
      w.special = special;
      return w.call({ action: 'refresh', postId: '1' });
    };
    expect(await again(() => graphError(190, `Bad token ${EAA}`))).toMatchObject({ status: 409 });
    expect(w.me().status).toBe('needs_token');
    expect((await again((path) => (path.endsWith('/insights') ? NO_PERMISSION() : undefined))).status).toBe(409);
    expect(w.me().status).toBe('no_permission');
    expect((await again(RATE)).status).toBe(429);
    expect(w.me().status).toBe('connected');
    expect((await again(DOWN)).status).toBe(502);
    expect(w.me().status).toBe('connected');
    expect((await again((path) => (path.startsWith('1') && path !== IG ? MISSING('1') : undefined))).status).toBe(200);
    expect(w.row('1')).toMatchObject({ gone: true, views: 500 });
    expect((await again((path) => (path === '1' || path === IG ? MISSING(path) : undefined))).status).toBe(409);
    expect(w.row('1').gone).toBe(false);
  });

  it('one post: doesn’t say ok when the numbers couldn’t be saved', async () => {
    start().connected();
    w.add('1', DAY);
    await w.sync();
    w.now += 2 * MIN;
    w.dbFails = (call) => {
      if (call === 'savePosts') throw new Error('database is down');
    };
    expect((await w.call({ action: 'refresh', postId: '1' })).status).toBe(500);
  });

  it('an unknown action, and a broken database', async () => {
    start().connected();
    expect((await w.call({ action: 'sync' })).status).toBe(400);
    expect((await w.call({})).status).toBe(400);
    w.dbFails = () => {
      throw new Error(`no: ${EAA}`);
    };
    const r = await w.call({ action: 'refresh' });
    expect(r).toMatchObject({ status: 500, body: { error: expect.stringContaining('our side') } });
  });
});

describe('disconnect', () => {
  const filled = async () => {
    start().connected();
    for (const id of ['1', '2', '3']) w.add(id, Number(id) * DAY);
    w.connected({ owner_id: 'other' });
    await w.sync();
    await w.sync({}, 'other');
    return w;
  };
  const left = (owner = ME) => [w.accounts.has(owner), w.secrets.has(owner), [...w.rows.values()].filter((p) => p.owner_id === owner).length, w.history.filter((h) => h.owner_id === owner).length, [...w.followerDays.keys()].filter((k) => k.startsWith(owner)).length];

  it('forgets the token and keeps the numbers', async () => {
    await filled();
    expect(await w.call({ action: 'disconnect' })).toEqual({ status: 200, body: { ok: true } });
    expect(w.me()).toMatchObject({ status: 'disconnected', token_set_at: null, syncing_since: null });
    expect(left()).toEqual([true, false, 3, 3, 1]);
    expect(w.files.size).toBe(6);
    w.asked = [];
    await w.sync();
    expect(w.asked).toEqual([]);
  });

  it('erase deletes everything of yours and nothing of others, also when already disconnected', async () => {
    await filled();
    await w.call({ action: 'disconnect' });
    expect((await w.call({ action: 'disconnect', erase: true })).status).toBe(200);
    expect(left()).toEqual([false, false, 0, 0, 0]);
    expect(left('other')).toEqual([true, true, 3, 3, 1]);
    expect(w.files.size).toBe(3);
    expect((await w.call({ action: 'disconnect', erase: true })).status).toBe(200); // nothing left: fine
  });

  it('erase that fails can be tried again: the covers are still known', async () => {
    await filled();
    w.dbFails = (call) => {
      if (call === 'covers.remove') throw new Error('storage is down');
    };
    expect((await w.call({ action: 'disconnect', erase: true })).status).toBe(500);
    expect(left()).toEqual([true, false, 3, 3, 1]);
    w.dbFails = () => undefined;
    expect((await w.call({ action: 'disconnect', erase: true })).status).toBe(200);
    expect(left()).toEqual([false, false, 0, 0, 0]);
    expect(w.files.size).toBe(3);
  });

  it('erase while a run is going: nothing comes back', async () => {
    start().connected();
    for (let i = 0; i < 90; i++) w.add(String(1000 + i), (i + 1) * DAY);
    w.latency = 200;
    let erased = false;
    w.special = async (path) => {
      if (path === '1030/insights' && !erased) {
        erased = true;
        await w.call({ action: 'disconnect', erase: true });
      }
      return undefined;
    };
    await w.job();
    expect(erased).toBe(true);
    expect(left()).toEqual([false, false, 0, 0, 0]);
    expect(w.files.size).toBe(0);
    expect(w.read().length).toBeLessThan(70); // it noticed and stopped
  });

  it('erase while a cover is being saved: the file goes too', async () => {
    start().connected();
    w.add('1', DAY);
    let erasing: Promise<Reply> | undefined;
    let posts = -1;
    w.dbFails = (call) => {
      // The erase has read which covers there are, and is about to delete the posts.
      if (call === 'covers.put') erasing = w.call({ action: 'disconnect', erase: true });
      if (call === 'thumbPaths') posts = w.rows.size;
    };
    await w.sync();
    await erasing;
    expect(posts).toBe(1);
    expect(left()).toEqual([false, false, 0, 0, 0]);
    expect(w.files.size).toBe(0);
  });

  it('erase while one post is being refreshed: it doesn’t come back', async () => {
    await filled();
    w.now += 2 * MIN;
    w.special = async (path) => {
      if (path === '1/insights') await w.call({ action: 'disconnect', erase: true });
      return undefined;
    };
    expect(await w.call({ action: 'refresh', postId: '1' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('changed in the meantime') } });
    expect(left()).toEqual([false, false, 0, 0, 0]);
    expect(w.files.size).toBe(3); // the other person's
  });

  it('erased, then another account connected, while a run is going: no old post is written back', async () => {
    start().connected();
    for (let i = 0; i < 90; i++) w.add(String(1000 + i), (i + 1) * DAY);
    w.latency = 200;
    let reply: Reply | undefined;
    w.special = async (path) => {
      if (path === '1030/insights' && !reply) {
        await w.call({ action: 'disconnect', erase: true });
        w.media = []; // the other account's list
        w.add('7', DAY);
        reply = await w.call({ action: 'connect', token: EAA });
      }
      return undefined;
    };
    await w.job();
    expect(reply?.status).toBe(200);
    expect(w.rows.size).toBe(0);
    expect(w.history).toEqual([]);
    await reply!.later!();
    expect([...w.rows.values()].map((p) => p.id)).toEqual(['7']);
    expect(w.me()).toMatchObject({ status: 'connected', syncing_since: null });
  });

  it('a new token while a run is going: the old run doesn’t undo it', async () => {
    start().connected();
    for (let i = 0; i < 90; i++) w.add(String(1000 + i), (i + 1) * DAY);
    w.latency = 200;
    let reply: Reply | undefined;
    w.special = async (path) => {
      if (path === '1030/insights' && !reply) {
        w.validToken = `${EAA}2`; // the old token stops working
        reply = await w.call({ action: 'connect', token: `${EAA}2` });
      }
      return undefined;
    };
    await w.job();
    expect(reply?.status).toBe(200);
    expect(w.me()).toMatchObject({ status: 'connected', last_synced_at: null });
    expect(w.me().syncing_since).not.toBeNull(); // the claim of the first update after connecting
    w.special = () => undefined;
    await reply!.later!();
    expect(w.me()).toMatchObject({ status: 'connected', syncing_since: null });
    expect(w.secrets.get(ME)).toBe(`${EAA}2`);
  });
});

describe('only the admin connects', () => {
  const ONLY_ADMIN = { status: 403, body: { code: 'other', error: 'Only your team’s admin connects Instagram. You see the numbers as soon as they are in.' } };

  it('connect and refresh by somebody else: refused before anything is asked or written', async () => {
    start().connected({ owner_id: 'member' });
    w.add('1', DAY);
    w.rows.set('member 1', { ...emptyPost('1'), owner_id: 'member', caption: '' });
    const before = JSON.stringify([w.accounts.get('member'), [...w.secrets], [...w.rows]]);
    const touched: string[] = [];
    w.dbFails = (call) => void touched.push(call);
    for (const body of [{ action: 'connect', token: EAA }, { action: 'connect', token: 'nonsense' }, { action: 'refresh' }, { action: 'refresh', postId: '1' }]) {
      const r = await w.call(body, 'member');
      expect(r).toEqual(ONLY_ADMIN);
      expect(r.later).toBeUndefined();
    }
    expect(w.asked).toEqual([]);
    expect(new Set(touched)).toEqual(new Set(['isAdmin']));
    expect(JSON.stringify([w.accounts.get('member'), [...w.secrets], [...w.rows]])).toBe(before);
  });

  it('no longer admin: refused from then on; the hourly job goes on and disconnecting works', async () => {
    start().connected();
    w.add('1', DAY);
    w.admins.clear();
    expect(await w.call({ action: 'refresh' })).toEqual(ONLY_ADMIN);
    await w.job();
    expect(w.row('1').views).toBe(500);
    expect((await w.call({ action: 'disconnect', erase: true })).status).toBe(200);
    expect(w.accounts.size + w.rows.size + w.secrets.size).toBe(0);
  });

  it('when it can’t be told who is admin, nothing happens', async () => {
    start().dbFails = (call) => {
      if (call === 'isAdmin') throw new Error('database is down');
    };
    expect((await w.call({ action: 'connect', token: EAA })).status).toBe(500);
    expect(w.asked).toEqual([]);
  });
});

describe('Meta’s days', () => {
  it('begin at midnight in Los Angeles, also when the clocks change and at the turn of the year', () => {
    const starts = {
      '2026-03-07': '2026-03-07T08:00', '2026-03-08': '2026-03-08T08:00', '2026-03-09': '2026-03-09T07:00', // 23 hours on the 8th
      '2026-10-31': '2026-10-31T07:00', '2026-11-01': '2026-11-01T07:00', '2026-11-02': '2026-11-02T08:00', // 25 hours on the 1st
      '2025-12-31': '2025-12-31T08:00', '2026-01-01': '2026-01-01T08:00', '2028-02-29': '2028-02-29T08:00',
    };
    for (const [day, at] of Object.entries(starts)) {
      expect(iso(dayStart(day))).toBe(`${at}:00.000Z`);
      expect(metaDay(dayStart(day))).toBe(day);
      expect(metaDay(dayStart(day) - 1)).toBe(dayAfter(day, -1));
      expect(metaDay(dayStart(dayAfter(day)) - 1)).toBe(day);
    }
    expect([dayAfter('2025-12-31'), dayAfter('2026-01-01', -1), dayAfter('2028-02-28'), dayAfter('2026-12-22', -365)]).toEqual(['2026-01-01', '2025-12-31', '2028-02-29', '2025-12-22']);
  });
});

/** An account whose every number is known for every day up to yesterday. */
const counted = (now = T0) => {
  start().now = now;
  w.connected({ token_set_at: iso(now - 5 * DAY), connected_at: iso(now - 5 * DAY) });
  w.daily = (metric, day) => (day <= laDay(w.now) ? number(metric, day) : undefined);
  return w;
};
const expected = (day: string) => ({
  day,
  views: number('views', day),
  viewers: number('viewers', day),
  reach: number('reach', day),
  likes: number('likes', day),
  comments: number('comments', day),
  shares: number('shares', day),
  saves: number('saves', day),
  reposts: number('reposts', day),
  interactions: number('total_interactions', day),
  profile_views: number('profile_views', day),
  link_taps: number('profile_links_taps', day),
  followers: number('active_follower_count', day),
});
const EMPTY = { views: null, viewers: null, reach: null, likes: null, comments: null, shares: null, saves: null, reposts: null, interactions: null, profile_views: null, link_taps: null, new_followers: null, followers: null };
const logged = (text: string) => w.logs.filter((l) => l.includes(text));

describe('the account per day', () => {
  it('the first run: the last 60 finished days, every number in its place', async () => {
    counted();
    w.add('1', DAY);
    await w.sync();
    const days = [...w.days.values()].map((r) => r.day).sort();
    expect(days).toHaveLength(60);
    expect([days[0], days.at(-1)]).toEqual(['2026-10-24', '2026-12-22']); // not today
    for (const day of days) expect(w.day(day)).toMatchObject({ owner_id: ME, read_at: iso(T0), ...expected(day) });
    // New followers: Instagram only knows the last 30 days.
    expect(w.day('2026-12-22')!.new_followers).toBe(number('follower_count', '2026-12-22'));
    expect(w.day('2026-11-24')!.new_followers).toBe(number('follower_count', '2026-11-24'));
    expect(w.day('2026-11-23')!.new_followers).toBeNull();
    // What it cost, and in which order.
    expect(w.partDays).toEqual([]);
    expect(w.dayAsks()).toHaveLength(60);
    expect(w.dayAsks().slice(0, 4)).toEqual(['2026-12-20', '2026-12-22', '2026-12-21', '2026-12-19']);
    expect(w.seriesAsks()).toHaveLength(3);
    expect(w.most).toBe(4);
    expect(w.logs).toEqual([]);
    expect(w.me().last_synced_at).toBe(iso(T0));
  });

  it('the posts come first', async () => {
    counted();
    for (let i = 0; i < 30; i++) w.add(String(1000 + i), (i + 1) * DAY);
    await w.sync();
    const last = w.asked.findLastIndex((a) => / \d{4}\/insights/.test(a));
    const first = w.asked.findIndex((a) => a.includes(`${IG}/insights`));
    expect(first).toBeGreaterThan(last);

    // And they are saved before the account is asked about.
    counted();
    w.add('1', DAY);
    let views: number | null = null;
    w.special = (path) => {
      if (path === `${IG}/insights`) views ??= w.row('1').views;
      return undefined;
    };
    await w.sync();
    expect(views).toBe(500);
  });

  it('a whole year within 7 hourly runs, right across both clock changes; then only what is new', async () => {
    counted();
    const cost: number[] = [];
    for (let i = 0; i < 7; i++) {
      w.asked = [];
      await w.hours(1);
      cost.push(w.dayAsks().length);
    }
    expect(cost).toEqual([60, 60, 60, 60, 60, 60, 23]); // 365 days, and 3 of them again on every run
    expect(w.days.size).toBe(365);
    for (let day = '2025-12-23'; day <= '2026-12-22'; day = plus(day, 1)) expect(w.day(day)).toMatchObject(expected(day));
    expect(w.partDays).toEqual([]);

    w.asked = [];
    await w.hours(1);
    expect(w.dayAsks()).toEqual(['2026-12-20', '2026-12-22', '2026-12-21']);
    expect(w.seriesAsks()).toHaveLength(1);
    expect(w.audienceAsks()).toEqual([]);
    // The next day: one more.
    w.asked = [];
    await w.hours(24);
    expect(w.days.size).toBe(366);
    expect(w.dayAsks()).toHaveLength(24 * 3);
    expect(w.logs).toEqual([]);
  });

  it.each([
    ['spring', '2026-03-11T15:00:00Z', '2026-03-08', 23],
    ['autumn', '2026-11-04T15:00:00Z', '2026-11-01', 25],
    ['the turn of the year', '2027-01-03T15:00:00Z', '2026-12-31', 24],
    ['a moment after midnight there', '2026-11-04T08:00:01Z', '2026-11-01', 25],
  ])('exactly one day per request: %s', async (_name, now, day, hours) => {
    counted(Date.parse(now));
    await w.sync();
    const last = dayAfter(metaDay(Date.parse(now)), -1);
    for (let d = dayAfter(day, -2); d <= last; d = plus(d, 1)) expect(w.day(d)).toMatchObject(expected(d));
    expect(w.day(plus(last, 1))).toBeUndefined();
    const range = w.asked.map((a) => /since=(\d+)&until=(\d+)/.exec(a)).find((m) => m && laDay(Number(m[1]) * 1000) === day && Number(m[2]) - Number(m[1]) < 2 * 86_400)!;
    expect(Number(range[2]) - Number(range[1])).toBe(hours * 3600 - 1);
    expect(w.partDays).toEqual([]);
    expect(w.logs).toEqual([]);
  });

  it('a series an hour off around a clock change still lands on the right day', async () => {
    counted(Date.parse('2026-11-04T15:00:00Z'));
    w.special = (_path, q) =>
      q.get('metric_type') === 'time_series'
        ? json({ data: [{ name: 'viewers', values: ['2026-10-31', '2026-11-01', '2026-11-02'].map((day, i) => ({ value: 70 + i, end_time: `${day}T07:00:00+0000` })) }] }) // summer time throughout
        : undefined;
    await w.sync();
    expect(['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03'].map((d) => w.day(d)!.viewers)).toEqual([null, 70, 71, 72, null]);
  });

  // As Instagram really does it (measured 2026-12-23, mistake 024): the viewers of a reel that
  // went out on Dec 22, Los Angeles time, came with `end_time` 2026-12-22T08:00.
  it('a series names a day by the midnight it began at, not the one it ended at', async () => {
    counted(Date.parse('2026-12-23T19:43:00Z'));
    w.special = (_path, q) =>
      q.get('metric_type') === 'time_series'
        ? json({ data: [{ name: 'viewers', values: [{ value: 20, end_time: '2026-12-21T08:00:00+0000' }, { value: 700, end_time: '2026-12-22T08:00:00+0000' }] }, { name: 'follower_count', values: [{ value: 3, end_time: '2026-12-22T08:00:00+0000' }] }] })
        : undefined;
    await w.sync();
    expect(['2026-12-20', '2026-12-21', '2026-12-22'].map((d) => [w.day(d)!.viewers, w.day(d)!.new_followers])).toEqual([[null, null], [20, null], [700, 3]]);
  });

  it('reads the last 3 days again on every run, and nothing older', async () => {
    counted();
    await w.hours(7);
    let more = 5;
    const { daily } = w;
    w.daily = (metric, day) => (daily(metric, day) === undefined ? undefined : daily(metric, day)! + more);
    await w.hours(1);
    for (const day of ['2026-12-20', '2026-12-21', '2026-12-22']) expect(w.day(day)).toMatchObject({ views: number('views', day) + 5, viewers: number('viewers', day) + 5, read_at: iso(w.now) });
    // The series still say something about the days before; the totals of those aren't asked for.
    expect(w.day('2026-12-19')).toMatchObject({ views: number('views', '2026-12-19'), viewers: number('viewers', '2026-12-19') + 5 });
    expect(w.day('2026-11-20')).toMatchObject(expected('2026-11-20'));
    more = 9;
    await w.hours(1);
    expect(w.day('2026-12-22')!.views).toBe(number('views', '2026-12-22') + 9);
  });

  it('a number that doesn’t come this time keeps its last value', async () => {
    counted();
    await w.sync();
    const { daily } = w;
    w.daily = (metric, day) => (metric === 'likes' || metric === 'viewers' ? undefined : daily(metric, day)! + 1);
    await w.hours(1);
    expect(w.day('2026-12-22')).toMatchObject({ likes: number('likes', '2026-12-22'), viewers: number('viewers', '2026-12-22'), views: number('views', '2026-12-22') + 1 });
  });

  it('reads a day again that was last read before it was complete, however long the job stood still', async () => {
    counted();
    await w.hours(7);
    const { daily } = w;
    w.daily = (metric, day) => daily(metric, day)! + (day >= '2026-12-18' ? 3 : 0);
    w.now += 10 * DAY;
    w.asked = [];
    await w.sync();
    // The 21st and 22nd were read within 48 hours of their end; the 20th wasn't. Since then: 10 new days.
    expect(w.dayAsks().sort()).toEqual(['2026-12-21', '2026-12-22', ...Array.from({ length: 10 }, (_, i) => plus('2026-12-23', i))]);
    expect(w.day('2026-12-22')!.views).toBe(number('views', '2026-12-22') + 3);
    w.asked = [];
    await w.hours(1);
    expect(w.dayAsks()).toHaveLength(3);
  });

  it('a day Instagram has nothing for: an empty row, and not asked for again', async () => {
    counted();
    const { daily } = w;
    w.daily = (metric, day) => (day === '2026-12-10' || day < '2026-11-20' ? undefined : daily(metric, day));
    await w.sync();
    expect(w.day('2026-12-10')).toMatchObject({ ...EMPTY, read_at: iso(T0) });
    expect(w.day('2026-11-01')).toMatchObject(EMPTY);
    w.asked = [];
    await w.hours(7);
    expect(w.dayAsks().filter((d) => d === '2026-12-10' || (d >= '2026-10-24' && d < '2026-11-20'))).toEqual([]);
    expect(w.days.size).toBe(365);
  });
});

describe('days with nothing but zeros', () => {
  const zeros = (from: string, more: (metric: string, day: string) => number | undefined = () => undefined) => {
    counted();
    w.daily = (metric, day) => more(metric, day) ?? (day < from ? (ABOUT_FOLLOWERS.includes(metric) ? undefined : 0) : number(metric, day));
    return w;
  };

  it('from before the account was counted: no number', async () => {
    zeros('2026-12-05');
    await w.hours(2);
    expect(w.day('2026-12-05')!.views).toBe(number('views', '2026-12-05'));
    expect(w.day('2026-12-04')).toMatchObject(EMPTY);
    expect(w.day('2026-10-01')).toMatchObject(EMPTY);
  });

  it('after it was: a quiet day, so 0. An earlier post with insights shows it, or an earlier day, or the connection', async () => {
    zeros('2026-12-05');
    w.add('1', T0 - Date.parse('2026-11-28T03:00:00Z')); // still the 27th in Los Angeles
    w.add('old', 90 * DAY);
    w.special = (path) => (path === 'old/insights' ? TOO_EARLY() : undefined);
    await w.sync();
    expect(w.day('2026-12-04')).toMatchObject({ views: 0, likes: 0, reach: 0, viewers: 0, followers: null });
    expect(w.day('2026-11-27')).toMatchObject({ views: 0 });
    expect(w.day('2026-11-26')).toMatchObject(EMPTY);

    // Quiet between two days with numbers.
    counted();
    const { daily } = w;
    w.daily = (metric, day) => (day === '2026-12-12' && metric !== 'active_follower_count' ? 0 : daily(metric, day));
    await w.sync();
    expect(w.day('2026-12-12')).toMatchObject({ views: 0, interactions: 0, new_followers: 0, followers: number('active_follower_count', '2026-12-12') });

    // Nothing at all, but professional since it was connected at the latest.
    zeros('2027-01-01');
    await w.sync();
    expect(w.day('2026-12-18')).toMatchObject({ views: 0 });
    expect(w.day('2026-12-17')).toMatchObject(EMPTY);
  });

  it('while the numbers may still be on the way: no number yet', async () => {
    let late = true;
    zeros('2000-01-01', (metric, day) => (late && day >= '2026-12-21' && metric !== 'active_follower_count' ? 0 : undefined));
    await w.sync();
    expect(w.day('2026-12-22')).toMatchObject({ ...EMPTY, followers: number('active_follower_count', '2026-12-22') });
    expect(w.day('2026-12-20')).toMatchObject(expected('2026-12-20'));
    late = false;
    await w.hours(1);
    expect(w.day('2026-12-22')).toMatchObject(expected('2026-12-22'));
    // And zeros don't wipe what was there.
    late = true;
    await w.hours(1);
    expect(w.day('2026-12-22')).toMatchObject(expected('2026-12-22'));
    // Really quiet: 0 once Instagram has had its 48 hours.
    zeros('2000-01-01', (metric, day) => (day === '2026-12-22' && metric !== 'active_follower_count' ? 0 : undefined));
    await w.sync();
    expect(w.day('2026-12-22')!.views).toBeNull();
    w.now = laMidnight('2026-12-25') + MIN;
    await w.sync();
    expect(w.day('2026-12-22')).toMatchObject({ views: 0, reach: 0 });
  });

  it('new followers are known before the rest: they alone don’t make the zeros real', async () => {
    zeros('2000-01-01', (metric, day) => (day === '2026-12-22' && metric !== 'active_follower_count' ? (metric === 'follower_count' ? 12 : 0) : undefined));
    await w.sync();
    const early = { ...EMPTY, new_followers: 12, followers: number('active_follower_count', '2026-12-22') };
    expect(w.day('2026-12-22')).toMatchObject(early);
    // Nor does the row they left behind, an hour later.
    await w.hours(1);
    expect(w.day('2026-12-22')).toMatchObject(early);
  });

  it('days from before Instagram had viewers and follower totals: no number, not 0', async () => {
    counted();
    const { daily } = w;
    w.daily = (metric, day) => (day < '2026-12-01' && ['viewers', 'active_follower_count'].includes(metric) ? 0 : daily(metric, day));
    await w.sync();
    expect(w.day('2026-11-20')).toMatchObject({ views: number('views', '2026-11-20'), viewers: null, followers: null });
    expect(w.day('2026-12-01')).toMatchObject(expected('2026-12-01'));
  });

  it('a real 0 among other numbers stays; no views while people saw something doesn’t', async () => {
    counted();
    const { daily } = w;
    w.daily = (metric, day) => (day === '2026-12-10' && ['comments', 'reposts'].includes(metric) ? 0 : day === '2026-12-09' && metric === 'views' ? 0 : daily(metric, day));
    await w.sync();
    expect(w.day('2026-12-10')).toMatchObject({ comments: 0, reposts: 0, views: number('views', '2026-12-10') });
    expect(w.day('2026-12-09')).toMatchObject({ ...expected('2026-12-09'), views: null });
  });
});

describe('what this account can’t have', () => {
  const refuse = (metric: string, answer: () => Response) => {
    w.special = (path, q) => (path === `${IG}/insights` && q.get('metric')!.split(',').includes(metric) ? answer() : undefined);
  };

  it('a metric Instagram names is left out for the rest of the run', async () => {
    counted();
    refuse('profile_views', () => graphError(100, '(#100) The following metric (profile_views) is incompatible with the metric type (total_value)'));
    await w.sync();
    expect(w.days.size).toBe(60);
    expect(w.day('2026-12-01')).toMatchObject({ ...expected('2026-12-01'), profile_views: null });
    expect(w.asked.filter((a) => a.includes('profile_views'))).toHaveLength(1);
    expect(w.logs).toEqual([]);
    // Tried again on the next run: it may have come back.
    w.special = () => undefined;
    await w.hours(1);
    expect(w.day('2026-12-22')!.profile_views).toBe(number('profile_views', '2026-12-22'));
  });

  it.each([
    ['100 without a name', () => graphError(100, '(#100) Invalid parameter')],
    ['100 with several names', () => graphError(100, '(#100) viewers can’t be used together with reach or likes')],
    ['1, an unknown error', () => graphError(1, 'An unknown error has occurred.', {}, 500)],
    ['10, not enough', () => graphError(10, '(#10) Not enough viewers for the media to show insights')],
  ])('one that isn’t named is found out once: %s', async (_name, answer) => {
    for (const [metric, column] of [['viewers', 'viewers'], ['saves', 'saves']] as const) {
      counted();
      refuse(metric, answer);
      await w.sync();
      expect(w.days.size).toBe(60);
      for (const day of ['2026-12-22', '2026-12-20', '2026-11-05']) expect(w.day(day)).toMatchObject({ ...expected(day), [column]: null });
      expect(w.asked.filter((a) => a.includes(metric))).toHaveLength(2); // with the others, then alone
      expect(w.logs).toEqual([]);
    }
  });

  it('days longer ago than Instagram keeps: empty rows, once', async () => {
    counted();
    w.special = (path, q) => (path === `${IG}/insights` && Number(q.get('since')) * 1000 < T0 - 40 * DAY ? graphError(100, '(#100) since param is not valid. Metrics data is available for the last 40 days') : undefined);
    await w.hours(7);
    expect(w.days.size).toBe(365);
    expect(w.day('2026-12-01')).toMatchObject(expected('2026-12-01'));
    expect(w.day('2026-06-01')).toMatchObject(EMPTY);
    w.asked = [];
    await w.hours(1);
    expect(w.dayAsks()).toHaveLength(3);
    expect(w.logs).toEqual([]);
  });

  it('nothing about days at all: no row is written, so it isn’t taken for “no numbers”', async () => {
    counted();
    w.add('1', DAY);
    w.special = (path, q) => (path === `${IG}/insights` && q.get('metric_type') === 'total_value' && q.get('period') === 'day' ? graphError(100, '(#100) Invalid parameter') : undefined);
    await w.sync();
    expect(w.days.size).toBe(0);
    expect(w.logs).toHaveLength(1);
    expect(w.logs[0]).toContain('daily numbers not brought up to date');
    expect(w.me()).toMatchObject({ status: 'connected', status_note: null, last_synced_at: iso(T0) });
    expect(w.asked.filter((a) => a.includes(`${IG}/insights`)).length).toBeLessThan(20);
  });

  it('under 100 followers: the rest still comes, and nobody is asked about followers', async () => {
    counted().followers = 99;
    await w.sync();
    expect(w.day('2026-12-22')).toMatchObject({ ...expected('2026-12-22'), followers: null, new_followers: null });
    expect(w.asked.join()).not.toMatch(/follower_count,|follower_count&|demographics/);
    expect(w.audience.size).toBe(0);
    expect(w.logs).toEqual([]);

    // Instagram counts differently than we do.
    counted();
    w.special = (_path, q) => (/follower/.test(q.get('metric') ?? '') ? graphError(3006, 'Not enough users') : undefined);
    await w.sync();
    expect(w.day('2026-12-22')).toMatchObject({ views: number('views', '2026-12-22'), viewers: number('viewers', '2026-12-22'), followers: null, new_followers: null });
    expect(w.logs).toEqual([]);
    expect([...w.audience.values()].map((r) => r.slices)).toEqual([[], [], [], []]);
  });

  it('an Instagram-login token: what its host offers', async () => {
    counted();
    w.connected({ token_kind: 'instagram' }, IGT);
    await w.sync();
    expect(w.asked.every((a) => a.startsWith('graph.instagram.com'))).toBe(true);
    expect(w.asked.join()).not.toMatch(/viewers|active_follower_count|percentage/);
    expect(w.day('2026-12-20')).toMatchObject({ ...expected('2026-12-20'), viewers: null, followers: null, new_followers: number('follower_count', '2026-12-20') });
    expect(w.days.size).toBe(60);
    expect(w.logs).toEqual([]);
  });
});

describe('who follows the account', () => {
  const PERCENT: Record<string, Record<string, number>> = {
    age: { '25-34': 41.237, '18-24': 52.5, '65+': 0 },
    gender: { F: 30.1, M: 69.9 },
    country: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`C${i}`, i / 10])),
    city: { 'Karachi, Sindh': 12.34 },
  };
  const PEOPLE: Record<string, Record<string, number>> = {
    age: { '18-24': 300, '25-34': 100 },
    gender: { F: 100, M: 300, U: 500 },
    country: { PK: 400, IN: 200 },
    city: { 'Lahore, Punjab': 125 },
  };
  const slices = (kind: string) => w.audience.get(`${ME} ${kind}`)?.slices;

  it('percentages as they come, largest first, at most 45, once a day', async () => {
    start().connected();
    w.groups = (kind) => PERCENT[kind];
    await w.sync();
    expect(slices('age')).toEqual([{ key: '18-24', share: 52.5 }, { key: '25-34', share: 41.24 }]);
    expect(slices('gender')).toEqual([{ key: 'M', share: 69.9 }, { key: 'F', share: 30.1 }]);
    expect(slices('city')).toEqual([{ key: 'Karachi, Sindh', share: 12.34 }]);
    expect(slices('country')).toHaveLength(45);
    expect(slices('country')![0]).toEqual({ key: 'C59', share: 5.9 });
    expect(w.audienceAsks()).toHaveLength(4);
    expect(w.audienceAsks().every((a) => /metric=follower_demographics_percentage&period=lifetime&metric_type=total_value&breakdown=\w+$/.test(a))).toBe(true);
    await w.hours(22);
    expect(w.audienceAsks()).toHaveLength(4);
    await w.hours(2);
    expect(w.audienceAsks()).toHaveLength(8);
  });

  it('from an older token: people turned into percent', async () => {
    start().connected({ token_kind: 'instagram' }, IGT);
    w.followers = 1000;
    w.groups = (kind, metric) => (metric === 'follower_demographics' ? PEOPLE[kind] : {});
    await w.sync();
    expect(slices('age')).toEqual([{ key: '18-24', share: 75 }, { key: '25-34', share: 25 }]);
    expect(slices('gender')).toEqual([{ key: 'M', share: 75 }, { key: 'F', share: 25 }]); // of those Instagram knows it of
    expect(slices('country')).toEqual([{ key: 'PK', share: 40 }, { key: 'IN', share: 20 }]); // of all followers
    expect(slices('city')).toEqual([{ key: 'Lahore, Punjab', share: 12.5 }]);
    expect(w.logs).toEqual([]);
  });

  it('a unified token without the percentages falls back to people', async () => {
    start().connected();
    w.special = (_path, q) => (q.get('metric') === 'follower_demographics_percentage' ? graphError(100, '(#100) metric[0] must be one of the following values: reach, views') : undefined);
    w.groups = () => ({ X: 600 });
    await w.sync();
    expect(slices('country')).toEqual([{ key: 'X', share: 50 }]);
    expect(w.audienceAsks()).toHaveLength(5);
  });

  it('nothing this time keeps what was there, and waits for the next day', async () => {
    start().connected();
    w.groups = (kind) => PERCENT[kind];
    await w.sync();
    w.groups = () => ({});
    await w.hours(24);
    expect(slices('gender')).toHaveLength(2);
    expect(w.audienceAsks()).toHaveLength(8);
    await w.hours(5);
    expect(w.audienceAsks()).toHaveLength(8);
  });

  it('trouble keeps what was read, is logged once, and is made up for in the next run', async () => {
    counted();
    w.groups = (kind) => PERCENT[kind];
    w.special = (_path, q) => (q.get('breakdown') === 'gender' ? DOWN() : undefined);
    await w.sync();
    expect([...w.audience.keys()]).toEqual([`${ME} age`]);
    expect(logged('audience not brought up to date')).toHaveLength(1);
    expect(w.days.size).toBe(60);
    w.special = () => undefined;
    w.asked = [];
    await w.hours(1);
    expect(w.audienceAsks()).toHaveLength(3);
    expect(w.audience.size).toBe(4);
  });
});

describe('daily numbers in trouble', () => {
  const onDay = (day: string, answer: () => Response | Promise<Response>) => {
    w.special = (path, q) => (path === `${IG}/insights` && q.get('metric_type') === 'total_value' && Number(q.get('since')) * 1000 === laMidnight(day) ? answer() : undefined);
  };

  it.each([4, 17, 80002])('rate limit %i in the middle: stops, keeps what was read, goes on next time', async (code) => {
    counted();
    w.add('1', DAY);
    onDay('2026-12-01', () => graphError(code, 'Too many calls'));
    await w.sync();
    const read = w.days.size;
    expect(read).toBeGreaterThan(15);
    expect(read).toBeLessThan(30);
    expect(w.day('2026-12-01')).toBeUndefined();
    expect(w.dayAsks().length).toBeLessThanOrEqual(read + 4);
    expect(w.me()).toMatchObject({ status: 'connected', status_note: null, syncing_since: null, last_synced_at: iso(T0) });
    expect(w.row('1').views).toBe(500);
    expect(w.logs).toHaveLength(1);
    w.special = () => undefined;
    await w.hours(1);
    expect(w.day('2026-12-01')).toMatchObject(expected('2026-12-01'));
    expect(w.days.size).toBe(read + 57);
  });

  it('half of what Meta allows used up: the older days wait, the newest don’t', async () => {
    counted().used = 50;
    await w.sync();
    expect([...w.days.values()].map((r) => r.day).sort()).toEqual(['2026-12-20', '2026-12-21', '2026-12-22']);
    w.used = 49;
    await w.hours(1);
    expect(w.days.size).toBe(60);
    // Reached on the way.
    counted();
    w.special = (_path, q) => {
      if (Number(q.get('since')) * 1000 === laMidnight('2026-12-10')) w.used = 80;
      return undefined;
    };
    await w.sync();
    expect(w.days.size).toBeLessThan(20);
    expect(w.days.size).toBeGreaterThan(10);
    expect(w.logs).toEqual([]);
  });

  it('never past its time, and never at the cost of the posts', async () => {
    counted();
    for (let i = 0; i < 40; i++) w.add(String(1000 + i), (i + 1) * DAY, { cover: null });
    w.latency = 1000;
    await w.sync({ until: w.now + 30_000 });
    expect(w.days.size + w.audience.size).toBe(0);
    expect(w.dayAsks()).toEqual([]);
    w.now = T0 + HOUR;
    const until = w.now + 40_000;
    await w.sync({ until });
    expect([...w.rows.values()].every((p) => p.stats_at)).toBe(true);
    expect(w.now).toBeLessThanOrEqual(until + 5_000);
    const some = w.days.size;
    expect(some).toBeGreaterThan(3);
    expect(some).toBeLessThan(60);
    expect(w.logs).toEqual([]);
    w.latency = 0;
    await w.hours(1);
    expect(w.days.size).toBeGreaterThan(some);
  });

  it('saves and lets go when the server is about to end it', async () => {
    counted();
    onDay('2026-12-10', () => ((w.stopping = true), json({ data: [] })));
    await w.sync();
    expect(w.days.size).toBeGreaterThan(8);
    expect(w.days.size).toBeLessThan(20);
    expect(w.me().syncing_since).toBeNull();
  });

  it('a dead token found here counts like anywhere else', async () => {
    counted();
    onDay('2026-12-10', () => graphError(190, `Error validating access token ${EAA}`));
    await w.sync();
    expect(w.me()).toMatchObject({ status: 'needs_token', syncing_since: null });
    expect(w.day('2026-12-15')).toMatchObject(expected('2026-12-15'));
  });

  it.each<[string, () => Response]>([
    ['no permission', NO_PERMISSION],
    ['no answer', DOWN],
    ['something else', () => graphError(368, 'Temporarily blocked')],
    ['an unknown account', () => MISSING(IG)],
  ])('%s: the run and the account are as if nothing happened, and it is logged once', async (_name, answer) => {
    counted();
    w.add('1', DAY);
    w.special = (path, q) => (path === `${IG}/insights` && q.get('period') === 'day' ? answer() : undefined);
    await w.sync();
    expect(w.me()).toMatchObject({ status: 'connected', status_note: null, syncing_since: null, last_synced_at: iso(T0) });
    expect(w.row('1').views).toBe(500);
    expect(w.days.size).toBe(0);
    expect(w.logs).toHaveLength(1);
    expect(w.logs[0]).toContain('daily numbers not brought up to date');
    expect(w.asked.filter((a) => a.includes(`${IG}/insights`)).length).toBeLessThan(20);
    w.special = () => undefined;
    await w.hours(1);
    expect(w.days.size).toBe(60);
  });

  it('one day that doesn’t answer stays due and doesn’t hold up the others', async () => {
    counted();
    onDay('2026-12-10', DOWN);
    await w.sync();
    expect(w.day('2026-12-10')).toBeUndefined();
    expect(w.days.size).toBe(59);
    expect(w.logs).toHaveLength(1);
    w.special = () => undefined;
    await w.hours(1);
    expect(w.day('2026-12-10')).toMatchObject(expected('2026-12-10'));

    // Nothing answers any more: it doesn't go on through the whole list.
    counted();
    w.special = (path, q) => (path === `${IG}/insights` && Number(q.get('since')) * 1000 < laMidnight('2026-12-15') && q.get('metric_type') === 'total_value' && q.has('since') ? DOWN() : undefined);
    await w.sync();
    expect(w.dayAsks().filter((d) => d < '2026-12-15').length).toBeLessThanOrEqual(6);
    expect(w.logs).toHaveLength(1);
  });

  it('without the newest series: the totals still come, and the next run fills in the rest', async () => {
    counted();
    let first = true;
    w.special = (_path, q) => {
      if (q.get('metric_type') !== 'time_series' || !first) return undefined;
      first = false;
      return DOWN();
    };
    await w.sync();
    expect(w.days.size).toBe(60);
    expect(w.day('2026-12-05')).toMatchObject({ ...expected('2026-12-05'), new_followers: null });
    expect(w.logs).toHaveLength(1);
    await w.hours(1);
    for (const day of ['2026-12-22', '2026-12-05']) expect(w.day(day)).toMatchObject({ ...expected(day), new_followers: number('follower_count', day) });
  });

  it('without any series: the newest days get their totals, the older ones wait', async () => {
    counted();
    w.special = (_path, q) => (q.get('metric_type') === 'time_series' ? DOWN() : undefined);
    await w.sync();
    expect(w.days.size).toBe(3);
    expect(w.day('2026-12-22')).toMatchObject({ views: number('views', '2026-12-22'), viewers: null });
    expect(w.logs).toHaveLength(1);
    w.special = () => undefined;
    await w.hours(1);
    expect(w.day('2026-12-22')).toMatchObject(expected('2026-12-22'));
  });

  it('days that couldn’t be saved are read again', async () => {
    counted();
    w.dbFails = (call) => {
      if (call === 'saveDays') throw new Error('database is down');
    };
    await w.sync();
    expect(w.logs).toHaveLength(1);
    expect(w.me()).toMatchObject({ status: 'connected', last_synced_at: iso(T0) });
    w.dbFails = () => undefined;
    await w.hours(1);
    expect(w.days.size).toBe(60);
  });

  it('before migration 0006: everything else works, and Instagram isn’t asked for what can’t be kept', async () => {
    counted();
    w.add('1', DAY);
    w.dbFails = (call) => {
      if (['days', 'saveDays', 'audience', 'saveAudience'].includes(call)) throw new Error("PGRST205 Could not find the table 'public.ig_days' in the schema cache");
    };
    await w.sync();
    expect(w.row('1').views).toBe(500);
    expect(w.me()).toMatchObject({ status: 'connected', last_synced_at: iso(T0), syncing_since: null });
    expect(w.asked.filter((a) => a.includes(`${IG}/insights`))).toEqual([]);
    expect(w.logs).toHaveLength(2);
    expect((await w.call({ action: 'disconnect', erase: true })).status).toBe(200);
  });

  it('says so when the days and the series don’t seem to be about the same day', async () => {
    counted();
    w.special = (_path, q) => {
      const from = laDay(Number(q.get('since')) * 1000);
      // As if a series named the day after.
      return q.get('metric_type') === 'time_series' ? json({ data: [{ name: 'reach', values: Array.from({ length: 29 }, (_, i) => ({ value: (i % 5) * 100 + 100, end_time: iso(laMidnight(plus(from, i + 1))) })) }] }) : json({ data: [{ name: 'reach', total_value: { value: 777 } }] });
    };
    await w.sync();
    expect(logged('don’t match')).toHaveLength(1);
  });
});

describe('disconnected while the days are read', () => {
  const during = (what: () => Promise<unknown>) => {
    counted();
    w.groups = () => ({ X: 50 });
    let done = false;
    w.special = async (path, q) => {
      if (path === `${IG}/insights` && !done && Number(q.get('since')) * 1000 === laMidnight('2026-11-15')) {
        done = true;
        await what();
      }
      return undefined;
    };
    return w;
  };

  it('nothing more is written, and it stops soon', async () => {
    during(() => w.call({ action: 'disconnect' }));
    w.latency = 200;
    let after = -1;
    w.dbFails = (call) => {
      if (call === 'saveDays' && w.me().status === 'disconnected') after = 1;
    };
    await w.sync();
    expect(after).toBe(-1);
    expect(w.day('2026-12-01')).toBeDefined(); // saved before it
    expect(w.day('2026-11-16')).toBeUndefined();
    expect(w.me()).toMatchObject({ status: 'disconnected', token_set_at: null });
    expect(w.dayAsks().length).toBeLessThan(60);
  });

  it('erase takes the days and the audience along, and they don’t come back', async () => {
    during(() => w.call({ action: 'disconnect', erase: true }));
    w.connected({ owner_id: 'other', connected_at: iso(T0), token_set_at: iso(T0) });
    await w.sync({}, 'other');
    during(() => w.call({ action: 'disconnect', erase: true }));
    await w.sync();
    expect([w.accounts.size, w.days.size, w.audience.size]).toEqual([0, 0, 0]);

    // Not anyone else's.
    counted();
    w.groups = () => ({ X: 50 });
    w.connected({ owner_id: 'other' });
    await w.sync();
    await w.sync({}, 'other');
    expect([w.days.size, w.audience.size]).toEqual([120, 8]);
    await w.call({ action: 'disconnect', erase: true });
    expect([w.days.size, w.audience.size]).toEqual([60, 4]);
    expect([...w.days.values(), ...w.audience.values()].every((r) => r.owner_id === 'other')).toBe(true);
  });

  it('also when it happens while the audience is read', async () => {
    counted();
    w.groups = () => ({ X: 50 });
    w.special = async (_path, q) => {
      if (q.get('breakdown') === 'city') await w.call({ action: 'disconnect' });
      return undefined;
    };
    await w.sync();
    expect(w.me().status).toBe('disconnected');
    expect([w.audience.size, w.days.size]).toEqual([0, 0]);
  });

  it('without erase, the days stay', async () => {
    counted();
    await w.sync();
    await w.call({ action: 'disconnect' });
    expect(w.days.size).toBe(60);
  });

  it('a new token for the same account keeps the days; another account starts over', async () => {
    counted();
    w.groups = () => ({ X: 50 });
    await w.sync();
    await w.callAndWait({ action: 'connect', token: EAA });
    expect(w.days.size).toBeGreaterThan(60);

    w.me().ig_id = '17841400000000002'; // it was another one until now
    const before = w.daily;
    w.daily = (metric, day) => (before(metric, day) === undefined ? undefined : before(metric, day)! + 7);
    const r = await w.call({ action: 'connect', token: EAA });
    expect(r.status).toBe(200);
    expect([w.days.size, w.audience.size, w.followerDays.size]).toEqual([0, 0, 0]);
    // A run of the old account that was just saving comes in after that.
    w.days.set(`${ME} 2026-01-05`, { owner_id: ME, day: '2026-01-05', views: 50_000 } as DayRow);
    await r.later!();
    expect(w.day('2026-01-05')).toBeUndefined();
    expect(w.day('2026-12-01')!.views).toBe(number('views', '2026-12-01') + 7);

    // The run of the old account that was still going adds nothing.
    let reply: Reply | undefined;
    during(async () => {
      w.me().ig_id = '17841400000000002';
      reply = await w.call({ action: 'connect', token: EAA });
    });
    await w.job();
    expect(reply?.status).toBe(200);
    expect(w.days.size).toBe(0);
  });
});
