import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RepoError, VIEW_ONLY } from '../src/lib/repo';
import type { Doc, Space } from '../src/lib/types';
import { compactNumber, engagementRate, fullNumber, instagramShortcode, knownViews, percentLabel, postTitle, watchLabel, watchTotalLabel } from '../src/metrics/numbers';
import type { IgPost, IgStats } from '../src/metrics/types';
import type { PingHandlers } from '../src/live/pings';
import type { Workspace } from '../src/state/workspace';
import type { SyncServer } from '../src/sync/engine';

/* ------------------------------ a fake cloud ------------------------------ */

type Row = Record<string, unknown>;
interface Failure {
  message: string;
  code?: string;
  name?: string;
  context?: unknown;
}

/** Stands in for Supabase: the tables as the rules let the signed-in account read them, and the `instagram` function. No network. */
const cloud = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  /** Requests made, as `table from-to`. */
  reads: [] as string[],
  fail: null as { message: string; code?: string } | null,
  /** Fails only requests that start at this row. */
  failFrom: null as number | null,
  /** When set, answers wait for this. */
  gate: null as Promise<void> | null,
  /** Tables that don't exist yet. */
  absent: [] as string[],
  calls: [] as { name: string; body: Record<string, unknown> }[],
  reply: (async () => ({ data: { ok: true }, error: null })) as (body: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
}));

vi.mock('../src/lib/env', () => ({ IS_PREVIEW: false, LIVE_URL: '', SUPABASE_URL: 'https://cloud.test', SUPABASE_KEY: 'key', SYNC_ENABLED: true }));

vi.mock('../src/sync/supabase', () => {
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    const sorts: [string, boolean][] = [];
    let range: [number, number] = [0, 999];
    const run = async (one: boolean) => {
      cloud.reads.push(`${table} ${range[0]}-${range[1]}`);
      // The answer is what the table held when it was asked.
      const rows = (cloud.tables[table] ?? [])
        .filter((r) => filters.every(([k, v]) => r[k] === v))
        .sort((a, b) => {
          for (const [k, ascending] of sorts) {
            const [x, y] = [String(a[k]), String(b[k])];
            if (x !== y) return (x < y ? -1 : 1) * (ascending ? 1 : -1);
          }
          return 0;
        });
      const page = rows.slice(range[0], Math.min(range[1] + 1, range[0] + 1000)).map((r) => ({ ...r }));
      const error = cloud.fail && (cloud.failFrom === null || cloud.failFrom === range[0]) ? cloud.fail : null;
      if (cloud.gate) await cloud.gate;
      if (cloud.absent.includes(table)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } };
      if (error) return { data: null, error };
      return { data: one ? (page[0] ?? null) : page, error: null };
    };
    const query = {
      select: () => query,
      eq: (k: string, v: unknown) => (filters.push([k, v]), query),
      order: (k: string, o?: { ascending?: boolean }) => (sorts.push([k, o?.ascending !== false]), query),
      range: (a: number, b: number) => ((range = [a, b]), run(false)),
      maybeSingle: () => run(true),
      then: (done: (v: unknown) => unknown, failed?: (e: unknown) => unknown) => run(false).then(done, failed),
    };
    return query;
  };
  const client = {
    from,
    storage: { from: (bucket: string) => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cloud.test/${bucket}/${path}` } }) }) },
    functions: {
      invoke: (name: string, opts: { body: Record<string, unknown> }) => {
        cloud.calls.push({ name, body: opts.body });
        return cloud.reply(opts.body);
      },
    },
  };
  return { supabase: () => client, DEVICE_ID: 'this-page', AUTH_STORAGE_KEY: 'auth' };
});

const { useAuth } = await import('../src/state/auth');
const { db, repo } = await import('../src/state/repo');
const { startSync, stopSync } = await import('../src/state/sync');
const {
  clearMetrics,
  connectInstagram,
  disconnectInstagram,
  docForPost,
  linkDocToPost,
  loadHistory,
  loadMetrics,
  postForDoc,
  refreshMetrics,
  reloadMetrics,
  unlinkDoc,
  useMetrics,
} = await import('../src/state/metrics');

const ME = 'user-me';
const ALI = 'user-ali';
const MIN = 60_000;

const signIn = (id: string) => useAuth.setState({ status: 'signedIn', user: { id, email: `${id}@example.com` } });
/** What the app does on sign-out: the user goes first, then AuthGate clears. */
const signOut = () => {
  useAuth.setState({ status: 'signedOut', user: null });
  clearMetrics();
};
const copies = async () => (await db.meta.toArray()).map((m) => m.key).filter((k) => k.startsWith('metrics.'));
const state = () => useMetrics.getState();
const ids = () => state().posts.map((p) => p.id);
/** A promise and what settles it. */
function gate() {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

const accountRow = (owner: string, more: Row = {}): Row => ({
  owner_id: owner,
  ig_id: '178414',
  username: 'infin8',
  name: 'Infin8',
  followers: 1200,
  media_count: 2,
  status: 'connected',
  status_note: null,
  token_expires_at: null,
  connected_at: '2026-12-01T10:00:00+00:00',
  last_synced_at: '2026-12-20T10:00:00+00:00',
  syncing_since: null,
  ...more,
});

const NO_STATS: Row = { views: null, reach: null, likes: null, comments: null, shares: null, saves: null, avg_watch_ms: null, total_watch_ms: null };

const postRow = (owner: string, id: string, more: Row = {}): Row => ({
  owner_id: owner,
  id,
  shortcode: `code${id}`,
  permalink: `https://www.instagram.com/reel/code${id}/`,
  kind: 'reel',
  caption: 'Hello',
  posted_at: '2026-12-01T10:00:00+00:00',
  thumb_path: null,
  gone: false,
  ...NO_STATS,
  skip_rate: null,
  reposts: null,
  follows: null,
  profile_visits: null,
  stats_at: null,
  note: null,
  ...more,
});

const NONE: IgStats = { views: null, reach: null, likes: null, comments: null, shares: null, saves: null, avgWatchMs: null, totalWatchMs: null };
const post = (more: Partial<IgPost> = {}): IgPost => ({
  ownerId: ME,
  id: '1',
  shortcode: 'DAbc_1-x',
  permalink: 'https://www.instagram.com/reel/DAbc_1-x/',
  kind: 'reel',
  caption: '',
  postedAt: new Date(2026, 11, 3, 18, 5).getTime(),
  thumbUrl: null,
  gone: false,
  ...NONE,
  skipRate: null,
  reposts: null,
  follows: null,
  profileVisits: null,
  statsAt: null,
  note: null,
  ...more,
});

