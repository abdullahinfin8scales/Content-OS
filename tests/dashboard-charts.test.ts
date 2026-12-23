import { describe, expect, it } from 'vitest';
import {
  barLayout,
  barPath,
  barShare,
  calloutIndex,
  canStillChange,
  dateLabels,
  dayBefore,
  difference,
  groupMarks,
  headsFor,
  placeMarks,
  readingLeft,
  runs,
  sayPoint,
  spanLabel,
  stepPaths,
  thin,
  trendScale,
  wallScale,
} from '../src/metrics/charts/layout';
import type { DayMetric, SeriesPoint } from '../src/metrics/dashboard';
import { tickLabels } from '../src/metrics/scale';

const iso = (ago: number) => new Date(Date.UTC(2026, 11, 21) - ago * 86_400_000).toISOString().slice(0, 10);
/** `count` points ending on 2026-12-21, each `step` days long. */
const points = (count: number, value: (i: number) => number | null = (i) => i + 1, step = 1): SeriesPoint[] =>
  Array.from({ length: count }, (_, i) => {
    const end = (count - 1 - i) * step;
    return { from: iso(end + step - 1), to: iso(end), value: value(i), before: null };
  });

const WIDTHS = [320, 390, 768, 1100, 1440, 1920, 3800];
const COUNTS = [7, 30, 53, 90];

describe('bars', () => {
  for (const width of WIDTHS) {
    for (const count of COUNTS) {
      it(`${count} bars in ${width} px stay inside, apart and in order`, () => {
        const [left, right] = [44, width - 4];
        const { slot, bar, xs } = barLayout(count, left, right);
        expect(xs).toHaveLength(count);
        expect(bar).toBeLessThanOrEqual(24);
        expect(bar).toBeGreaterThan(1.5);
        expect(xs[0] - bar / 2).toBeGreaterThanOrEqual(left);
        expect(xs[count - 1] + bar / 2).toBeLessThanOrEqual(right + 1e-9);
        const gap = slot - bar;
        // 2 px, and never more gap than bar where there is less room than that.
        expect(gap).toBeGreaterThanOrEqual(Math.min(2, slot / 3) - 1e-9);
        if (slot < 24) expect(gap).toBeLessThan(bar);
        for (let i = 1; i < count; i++) expect(xs[i] - xs[i - 1]).toBeCloseTo(slot, 6);
      });
    }
  }

  it('are 24 px at most, and larger only on the big screen', () => {
    expect(barLayout(7, 0, 3800).bar).toBe(24);
    expect(barLayout(7, 0, 3800, { cap: 24 * 3.3, gap: 6.6 }).bar).toBeCloseTo(79.2);
  });

  it('leave air between them once they are wide enough to look like a wall', () => {
    const { slot, bar } = barLayout(30, 0, 1200, { cap: 40, gap: 3 });
    expect(bar / slot).toBeCloseTo(0.75);
  });

  it('one day, and none', () => {
    expect(barLayout(1, 40, 340)).toEqual({ slot: 300, bar: 24, xs: [190] });
    expect(barLayout(0, 40, 340)).toEqual({ slot: 0, bar: 0, xs: [] });
    expect(barLayout(3, 40, 10).bar).toBe(0);
  });

  it('have a round top and a square foot', () => {
    expect(barPath(50, 20, 24, 100)).toBe('M38,100V24Q38,20 42,20H58Q62,20 62,24V100Z');
    // Rounder than it is wide or high would turn the shape inside out.
    expect(barPath(50, 98, 24, 100)).toBe('M38,100V100Q38,98 40,98H60Q62,98 62,100V100Z');
    expect(barPath(50, 20, 2, 100)).toBe('M49,100V21Q49,20 50,20H50Q51,20 51,21V100Z');
  });

  it('are not drawn for 0 or anything below it', () => {
    expect(barPath(50, 100, 24, 100)).toBeNull();
    expect(barPath(50, 140, 24, 100)).toBeNull();
    expect(barPath(50, 20, 0, 100)).toBeNull();
  });
});

describe('gaps', () => {
  it('finds the stretches', () => {
    expect(runs([null, null, 1, null, 2, 3], (v) => v === null)).toEqual([{ first: 0, last: 1 }, { first: 3, last: 3 }]);
    expect(runs([1, 2], (v) => v === null)).toEqual([]);
    expect(runs([], () => true)).toEqual([]);
  });

  it('breaks the steps of the period before, and never drops them to 0', () => {
    const joined = stepPaths([50, 40, null, 60], [5, 15, 25, 35], 10, 20, 100);
    expect(joined.map((s) => s.line)).toEqual(['M0,50H10V40H20', 'M30,60H40']);
    expect(joined[0].area).toBe('M0,50H10V40H20V100H0Z');
  });

  it('gives each day its own step when there is room', () => {
    expect(stepPaths([50, 40, null], [50, 150, 250], 100, 42, 100).map((s) => s.line)).toEqual(['M29,50H71', 'M129,40H171']);
  });
});

