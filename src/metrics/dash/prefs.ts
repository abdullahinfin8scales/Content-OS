import { create } from 'zustand';
import { METRIC_ORDER, RANGES, type DayMetric, type PostMetric, type Range } from '../dashboard';
import type { AudienceKind } from '../types';

/** What best posts can be ranked by. */
export const SORTS = ['views', 'engagement', 'shares', 'saves', 'watch'] as const satisfies readonly PostMetric[];
export type Sort = (typeof SORTS)[number];

export const AUDIENCE_ORDER: AudienceKind[] = ['age', 'gender', 'country', 'city'];

/** How the dashboard is set up. */
export interface Choices {
  range: Range;
  /** The number on the big chart. */
  metric: DayMetric;
  /** Draw the period before behind it. */
  compare: boolean;
  view: 'chart' | 'table';
  sort: Sort;
  audience: AudienceKind;
}

const DEFAULTS: Choices = { range: 30, metric: 'views', compare: false, view: 'chart', sort: 'views', audience: 'age' };

const KEY = 'infin8.dashboard';

/** Saved choices, each one checked by itself: whatever is unknown or broken falls back to its default. */
export function readChoices(saved: string | null): Choices {
  let from: Partial<Record<keyof Choices, unknown>> = {};
  try {
    const value: unknown = JSON.parse(saved ?? '');
    if (value && typeof value === 'object') from = value;
  } catch {
    // Nothing saved yet, or not readable.
  }
  const one = <T>(value: unknown, allowed: readonly T[], otherwise: T) => (allowed.includes(value as T) ? (value as T) : otherwise);
  return {
    range: one(from.range, RANGES.map((r) => r.days), DEFAULTS.range),
    metric: one(from.metric, METRIC_ORDER, DEFAULTS.metric),
    compare: one(from.compare, [true, false], DEFAULTS.compare),
    view: one<Choices['view']>(from.view, ['chart', 'table'], DEFAULTS.view),
    sort: one<Sort>(from.sort, SORTS, DEFAULTS.sort),
    audience: one(from.audience, AUDIENCE_ORDER, DEFAULTS.audience),
  };
}

function load(): Choices {
  try {
    return readChoices(localStorage.getItem(KEY));
  } catch {
    return DEFAULTS; // storage is blocked
  }
}

/** The choices of this device, and how far down the page was (kept while the app is open, like Posts does). */
export const useDashboard = create<Choices & { scroll: number }>(() => ({ ...load(), scroll: 0 }));

export function choose(patch: Partial<Choices>) {
  useDashboard.setState(patch);
  const { range, metric, compare, view, sort, audience } = useDashboard.getState();
  try {
    localStorage.setItem(KEY, JSON.stringify({ range, metric, compare, view, sort, audience } satisfies Choices));
  } catch {
    // They still hold until the app is closed.
  }
}