beforeEach(async () => {
  Object.assign(cloud, { tables: {}, reads: [], fail: null, failFrom: null, gate: null, absent: [], calls: [], reply: async () => ({ data: { ok: true }, error: null }) });
  signOut();
  await Promise.all(db.tables.map((t) => t.clear()));
  signIn(ME);
});

afterEach(() => {
  vi.useRealTimers();
  stopSync();
  signOut();
});

/* --------------------------------- numbers --------------------------------- */

describe('numbers', () => {
  it('compact numbers', () => {
    const cases: [number | null | undefined, string][] = [
      [null, '–'],
      [undefined, '–'],
      [NaN, '–'],
      [0, '0'],
      [999, '999'],
      [999.6, '1K'],
      [1000, '1K'],
      [1234, '1.2K'],
      [12_345, '12.3K'],
      [100_000, '100K'],
      [999_499, '999.5K'],
      [999_949, '999.9K'],
      [999_950, '1M'],
      [999_999, '1M'],
      [1_250_000, '1.3M'],
      [999_999_999, '1B'],
    ];
    for (const [n, label] of cases) expect(compactNumber(n), String(n)).toBe(label);
  });

  it('full numbers', () => {
    expect(fullNumber(1_234_567)).toBe('1,234,567');
    expect(fullNumber(0)).toBe('0');
    expect(fullNumber(null)).toBe('–');
  });

  it('engagement counts what is known, and needs views', () => {
    expect(engagementRate({ ...NONE, views: 200, likes: 10, comments: 5, shares: 3, saves: 2 })).toBe(10);
    expect(engagementRate({ ...NONE, views: 200, likes: 10 })).toBe(5);
    expect(engagementRate({ ...NONE, views: 200, likes: 0 })).toBe(0);
    expect(engagementRate({ ...NONE, views: 200 })).toBeNull();
    expect(engagementRate({ ...NONE, views: 0, likes: 3 })).toBeNull();
    expect(engagementRate({ ...NONE, likes: 3 })).toBeNull();
  });

  it('percent', () => {
    const cases: [number | null, string][] = [
      [null, '–'],
      [0, '0%'],
      [0.04, '<0.1%'],
      [0.05, '0.1%'],
      [4, '4%'],
      [4.25, '4.3%'],
      [9.94, '9.9%'],
      [9.96, '10%'],
      [10, '10%'],
      [10.4, '10%'],
      [12.6, '13%'],
      [99.7, '100%'],
    ];
    for (const [n, label] of cases) expect(percentLabel(n), String(n)).toBe(label);
  });

  it('watch times', () => {
    const average: [number | null, string][] = [
      [null, '–'],
      [0, '0s'],
      [7000, '7s'],
      [7400, '7.4s'],
      [59_940, '59.9s'],
      [59_960, '1:00'],
      [60_000, '1:00'],
      [72_000, '1:12'],
      [119_970, '2:00'],
      [3_725_000, '1:02:05'],
    ];
    for (const [n, label] of average) expect(watchLabel(n), String(n)).toBe(label);
    const total: [number | null, string][] = [
      [null, '–'],
      [0, '0 sec'],
      [45_000, '45 sec'],
      [59_600, '1 min'],
      [90 * MIN, '1 hr 30 min'],
      [9_000_000, '2 hr 30 min'],
      [3_599_900, '1 hr'],
      [99 * 60 * MIN + 59.7 * MIN, '100 hr'],
      [1234 * 60 * MIN + 10 * MIN, '1,234 hr'],
    ];
    for (const [n, label] of total) expect(watchTotalLabel(n), String(n)).toBe(label);
  });

  it('names a post by its caption, or by kind and day', () => {
    expect(postTitle(post({ caption: '\n .\n  Three   mistakes 🎬 \nmore' }))).toBe('Three mistakes 🎬');
    expect(postTitle(post({ caption: '🔥🔥\nx' }))).toBe('🔥🔥');
    expect(postTitle(post({ caption: 'x'.repeat(500) }))).toHaveLength(120);
    const thisYear = new Date(new Date().getFullYear(), 11, 3, 12).getTime();
    const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(thisYear);
    expect(postTitle(post({ caption: ' \n.\n', postedAt: thisYear }))).toBe(`Reel · ${day}`);
    expect(postTitle(post({ kind: 'carousel', postedAt: thisYear }))).toBe(`Carousel · ${day}`);
  });
});

describe('knownViews', () => {
  it('takes 0 views on a post people did see as no number', () => {
    expect(knownViews(0, 330)).toBeNull();
  });
  it('keeps every other number, also a real 0', () => {
    expect(knownViews(0, 0)).toBe(0);
    expect(knownViews(0, null)).toBe(0);
    expect(knownViews(12, 9)).toBe(12);
    expect(knownViews(null, 9)).toBeNull();
    expect(knownViews(undefined, undefined)).toBeNull();
  });
});