describe('side axis', () => {
  const scale = (metric: DayMetric, values: (number | null)[], before: (number | null)[] = []) =>
    trendScale({ metric, points: values.map((value, i) => ({ from: iso(i), to: iso(i), value, before: before[i] ?? null })) }, before.length > 0);

  it('starts at 0 for bars, also when all are nearly the same', () => {
    expect(scale('views', [100_000, 101_000])).toMatchObject({ min: 0 });
    expect(scale('views', [100_000, 101_000]).max).toBeGreaterThanOrEqual(101_000);
  });

  it('may start higher for a line', () => {
    expect(scale('followers', [11_200, 11_650]).min).toBeGreaterThan(0);
  });

  it('makes room for the period before only when it is drawn', () => {
    const list = [{ from: iso(0), to: iso(0), value: 10, before: 900 }];
    expect(trendScale({ metric: 'views', points: list }, false).max).toBeLessThan(20);
    expect(trendScale({ metric: 'views', points: list }, true).max).toBeGreaterThanOrEqual(900);
  });

  it('all missing, all 0, and one day', () => {
    expect(scale('views', [null, null])).toEqual({ min: 0, max: 1, ticks: [0, 1] });
    expect(scale('views', [0, 0, 0])).toEqual({ min: 0, max: 1, ticks: [0, 1] });
    expect(scale('followers', [90]).min).toBe(0);
    expect(scale('followers', [90]).max).toBeGreaterThanOrEqual(90);
  });

  it('never goes below 0', () => {
    expect(scale('views', [-50, 10]).min).toBe(0);
    expect(scale('followers', [-50, -20])).toEqual({ min: 0, max: 1, ticks: [0, 1] });
  });

  it('very large numbers keep labels that differ', () => {
    const s = scale('views', [12_345_678_901, 3]);
    expect(s.max).toBeGreaterThanOrEqual(12_345_678_901);
    expect(s.ticks.length).toBeLessThanOrEqual(6);
  });

  it('percent has tenths below 10% and none above, so no two labels lie', () => {
    const label = (n: number) => `${Math.round(n * 10) / 10}%`;
    const low = scale('engagement', [0.2, 0.7]);
    expect(low.max).toBeGreaterThanOrEqual(0.7);
    expect(low.max).toBeLessThanOrEqual(1);
    expect(new Set(tickLabels(low.ticks, label, label)).size).toBe(low.ticks.length);
    for (const t of scale('engagement', [10.4, 11.9]).ticks) expect(Number.isInteger(t)).toBe(true);
  });
});

describe('dates under the bars', () => {
  const CHAR = 6.2;
  for (const width of WIDTHS) {
    for (const [count, step] of [[7, 1], [30, 1], [90, 1], [53, 7]] as const) {
      it(`${count} × ${step} days in ${width} px: at least two, none touching, none outside`, () => {
        const list = points(count, () => 1, step);
        const { xs } = barLayout(count, 44, width - 4);
        const labels = dateLabels(list, xs, width, CHAR);
        expect(labels.length).toBeGreaterThanOrEqual(2);
        labels.forEach((l, i) => {
          const half = (l.label.length * CHAR) / 2;
          expect(l.x - half).toBeGreaterThanOrEqual(-1e-9);
          expect(l.x + half).toBeLessThanOrEqual(width + 1e-9);
          expect(l.label).not.toMatch(/[AP]M|:/); // days, never hours
          if (i) expect(l.x - half).toBeGreaterThanOrEqual(labels[i - 1].x + (labels[i - 1].label.length * CHAR) / 2 + 10 - 1e-9);
        });
      });
    }
  }

  it('names every day with its weekday when a week has the room', () => {
    const { xs } = barLayout(7, 44, 1096);
    const labels = dateLabels(points(7), xs, 1100);
    expect(labels).toHaveLength(7);
    expect(labels.map((l) => l.x)).toEqual(xs);
  });

  it('puts a date under its own bar', () => {
    const list = points(30);
    const { xs } = barLayout(30, 44, 1096);
    for (const l of dateLabels(list, xs, 1100)) expect(xs.some((x) => Math.abs(x - l.x) < 0.01)).toBe(true);
  });

  it('one day, and none', () => {
    expect(dateLabels(points(1), [170], 340)).toHaveLength(1);
    expect(dateLabels([], [], 340)).toEqual([]);
  });
});

