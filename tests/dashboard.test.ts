import { describe, expect, it } from 'vitest';
import { byKind, changeLabel, changeSaid, dayValue, interactionMix, lastDay, metaToday, periods, postsIn, series, topPosts } from '../src/metrics/dashboard';
import { bestOf } from '../src/metrics/dash/BestPosts';
import { marksIn, periodLine, readings } from '../src/metrics/dash/readings';
import type { IgDay, IgPost } from '../src/metrics/types';

const day = (iso: string, more: Partial<IgDay> = {}): IgDay => ({
  day: iso,
  views: null,
  viewers: null,
  reach: null,
  followers: null,
  newFollowers: null,
  likes: null,
  comments: null,
  shares: null,
  saves: null,
  reposts: null,
  interactions: null,
  profileViews: null,
  linkTaps: null,
  ...more,
});
/** `n` days in a row ending on 2026-12-21, built from how many days ago each one is. */
const row = (n: number, of: (ago: number) => Partial<IgDay>) =>
  Array.from({ length: n }, (_, i) => {
    const ago = n - 1 - i;
    return day(new Date(Date.UTC(2026, 11, 21) - ago * 86_400_000).toISOString().slice(0, 10), of(ago));
  });
/** 22 December, noon in California. */
const NOW = Date.UTC(2026, 11, 22, 20);

const post = (more: Partial<IgPost>): IgPost => ({
  ownerId: 'me', id: '1', shortcode: 'a', permalink: '', kind: 'reel', caption: '', postedAt: new Date(2026, 11, 20, 12).getTime(), thumbUrl: null, gone: false,
  views: null, reach: null, likes: null, comments: null, shares: null, saves: null, avgWatchMs: null, totalWatchMs: null,
  skipRate: null, reposts: null, follows: null, profileVisits: null, statsAt: null, note: null, ...more,
});

describe('periods', () => {
  it('end on the last day, both ends included, and the one before touches it', () => {
    expect(periods(7, '2026-12-21')).toEqual({ now: { from: '2026-12-15', to: '2026-12-21', days: 7 }, before: { from: '2026-12-08', to: '2026-12-14', days: 7 } });
    expect(periods(30, '2027-01-10').now.from).toBe('2026-12-12'); // over the new year
    expect(periods(7, '2026-11-04').now.from).toBe('2026-10-29'); // over a clock change
  });

  it('Meta’s day is California’s', () => {
    expect(metaToday(Date.UTC(2026, 11, 22, 7, 59))).toBe('2026-12-21');
    expect(metaToday(Date.UTC(2026, 11, 22, 8))).toBe('2026-12-22');
    expect(metaToday(Date.UTC(2026, 6, 1, 6, 59))).toBe('2026-06-30'); // summer time
  });

  it('never end on a day that isn’t over, nor on an empty one', () => {
    const days = [day('2026-12-20', { views: 5 }), day('2026-12-21', { followers: 9 }), day('2026-12-22', { views: 1 }), day('2026-12-23', { followers: 9 })];
    expect(lastDay(days, NOW)).toBe('2026-12-20'); // followers are a day ahead of the views
    expect(lastDay([day('2026-12-20', { reach: 5 }), day('2026-12-21', { followers: 9 })], NOW)).toBe('2026-12-21');
    expect(lastDay([day('2026-12-20'), day('2026-12-22', { views: 1 })], NOW)).toBeNull();
    expect(lastDay([], NOW)).toBeNull();
  });
});