describe('instagramShortcode', () => {
  const good: [string, string][] = [
    ['https://www.instagram.com/p/DAbc_1-xYZ/', 'DAbc_1-xYZ'],
    ['https://instagram.com/p/DAbc_1-xYZ', 'DAbc_1-xYZ'],
    ['http://m.instagram.com/reel/DAbc_1-xYZ/', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/reels/DAbc_1-xYZ/', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/tv/DAbc_1-xYZ/', 'DAbc_1-xYZ'],
    ['https://instagr.am/p/DAbc_1-xYZ/', 'DAbc_1-xYZ'],
    ['https://www.instagr.am/reel/DAbc_1-xYZ', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/some.user_1/reel/DAbc_1-xYZ/', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/some.user_1/p/DAbc_1-xYZ/?img_index=2', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/reel/DAbc_1-xYZ/?igsh=MWQ1ZGUx&utm_source=qr', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/reel/DAbc_1-xYZ?igsh=a/b', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/p/DAbc_1-xYZ#comments', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/p/DAbc_1-xYZ/c/1789/', 'DAbc_1-xYZ'],
    ['https://www.instagram.com/p/DAbc_1-xYZ/embed/captioned/', 'DAbc_1-xYZ'],
    ['instagram.com/p/DAbc_1-xYZ', 'DAbc_1-xYZ'],
    ['www.instagram.com/reel/DAbc_1-xYZ/', 'DAbc_1-xYZ'],
    ['//www.instagram.com/reel/DAbc_1-xYZ/', 'DAbc_1-xYZ'],
    ['  https://www.instagram.com/p/DAbc_1-xYZ/ \n', 'DAbc_1-xYZ'],
    ['HTTPS://WWW.Instagram.com/p/dabc_1-Xyz/', 'dabc_1-Xyz'], // the code keeps its own case
    ['https://www.instagram.com/p/-_a/', '-_a'],
    ['https://www.instagram.com/p/reel/', 'reel'],
    ['https://www.instagram.com/reel/reel/DAbc/', 'DAbc'], // someone called "reel"
  ];
  const bad = [
    '',
    '   ',
    'DAbc_1-xYZ',
    'https://www.instagram.com/',
    'https://www.instagram.com/some.user/',
    'https://www.instagram.com/p/',
    'https://www.instagram.com/p',
    'https://www.instagram.com/reel/?x=1',
    'https://www.instagram.com/some.user/reels/',
    'https://www.instagram.com/a/b/p/DAbc/',
    'https://www.instagram.com/p/DAb%20c/',
    'https://www.instagram.com/p/DAbcé/',
    'https://www.instagram.com/explore/tags/reel/',
    'https://www.instagram.com/stories/some.user/3123456789/',
    'https://www.instagram.com/stories/p/3123456789/',
    'https://www.instagram.com/reels/audio/123456789/',
    'https://www.instagram.com/share/reel/BAh3xYz/', // a share link carries another code
    'https://www.instagram.com/share/BAh3xYz/',
    'https://notinstagram.com/p/DAbc/',
    'https://www.notinstagram.com/p/DAbc/',
    'https://instagram.com.evil.com/p/DAbc/',
    'https://instagram.comevil.com/p/DAbc/',
    'https://instagram.co/p/DAbc/',
    'https://instagramxcom/p/DAbc/',
    'https://evil.com/instagram.com/p/DAbc/',
    'https://evil.com/?u=https://www.instagram.com/p/DAbc/',
    'https://instagram.com@evil.com/p/DAbc/',
    'https://user@instagram.com/p/DAbc/',
    'https://help.instagram.com/p/DAbc/',
    'https://www.m.instagram.com/p/DAbc/',
    'ftp://instagram.com/p/DAbc/',
    'javascript:alert(1)//instagram.com/p/DAbc/',
    'see https://www.instagram.com/p/DAbc/',
    'https://www.tiktok.com/@a/video/1',
    'https://x.com/a/status/1',
  ];
  it.each(good)('%s', (url, code) => expect(instagramShortcode(url)).toBe(code));
  it.each(bad)('nothing in "%s"', (url) => expect(instagramShortcode(url)).toBeNull());

  it('survives a document without the field (older app versions)', () => {
    expect(instagramShortcode(undefined as unknown as string)).toBeNull();
  });
});

/* --------------------------------- loading --------------------------------- */

describe('loadMetrics', () => {
  it('maps rows: numbers, times, cover, and no number stays "no number"', async () => {
    cloud.tables = {
      ig_accounts: [accountRow(ME, { token_expires_at: '2027-02-01T00:00:00+00:00', status: 'needs_token', status_note: 'Paste a new token.' })],
      ig_posts: [
        postRow(ME, '10', {
          thumb_path: 'a1.jpg',
          posted_at: '2026-12-02T10:00:00.5+00:00',
          views: 5000,
          reach: 4000,
          likes: 0,
          avg_watch_ms: 7400,
          total_watch_ms: 37_000_000,
          skip_rate: 31.5,
          stats_at: '2026-12-20T09:00:00+00:00',
        }),
        postRow(ALI, '11', { kind: 'image', gone: true, caption: null, follows: 3, profile_visits: 9, reposts: 1, note: 'before_professional', posted_at: '2026-12-05T10:00:00+00:00' }),
      ],
    };
    await loadMetrics();
    const s = state();
    expect(s).toMatchObject({ loaded: true, error: null, updating: false });
    expect(s.board).toBe(s.account);
    expect(s.account).toEqual({
      ownerId: ME,
      igId: '178414',
      username: 'infin8',
      name: 'Infin8',
      followers: 1200,
      mediaCount: 2,
      status: 'needs_token',
      statusNote: 'Paste a new token.',
      tokenExpiresAt: Date.UTC(2027, 1, 1),
      lastSyncedAt: Date.UTC(2026, 11, 20, 10),
      syncingSince: null,
    });
    expect(ids()).toEqual(['11', '10']); // newest first
    expect(s.posts[1]).toEqual({
      ...post({ id: '10', shortcode: 'code10', permalink: 'https://www.instagram.com/reel/code10/', caption: 'Hello' }),
      postedAt: Date.UTC(2026, 11, 2, 10, 0, 0, 500),
      thumbUrl: 'https://cloud.test/ig-thumbs/a1.jpg',
      views: 5000,
      reach: 4000,
      likes: 0,
      avgWatchMs: 7400,
      totalWatchMs: 37_000_000,
      skipRate: 31.5,
      statsAt: Date.UTC(2026, 11, 20, 9),
    });
    expect(s.posts[0]).toMatchObject({ ownerId: ALI, kind: 'image', gone: true, caption: '', follows: 3, profileVisits: 9, reposts: 1, note: 'before_professional', likes: null, thumbUrl: null });
  });

  it('nobody signed in: asks for nothing', async () => {
    signOut();
    await loadMetrics();
    expect(cloud.reads).toEqual([]);
    expect(state().loaded).toBe(false);
  });

  it('never connected: loaded, with no account', async () => {
    await loadMetrics();
    expect(state()).toMatchObject({ loaded: true, account: null, posts: [], error: null });
  });

  it('reads past the 1000-row limit', async () => {
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * MIN).toISOString();
    cloud.tables.ig_posts = Array.from({ length: 2300 }, (_, i) => postRow(ME, String(i), { posted_at: at(i) }));
    await loadMetrics();
    expect(cloud.reads.filter((r) => r.startsWith('ig_posts'))).toEqual(['ig_posts 0-999', 'ig_posts 1000-1999', 'ig_posts 2000-2999']);
    expect(state().posts).toHaveLength(2300);
    expect(new Set(ids()).size).toBe(2300);
    expect(ids()[0]).toBe('2299');
  });

  it('a failure halfway keeps the whole last copy, not half a list', async () => {
    cloud.tables.ig_posts = Array.from({ length: 1500 }, (_, i) => postRow(ME, String(i)));
    await loadMetrics();
    cloud.fail = { message: 'TypeError: Failed to fetch' };
    cloud.failFrom = 1000;
    await loadMetrics();
    expect(state().posts).toHaveLength(1500);
    expect(state().error).toBe('Can’t reach the server. Check your internet connection and try again.');
    cloud.fail = null;
    await loadMetrics();
    expect(state().error).toBeNull();
  });

  it('errors are in plain words', async () => {
    const cases: [{ message: string; code?: string }, RegExp][] = [
      [{ message: 'JWT expired', code: 'PGRST303' }, /sign-in has expired/],
      [{ message: 'permission denied for table ig_accounts', code: '42501' }, /sign-in has expired/],
      [{ message: "Could not find the table 'public.ig_posts' in the schema cache", code: 'PGRST205' }, /aren’t set up/],
      [{ message: 'canceling statement due to statement timeout', code: '57014' }, /^Couldn’t load your posts/],
    ];
    for (const [failure, says] of cases) {
      cloud.fail = failure;
      await loadMetrics();
      expect(state().error).toMatch(says);
      expect(state().loaded).toBe(false);
    }
  });

  it('calls at the same time share one run', async () => {
    cloud.tables.ig_posts = [postRow(ME, '1')];
    await Promise.all([loadMetrics(), loadMetrics(), loadMetrics()]);
    expect(cloud.reads).toHaveLength(2); // one read of each table
    await loadMetrics();
    expect(cloud.reads).toHaveLength(4);
  });

  it('a change that arrives during a load is not missed', async () => {
    cloud.tables.ig_posts = [postRow(ME, '1', { views: 1 })];
    const g = gate();
    cloud.gate = g.wait;
    const first = loadMetrics();
    await vi.waitFor(() => expect(cloud.reads).toHaveLength(2));
    cloud.tables.ig_posts = [postRow(ME, '1', { views: 2 })];
    const second = reloadMetrics();
    cloud.gate = null;
    g.open();
    await Promise.all([first, second]);
    expect(state().posts[0].views).toBe(2);
  });

  it('a post that did not change stays the same object', async () => {
    cloud.tables.ig_posts = [postRow(ME, '1', { views: 1 }), postRow(ME, '2', { views: 1 })];
    await loadMetrics();
    const before = state();
    await loadMetrics();
    expect(state().posts).toBe(before.posts);
    cloud.tables.ig_posts[1] = postRow(ME, '2', { views: 5 });
    await loadMetrics();
    expect(state().posts[0]).toBe(before.posts[0]);
    expect(state().posts[1]).not.toBe(before.posts[1]);
  });
});