describe('posts under the axis', () => {
  const mark = (day: string, n = 1) => Array.from({ length: n }, (_, i) => ({ day, id: `${day}-${i}` }));

  it('belong to their day, or the week around it; others are left out', () => {
    const days = groupMarks(points(3), [...mark(iso(2), 2), ...mark(iso(0)), ...mark(iso(3)), ...mark('2026-12-22')]);
    expect(days.map((d) => d.length)).toEqual([2, 0, 1]);
    const weeks = groupMarks(points(2, () => 1, 7), [...mark(iso(13)), ...mark(iso(7)), ...mark(iso(6)), ...mark(iso(0))]);
    expect(weeks.map((w) => w.length)).toEqual([2, 2]);
  });

  it('several on one day are one dot with its number', () => {
    const { xs, bar } = barLayout(7, 0, 700);
    expect(placeMarks([0, 1, 0, 3, 0, 0, 12], xs, bar)).toMatchObject([
      { index: 1, count: 1, counted: false, width: 6 },
      { index: 3, count: 3, counted: true, width: 14 },
      { index: 6, count: 12, counted: true, width: 21 },
    ]);
  });

  it('never touch, at any size', () => {
    for (const width of WIDTHS) {
      for (const count of COUNTS) {
        const { xs, bar } = barLayout(count, 44, width - 4);
        const placed = placeMarks(xs.map((_, i) => (i * 7) % 4), xs, bar);
        for (let i = 1; i < placed.length; i++) {
          expect(placed[i].x - placed[i].width / 2).toBeGreaterThan(placed[i - 1].x + placed[i - 1].width / 2);
        }
      }
    }
  });
});

describe('reading', () => {
  it('is over its day, and inside both edges', () => {
    expect(readingLeft(500, 200, 1000)).toBe(400);
    expect(readingLeft(20, 200, 1000)).toBe(0);
    expect(readingLeft(990, 200, 1000)).toBe(800);
    // As wide as the chart, or wider: it starts at the left edge.
    expect(readingLeft(300, 340, 340)).toBe(0);
    expect(readingLeft(300, 400, 340)).toBe(0);
  });

  it('knows a pointer on its way up to it from one going along the days', () => {
    const box = { left: 300, right: 700, bottom: 70 };
    expect(headsFor({ x: 500, y: 250 }, { x: 510, y: 220 }, box)).toBe(true);
    expect(headsFor({ x: 500, y: 250 }, { x: 540, y: 248 }, box)).toBe(false);
    expect(headsFor({ x: 500, y: 250 }, { x: 500, y: 280 }, box)).toBe(false);
    expect(headsFor({ x: 500, y: 250 }, { x: 540, y: 250 }, box)).toBe(false);
    // Up, but past its side.
    expect(headsFor({ x: 900, y: 250 }, { x: 905, y: 220 }, box)).toBe(false);
    // Already as high as the box.
    expect(headsFor({ x: 800, y: 60 }, { x: 790, y: 50 }, box)).toBe(false);
  });

  it('says a day, a week, and a week over the new year', () => {
    const now = new Date(2026, 11, 22);
    const plain = (s: string) => s.replace(/[\u2009\u202f]/g, ' ');
    expect(plain(spanLabel('2026-12-16', '2026-12-22', now))).toBe('Dec 16 – 22');
    expect(plain(spanLabel('2026-11-28', '2026-12-04', now))).toBe('Nov 28 – Dec 4');
    expect(plain(spanLabel('2025-12-28', '2026-01-03', now))).toBe('Dec 28, 2025 – Jan 3, 2026');
    expect(spanLabel('2025-12-28', '2025-12-28', now)).toBe('Dec 28, 2025');
  });

  it('finds the day it is compared with, over a clock change too', () => {
    expect(dayBefore({ from: '2026-11-10', to: '2026-11-10' }, 30)).toEqual({ from: '2026-10-11', to: '2026-10-11' });
    expect(dayBefore({ from: '2026-12-15', to: '2026-12-21' }, 365)).toEqual({ from: '2025-12-15', to: '2025-12-21' });
  });

  it('says the difference in the way people say it', () => {
    expect(difference('views', 121, 100)).toEqual({ way: 'up', label: '21%', words: '21% more' });
    expect(difference('views', 50, 200)).toEqual({ way: 'down', label: '75%', words: '75% less' });
    expect(difference('followers', 11_200, 12_400)).toEqual({ way: 'down', label: '1,200', words: '1,200 fewer' });
    expect(difference('engagement', 4.6, 4.2)).toEqual({ way: 'up', label: '0.4 points', words: '0.4 points more' });
    expect(difference('views', 1000, 1001)?.way).toBe('same');
    expect(difference('engagement', 4.61, 4.6)?.way).toBe('same');
    expect(difference('views', 0, 0)?.way).toBe('same');
  });

  it('says nothing where there is nothing to compare', () => {
    expect(difference('views', null, 100)).toBeNull();
    expect(difference('views', 100, null)).toBeNull();
    expect(difference('views', 100, 0)).toBeNull(); // no percentage of nothing, or of next to nothing
    expect(difference('views', 893, 9)).toBeNull();
    expect(difference('views', 5000, 100)).toBeNull();
    expect(difference('followers', 12, 9)?.label).toBe('3');
  });

  it('says what a week’s number is', () => {
    const [day, week] = [{ from: iso(0), to: iso(0) }, { from: iso(6), to: iso(0) }];
    expect(sayPoint('views', 1234, week)).toBe('1,234 views');
    expect(sayPoint('reached', 1234.4, week)).toBe('1,234 accounts a day');
    expect(sayPoint('followers', 11_200, week)).toBe('11,200 followers at the end');
    expect(sayPoint('reached', 1, day)).toBe('1 account');
    expect(sayPoint('engagement', 4.25, day)).toBe('4.3% engagement');
  });

  it('a day can change until 48 hours after it ended in California', () => {
    const now = Date.UTC(2026, 11, 22, 20); // noon there
    expect(canStillChange('views', '2026-12-21', now)).toBe(true);
    expect(canStillChange('views', '2026-12-20', now)).toBe(true);
    expect(canStillChange('views', '2026-12-19', now)).toBe(false);
    // Midnight there, 48 hours after the 19th was over.
    expect(canStillChange('views', '2026-12-19', Date.UTC(2026, 11, 22, 7, 59))).toBe(true);
    expect(canStillChange('views', '2026-12-19', Date.UTC(2026, 11, 22, 8))).toBe(false);
    expect(canStillChange('followers', '2026-12-21', now)).toBe(false);
  });
});

