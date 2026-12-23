/**
 * What the tiles, the big chart and the wall screen say about a period, worked
 * out once so they never disagree. No React here.
 */
import { formatDate } from '../../lib/dates';
import { paths } from '../../lib/router';
import type { TrendMark } from '../charts/TrendChart';
import { changeSaid, METRIC_ORDER, METRICS, metaToday, series, type DayMetric, type Period, type Range, type Series } from '../dashboard';
import { postTitle } from '../numbers';
import type { IgDay, IgPost } from '../types';

/** Has numbers of Instagram's. Our own follower count is there from the first day and says little alone. */
const counted = (d: IgDay) => d.views !== null || d.viewers !== null || d.reach !== null;

export interface Reading {
  metric: DayMetric;
  series: Series;
  /** "+12%", or "was 9"; null when it can't be told. */
  change: string | null;
  way: 'up' | 'down' | null;
}

export type Readings = Record<DayMetric, Reading>;

/** All six numbers over one period; null before there are any daily numbers. */
export function readings(days: IgDay[], range: Range): Readings | null {
  if (!days.some(counted)) return null;
  const out: Partial<Readings> = {};
  for (const metric of METRIC_ORDER) {
    const s = series(days, metric, range);
    if (!s) return null;
    const said = changeSaid(s);
    out[metric] = { metric, series: s, change: said?.label ?? null, way: said?.way ?? null };
  }
  return out as Readings;
}

/* ---------------------------------- words --------------------------------- */

/** "30 days", "12 months". */
export const lengthOf = (range: Range) => (range === 365 ? '12 months' : `${range} days`);

/** "the 30 days before". */
export const beforeOf = (range: Range) => `the ${lengthOf(range)} before`;

/** "Nov 22 to Dec 21". */
export const datesOf = (p: Period) => `${formatDate(p.from)} to ${formatDate(p.to)}`;

/** "23 of 30 days"; null when none is missing. */
export function coverage(s: Series): string | null {
  return s.missing > 0 ? `${s.now.days - s.missing} of ${s.now.days} days` : null;
}

/** Accounts reached can't be added up over days: its number is a normal day, and says so next to it. */
export const unitOf = (metric: DayMetric) => (METRICS[metric].over === 'mean' ? 'a day' : null);

/**
 * How many days most of the six numbers miss: said once above them, and again only
 * where one differs. One that Instagram never gives says nothing about the others.
 */
export function usualMissing(all: Readings): number {
  const counts = METRIC_ORDER.map((m) => all[m].series).flatMap((s) => (s.missing < s.now.days ? s.missing : []));
  return [...counts].sort((a, b) => counts.filter((c) => c === b).length - counts.filter((c) => c === a).length || a - b)[0] ?? 0;
}

/** Which days the numbers cover, and what they are compared with, in a sentence or two. */
export function periodLine(all: Readings, range: Range, today: string): string {
  const s = all.views.series;
  const missing = usualMissing(all);
  // Meta counts whole days, and late: say why it isn't up to today, or it looks like a mistake.
  const dates = `${datesOf(s.now)}${s.now.to < today ? ', the latest full day Instagram has numbers for' : ''}`;
  const parts = [dates];
  if (missing > 0) parts.push(`${s.now.days - missing} of ${s.now.days} days so far`);
  // Followers are known longer than the rest: one day of the period before is enough for them.
  if (METRIC_ORDER.some((m) => m !== 'followers' && all[m].change !== null)) parts.push(`compared with ${beforeOf(range)}`);
  else if (!missing) parts.push('too few days before that to compare with yet');
  return parts.join(' · ');
}

/* ---------------------------------- posts --------------------------------- */

/**
 * The posts that went out during a period, for the chart: oldest first. On Meta's
 * days, like the numbers: in Karachi a post of the morning belongs to the day before,
 * and on this device's day its mark would stand next to its views, not under them.
 */
export function marksIn(posts: IgPost[], period: Period): TrendMark[] {
  return posts
    .map((p) => ({ p, day: metaToday(p.postedAt) }))
    .filter(({ p, day }) => !p.gone && day >= period.from && day <= period.to)
    .sort((a, b) => a.p.postedAt - b.p.postedAt)
    .map(({ p, day }) => ({ day, label: postTitle(p), href: paths.post(p.id), cover: p.thumbUrl }));
}