describe('the numbers of the whole team', () => {
  const dayRow = (owner: string, day: string, more: Row = {}): Row => ({ owner_id: owner, day, views: 10, ...more });

  it('someone without a connection sees the admin’s account, posts, days and audience', async () => {
    cloud.tables = {
      ig_accounts: [accountRow(ALI, { username: 'ali' })],
      ig_posts: [postRow(ALI, '1')],
      ig_days: [dayRow(ALI, '2026-12-19', { followers: 200, new_followers: 3, profile_views: 0, link_taps: null }), dayRow(ALI, '2026-12-18')],
      ig_followers: [
        { owner_id: ALI, day: '2026-12-18', followers: 198 },
        { owner_id: ALI, day: '2026-12-19', followers: 999 },
        { owner_id: ALI, day: '2026-12-20', followers: 201 },
      ],
      ig_audience: [
        { owner_id: ALI, kind: 'gender', slices: [{ key: 'F', share: 40 }, { key: 'M', share: 60 }, { key: 'U', share: 0 }] },
        { owner_id: ALI, kind: 'city', slices: null },
      ],
    };
    await loadMetrics();
    const s = state();
    expect(s.account).toBeNull();
    expect(s.board).toMatchObject({ ownerId: ALI, username: 'ali' });
    // Instagram's own follower count comes first; the one this app noted down fills the gaps.
    expect(s.days.map((d) => [d.day, d.views, d.followers])).toEqual([
      ['2026-12-18', 10, 198],
      ['2026-12-19', 10, 200],
      ['2026-12-20', null, 201],
    ]);
    expect(s.days[1]).toMatchObject({ newFollowers: 3, profileViews: 0, linkTaps: null, reach: null });
    expect(s.audience).toEqual({ gender: [{ key: 'M', share: 60 }, { key: 'F', share: 40 }] });

    useMetrics.setState({ loaded: false, board: null, days: [], audience: null });
    cloud.fail = { message: 'Failed to fetch' };
    await loadMetrics(); // offline: from the copy on this device
    expect(state()).toMatchObject({ loaded: true, board: { username: 'ali' }, audience: { gender: [{ key: 'M' }, { key: 'F' }] } });
    expect(state().days).toHaveLength(3);
  });

  it('someone with an old connection of their own still sees the team’s account', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME, { status: 'disconnected' }), accountRow(ALI, { username: 'ali' })], ig_days: [dayRow(ME, '2026-12-18'), dayRow(ALI, '2026-12-19')] };
    await loadMetrics();
    expect(state()).toMatchObject({ account: { ownerId: ME, status: 'disconnected' }, board: { ownerId: ALI }, days: [{ day: '2026-12-19' }] });
    expect(await disconnectInstagram(true)).toBeNull();
    expect(state()).toMatchObject({ board: { ownerId: ALI }, days: [{ day: '2026-12-19' }] });
  });

  it('works on a database that doesn’t have the daily tables yet', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME)], ig_posts: [postRow(ME, '1')], ig_followers: [{ owner_id: ME, day: '2026-12-20', followers: 201 }] };
    cloud.absent = ['ig_days', 'ig_audience'];
    await loadMetrics();
    expect(state()).toMatchObject({ loaded: true, error: null, audience: null, days: [{ day: '2026-12-20', followers: 201, views: null }] });
  });

  it('any other trouble with them is an error, not an empty chart', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME)] };
    cloud.fail = { message: 'boom', code: 'XX000' };
    await loadMetrics();
    expect(state()).toMatchObject({ loaded: false, error: expect.stringMatching(/Couldn’t load/) });
  });

  it('erasing your own connection also takes the days and the audience away', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME)], ig_posts: [postRow(ME, '1')], ig_days: [dayRow(ME, '2026-12-19')], ig_audience: [{ owner_id: ME, kind: 'age', slices: [{ key: '18-24', share: 50 }] }] };
    await loadMetrics();
    expect(state().days).toHaveLength(1);
    cloud.reply = async () => {
      cloud.tables = {};
      return { data: { ok: true }, error: null };
    };
    expect(await disconnectInstagram(true)).toBeNull();
    expect(state()).toMatchObject({ account: null, board: null, posts: [], days: [], audience: null });
  });
});

