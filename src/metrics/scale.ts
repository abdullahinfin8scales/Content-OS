/**
 * The arithmetic behind the growth chart: round numbers for the side axis, real
 * dates and hours for the bottom one, and where the line has to break. No React
 * and no drawing here, so it can be tested on its own.
 */
import { formatDate, toISODate } from '../lib/dates';
import { clockLabel } from '../lib/personalText';

const pad = (n: number) => String(n).padStart(2, '0');
const clockOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "Dec 3" for a moment in time (with the year when it isn't this one). */
export function dayLabel(at: number): string {
  return formatDate(toISODate(new Date(at)));
}

/** "Dec 3, 3:30 PM" for a moment in time. */
export function momentLabel(at: number): string {
  return `${dayLabel(at)}, ${clockLabel(clockOf(new Date(at)))}`;
}

/* ------------------------------ Side axis ------------------------------ */

export interface ValueScale {
  min: number;
  max: number;
  ticks: number[];
}

function niceStep(rough: number, least: number): number {
  const target = Math.max(least, rough);
  const power = 10 ** Math.floor(Math.log10(target));
  // 2.5 only where it can be shown (25, 250), so half a like never comes up.
  const steps = [1, 2, 2.5, 5, 10].map((s) => s * power).filter((s) => s % least === 0);
  return steps.find((s) => s >= target) ?? 10 * power;
}

/**
 * Round limits and grid lines for some values. It starts at 0, except when the
 * lowest value is within a fifth of the highest: a post that went from
 * 100,000 to 101,000 would otherwise be a flat line. The chart says so then.
 * `least` is the smallest step that can be told apart in the labels: 1 for
 * counts, 100 (a tenth of a second) for watch times.
 */
export function valueScale(values: number[], opts: { least?: number; ticks?: number } = {}): ValueScale {
  const { least = 1, ticks: count = 4 } = opts;
  if (!values.length) return { min: 0, max: 1, ticks: [0, 1] };
  let low = Infinity;
  let high = -Infinity;
  for (const v of values) {
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  if (high <= 0) return { min: 0, max: 1, ticks: [0, 1] };
  const zoom = low !== high && low > high * 0.8;
  const step = niceStep((high - (zoom ? low : 0)) / count, least);
  const first = zoom ? Math.floor(low / step) : 0;
  const last = Math.ceil(high / step);
  const ticks: number[] = [];
  for (let i = first; i <= last; i++) ticks.push(i * step);
  return { min: ticks[0], max: ticks[ticks.length - 1], ticks };
}

/** Labels for grid lines: short ones ("20K") from 10,000 up, full ones below, or when two short ones would read the same. */
export function tickLabels(ticks: number[], short: (n: number) => string, full: (n: number) => string): string[] {
  if (Math.max(...ticks) < 10_000) return ticks.map(full);
  const labels = ticks.map(short);
  return new Set(labels).size === labels.length ? labels : ticks.map(full);
}

/* ----------------------------- Bottom axis ----------------------------- */

export interface TimeTick {
  at: number;
  label: string;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TIME_STEPS: { unit: 'hour' | 'day' | 'month'; n: number; ms: number }[] = [
  ...[1, 3, 6, 12].map((n) => ({ unit: 'hour' as const, n, ms: n * HOUR })),
  ...[1, 2, 7, 14].map((n) => ({ unit: 'day' as const, n, ms: n * DAY })),
  // The shortest a month can be, so there are never more marks than fit.
  ...[1, 3, 6, 12, 24, 60].map((n) => ({ unit: 'month' as const, n, ms: n * 28 * DAY })),
];

const monthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const monthOnly = new Intl.DateTimeFormat(undefined, { month: 'short' });

/**
 * At most `max` marks on whole hours, midnights or first days of a month (this
 * device's time zone, so a clock change doesn't shift them). A stretch too short
 * for two of those gets its two ends instead.
 */
export function timeTicks(from: number, to: number, max: number): TimeTick[] {
  if (!(to > from)) return [{ at: from, label: momentLabel(from) }];
  const room = Math.max(2, max);
  const step = TIME_STEPS.find((s) => Math.floor((to - from) / s.ms) + 1 <= room) ?? TIME_STEPS[TIME_STEPS.length - 1];
  const start = new Date(from);
  const [y, m, d] = [start.getFullYear(), start.getMonth(), start.getDate()];
  const at = (i: number): Date => {
    if (step.unit === 'hour') return new Date(y, m, d, i * step.n);
    if (step.unit === 'day') return new Date(y, m, d + i * step.n);
    return new Date(y, i * step.n, 1);
  };
  const ticks: TimeTick[] = [];
  let seen = -Infinity;
  for (let i = 0; ; i++) {
    const date = at(i);
    const ms = date.getTime();
    if (ms > to) break;
    // `<= seen`: the hour skipped when clocks change lands on the one after it.
    if (ms < from || ms <= seen) continue;
    seen = ms;
    let label: string;
    if (step.unit === 'hour') label = date.getHours() === 0 ? monthDay.format(date) : clockLabel(clockOf(date), { compact: true });
    else if (step.unit === 'day') label = monthDay.format(date);
    else label = step.n >= 12 || date.getMonth() === 0 ? String(date.getFullYear()) : monthOnly.format(date);
    ticks.push({ at: ms, label });
  }
  if (ticks.length >= 2) return ticks;
  const sameDay = toISODate(new Date(from)) === toISODate(new Date(to));
  const end = (ms: number) => (sameDay ? clockLabel(clockOf(new Date(ms))) : monthDay.format(new Date(ms)));
  const ends = [from, to].map((ms) => ({ at: ms, label: end(ms) }));
  return ends[0].label === ends[1].label ? [{ at: from, label: momentLabel(from) }] : ends;
}

export interface PlacedLabel {
  /** Middle of the label. */
  x: number;
  label: string;
}

/** Keeps labels inside `width` and drops one that would touch the label before it. `charWidth` is a rough size per letter. */
export function placeLabels(items: PlacedLabel[], width: number, charWidth = 6.2): PlacedLabel[] {
  const out: PlacedLabel[] = [];
  let taken = -Infinity;
  for (const item of items) {
    const half = (item.label.length * charWidth) / 2;
    const x = Math.max(half, Math.min(item.x, width - half));
    if (x - half < taken + 10) continue;
    taken = x + half;
    out.push({ x, label: item.label });
  }
  return out;
}

/* -------------------------------- Line --------------------------------- */

/** Splits a line where a number is missing: a gap in the chart, never a drop to 0. */
export function lineParts<T extends { value: number | null }>(points: T[]): (T & { value: number })[][] {
  const parts: (T & { value: number })[][] = [];
  let open: (T & { value: number })[] | null = null;
  for (const p of points) {
    if (p.value === null) {
      open = null;
      continue;
    }
    if (!open) parts.push((open = []));
    open.push(p as T & { value: number });
  }
  return parts;
}

/** Index of the position closest to `x` (positions run left to right); -1 when there are none. */
export function nearestIndex(xs: number[], x: number): number {
  let best = -1;
  let distance = Infinity;
  xs.forEach((at, i) => {
    const d = Math.abs(at - x);
    if (d < distance) {
      distance = d;
      best = i;
    }
  });
  return best;
}
