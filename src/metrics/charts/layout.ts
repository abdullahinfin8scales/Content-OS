/**
 * The arithmetic behind the dashboard's charts: where bars, marks and labels go,
 * and what a reading says. No React and no drawing here, so it can be tested on
 * its own. All sizes are in pixels.
 */
import { addDays, formatDate, parseISODate, toISODate } from '../../lib/dates';
import { fullNumber } from '../numbers';
import { metaToday, METRICS, tooLittle, type DayMetric, type Series, type SeriesPoint } from '../dashboard';
import { placeLabels, timeTicks, valueScale, type PlacedLabel, type ValueScale } from '../scale';

/* ------------------------------ the big screen --------------------------- */

/**
 * How many times larger everything on a chart is on a screen on the wall. Taken
 * from the screen, like the rest of the wall view, so 720p, 1080p and 4K show the
 * same picture: about 1.1, 1.65 and 3.3. Upright screens have their own measure.
 * Never smaller than on the page, nor too large for the chart's own width.
 */
export function wallScale(screen: { width: number; height: number }, own: number): number {
  const [w, h] = screen.width >= screen.height ? [1920, 1080] : [900, 1600];
  return Math.max(1, Math.min(1.65 * Math.min(screen.width / w, screen.height / h), own / 360));
}

/** The same measure for lists, as a text size: 14, 21 and 42 px. */
export const WALL_TEXT =
  'text-[max(13px,min(calc(100vw/1920*21),calc(100dvh/1080*21)))] portrait:text-[max(13px,min(calc(100vw/900*21),calc(100dvh/1600*21)))]';

/* --------------------------------- bars ---------------------------------- */

export interface BarLayout {
  /** The room each bar has, itself and the space around it. */
  slot: number;
  bar: number;
  /** The middle of each bar. */
  xs: number[];
}

/**
 * Equal room for each bar between two edges. A bar never gets thicker than `cap`,
 * and from half of that on it leaves a quarter of its room empty, so many bars
 * never turn into a wall.
 */
export function barLayout(count: number, left: number, right: number, { cap = 24, gap = 2 } = {}): BarLayout {
  if (count <= 0) return { slot: 0, bar: 0, xs: [] };
  const slot = Math.max(0, right - left) / count;
  // 90 days on a phone leave about 3 px a day: the full gap would be thicker than the bar.
  const bar = Math.min(cap, slot - Math.min(gap, slot / 3), Math.max(cap / 2, slot * 0.75));
  return { slot, bar, xs: Array.from({ length: count }, (_, i) => left + (i + 0.5) * slot) };
}

const n1 = (n: number) => String(Math.round(n * 100) / 100);

/** A bar standing on `floor`, only its top corners rounded. Null when there is nothing to draw (0, or less). */
export function barPath(x: number, y: number, width: number, floor: number, radius = 4): string | null {
  const height = floor - y;
  if (height <= 0 || width <= 0) return null;
  const r = Math.min(radius, width / 2, height);
  const [l, e] = [x - width / 2, x + width / 2];
  return `M${n1(l)},${n1(floor)}V${n1(y + r)}Q${n1(l)},${n1(y)} ${n1(l + r)},${n1(y)}H${n1(e - r)}Q${n1(e)},${n1(y)} ${n1(e)},${n1(y + r)}V${n1(floor)}Z`;
}

/** Runs of days next to each other that pass a test, as first and last index. */
export function runs<T>(list: T[], test: (item: T) => boolean): { first: number; last: number }[] {
  const out: { first: number; last: number }[] = [];
  list.forEach((item, i) => {
    if (!test(item)) return;
    const open = out[out.length - 1];
    if (open && open.last === i - 1) open.last = i;
    else out.push({ first: i, last: i });
  });
  return out;
}

/**
 * The period before as steps around the bars. Up to a bar's own surroundings they
 * join into one skyline, which stays readable at 3 px a day, where a second bar
 * per day would not; with more room each day has its own. A missing day is a gap.
 */
export function stepPaths(ys: (number | null)[], xs: number[], slot: number, width: number, floor: number): { line: string; area: string }[] {
  const joined = width >= slot;
  const half = Math.min(slot, width) / 2;
  const parts = runs(ys, (y) => y !== null).flatMap((r) => (joined ? [r] : Array.from({ length: r.last - r.first + 1 }, (_, i) => ({ first: r.first + i, last: r.first + i }))));
  return parts.map(({ first, last }) => {
    let line = '';
    for (let i = first; i <= last; i++) {
      const y = n1(ys[i]!);
      line += `${i === first ? `M${n1(xs[i] - half)},${y}` : `V${y}`}H${n1(xs[i] + half)}`;
    }
    return { line, area: `${line}V${n1(floor)}H${n1(xs[first] - half)}Z` };
  });
}