describe('the copy on this device', () => {
  it('opens offline with the last numbers', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME)], ig_posts: [postRow(ME, '1', { views: 7 })] };
    await loadMetrics();
    useMetrics.setState({ loaded: false, account: null, posts: [] }); // the page was closed and opened again
    cloud.fail = { message: 'Failed to fetch' };
    await loadMetrics();
    expect(state()).toMatchObject({ loaded: true, account: { username: 'infin8' }, posts: [{ id: '1', views: 7 }] });
    expect(state().error).toMatch(/Can’t reach the server/);
  });

  it('is shown before the cloud answers', async () => {
    cloud.tables.ig_posts = [postRow(ME, '1')];
    await loadMetrics();
    useMetrics.setState({ loaded: false, posts: [] });
    const g = gate();
    cloud.gate = g.wait;
    const load = loadMetrics();
    await vi.waitFor(() => expect(state().loaded).toBe(true));
    expect(ids()).toEqual(['1']);
    g.open();
    await load;
  });

  it('never shows one account the numbers of another', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME)], ig_posts: [postRow(ME, '1')] };
    await loadMetrics();
    signIn(ALI); // straight to another account, without a sign-out in between
    cloud.fail = { message: 'Failed to fetch' };
    await loadMetrics();
    expect(state()).toMatchObject({ loaded: false, account: null, posts: [] });
  });

  it('goes away on sign-out, and when another account takes over this browser', async () => {
    await loadMetrics();
    expect(await copies()).toEqual([`metrics.copy:${ME}`]);
    signOut();
    expect(state()).toMatchObject({ loaded: false, account: null, posts: [], updating: false });
    await vi.waitFor(async () => expect(await copies()).toEqual([]));

    signIn(ME);
    await loadMetrics();
    signIn(ALI);
    clearMetrics();
    await vi.waitFor(async () => expect(await copies()).toEqual([]));
  });

  it('stays when the screen in front of the app only starts again', async () => {
    await loadMetrics();
    clearMetrics(); // still signed in (React runs effects twice in development)
    await new Promise((r) => setTimeout(r, 30));
    expect(await copies()).toEqual([`metrics.copy:${ME}`]);
  });

  it('leaves the other small records alone', async () => {
    await db.meta.put({ key: 'sync.owner', value: ME });
    await loadMetrics();
    signOut();
    await vi.waitFor(async () => expect(await copies()).toEqual([]));
    expect((await db.meta.get('sync.owner'))?.value).toBe(ME);
  });
});

describe('late replies', () => {
  it('are dropped after sign-out, and leave no copy behind', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME)], ig_posts: [postRow(ME, '1')] };
    const g = gate();
    cloud.gate = g.wait;
    const load = loadMetrics();
    await vi.waitFor(() => expect(cloud.reads).toHaveLength(2));
    signOut();
    g.open();
    await load;
    expect(state()).toMatchObject({ loaded: false, account: null, posts: [], error: null });
    expect(await copies()).toEqual([]);
  });

  it('an error that lands after sign-out says nothing', async () => {
    const g = gate();
    cloud.gate = g.wait;
    cloud.fail = { message: 'JWT expired' };
    const load = loadMetrics();
    await vi.waitFor(() => expect(cloud.reads).toHaveLength(2));
    signOut();
    g.open();
    await load;
    expect(state().error).toBeNull();
  });

  it('the next account loads its own, whatever the old load does', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME), accountRow(ALI, { username: 'ali' })], ig_posts: [postRow(ME, '1')] };
    const g = gate();
    cloud.gate = g.wait;
    const old = loadMetrics();
    await vi.waitFor(() => expect(cloud.reads).toHaveLength(2));
    signOut();
    signIn(ALI);
    cloud.gate = null;
    cloud.tables.ig_posts = [];
    await loadMetrics();
    expect(state()).toMatchObject({ account: { username: 'ali' }, posts: [] });
    g.open();
    await old;
    expect(state()).toMatchObject({ account: { username: 'ali' }, posts: [] });
    expect(await copies()).toEqual([`metrics.copy:${ALI}`]);
  });

  it('signing out and in again as the same person starts over', async () => {
    cloud.tables.ig_posts = [postRow(ME, 'old')];
    const g = gate();
    cloud.gate = g.wait;
    const old = loadMetrics();
    await vi.waitFor(() => expect(cloud.reads).toHaveLength(2));
    signOut();
    signIn(ME);
    cloud.gate = null;
    cloud.tables.ig_posts = [postRow(ME, 'new')];
    await loadMetrics();
    g.open();
    await old;
    expect(ids()).toEqual(['new']);
  });

  it('an action that answers after sign-out changes nothing', async () => {
    const g = gate();
    cloud.reply = async () => (await g.wait, { data: { ok: true }, error: null });
    const connecting = connectInstagram('EAAtoken');
    expect(state().updating).toBe(true);
    signOut();
    g.open();
    await connecting;
    expect(cloud.reads).toEqual([]);
    expect(state().updating).toBe(false);
  });
});

/* --------------------------------- updating --------------------------------- */