describe('series', () => {
  it('adds views up and compares them with the days before', () => {
    const s = series(row(14, (ago) => ({ views: ago < 7 ? 120 : 100 })), 'views', 7, NOW)!;
    expect(s).toMatchObject({ total: 840, was: 700, missing: 0, now: { from: '2026-12-15' } });
    expect(s.change).toBeCloseTo(20);
    expect(s.points).toHaveLength(7);
    expect(s.points[0]).toEqual({ from: '2026-12-15', to: '2026-12-15', value: 120, before: 100 });
  });

  it('accounts reached is a normal day, never a sum; viewers go before reach', () => {
    const s = series(row(7, (ago) => ({ reach: 50, viewers: ago === 0 ? 120 : null })), 'reached', 7, NOW)!;
    expect(s.total).toBe(60);
    expect(dayValue(day('x', { reach: 5, viewers: 0 }), 'reached')).toBe(0);
  });

  it('followers: where it ended, against where the period before ended', () => {
    const s = series(row(14, (ago) => ({ followers: 215 - ago })), 'followers', 7, NOW)!;
    expect(s).toMatchObject({ total: 215, was: 208, change: 7 });
    // One known day in the period before is enough for a level.
    expect(series([day('2026-12-10', { followers: 200 }), day('2026-12-21', { followers: 215 })], 'followers', 7, NOW)).toMatchObject({ was: 200, change: 15, missing: 6 });
  });

  it('engagement is all interactions over all views, not a mean of days', () => {
    const s = series([day('2026-12-20', { views: 1000, interactions: 10 }), day('2026-12-21', { views: 10, interactions: 5 }), day('2026-12-19', { views: 5000 })], 'engagement', 7, NOW)!;
    expect(s.total).toBeCloseTo((15 / 1010) * 100);
    expect(dayValue(day('x', { views: 0, interactions: 0 }), 'engagement')).toBeNull();
  });

  it('engagement: a day with next to no views has none, but Instagram did give its numbers', () => {
    const s = series(row(14, (ago) => (ago === 2 ? { views: 0, interactions: 0 } : ago === 4 ? { views: 1, interactions: 4 } : { views: 100, interactions: ago < 7 ? 6 : 5 })), 'engagement', 7, NOW)!;
    expect(s).toMatchObject({ missing: 0 });
    expect(s.points.map((p) => [p.value, p.quiet])).toEqual([[6, undefined], [6, undefined], [null, true], [6, undefined], [null, true], [6, undefined], [6, undefined]]);
    expect(s.total).toBeCloseTo((34 / 501) * 100);
    expect(s.was).toBeCloseTo(5); // so it is compared
    // No views at all: nothing to tell, and nothing missing.
    expect(series(row(7, () => ({ views: 0, interactions: 0 })), 'engagement', 7, NOW)).toMatchObject({ total: null, missing: 0 });
    // Really without a number.
    const gap = series(row(7, (ago) => (ago === 3 ? { views: 100 } : { views: 100, interactions: 1 })), 'engagement', 7, NOW)!;
    expect(gap.missing).toBe(1);
    expect(gap.points[3]).toEqual({ from: '2026-12-18', to: '2026-12-18', value: null, before: null });
  });

  it('a missing day is a gap, not a zero, and is counted', () => {
    const s = series(row(7, (ago) => (ago === 3 ? {} : { views: 10 })), 'views', 7, NOW)!;
    expect(s.points[3].value).toBeNull();
    expect(s).toMatchObject({ total: 60, missing: 1 });
    const zero = series(row(7, () => ({ views: 0 })), 'views', 7, NOW)!;
    expect(zero).toMatchObject({ total: 0, missing: 0 });
  });

  it('isn’t compared when either period is only partly known, or the one before was 0', () => {
    expect(series(row(14, (ago) => (ago === 3 ? {} : { views: 10 })), 'views', 7, NOW)).toMatchObject({ total: 60, was: null, change: null });
    expect(series(row(10, () => ({ views: 10 })), 'views', 7, NOW)).toMatchObject({ was: null, change: null });
    // One gap in a month is fair enough.
    expect(series(row(60, (ago) => (ago === 3 ? {} : { views: 10 })), 'views', 30, NOW)).toMatchObject({ total: 290, was: 300 });
    expect(series(row(14, (ago) => ({ views: ago < 7 ? 5 : 0 })), 'views', 7, NOW)).toMatchObject({ was: 0, change: null });
  });

  it('a number nobody has is null all the way', () => {
    expect(series(row(7, () => ({ views: 1 })), 'profileViews', 7, NOW)).toMatchObject({ total: null, was: null, change: null, missing: 7 });
    expect(series([], 'views', 7, NOW)).toBeNull();
  });

  it('12 months come in weeks counted from the end, and lose no day', () => {
    const s = series(row(365, () => ({ views: 1 })), 'views', 365, NOW)!;
    expect(s.points).toHaveLength(52); // all of them whole: 364 days
    expect(s.points.at(-1)).toMatchObject({ from: '2026-12-15', to: '2026-12-21', value: 7 });
    expect(s.points[0]).toMatchObject({ from: s.now.from, value: 7 });
    expect(s).toMatchObject({ total: 364, missing: 0, now: { from: '2025-12-23', days: 364 }, before: { to: '2025-12-22' } });
    expect(s.points.reduce((n, p) => n + p.value!, 0)).toBe(364);
  });
});

