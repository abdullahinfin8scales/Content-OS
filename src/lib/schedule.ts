import { minutesOf } from './personalText';
import type { ID, Task } from './types';

/**
 * The maths behind the day's time grid (pure, so it can be tested): where a task
 * sits in minutes, how overlapping tasks share the width, and what a drop means.
 * Minutes are counted from midnight.
 */

/** A drag moves a task to the nearest 5 minutes. */
export const SNAP_MINUTES = 5;
/** How long a task with a start but no end is drawn (it has no length of its own). */
export const DEFAULT_MINUTES = 30;
/** The shortest a task can be made by dragging its edge. */
export const MIN_MINUTES = 5;
/** A block never draws shorter than this, so its title can still be read. Used to decide what overlaps. */
export const MIN_DRAWN_MINUTES = 20;
/** The last minute a task can end at (23:59). */
export const LAST_MINUTE = 23 * 60 + 59;

/** Rounds to the nearest `step` minutes. */
export const snapMinutes = (minutes: number, step = SNAP_MINUTES) => Math.round(minutes / step) * step;

export interface Slot {
  start: number;
  /** The end, or `start + DEFAULT_MINUTES` for a task with no end time. */
  end: number;
  /** False when the task has no end time of its own. */
  hasEnd: boolean;
}

/** Where a task sits on the grid, or null when it has no time (it lives in the Anytime list). */
export function slotOf(task: Pick<Task, 'time' | 'endTime'>): Slot | null {
  if (!task.time) return null;
  const start = minutesOf(task.time);
  if (task.endTime) {
    const end = minutesOf(task.endTime);
    if (end > start) return { start, end, hasEnd: true };
  }
  return { start, end: Math.min(start + DEFAULT_MINUTES, LAST_MINUTE + 1), hasEnd: false };
}

/** What a drop means: a time on the grid (with an end, or none), or a place in the Anytime list. */
export type DropLanding =
  | { kind: 'time'; time: string; endTime: string | null }
  | { kind: 'anytime'; afterId: ID | null; beforeId: ID | null };

export interface Column {
  /** Which column the block sits in, from 0. */
  col: number;
  /** How many columns its group of overlapping blocks is split into. */
  cols: number;
}

/**
 * Lays out blocks that overlap in time side by side, like a calendar day view.
 * Blocks that touch or overlap form a group; each takes the first column that is
 * free at its start, and the group's width is shared equally by its columns.
 * `end` should already be the drawn end (not shorter than `MIN_DRAWN_MINUTES`).
 */
export function layoutColumns(items: readonly { id: ID; start: number; end: number }[]): Map<ID, Column> {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id));
  const out = new Map<ID, Column>();
  let group: { id: ID; col: number }[] = [];
  let columnEnds: number[] = [];
  let groupEnd = -Infinity;

  const flush = () => {
    for (const g of group) out.set(g.id, { col: g.col, cols: columnEnds.length });
    group = [];
    columnEnds = [];
    groupEnd = -Infinity;
  };

  for (const item of sorted) {
    if (group.length && item.start >= groupEnd) flush();
    let col = columnEnds.findIndex((end) => end <= item.start);
    if (col < 0) col = columnEnds.length;
    columnEnds[col] = item.end;
    group.push({ id: item.id, col });
    groupEnd = Math.max(groupEnd, item.end);
  }
  flush();
  return out;
}

/** The end a block is drawn to: its own, but never shorter than `MIN_DRAWN_MINUTES`. */
export const drawnEnd = (slot: Slot) => Math.max(slot.end, slot.start + MIN_DRAWN_MINUTES);