describe('updating', () => {
  const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
  const ago = (t: number) => new Date(Date.now() - t).toISOString();

  it('is on while an update runs, off when it is done', async () => {
    cloud.tables.ig_accounts = [accountRow(ME, { syncing_since: ago(MIN) })];
    await loadMetrics();
    expect(state().updating).toBe(true);
    cloud.tables.ig_accounts = [accountRow(ME, { syncing_since: null, last_synced_at: ago(0) })];
    await reloadMetrics();
    expect(state().updating).toBe(false);
  });

  it('is off for an update that died, and for a disconnected account', async () => {
    cloud.tables.ig_accounts = [accountRow(ME, { syncing_since: ago(4 * MIN) })];
    await loadMetrics();
    expect(state().updating).toBe(false);
    cloud.tables.ig_accounts = [accountRow(ME, { syncing_since: ago(MIN), status: 'disconnected' })];
    await loadMetrics();
    expect(state().updating).toBe(false);
  });

  it('ends by itself when the update dies, even offline', async () => {
    fake();
    cloud.tables.ig_accounts = [accountRow(ME, { syncing_since: ago(MIN) })];
    await loadMetrics();
    cloud.fail = { message: 'Failed to fetch' };
    await vi.advanceTimersByTimeAsync(MIN);
    expect(state().updating).toBe(true);
    await vi.advanceTimersByTimeAsync(MIN + 1000);
    expect(state().updating).toBe(false);
  });

  it('ends after 3 minutes even when this device’s clock is an hour behind', async () => {
    fake();
    cloud.tables.ig_accounts = [accountRow(ME, { syncing_since: ago(-60 * MIN) })];
    await loadMetrics();
    expect(state().updating).toBe(true);
    await vi.advanceTimersByTimeAsync(3 * MIN + 1000);
    expect(state().updating).toBe(false);
  });

  it('looks again by itself, so a missed message does not matter', async () => {
    fake();
    cloud.tables.ig_accounts = [accountRow(ME, { syncing_since: ago(1000) })];
    await loadMetrics();
    cloud.tables = { ig_accounts: [accountRow(ME, { last_synced_at: ago(0) })], ig_posts: [postRow(ME, '1')] };
    await vi.advanceTimersByTimeAsync(16_000);
    await vi.waitFor(() => expect(ids()).toEqual(['1']));
    expect(state().updating).toBe(false);
    const reads = cloud.reads.length;
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(cloud.reads).toHaveLength(reads); // and then it stops looking
  });

  it('stays on after asking for fresh numbers until they are in', async () => {
    fake();
    cloud.tables.ig_accounts = [accountRow(ME)];
    await loadMetrics();
    expect(await refreshMetrics()).toBeNull(); // answered at once; the update itself starts a moment later
    expect(state().updating).toBe(true);
    cloud.tables.ig_accounts = [accountRow(ME, { last_synced_at: ago(0) })];
    await reloadMetrics();
    expect(state().updating).toBe(false);
  });

  it('…and ends if they never come', async () => {
    fake();
    cloud.tables.ig_accounts = [accountRow(ME)];
    await loadMetrics();
    await refreshMetrics();
    await vi.advanceTimersByTimeAsync(3 * MIN + 1000);
    expect(state().updating).toBe(false);
  });

  it('is on while one post is read, and off after', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME)], ig_posts: [postRow(ME, '1', { views: 1 })] };
    await loadMetrics();
    const g = gate();
    cloud.reply = async () => {
      await g.wait;
      cloud.tables.ig_posts = [postRow(ME, '1', { views: 2 })];
      return { data: { ok: true }, error: null };
    };
    const refresh = refreshMetrics('1');
    expect(state().updating).toBe(true);
    g.open();
    expect(await refresh).toBeNull();
    expect(state().posts[0].views).toBe(2); // the new number is there when the call returns
    expect(state().updating).toBe(false);
  });
});

/* ---------------------------------- actions ---------------------------------- */

/** How supabase-js reports a reply that isn't 2xx: the function's own JSON is in `context`. */
const httpError = (status: number, body: unknown): { data: null; error: Failure } => ({
  data: null,
  error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: new Response(JSON.stringify(body), { status }) },
});