describe('changeLabel', () => {
  it.each([
    ['views', 12.4, '+12%'],
    ['views', -3.2, '−3%'],
    ['views', 0.2, 'no change'],
    ['views', 1500, '+1,500%'],
    ['followers', 8, '+8'],
    ['followers', -1, '−1'],
    ['followers', 0, 'no change'],
    ['engagement', 0.44, '+0.4 points'],
    ['engagement', -2, '−2.0 points'],
    ['engagement', 0.02, 'no change'],
  ] as const)('%s %s: %s', (metric, change, label) => expect(changeLabel(metric, change)).toBe(label));
  it('says nothing when it can’t be told', () => expect(changeLabel('views', null)).toBeNull());
});

describe('changeSaid', () => {
  const said = (now: number, before: number, metric: 'views' | 'reached' = 'views') => changeSaid(series(row(14, (ago) => ({ [metric === 'views' ? 'views' : 'reach']: ago < 7 ? now : before })), metric, 7, NOW)!);
  it('in percent when there was enough before', () => {
    expect(said(120, 100)).toEqual({ label: '+20%', way: 'up' });
    expect(said(50, 100)).toEqual({ label: '−50%', way: 'down' });
    expect(said(100, 100)).toEqual({ label: 'no change', way: null });
  });
  it('against next to nothing: what it was', () => {
    expect(said(127, 1)).toEqual({ label: 'was 7', way: 'up' });
    expect(said(127, 0)).toEqual({ label: 'was 0', way: 'up' });
    expect(said(5000, 20)).toEqual({ label: 'was 140', way: 'up' });
    expect(said(1, 2, 'reached')).toEqual({ label: 'was 2', way: 'down' });
    expect(said(0, 0)).toEqual({ label: 'no change', way: null });
  });
  it('nothing when it can’t be told', () => {
    expect(changeSaid(series(row(7, () => ({ views: 5 })), 'views', 7, NOW)!)).toBeNull();
  });
});

describe('the line above the tiles', () => {
  const recent = (n: number, more: (ago: number) => Partial<IgDay> = () => ({})) => {
    // `readings` goes by the real clock: the last whole day is yesterday.
    const end = Date.parse(metaToday()) - 86_400_000;
    return Array.from({ length: n }, (_, i) => day(new Date(end - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10), { views: 100, followers: 200, ...more(n - 1 - i) }));
  };
  const line = (days: IgDay[], range: 30 | 90) => periodLine(readings(days, range)!, range, '2999-01-01');
  it('says what it is compared with, only when it is', () => {
    expect(line(recent(60), 30)).toMatch(/latest full day Instagram has numbers for · compared with the 30 days before$/);
    // Followers alone can be compared then.
    expect(line(recent(110), 90)).toMatch(/ · too few days before that to compare with yet$/);
    expect(line(recent(20), 30)).toMatch(/ · 20 of 30 days so far$/);
  });
});

