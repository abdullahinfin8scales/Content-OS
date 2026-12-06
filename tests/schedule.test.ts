import { describe, expect, it } from 'vitest';
import { drawnEnd, layoutColumns, slotOf, snapMinutes } from '../src/lib/schedule';

describe('slotOf', () => {
  it('is a task’s start and end in minutes', () => {
    expect(slotOf({ time: '09:10', endTime: '10:30' })).toEqual({ start: 550, end: 630, hasEnd: true });
  });

  it('draws a task with no end 30 minutes long, and says it has none', () => {
    expect(slotOf({ time: '09:00', endTime: null })).toEqual({ start: 540, end: 570, hasEnd: false });
    expect(slotOf({ time: '09:00' })).toEqual({ start: 540, end: 570, hasEnd: false });
  });

  it('ignores an end that is not after the start, and gives an Anytime task no slot', () => {
    expect(slotOf({ time: '09:00', endTime: '09:00' })).toMatchObject({ hasEnd: false });
    expect(slotOf({ time: '09:00', endTime: '08:00' })).toMatchObject({ hasEnd: false });
    expect(slotOf({ time: null, endTime: null })).toBeNull();
  });

  it('stops a task with no end at midnight', () => {
    expect(slotOf({ time: '23:50' })).toEqual({ start: 1430, end: 1440, hasEnd: false });
  });
});

describe('snapMinutes and drawnEnd', () => {
  it('snaps to the nearest 5 minutes', () => {
    expect([snapMinutes(542), snapMinutes(543), snapMinutes(547.4), snapMinutes(547.6), snapMinutes(550)]).toEqual([540, 545, 545, 550, 550]);
    expect(snapMinutes(37, 15)).toBe(30);
  });

  it('never draws a block shorter than 20 minutes', () => {
    expect(drawnEnd({ start: 600, end: 605, hasEnd: true })).toBe(620);
    expect(drawnEnd({ start: 600, end: 660, hasEnd: true })).toBe(660);
  });
});

describe('layoutColumns', () => {
  const at = (id: string, start: number, end: number) => ({ id, start, end });

  it('gives blocks that do not overlap the full width', () => {
    const out = layoutColumns([at('a', 540, 600), at('b', 600, 660), at('c', 700, 720)]);
    expect([...out.values()]).toEqual([
      { col: 0, cols: 1 },
      { col: 0, cols: 1 },
      { col: 0, cols: 1 },
    ]);
  });

  it('puts overlapping blocks side by side, splitting the width equally', () => {
    const out = layoutColumns([at('a', 540, 660), at('b', 600, 690)]);
    expect(out.get('a')).toEqual({ col: 0, cols: 2 });
    expect(out.get('b')).toEqual({ col: 1, cols: 2 });
  });

  it('reuses a free column inside a group, and starts again when the group ends', () => {
    // a 9–11 and b 9:30–10 overlap; c 10:15–11 only overlaps a, so it takes b's column; d is after all three.
    const out = layoutColumns([at('a', 540, 660), at('b', 570, 600), at('c', 615, 660), at('d', 700, 760)]);
    expect(out.get('a')).toEqual({ col: 0, cols: 2 });
    expect(out.get('b')).toEqual({ col: 1, cols: 2 });
    expect(out.get('c')).toEqual({ col: 1, cols: 2 });
    expect(out.get('d')).toEqual({ col: 0, cols: 1 });
  });

  it('puts blocks that start together in separate columns, longest first, whatever order they came in', () => {
    const out = layoutColumns([at('short', 600, 630), at('long', 600, 720), at('mid', 600, 660)]);
    expect(out.get('long')).toEqual({ col: 0, cols: 3 });
    expect(out.get('mid')).toEqual({ col: 1, cols: 3 });
    expect(out.get('short')).toEqual({ col: 2, cols: 3 });
  });

  it('lets a block start the moment the one before it ends in the same column', () => {
    const out = layoutColumns([at('a', 540, 600), at('b', 600, 660)]);
    expect(out.get('b')).toEqual({ col: 0, cols: 1 });
  });

  it('copes with nothing', () => {
    expect(layoutColumns([]).size).toBe(0);
  });
});
