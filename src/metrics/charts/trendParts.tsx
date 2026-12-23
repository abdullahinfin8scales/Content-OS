import { useLayoutEffect, useState, type RefObject } from 'react';
import { cx } from '../../components/ui/Button';
import { METRICS, type DayMetric, type SeriesPoint } from '../dashboard';
import { lineParts, type ValueScale } from '../scale';
import { barPath, calloutIndex, dayBefore, runs, spanLabel, stepPaths, type PlacedMark } from './layout';

/** Where everything of a trend chart sits, worked out once per size. */
export interface Frame {
  scale: ValueScale;
  left: number;
  right: number;
  top: number;
  floor: number;
  slot: number;
  bar: number;
  xs: number[];
  y: (value: number) => number;
}

interface MarksProps {
  points: SeriesPoint[];
  compare: boolean;
  /** Points whose number can still change. */
  moving: boolean[];
  active: number | null;
  chart: Frame;
  /** Everything is this many times larger on the big screen. */
  u: number;
}

/* One colour per thing, the same on every chart: the period is purple, the period before it blue, posts are pink. */
const NOW = 'var(--viz-1)';
const BEFORE = 'var(--viz-2)';
const POST = 'var(--viz-3)';
/** A bar whose number can still change: half as strong, but not see-through, or the period before would shine through it. */
const UNSETTLED = `color-mix(in srgb, ${NOW} 52%, var(--canvas))`;

/** An element's size in pixels, kept up to date (0 until it is measured). */
export function useSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight }));
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return size;
}

/* --------------------------------- key ----------------------------------- */

const ITEM = 'flex items-center gap-[0.55em]';

/** A short piece of the line itself: whole, or in dots where it can still change. */
const Stroke = ({ dotted }: { dotted?: boolean }) => (
  <svg aria-hidden viewBox="0 0 16 4" className="h-[0.33em] w-[1.33em] shrink-0">
    <line x1={1} x2={15} y1={2} y2={2} stroke={NOW} strokeWidth={2} strokeLinecap="round" strokeDasharray={dotted ? '0 4.6' : undefined} />
  </svg>
);

/** What the colours and dots mean, above the drawing. One plain series needs none. Makes way for a reading, which says it itself. */
export function Key({
  points,
  metric,
  days,
  compare,
  moving,
  posts,
  hidden,
}: {
  points: SeriesPoint[];
  metric: DayMetric;
  /** How far back the period before is. */
  days: number;
  compare: boolean;
  moving: boolean;
  posts: 'dots' | 'counts' | null;
  hidden: boolean;
}) {
  if (!points.length) return null;
  const bars = METRICS[metric].form === 'bars';
  const weekly = points.some((p) => p.from !== p.to);
  const now = { from: points[0].from, to: points[points.length - 1].to };
  const before = dayBefore(now, days);
  const square = 'h-[0.8em] w-[0.8em] shrink-0 rounded-[0.2em] bg-viz-1';
  return (
    <ul
      className={cx(
        'flex min-h-[5.3em] shrink-0 flex-wrap content-start gap-x-[1.5em] gap-y-[0.35em] pb-[0.5em] leading-[1.35] text-fg-3 tabular-nums transition-opacity duration-100',
        hidden && 'opacity-0',
      )}
    >
      {compare && (
        <>
          <li className={ITEM}>
            {bars ? <span aria-hidden className={square} /> : <Stroke />}
            <span className="text-fg">{spanLabel(now.from, now.to)}</span>
          </li>
          {points.some((p) => p.before !== null) ? (
            <li className={ITEM}>
              {bars ? (
                <span aria-hidden className="h-[0.8em] w-[1.2em] shrink-0 border-t-[0.14em] border-viz-2 bg-viz-2/20" />
              ) : (
                <span aria-hidden className="h-[0.14em] w-[1.33em] shrink-0 rounded-full bg-viz-2" />
              )}
              Before: {spanLabel(before.from, before.to)}
            </li>
          ) : (
            <li>Before: {spanLabel(before.from, before.to)}, no numbers</li>
          )}
        </>
      )}
      {weekly && <li>{bars ? 'Each bar is 7 days' : 'Each point is 7 days'}</li>}
      {moving && (
        <li className={ITEM}>
          {bars ? <span aria-hidden className={square} style={{ background: UNSETTLED }} /> : <Stroke dotted />}
          Can still change, Instagram is up to 48 hours late
        </li>
      )}
      {posts === 'dots' && (
        <li className={ITEM}>
          <span aria-hidden className="h-[0.5em] w-[0.5em] shrink-0 rounded-full bg-viz-3" />
          A post went out
        </li>
      )}
      {posts === 'counts' && <li>Numbers under the {bars ? 'bars' : 'line'}: posts that week</li>}
    </ul>
  );
}

