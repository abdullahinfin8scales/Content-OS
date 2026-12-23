/**
 * The arithmetic behind the dashboard: which days a period covers, what a number
 * comes to over it, and how it did against the period before. No React here.
 *
 * Meta counts in its own days (US Pacific time) and can be up to 48 hours late.
 * So a period ends at the last whole day there are numbers for, not at today (half a
 * day next to whole ones always looks like a drop), and a missing number stays
 * missing: it is never a 0 and never makes a total look smaller without saying so.
 */
import { addDays, parseISODate, toISODate } from '../lib/dates';
import { compactNumber, engagementRate, fullNumber, percentLabel } from './numbers';
import type { IgDay, IgKind, IgPost } from './types';

/* -------------------------------- periods -------------------------------- */

export type Range = 7 | 30 | 90 | 365;

export const RANGES: { days: Range; label: string; long: string }[] = [
  { days: 7, label: '7D', long: 'Last 7 days' },
  { days: 30, label: '30D', long: 'Last 30 days' },
  { days: 90, label: '90D', long: 'Last 90 days' },
  { days: 365, label: '12M', long: 'Last 12 months' },
];

export interface Period {
  /** First and last day, both included ("2026-12-01"). */
  from: string;
  to: string;
  days: number;
}

const shift = (iso: string, by: number) => toISODate(addDays(parseISODate(iso), by));

/** 12 months are 52 whole weeks: drawn in weeks, a 365th day would stand alone as the worst "week" of the year. */
const daysIn = (range: Range) => (range === 365 ? 364 : range);

/** The period that ends on `end`, and the one of the same length right before it. */
export function periods(range: Range, end: string): { now: Period; before: Period } {
  const days = daysIn(range);
  const from = shift(end, 1 - days);
  return { now: { from, to: end, days }, before: { from: shift(from, -days), to: shift(from, -1), days } };
}

const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The day it is for Meta at a moment: right now ("2026-12-22" until 8 in the morning in London), or when a post went out. */
export const metaToday = (now = Date.now()) => pacific.format(now);

/**
 * The last whole day with views; without any views, the last one with another
 * number; null when there is none. Views decide because follower counts are often
 * a day ahead of the rest, and a day without its views would look like a drop.
 */
export function lastDay(days: IgDay[], now = Date.now()): string | null {
  const today = metaToday(now);
  const last = (known: (d: IgDay) => boolean) => days.reduce<string | null>((end, d) => (d.day < today && (!end || d.day > end) && known(d) ? d.day : end), null);
  return last((d) => d.views !== null) ?? last((d) => d.viewers !== null || d.reach !== null || d.followers !== null);
}

/* -------------------------------- numbers -------------------------------- */

export type DayMetric = 'views' | 'reached' | 'followers' | 'interactions' | 'profileViews' | 'engagement';

interface MetricInfo {
  /** Name on tiles and charts. */
  label: string;
  /** What it is, in a few plain words. */
  hint: string;
  /**
   * How days add up. Accounts reached can't be summed (someone who comes back is
   * counted again each day), so a period shows a normal day instead. Followers
   * are a level: a period shows where it ended.
   */
  over: 'sum' | 'mean' | 'last' | 'ratio';
  /** Bars for amounts per day, a line for a level. */
  form: 'bars' | 'line';
  short: (n: number | null) => string;
  full: (n: number | null) => string;
  /** A reading in words: "1,234 views". */
  say: (n: number) => string;
}

const words = (one: string, many: string) => (n: number) => `${fullNumber(n)} ${n === 1 ? one : many}`;
const count = { short: compactNumber, full: fullNumber };
/** Always with a tenth: next to "+0.8 points", 12% now and 12% before would contradict it. */
const tenths = (n: number | null) => (n === null ? percentLabel(n) : n > 0 && n < 0.05 ? '<0.1%' : `${n.toFixed(1)}%`);
const percent = { short: percentLabel, full: tenths };

export const METRICS: Record<DayMetric, MetricInfo> = {
  views: { label: 'Views', hint: 'Times the content was played or shown', over: 'sum', form: 'bars', ...count, say: words('view', 'views') },
  reached: { label: 'Accounts reached', hint: 'People who saw something, on a normal day', over: 'mean', form: 'bars', ...count, say: words('account', 'accounts') },
  followers: { label: 'Followers', hint: 'Where the period ended', over: 'last', form: 'line', ...count, say: words('follower', 'followers') },
  interactions: { label: 'Interactions', hint: 'Likes, comments, shares, saves and reposts', over: 'sum', form: 'bars', ...count, say: words('interaction', 'interactions') },
  profileViews: { label: 'Profile visits', hint: 'Times someone opened the profile', over: 'sum', form: 'bars', ...count, say: words('visit', 'visits') },
  engagement: { label: 'Engagement', hint: 'Interactions for every 100 views', over: 'ratio', form: 'line', ...percent, say: (n) => `${tenths(n)} engagement` },
};