describe('actions', () => {
  it('connect sends the token once and keeps it nowhere', async () => {
    const TOKEN = 'EAAsecretsecret';
    cloud.reply = async () => {
      cloud.tables.ig_accounts = [accountRow(ME)];
      return { data: { ok: true, username: 'infin8' }, error: null };
    };
    const log = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m));
    expect(await connectInstagram(`  ${TOKEN}\n`, ' 178414 ')).toEqual({ ok: true });
    expect(cloud.calls).toEqual([{ name: 'instagram', body: { action: 'connect', token: TOKEN, igId: '178414' } }]);
    expect(state().account?.username).toBe('infin8');
    expect(JSON.stringify(state())).not.toContain(TOKEN);
    for (const t of db.tables) expect(JSON.stringify(await t.toArray())).not.toContain(TOKEN);
    for (const spy of log) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('connect passes on why it failed, with the accounts to pick from', async () => {
    const accounts = [
      { id: '1', username: 'a' },
      { id: '2', username: 'b' },
    ];
    cloud.reply = async () => httpError(400, { error: 'Which account?', code: 'pick_account', accounts });
    expect(await connectInstagram('EAAx')).toEqual({ ok: false, error: 'Which account?', code: 'pick_account', accounts });
    expect(cloud.calls[0].body).toEqual({ action: 'connect', token: 'EAAx' });
    cloud.reply = async () => httpError(400, { error: 'Something new', code: 'unheard_of' });
    expect(await connectInstagram('EAAx')).toEqual({ ok: false, error: 'Something new', code: 'other' });
    expect(state().updating).toBe(false);
  });

  it('failures without a message of their own are still plain', async () => {
    cloud.reply = async () => ({ data: null, error: { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function', context: new TypeError('x') } });
    expect(await refreshMetrics()).toBe('Can’t reach the server. Check your internet connection and try again.');
    cloud.reply = async () => ({ data: null, error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: new Response('<html>', { status: 546 }) } });
    expect(await refreshMetrics('1')).toBe('Something went wrong. Please try again.');
    cloud.reply = async () => {
      throw new Error('boom');
    };
    expect(await disconnectInstagram(false)).toBe('Something went wrong. Please try again.');
    expect((await connectInstagram('EAAx')).ok).toBe(false);
    expect(state().updating).toBe(false);
  });

  it('refresh: everything, or one post, with the function’s own message', async () => {
    await refreshMetrics();
    await refreshMetrics('42');
    expect(cloud.calls.map((c) => c.body)).toEqual([{ action: 'refresh' }, { action: 'refresh', postId: '42' }]);
    cloud.reply = async () => httpError(429, { error: 'Just updated. Try again in a minute.' });
    expect(await refreshMetrics()).toBe('Just updated. Try again in a minute.');
  });

  it('disconnect keeps the posts; with erase, your own are gone at once, also from this device', async () => {
    cloud.tables = { ig_accounts: [accountRow(ME)], ig_posts: [postRow(ME, '1'), postRow(ALI, '2')] };
    await loadMetrics();
    cloud.fail = { message: 'Failed to fetch' }; // the connection drops right after
    expect(await disconnectInstagram(false)).toBeNull();
    expect(state().account?.status).toBe('disconnected');
    expect(state().posts).toHaveLength(2);
    expect(await disconnectInstagram(true)).toBeNull();
    expect(cloud.calls.map((c) => c.body)).toEqual([
      { action: 'disconnect', erase: false },
      { action: 'disconnect', erase: true },
    ]);
    expect(state().account).toBeNull();
    expect(ids()).toEqual(['2']); // a teammate's post isn't yours to erase
    const saved = (await db.meta.get(`metrics.copy:${ME}`))?.value as { posts: IgPost[]; account: unknown };
    expect(saved.account).toBeNull();
    expect(saved.posts.map((p) => p.id)).toEqual(['2']);
  });

  it('nothing is called when nobody is signed in', async () => {
    signOut();
    expect((await connectInstagram('EAAx')).ok).toBe(false);
    expect(await refreshMetrics()).toBeTruthy();
    expect(await disconnectInstagram(true)).toBeTruthy();
    expect(await loadHistory(post())).toEqual([]);
    expect(cloud.calls).toEqual([]);
    expect(cloud.reads).toEqual([]);
  });
});

describe('loadHistory', () => {
  const stat = (at: string, views: number, more: Row = {}): Row => ({ owner_id: ME, post_id: '1', at, ...NO_STATS, views, ...more });

  it('oldest first, only this post, ending with its latest numbers', async () => {
    cloud.tables.ig_post_stats = [
      stat('2026-12-02T10:00:00+00:00', 200),
      stat('2026-12-01T10:00:00+00:00', 100),
      stat('2026-12-01T12:00:00+00:00', 9, { post_id: '2' }),
      stat('2026-12-01T12:00:00+00:00', 9, { owner_id: ALI }),
    ];
    const statsAt = Date.UTC(2026, 11, 5);
    const points = await loadHistory(post({ views: 200, statsAt }));
    expect(points.map((p) => [p.at, p.views])).toEqual([
      [Date.UTC(2026, 11, 1, 10), 100],
      [Date.UTC(2026, 11, 2, 10), 200],
      [statsAt, 200],
    ]);
    expect(Object.keys(points[2]).sort()).toEqual(Object.keys(points[0]).sort());
  });

  it('does not repeat the last moment, and is empty for a post without numbers', async () => {
    cloud.tables.ig_post_stats = [stat('2026-12-02T10:00:00+00:00', 200)];
    expect(await loadHistory(post({ views: 200, statsAt: Date.UTC(2026, 11, 2, 10) }))).toHaveLength(1);
    cloud.tables.ig_post_stats = [];
    expect(await loadHistory(post({ statsAt: Date.UTC(2026, 11, 2) }))).toEqual([]);
    expect(await loadHistory(post())).toEqual([]);
  });

  it('fails in plain words', async () => {
    cloud.fail = { message: 'Failed to fetch' };
    await expect(loadHistory(post())).rejects.toThrow('Can’t reach the server.');
    cloud.fail = { message: 'relation blah', code: 'XX000' };
    await expect(loadHistory(post())).rejects.toThrow('Couldn’t load this post’s numbers over time.');
  });
});

/* ----------------------------------- pings ----------------------------------- */

describe('the metrics ping', () => {
  it('reloads the numbers and starts no sync of the records', async () => {
    (globalThis as { window?: unknown }).window ??= new EventTarget();
    (globalThis as { document?: unknown }).document ??= Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    let pulls = 0;
    const server: SyncServer = {
      push: async () => ({ kept: [], refused: [] }),
      pull: async () => (pulls++, []),
      shares: async () => [],
      pullSpace: async () => [],
      spaceIndex: async () => [],
    };
    const onMetricsChanged = vi.fn();
    let h: PingHandlers | null = null;
    startSync(server, { refreshSession: async () => true, onMetricsChanged, listen: (handlers) => ((h = handlers), () => {}) });
    await vi.waitFor(() => expect(pulls).toBe(1));
    h!.onPing('metrics');
    expect(onMetricsChanged).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 1500)); // longer than a ping waits before it downloads
    expect(pulls).toBe(1);
    h!.onReady(); // listening again: numbers may have changed in between, and so may the records
    expect(onMetricsChanged).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(pulls).toBe(2), { timeout: 3000 });
    stopSync();
    h!.onPing('metrics');
    expect(onMetricsChanged).toHaveBeenCalledTimes(2);
  });
});

/* ---------------------------- posts and documents ---------------------------- */

const LINK = 'https://www.instagram.com/some.user/reel/DAbc_1-x/?igsh=1';

/** The parts of the workspace the matching uses, built the way workspace.tsx does. */
async function workspace(): Promise<Workspace> {
  const [spaces, docs, shares] = await Promise.all([db.spaces.toArray(), db.docs.toArray(), db.shares.toArray()]);
  const shared = new Map(shares.map((s) => [s.spaceId, s]));
  const live = new Set(spaces.filter((s) => !s.deletedAt).map((s) => s.id));
  return {
    docs: docs.filter((d) => !d.deletedAt && live.has(d.spaceId)),
    docById: new Map(docs.map((d) => [d.id, d])),
    canEdit: (id: string) => shared.get(id)?.role !== 'viewer',
    ownerOf: (id: string) => shared.get(id)?.ownerId ?? 'me',
  } as unknown as Workspace;
}

const mine = async () => repo.createSpace({ name: 'Mine' });
async function fromAli(): Promise<Space> {
  const space = await repo.createSpace({ name: 'Ali’s' });
  await db.shares.put({ spaceId: space.id, ownerId: ALI, ownerName: 'Ali', role: 'editor' });
  return space;
}
const docIn = async (space: Space, patch: Partial<Doc> = {}): Promise<Doc> => {
  const doc = await repo.createDoc({ spaceId: space.id, title: 'Script' });
  await db.docs.update(doc.id, patch);
  return (await db.docs.get(doc.id))!;
};