/* -------------------------------- marks ---------------------------------- */

/** Stretches without a number, and why, so an empty place is never read as a 0. */
export function Gaps({ points, chart, u }: { points: SeriesPoint[]; chart: Frame; u: number }) {
  if (points.every((p) => p.value === null)) return null;
  const empty = [
    ...runs(points, (p) => p.value === null && !p.quiet).map((r) => ({ ...r, label: 'No numbers' })),
    ...runs(points, (p) => !!p.quiet).map((r) => ({ ...r, label: 'Too few views' })),
  ];
  return empty.map(({ first, last, label }) => {
    const x = chart.left + first * chart.slot;
    const width = (last - first + 1) * chart.slot;
    return (
      <g key={first}>
        <rect x={x} y={chart.top} width={width} height={chart.floor - chart.top} fill="var(--hover)" />
        {width >= 84 * u && (
          <text x={x + width / 2} y={chart.floor - 10 * u} textAnchor="middle" fontSize={11 * u} fill="var(--fg-3)">
            {label}
          </text>
        )}
      </g>
    );
  });
}

/** The day being read: its whole room lights up, or a hairline where that room is only a few pixels wide. */
export function Pointer({ x, chart, u }: { x: number; chart: Frame; u: number }) {
  if (chart.slot < 10 * u) return <line x1={x} x2={x} y1={0} y2={chart.floor} stroke="var(--fg-3)" strokeWidth={u} shapeRendering="crispEdges" />;
  const width = Math.min(chart.slot, 56 * u);
  return <rect x={x - width / 2} y={0} width={width} height={chart.floor} rx={4 * u} fill="var(--active)" />;
}

export function BarMarks({ points, compare, moving, active, chart, u }: MarksProps) {
  const { xs, y, bar, floor, slot } = chart;
  const around = bar * 1.75;
  const steps = compare ? stepPaths(points.map((p) => (p.before === null ? null : y(p.before))), xs, slot, around, floor) : [];
  const half = Math.min(slot, around) / 2;
  return (
    <>
      {steps.map((s) => (
        <path key={s.line} d={s.area} fill={BEFORE} fillOpacity={0.2} />
      ))}
      <g className="origin-bottom transition-transform duration-300 ease-out [transform-box:fill-box] motion-reduce:transition-none starting:scale-y-0 motion-reduce:starting:scale-y-100">
        {points.map((p, i) => {
          if (p.value === null) return null;
          const d = barPath(xs[i], y(p.value), bar, floor, 4 * u);
          const fill = moving[i] ? UNSETTLED : NOW;
          // A real 0 is a flat line on the floor: a day without a number has nothing.
          return d ? <path key={p.from} d={d} fill={fill} /> : <rect key={p.from} x={xs[i] - bar / 2} y={floor - 1.5 * u} width={bar} height={1.5 * u} fill={fill} />;
        })}
      </g>
      {/* In front of the bars, or a lower number would hide behind them. */}
      {steps.map((s) => (
        <path key={s.line} d={s.line} fill="none" stroke={BEFORE} strokeWidth={1.5 * u} />
      ))}
      {active !== null && compare && points[active].before !== null && (
        <line x1={xs[active] - half} x2={xs[active] + half} y1={y(points[active].before!)} y2={y(points[active].before!)} stroke={BEFORE} strokeWidth={3 * u} />
      )}
    </>
  );
}