export const METRIC_ORDER: DayMetric[] = ['views', 'reached', 'followers', 'interactions', 'profileViews', 'engagement'];

/** A share of fewer views than this says nothing: 4 likes on 1 view would be 400%, and flatten every other day. */
const LEAST_VIEWS = 10;

/** One day's number. */
export function dayValue(d: IgDay, metric: DayMetric): number | null {
  if (metric === 'reached') return d.viewers ?? d.reach;
  if (metric === 'engagement') return d.views !== null && d.interactions !== null && d.views >= LEAST_VIEWS ? (d.interactions / d.views) * 100 : null;
  return d[metric];
}

/** Instagram gave this day's number. A quiet day has no engagement, but nothing is missing. */
const given = (d: IgDay, metric: DayMetric) => (metric === 'engagement' ? d.views !== null && d.interactions !== null : dayValue(d, metric) !== null);

/** What some days come to; null when none of them has the number. */
function comes(days: IgDay[], metric: DayMetric): number | null {
  const { over } = METRICS[metric];
  if (over === 'ratio') {
    const both = days.filter((d) => given(d, metric));
    const views = both.reduce((n, d) => n + d.views!, 0);
    return views >= LEAST_VIEWS ? (both.reduce((n, d) => n + d.interactions!, 0) / views) * 100 : null;
  }
  const values = days.flatMap((d) => dayValue(d, metric) ?? []);
  if (!values.length) return null;
  if (over === 'last') return values[values.length - 1];
  const sum = values.reduce((a, b) => a + b, 0);
  return over === 'mean' ? sum / values.length : sum;
}

/* --------------------------------- series -------------------------------- */

export interface SeriesPoint {
  /** The first and last day it stands for (the same day, or a week over 12 months). */
  from: string;
  to: string;
  value: number | null;
  /** The same place in the period before. */
  before: number | null;
  /** Engagement only: there is no value because there were too few views, not because Instagram gave none. */
  quiet?: boolean;
}

export interface Series {
  metric: DayMetric;
  now: Period;
  before: Period;
  points: SeriesPoint[];
  /** What the period comes to. */
  total: number | null;
  /** What the period before came to; null when too few days of either are known to compare fairly. */
  was: number | null;
  /**
   * How much it moved, in percent. For followers and engagement: in followers
   * and percentage points, which is how people say it. Null when it can't be told.
   */
  change: number | null;
  /** Days of this period without the number. */
  missing: number;
}

/** Under this share of known days, two periods aren't compared: half a month always looks like a drop. */
const ENOUGH = 0.9;

export function series(days: IgDay[], metric: DayMetric, range: Range, at = Date.now()): Series | null {
  const end = lastDay(days, at);
  if (!end) return null;
  const { now, before } = periods(range, end);
  const byDay = new Map(days.map((d) => [d.day, d]));
  const pick = (p: Period) => Array.from({ length: p.days }, (_, i) => byDay.get(shift(p.from, i)) ?? null);
  const current = pick(now);
  const earlier = pick(before);
  const real = (list: (IgDay | null)[]) => list.filter((d): d is IgDay => !!d);
  const known = (list: (IgDay | null)[]) => list.filter((d) => d && given(d, metric)).length;

  const step = range === 365 ? 7 : 1;
  const points: SeriesPoint[] = [];
  for (let end = now.days; end > 0; end -= step) {
    const start = end - step;
    const part = real(current.slice(start, end));
    const value = comes(part, metric);
    points.unshift({
      from: shift(now.from, start),
      to: shift(now.from, end - 1),
      value,
      before: comes(real(earlier.slice(start, end)), metric),
      ...(value === null && part.some((d) => given(d, metric)) && { quiet: true }),
    });
  }

  const total = comes(real(current), metric);
  const level = METRICS[metric].over === 'last';
  // A level is compared with where the period before ended, so one day is enough.
  const lastBefore = level ? comes(real(earlier), metric) : null;
  const fair = Math.min(known(current), known(earlier)) >= now.days * ENOUGH;
  const was = level ? lastBefore : fair ? comes(real(earlier), metric) : null;
  return { metric, now, before, points, total, was, change: changeOf(metric, total, was), missing: now.days - known(current) };
}

function changeOf(metric: DayMetric, total: number | null, was: number | null): number | null {
  if (total === null || was === null) return null;
  if (metric === 'followers' || metric === 'engagement') return total - was;
  return was > 0 ? ((total - was) / was) * 100 : null;
}