describe('the number on the chart itself', () => {
  const list = (...values: (number | null)[]) => values.map((value) => ({ value }));
  it('is the highest bar, or the end of a line', () => {
    expect(calloutIndex(list(3, 9, null, 9, 4), false)).toBe(1);
    expect(calloutIndex(list(3, 9, null, 9, 4, null), true)).toBe(4);
    expect(calloutIndex(list(3, 9, 0), true)).toBe(2); // not the 9 of the day before
  });
  it('is left out when all is missing, and for bars that are all 0', () => {
    expect(calloutIndex(list(null, null), false)).toBe(-1);
    expect(calloutIndex(list(null, null), true)).toBe(-1);
    expect(calloutIndex(list(0, 0), false)).toBe(-1);
    expect(calloutIndex([], false)).toBe(-1);
  });
});

describe('the big screen', () => {
  const at = (width: number, height: number, own: number) => wallScale({ width, height }, own);
  it('shows the same picture on 720p, 1080p and 4K', () => {
    const [hd, full, uhd] = [at(1280, 720, 790), at(1920, 1080, 1190), at(3840, 2160, 2480)];
    expect([hd, full, uhd].map((u) => Math.round(u * 100) / 100)).toEqual([1.1, 1.65, 3.3]);
    // The same part of the chart's width, within a few percent.
    expect(hd / 790 / (full / 1190)).toBeCloseTo(1, 1);
    expect(uhd / 2480 / (full / 1190)).toBeCloseTo(1, 1);
  });
  it('doesn’t depend on whether the chart has the screen to itself', () => {
    expect(at(1920, 1080, 1824)).toBe(at(1920, 1080, 1190));
  });
  it('is never smaller than on the page, upright or on a phone', () => {
    expect(at(1080, 1920, 1000)).toBeCloseTo(1.98);
    expect(at(390, 844, 350)).toBe(1);
    expect(at(844, 390, 500)).toBe(1);
    expect(at(1920, 1080, 0)).toBe(1);
  });
});

describe('small charts', () => {
  it('draws neighbours as their average when there are too many', () => {
    expect(thin([1, 2, 3], 5)).toEqual([1, 2, 3]);
    expect(thin([9, 1, 3, null, 5, null, null], 4)).toEqual([9, 2, 5, null]);
    expect(thin(Array(90).fill(1), 30)).toHaveLength(30);
    expect(thin([], 10)).toEqual([]);
  });

  it('ranked bars: a share of the longest, a trace for tiny ones, nothing for 0', () => {
    expect(barShare(50, 200)).toBe(25);
    expect(barShare(1, 1_000_000)).toBe(0.6);
    expect(barShare(0, 100)).toBe(0);
    expect(barShare(-5, 100)).toBe(0);
    expect(barShare(5, 0)).toBe(0);
    expect(barShare(300, 200)).toBe(100);
  });
});