export function LineMarks({ points, compare, moving, active, chart, u }: MarksProps) {
  const { xs, y, floor } = chart;
  const placed = points.map((p, i) => ({ i, value: p.value, x: xs[i], y: p.value === null ? 0 : y(p.value) }));
  const parts = lineParts(placed);
  const earlier = compare ? lineParts(points.map((p, i) => ({ value: p.before, x: xs[i], y: p.before === null ? 0 : y(p.before) }))) : [];
  const path = (list: { x: number; y: number }[]) => `M${list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('L')}`;
  const end = parts.flat().at(-1);
  const now = active === null ? undefined : placed[active];
  const dot = (p: { x: number; y: number }, r: number, key?: number) => <circle key={key} cx={p.x} cy={p.y} r={r * u} fill={NOW} stroke="var(--canvas)" strokeWidth={2 * u} />;
  return (
    <g className="transition-opacity duration-300 motion-reduce:transition-none starting:opacity-0 motion-reduce:starting:opacity-100">
      {earlier.map((part) =>
        part.length > 1 ? (
          <path key={part[0].x} d={path(part)} fill="none" stroke={BEFORE} strokeWidth={1.5 * u} strokeLinejoin="round" strokeLinecap="round" />
        ) : (
          <circle key={part[0].x} cx={part[0].x} cy={part[0].y} r={2 * u} fill={BEFORE} />
        ),
      )}
      {parts.map((part) => {
        if (part.length < 2) return dot(part[0], 4, part[0].i);
        // The stretch towards numbers that can still change is in dots.
        const firm = part.filter((p) => !moving[p.i]);
        const loose = part.slice(Math.max(0, firm.length - 1));
        return (
          <g key={part[0].i}>
            {/* Shading means "all of it, from 0", so only when the scale does start at 0. */}
            {chart.scale.min === 0 && !compare && <path d={`${path(part)}L${part.at(-1)!.x.toFixed(1)},${floor}L${part[0].x.toFixed(1)},${floor}Z`} fill={NOW} fillOpacity={0.16} />}
            {firm.length > 1 && <path d={path(firm)} fill="none" stroke={NOW} strokeWidth={2 * u} strokeLinejoin="round" strokeLinecap="round" />}
            {loose.length > 1 && <path d={path(loose)} fill="none" stroke={NOW} strokeWidth={2 * u} strokeLinecap="round" strokeDasharray={`0 ${4.6 * u}`} />}
          </g>
        );
      })}
      {end && dot(end, 4)}
      {now && now.value !== null && dot(now, 5)}
      {active !== null && compare && points[active].before !== null && (
        <circle cx={xs[active]} cy={y(points[active].before!)} r={4 * u} fill={BEFORE} stroke="var(--canvas)" strokeWidth={2 * u} />
      )}
    </g>
  );
}

/** The number of the highest bar, or of where a line ends: what the chart says before anyone touches it. A line leaves room for it on its right. */
export function Callout({ points, chart, u, line, label }: { points: SeriesPoint[]; chart: Frame; u: number; line: boolean; label: (n: number) => string }) {
  const at = calloutIndex(points, line);
  if (at < 0) return null;
  const text = label(points[at].value!);
  const half = (text.length * 6.6 * u) / 2;
  const [x, y] = [chart.xs[at], chart.y(points[at].value!)];
  return (
    <text
      x={line ? x + 9 * u : Math.max(chart.left + half, Math.min(x, chart.right - half))}
      y={line ? y : y - 6 * u}
      dy={line ? '0.34em' : undefined}
      textAnchor={line ? 'start' : 'middle'}
      fontSize={11 * u}
      fontWeight={560}
      fill="var(--fg)"
      stroke="var(--canvas)"
      strokeWidth={4 * u}
      strokeLinejoin="round"
      paintOrder="stroke"
      className="tabular-nums"
    >
      {text}
    </text>
  );
}

/** Under the axis: a dot for a post, a dot with a number for several, two small dots where that number doesn't fit. */
export function PostDot({ mark, y, u }: { mark: PlacedMark; y: number; u: number }) {
  if (!mark.counted) {
    const [height, at] = mark.count > 1 ? [4.5 * u, [y - 3.25 * u, y + 3.25 * u]] : [6 * u, [y]];
    const width = Math.min(mark.width, height);
    return at.map((middle) => <rect key={middle} x={mark.x - width / 2} y={middle - height / 2} width={width} height={height} rx={width / 2} fill={POST} />);
  }
  return (
    <g>
      <rect x={mark.x - mark.width / 2} y={y - 7 * u} width={mark.width} height={14 * u} rx={7 * u} fill={POST} />
      <text x={mark.x} y={y} dy="0.36em" textAnchor="middle" fontSize={11 * u} fontWeight={560} fill="var(--canvas)" className="tabular-nums">
        {mark.count}
      </text>
    </g>
  );
}

/** Posts per week, as plain numbers: nearly every week has some, and a row of dots would shout louder than the bars. */
export function PostCounts({ counts, xs, y, u }: { counts: number[]; xs: number[]; y: number; u: number }) {
  return counts.map(
    (count, i) =>
      count > 0 && (
        <text key={i} x={xs[i]} y={y} dy="0.36em" textAnchor="middle" fontSize={11 * u} fill="var(--fg-3)" className="tabular-nums">
          {count}
        </text>
      ),
  );
}