describe('best posts', () => {
  const [a, b, c] = [post({ id: 'a', views: 10, saves: 0, avgWatchMs: 9000 }), post({ id: 'b', views: 20, saves: 2 }), post({ id: 'c', kind: 'carousel', views: null, saves: 0 })];
  const best = (posts: IgPost[], sort: 'views' | 'saves' | 'watch') => { const r = bestOf(posts, sort); return [r.by, ...r.top.map((t) => `${t.post.id}:${t.value}`)]; };
  it('by the chosen number, without the ones that have none of it', () => {
    expect(best([a, b, c], 'saves')).toEqual(['saves', 'b:2']);
    expect(best([a, b, c], 'watch')).toEqual(['watch', 'a:9000']);
    expect(best([a, c], 'saves')).toEqual(['saves']);
  });
  it('one post alone is shown with its views, whatever is chosen', () => {
    expect(best([b], 'watch')).toEqual(['views', 'b:20']);
    expect(best([c], 'saves')).toEqual(['views', 'c:null']);
  });
});

describe('posts', () => {
  const at = (d: number, h = 12) => new Date(2026, 11, d, h).getTime();
  const posts = [
    post({ id: 'a', postedAt: at(20), views: 100, likes: 8, comments: 1, shares: 1, saves: 0, avgWatchMs: 9000 }),
    post({ id: 'b', postedAt: at(14, 0), views: 900, likes: 9, comments: 0, shares: 0, saves: 0 }),
    post({ id: 'c', postedAt: at(13, 23), views: 5000 }),
    post({ id: 'd', postedAt: at(19), views: 9999, gone: true }),
    post({ id: 'e', kind: 'carousel', postedAt: at(18), likes: 3 }),
  ];
  const ids = (list: IgPost[]) => list.map((p) => p.id);

  it('of a period: by day on this device, newest first, without deleted ones', () => {
    expect(ids(postsIn(posts, 7, '2026-12-20'))).toEqual(['a', 'e', 'b']);
  });

  it('on the chart: on Meta’s day, where its first views are counted', () => {
    const marks = marksIn(
      [
        post({ id: 'late', caption: 'Late', postedAt: Date.UTC(2026, 11, 21, 8) }), // midnight in California
        post({ id: 'early', caption: 'Early', postedAt: Date.UTC(2026, 11, 21, 7, 59) }),
        post({ id: 'after', postedAt: Date.UTC(2026, 11, 22, 8) }),
        post({ id: 'gone', postedAt: Date.UTC(2026, 11, 21, 8), gone: true }),
      ],
      { from: '2026-12-15', to: '2026-12-21', days: 7 },
    );
    expect(marks.map((m) => [m.day, m.label, m.href])).toEqual([['2026-12-20', 'Early', '#post-early'], ['2026-12-21', 'Late', '#post-late']]);
  });

  it('best first, only those with the number', () => {
    expect(ids(topPosts(postsIn(posts, 30, '2026-12-20'), 'views').map((t) => t.post))).toEqual(['c', 'b', 'a']);
    expect(topPosts(posts, 'engagement', 1)[0]).toMatchObject({ post: { id: 'a' }, value: 10 });
    expect(ids(topPosts(posts, 'watch').map((t) => t.post))).toEqual(['a']);
  });

  it('kinds: the average post of each', () => {
    expect(byKind(postsIn(posts, 7, '2026-12-20'))).toEqual([
      { kind: 'reel', posts: 2, views: 500, engagement: 5.5 },
      { kind: 'carousel', posts: 1, views: null, engagement: null },
    ]);
  });

  it('what people do, as parts of a whole', () => {
    const mix = interactionMix(posts.slice(0, 2));
    expect(mix.map((m) => [m.key, m.count])).toEqual([['likes', 17], ['comments', 1], ['shares', 1], ['saves', 0], ['reposts', 0]]);
    expect(mix.reduce((n, m) => n + m.share, 0)).toBeCloseTo(100);
    expect(interactionMix([post({})])).toEqual([]);
  });
});