describe('a document and its post', () => {
  it('are matched by the code in the link, whatever form it has', async () => {
    const doc = await docIn(await mine(), { postUrl: LINK });
    const ws = await workspace();
    const p = post();
    expect(postForDoc(doc, [post({ id: '9', shortcode: 'other' }), p], ws)).toBe(p);
    expect(docForPost(p, ws)?.id).toBe(doc.id);
    expect(postForDoc(doc, [post({ shortcode: 'dabc_1-x' })], ws)).toBeNull(); // codes are case-sensitive
    expect(postForDoc({ ...doc, postUrl: '' }, [p], ws)).toBeNull();
    expect(postForDoc({ ...doc, postUrl: 'https://x.com/a/status/1' }, [p], ws)).toBeNull();
    expect(docForPost(post({ shortcode: 'other' }), ws)).toBeNull();
  });

  it('are matched only within one owner', async () => {
    const own = await docIn(await mine(), { postUrl: LINK });
    const theirs = await docIn(await fromAli(), { postUrl: LINK });
    const ws = await workspace();
    const myPost = post();
    const aliPost = post({ ownerId: ALI, id: '2' });
    expect(postForDoc(own, [aliPost], ws)).toBeNull();
    expect(postForDoc(theirs, [myPost], ws)).toBeNull();
    expect(postForDoc(own, [aliPost, myPost], ws)).toBe(myPost);
    expect(postForDoc(theirs, [aliPost, myPost], ws)).toBe(aliPost);
    expect(docForPost(myPost, ws)?.id).toBe(own.id);
    expect(docForPost(aliPost, ws)?.id).toBe(theirs.id);
    expect(docForPost(post({ ownerId: 'someone-else' }), ws)).toBeNull();
  });

  it('a post of the team’s account also belongs to a teammate’s script', async () => {
    cloud.tables = { ig_accounts: [accountRow(ALI)], ig_posts: [postRow(ALI, '2', { shortcode: 'DAbc_1-x' })] };
    await loadMetrics();
    const own = await docIn(await mine(), { postUrl: LINK });
    const [aliPost] = state().posts;
    const ws = await workspace();
    expect(postForDoc(own, state().posts, ws)).toBe(aliPost);
    expect(docForPost(aliPost, ws)?.id).toBe(own.id);
    const theirs = await docIn(await fromAli(), { postUrl: LINK, updatedAt: 1 });
    expect(docForPost(aliPost, await workspace())?.id).toBe(theirs.id); // the owner's own script comes first
    await linkDocToPost(own.id, aliPost, await workspace()); // and can be linked by hand
  });

  it('a trashed document, or one in a trashed space, is not linked', async () => {
    const doc = await docIn(await mine(), { postUrl: LINK, deletedAt: 5 });
    const gone = await mine();
    await docIn(gone, { postUrl: LINK });
    await db.spaces.update(gone.id, { deletedAt: 5 });
    const ws = await workspace();
    expect(docForPost(post(), ws)).toBeNull();
    expect(postForDoc(doc, [post()], ws)).toBeNull();
  });

  it('the most recently edited document wins', async () => {
    const space = await mine();
    await docIn(space, { postUrl: LINK, updatedAt: 10 });
    const newest = await docIn(space, { postUrl: 'instagram.com/p/DAbc_1-x', updatedAt: 30 });
    await docIn(space, { postUrl: LINK, updatedAt: 20 });
    expect(docForPost(post(), await workspace())?.id).toBe(newest.id);
  });

  it('linking marks it posted when it went out, and keeps the rest', async () => {
    const doc = await docIn(await mine(), { platforms: ['linkedin', 'x'], metrics: { views: 12, saves: 1 }, tags: ['hook'], status: 'drafting', publishDate: '2026-01-01', publishTime: '08:00' });
    const p = post({ postedAt: new Date(2026, 11, 3, 9, 5, 59).getTime() });
    await linkDocToPost(doc.id, p, await workspace());
    const after = (await db.docs.get(doc.id))!;
    expect(after).toMatchObject({
      postUrl: p.permalink,
      status: 'posted',
      publishDate: '2026-12-03',
      publishTime: '09:05',
      platforms: ['linkedin', 'x', 'instagram'],
      metrics: { views: 12, saves: 1 },
      tags: ['hook'],
      title: 'Script',
    });
    expect(docForPost(p, await workspace())?.id).toBe(doc.id);
    await linkDocToPost(doc.id, p, await workspace());
    expect((await db.docs.get(doc.id))!.platforms).toEqual(['linkedin', 'x', 'instagram']); // once

    await unlinkDoc(doc.id);
    expect(await db.docs.get(doc.id)).toMatchObject({ postUrl: '', status: 'posted', publishDate: '2026-12-03', platforms: ['linkedin', 'x', 'instagram'], metrics: { views: 12, saves: 1 } });
    expect(docForPost(p, await workspace())).toBeNull();
  });

  it('linking goes to the cloud like any other edit', async () => {
    const doc = await docIn(await mine());
    await db.outbox.clear();
    await linkDocToPost(doc.id, post(), await workspace());
    expect((await db.outbox.toArray()).map((e) => e.key)).toEqual([`doc:${doc.id}`]);
  });

  it('a permalink without the code still gives a link that is found again', async () => {
    const doc = await docIn(await mine());
    const p = post({ permalink: '' });
    await linkDocToPost(doc.id, p, await workspace());
    expect((await db.docs.get(doc.id))!.postUrl).toBe('https://www.instagram.com/p/DAbc_1-x/');
  });

  it('refuses view-only spaces, other owners, and documents that are gone', async () => {
    const aliPost = post({ ownerId: ALI });
    const readOnly = await docIn(await fromAli(), { postUrl: LINK });
    await db.shares.update(readOnly.spaceId, { role: 'viewer' });
    const editable = await docIn(await fromAli());
    const own = await docIn(await mine());
    const trashed = await docIn(await mine(), { deletedAt: 5 });
    const ws = await workspace();
    await expect(linkDocToPost(readOnly.id, aliPost, ws)).rejects.toThrow(VIEW_ONLY);
    await expect(unlinkDoc(readOnly.id)).rejects.toThrow(VIEW_ONLY);
    await expect(linkDocToPost(own.id, aliPost, ws)).rejects.toThrow(/same person/);
    await expect(linkDocToPost(editable.id, post(), ws)).rejects.toThrow(RepoError);
    await expect(linkDocToPost(trashed.id, post(), ws)).rejects.toThrow(RepoError);
    await expect(linkDocToPost('nope', post(), ws)).rejects.toThrow(RepoError);
    expect((await db.docs.get(own.id))!.postUrl).toBe('');
    expect((await db.docs.get(readOnly.id))!.postUrl).toBe(LINK);
    await linkDocToPost(editable.id, aliPost, ws); // an editor may link the owner's post
    expect((await db.docs.get(editable.id))!.status).toBe('posted');
  });
});