/** The point worth its number on the chart itself: the highest one, or the last known one of a line. A line may end at 0; bars that are all 0 have none: -1. */
export function calloutIndex(points: Pick<SeriesPoint, 'value'>[], line: boolean): number {
  let at = -1;
  points.forEach(({ value }, i) => {
    if (value !== null && (line || value > 0) && (at < 0 || line || value > points[at].value!)) at = i;
  });
  return at;
}

/* --------------------------------- axes ---------------------------------- */

/** The side axis. Bars always start at 0: a cut-off bar would show the wrong size. Nothing below 0 is ever drawn. */
export function trendScale(series: Pick<Series, 'metric' | 'points'>, compare: boolean, ticks = 4): ValueScale {
  const { form } = METRICS[series.metric];
  const values = series.points.flatMap((p) => [p.value ?? [], compare ? (p.before ?? []) : []].flat()).map((v) => Math.max(0, v));
  if (form === 'bars' && values.length) values.push(0);
  if (series.metric !== 'engagement') return valueScale(values, { ticks });
  // Percent: worked out in tenths, which are whole numbers. From 10% on the labels have no tenths, so the steps don't either.
  const tenths = values.map((v) => v * 10);
  const s = valueScale(tenths, { ticks, least: Math.max(0, ...tenths) >= 100 ? 10 : 1 });
  return { min: s.min / 10, max: s.max / 10, ticks: s.ticks.map((t) => t / 10) };
}

/**
 * Real dates under the bars they belong to, never touching: every day with its
 * weekday when there is room, else whole weeks or first days of a month.
 */
export function dateLabels(points: SeriesPoint[], xs: number[], width: number, char = 6.2): PlacedLabel[] {
  const count = points.length;
  if (!count) return [];
  if (count === 1) return placeLabels([{ x: xs[0], label: spanLabel(points[0].from, points[0].to) }], width, char);
  const slot = xs[1] - xs[0];
  if (count <= 14 && points[0].from === points[0].to) {
    const all = points.map((p, i) => ({ x: xs[i], label: formatDate(p.from, { weekday: true }) }));
    if (all.every((l) => l.label.length * char + 12 <= slot)) return all;
  }
  const ms = (iso: string) => parseISODate(iso).getTime();
  // Never more marks than bars, or they would fall on hours.
  const room = Math.min(count, Math.floor((xs[count - 1] - xs[0]) / (char * 8)));
  const ticks = timeTicks(ms(points[0].from), ms(points[count - 1].to), room);
  const placed = ticks.flatMap((t) => {
    const day = toISODate(new Date(t.at));
    const i = points.findIndex((p) => day >= p.from && day <= p.to);
    return i < 0 ? [] : [{ x: xs[i], label: t.label }];
  });
  return placeLabels(placed, width, char);
}

/* --------------------------------- posts --------------------------------- */

/** The marks that belong to each point (a day, or a week), in the order they came. Marks outside the period are left out. */
export function groupMarks<T extends { day: string }>(points: Pick<SeriesPoint, 'from' | 'to'>[], marks: T[]): T[][] {
  const out: T[][] = points.map(() => []);
  for (const mark of marks) {
    const i = points.findIndex((p) => mark.day >= p.from && mark.day <= p.to);
    if (i >= 0) out[i].push(mark);
  }
  return out;
}

export interface PlacedMark {
  index: number;
  x: number;
  count: number;
  width: number;
  /** The number is written in it: there are several posts, and room to say so. */
  counted: boolean;
}

/** One dot for each point with posts. Several become one dot with their number, unless that would run into a neighbour. */
export function placeMarks(counts: number[], xs: number[], bar: number, { dot = 6, char = 7, gap = 2 } = {}): PlacedMark[] {
  // As narrow as the bar above it when bars are thin, so the dots of two days never merge.
  const plain = Math.min(dot, bar);
  const used = counts.flatMap((count, index) => (count > 0 ? [{ count, index, x: xs[index] }] : []));
  let taken = -Infinity;
  return used.map((m, i) => {
    const wide = String(m.count).length * char + char;
    const next = used[i + 1] ? used[i + 1].x - plain / 2 : Infinity;
    const counted = m.count > 1 && m.x - wide / 2 >= taken + gap && m.x + wide / 2 + gap <= next;
    const width = counted ? wide : plain;
    taken = m.x + width / 2;
    return { ...m, width, counted };
  });
}

/* -------------------------------- reading -------------------------------- */

/** Left edge of something `own` wide that points at `x`: over it, and inside 0 to `width`. */
export function readingLeft(x: number, own: number, width: number): number {
  return Math.max(0, Math.min(x - own / 2, width - own));
}