/** Too little before to say it in percent: 9 views and then 893 would be "+9,822%". */
export const tooLittle = (now: number, was: number) => was < 20 || now > was * 10;

/**
 * How a period did against the one before, as it is said on the page: "+12%", or
 * "was 9" where a percentage would be absurd. Null when it can't be told.
 */
export function changeSaid({ metric, total, was, change }: Pick<Series, 'metric' | 'total' | 'was' | 'change'>): { label: string; way: 'up' | 'down' | null } | null {
  if (total === null || was === null) return null;
  const inPercent = metric !== 'followers' && metric !== 'engagement';
  const same = inPercent && Math.round(total) === Math.round(was);
  const label = same ? 'no change' : inPercent && tooLittle(total, was) ? `was ${METRICS[metric].short(was)}` : changeLabel(metric, change);
  return label === null ? null : { label, way: label === 'no change' ? null : total > was ? 'up' : 'down' };
}

/** "+12%", "−3%", "+8" (followers), "+0.4 points" (engagement), "no change". */
export function changeLabel(metric: DayMetric, change: number | null): string | null {
  if (change === null) return null;
  const sign = change > 0 ? '+' : '−';
  const size = Math.abs(change);
  if (metric === 'followers') return size < 0.5 ? 'no change' : `${sign}${fullNumber(Math.round(size))}`;
  if (metric === 'engagement') return size < 0.05 ? 'no change' : `${sign}${(Math.round(size * 10) / 10).toFixed(1)} points`;
  return size < 0.5 ? 'no change' : `${sign}${fullNumber(Math.round(size))}%`;
}

/* --------------------------------- posts --------------------------------- */

export type PostMetric = 'views' | 'engagement' | 'likes' | 'comments' | 'shares' | 'saves' | 'watch';

export function postValue(p: IgPost, metric: PostMetric): number | null {
  if (metric === 'engagement') return engagementRate(p);
  if (metric === 'watch') return p.avgWatchMs;
  return p[metric];
}

/** The day a post went out, on this device's clock. */
export const postDay = (p: Pick<IgPost, 'postedAt'>) => toISODate(new Date(p.postedAt));

/** The first of the last `range` days, today included. */
export const firstDay = (range: Range, today: string) => shift(today, 1 - range);

/** Posts of the last `range` days up to `today`, newest first. Deleted ones don't count. */
export function postsIn(posts: IgPost[], range: Range, today: string): IgPost[] {
  const from = firstDay(range, today);
  return posts.filter((p) => !p.gone && postDay(p) >= from && postDay(p) <= today).sort((a, b) => b.postedAt - a.postedAt);
}

/** The best posts by one number, best first; posts without it are left out. */
export function topPosts(posts: IgPost[], metric: PostMetric, limit = 5): { post: IgPost; value: number }[] {
  return posts
    .flatMap((post) => {
      const value = postValue(post, metric);
      return value === null ? [] : [{ post, value }];
    })
    .sort((a, b) => b.value - a.value || b.post.postedAt - a.post.postedAt)
    .slice(0, limit);
}

export interface KindRow {
  kind: IgKind;
  posts: number;
  /** Per post. Null when no post of this kind has the number. */
  views: number | null;
  engagement: number | null;
}

/** How each kind of post does on average, most views first. */
export function byKind(posts: IgPost[]): KindRow[] {
  const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  const kinds = [...new Set(posts.map((p) => p.kind))];
  return kinds
    .map((kind) => {
      const own = posts.filter((p) => p.kind === kind);
      return { kind, posts: own.length, views: mean(own.flatMap((p) => p.views ?? [])), engagement: mean(own.flatMap((p) => engagementRate(p) ?? [])) };
    })
    .sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || b.posts - a.posts);
}

export type MixKey = 'likes' | 'comments' | 'shares' | 'saves' | 'reposts';
export const MIX_LABEL: Record<MixKey, string> = { likes: 'Likes', comments: 'Comments', shares: 'Shares', saves: 'Saves', reposts: 'Reposts' };

/** What the interactions of some posts are made of. Always in the same order; empty when there are none. */
export function interactionMix(posts: IgPost[]): { key: MixKey; count: number; share: number }[] {
  const keys = Object.keys(MIX_LABEL) as MixKey[];
  const counts = keys.map((key) => posts.reduce((n, p) => n + (p[key] ?? 0), 0));
  const all = counts.reduce((a, b) => a + b, 0);
  return all ? keys.map((key, i) => ({ key, count: counts[i], share: (counts[i] / all) * 100 })) : [];
}
