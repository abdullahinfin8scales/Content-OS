import { describe, expect, it } from 'vitest';
import { lineParts, nearestIndex, placeLabels, tickLabels, timeTicks, valueScale } from '../src/metrics/scale';

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const full = (n: number) => n.toLocaleString('en-US');
const short = (n: number) => `${Math.round(n / 100) / 10}K`;

describe('side axis', () => {
  it('starts at 0 and ends on a round number above the highest value', () => {
    expect(valueScale([0, 130, 842])).toEqual({ min: 0, max: 1000, ticks: [0, 250, 500, 750, 1000] });
    expect(valueScale([42, 60]).min).toBe(0);
    expect(valueScale([3])).toEqual({ min: 0, max: 3, ticks: [0, 1, 2, 3] });
  });

  it('never shows half a like', () => {
    for (const high of [1, 2, 5, 7, 9, 10, 13, 26]) {
      const { ticks, max } = valueScale([0, high]);
      expect(ticks.every(Number.isInteger)).toBe(true);
      expect(max).toBeGreaterThanOrEqual(high);
    }
  });

  it('zooms in when the values are close together, and covers them all', () => {
    const { min, max, ticks } = valueScale([100_000, 100_400, 101_000]);
    expect(min).toBe(100_000);
    expect(max).toBe(101_000);
    expect(ticks.length).toBeGreaterThan(2);
    const falling = valueScale([980, 912, 940]);
    expect(falling.min).toBeLessThanOrEqual(912);
    expect(falling.max).toBeGreaterThanOrEqual(980);
  });

  it('copes with nothing, all zeros and one unchanged value', () => {
    expect(valueScale([]).ticks).toEqual([0, 1]);
    expect(valueScale([0, 0]).ticks).toEqual([0, 1]);
    expect(valueScale([500, 500]).min).toBe(0);
  });

  it('keeps watch times to steps that read differently', () => {
    const { ticks } = valueScale([7400, 7500], { least: 100 });
    expect(ticks).toEqual([7400, 7500]);
    expect(valueScale([0, 9000], { least: 100 }).ticks.every((t) => t % 100 === 0)).toBe(true);
  });

  it('shortens labels from 10,000 up, unless two would read the same', () => {
    expect(tickLabels([0, 2500, 5000], short, full)).toEqual(['0', '2,500', '5,000']);
    expect(tickLabels([0, 10_000, 20_000], short, full)).toEqual(['0K', '10K', '20K']);
    expect(tickLabels([101_210, 101_220], short, full)).toEqual(['101,210', '101,220']);
  });
});

describe('bottom axis', () => {
  it('marks whole hours, with the date at midnight', () => {
    const ticks = timeTicks(at(2026, 12, 3, 15, 20), at(2026, 12, 4, 9, 40), 7);
    expect(ticks.map((t) => new Date(t.at).getHours())).toEqual([18, 21, 0, 3, 6, 9]);
    expect(ticks[2].label).toMatch(/4/);
  });

  it('never makes more marks than fit, and keeps them in order and inside', () => {
    const from = at(2026, 1, 9, 10, 5);
    for (const days of [0.2, 1, 3, 9, 30, 100, 400, 1500]) {
      for (const max of [2, 4, 9]) {
        const to = from + days * 86_400_000;
        const ticks = timeTicks(from, to, max);
        expect(ticks.length).toBeLessThanOrEqual(Math.max(2, max));
        expect(ticks.length).toBeGreaterThan(0);
        ticks.forEach((t, i) => {
          expect(t.at).toBeGreaterThanOrEqual(i ? ticks[i - 1].at + 1 : from);
          expect(t.at).toBeLessThanOrEqual(to);
        });
      }
    }
  });

  it('falls back to both ends for a short stretch, and to one mark for a single moment', () => {
    const from = at(2026, 12, 3, 15, 5);
    expect(timeTicks(from, from + 20 * 60_000, 6).map((t) => t.at)).toEqual([from, from + 20 * 60_000]);
    expect(timeTicks(from, from, 6)).toHaveLength(1);
    expect(timeTicks(from, from + 5000, 6)).toHaveLength(1);
  });

  it('keeps labels inside the chart and apart', () => {
    const placed = placeLabels([{ x: 0, label: 'Dec 3' }, { x: 20, label: 'Dec 4' }, { x: 300, label: 'Dec 9' }], 300);
    expect(placed.map((p) => p.label)).toEqual(['Dec 3', 'Dec 9']);
    expect(placed[0].x).toBeGreaterThan(0);
    expect(placed[1].x).toBeLessThan(300);
  });
});

describe('line', () => {
  it('breaks where a number is missing instead of dropping to 0', () => {
    const points = [null, 5, 8, null, null, 7, 0].map((value, i) => ({ at: i, value }));
    expect(lineParts(points).map((part) => part.map((p) => p.value))).toEqual([[5, 8], [7, 0]]);
    expect(lineParts([{ value: null }])).toEqual([]);
  });

  it('finds the reading closest to the pointer', () => {
    expect(nearestIndex([10, 50, 200], 124)).toBe(1);
    expect(nearestIndex([10, 50, 200], 126)).toBe(2);
    expect(nearestIndex([10, 50, 200], -40)).toBe(0);
    expect(nearestIndex([], 4)).toBe(-1);
  });
});