export interface Spot {
  x: number;
  y: number;
}

/**
 * Whether a pointer that went from one spot to another is on its way to a box:
 * inside the triangle between where it was and the box's near edge. The box is
 * above the pointer. Reading along the days is a sideways move, so it never counts.
 */
export function headsFor(from: Spot, to: Spot, box: { left: number; right: number; bottom: number }): boolean {
  const rise = from.y - to.y;
  if (rise <= 0 || from.y <= box.bottom) return false;
  // Where this move would cross the box's lower edge.
  const x = from.x + ((to.x - from.x) * (from.y - box.bottom)) / rise;
  return x >= box.left && x <= box.right;
}

const HOURS_48 = 48 * 3_600_000;

/** Instagram's numbers can come up to 48 hours late, so a day can still change until two days after it ended (Meta's days). */
export function canStillChange(metric: DayMetric, to: string, now = Date.now()): boolean {
  // Followers are read off the account itself, at once.
  return metric !== 'followers' && metaToday(now - HOURS_48) <= to;
}

const monthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const monthDayYear = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** "Dec 16 – 22", "Nov 28 – Dec 4"; with years when one of them isn't this year; a single day as "Tue, Dec 16". */
export function spanLabel(from: string, to: string, now = new Date()): string {
  const [a, b] = [parseISODate(from), parseISODate(to)];
  const year = now.getFullYear();
  const plain = a.getFullYear() === year && b.getFullYear() === year;
  if (from === to) return plain ? formatDate(from, { weekday: true }) : monthDayYear.format(a);
  return (plain ? monthDay : monthDayYear).formatRange(a, b);
}

/** The same place in the period before: the day or week it is compared with. */
export function dayBefore(point: Pick<SeriesPoint, 'from' | 'to'>, days: number): { from: string; to: string } {
  const back = (iso: string) => toISODate(addDays(parseISODate(iso), -days));
  return { from: back(point.from), to: back(point.to) };
}

export interface Difference {
  way: 'up' | 'down' | 'same';
  /** "21%", "123" (followers), "0.4 points" (engagement); "no change". */
  label: string;
  /** "21% more", "0.4 points less". */
  words: string;
}

/** How a number did against the one before it. Null when either is missing, or when there was too little before to take a percentage of. */
export function difference(metric: DayMetric, value: number | null, before: number | null): Difference | null {
  if (value === null || before === null) return null;
  const same: Difference = { way: 'same', label: 'no change', words: 'no change' };
  const by = value - before;
  const way = by > 0 ? 'up' : 'down';
  const more = by > 0 ? 'more' : 'less';
  if (metric === 'engagement') {
    const size = (Math.round(Math.abs(by) * 10) / 10).toFixed(1);
    return size === '0.0' ? same : { way, label: `${size} points`, words: `${size} points ${more}` };
  }
  let size = Math.round(Math.abs(by));
  let unit = '';
  if (metric !== 'followers') {
    if (by === 0) return same;
    if (tooLittle(value, before)) return null;
    size = Math.round((Math.abs(by) / before) * 100);
    unit = '%';
  }
  if (!size) return same;
  const label = `${fullNumber(size)}${unit}`;
  return { way, label, words: `${label} ${metric === 'followers' && by < 0 ? 'fewer' : more}` };
}

/** A point's number in words. Over a week, amounts are a sum, people reached a normal day, and followers where the week ended. */
export function sayPoint(metric: DayMetric, value: number, point: Pick<SeriesPoint, 'from' | 'to'>): string {
  const { say, over } = METRICS[metric];
  const said = say(over === 'ratio' ? value : Math.round(value));
  if (point.from === point.to) return said;
  if (over === 'mean') return `${said} a day`;
  return over === 'last' ? `${said} at the end` : said;
}

/* ------------------------------- the others ------------------------------ */

/** At most `max` values with the same shape: neighbours become their average. Counted from the end, so the newest is never a short one. */
export function thin(values: (number | null)[], max: number): (number | null)[] {
  const size = Math.ceil(values.length / Math.max(1, Math.floor(max)));
  if (size <= 1) return values;
  const out: (number | null)[] = [];
  for (let end = values.length; end > 0; end -= size) {
    const known = values.slice(Math.max(0, end - size), end).filter((v): v is number => v !== null);
    out.unshift(known.length ? known.reduce((a, b) => a + b, 0) / known.length : null);
  }
  return out;
}

/** How long a ranked bar is, in percent of the longest. Something always shows, 0 and less show nothing. */
export function barShare(value: number, max: number): number {
  if (!(value > 0) || !(max > 0)) return 0;
  return Math.min(100, Math.max(0.6, (value / max) * 100));
}
