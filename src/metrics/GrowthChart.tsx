import { useEffect, useId, useMemo, useState, type PointerEvent } from 'react';
import { useWidth } from './parts';
import { lineParts, momentLabel, nearestIndex, placeLabels, tickLabels, timeTicks, valueScale } from './scale';

export interface ChartPoint {
  at: number;
  /** null = no number at that moment: the line has a gap there. */
  value: number | null;
}

const HEIGHT = 264;
/** Room above the drawing for the reading, so it never covers the line. */
const TOP = 40;
const BOTTOM = 28;
const RIGHT = 10;

/**
 * One number over time, drawn by hand in SVG: real time along the bottom,
 * straight lines between readings, a gap where a number is missing. A point is
 * read by hovering, by dragging a finger along it, or with the arrow keys
 * through a hidden slider, which also reads each value out in a screen reader.
 */
export function GrowthChart({
  points,
  name,
  say,
  full,
  short,
  least = 1,
}: {
  points: ChartPoint[];
  /** What is drawn, e.g. "Views". */
  name: string;
  /** A reading in words: "1,234 views". */
  say: (n: number) => string;
  /** Labels on the side axis, in full ("12,000") and short ("12K"). */
  full: (n: number) => string;
  short: (n: number) => string;
  /** The smallest step on the side axis: 1 for counts, 100 (0.1 s) for watch times in ms. */
  least?: number;
}) {
  const [box, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const hintId = useId();

  // From the first reading that has this number; a gap at the end stays visible.
  const shown = useMemo(() => {
    const first = points.findIndex((p) => p.value !== null);
    return first < 0 ? [] : points.slice(first);
  }, [points]);

  const chart = useMemo(() => {
    if (!shown.length || width <= 0) return null;
    const scale = valueScale(shown.flatMap((p) => (p.value === null ? [] : [p.value])), { least });
    const labels = tickLabels(scale.ticks, short, full);
    const left = Math.ceil(Math.max(...labels.map((l) => l.length)) * 6.6) + 10;
    const right = Math.max(left + 40, width - RIGHT);
    const from = shown[0].at;
    const to = shown[shown.length - 1].at;
    const x = (at: number) => (to > from ? left + ((at - from) / (to - from)) * (right - left) : (left + right) / 2);
    const y = (value: number) => TOP + (1 - (value - scale.min) / (scale.max - scale.min)) * (HEIGHT - TOP - BOTTOM);
    const parts = lineParts(shown.map((p) => ({ ...p, x: x(p.at), y: p.value === null ? 0 : y(p.value) })));
    const ticks = timeTicks(from, to, Math.floor((right - left) / 84));
    return {
      left,
      right,
      parts,
      dots: parts.flat(),
      fromZero: scale.min === 0,
      base: scale.min,
      grid: scale.ticks.map((t, i) => ({ y: y(t), label: labels[i] })),
      times: placeLabels(ticks.map((t) => ({ x: x(t.at), label: t.label })), width),
    };
  }, [shown, width, least, short, full]);

  // A reading left by a finger stays until something else is touched.
  useEffect(() => {
    if (active === null) return;
    const clear = (e: globalThis.PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener('pointerdown', clear);
    return () => document.removeEventListener('pointerdown', clear);
  }, [active, box]);

  const readings = useMemo(() => shown.filter((p): p is { at: number; value: number } => p.value !== null), [shown]);
  const last = readings.length - 1;
  if (last < 0) return null;

  const point = active === null ? null : chart?.dots[Math.min(active, last)];
  const current = Math.min(active ?? last, last);

  const follow = (e: PointerEvent<HTMLDivElement>) => {
    if (!chart) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setActive(nearestIndex(chart.dots.map((d) => d.x), e.clientX - rect.left));
  };

  return (
    <div>
      <div
        ref={box}
        className="relative w-full cursor-crosshair touch-pan-y touch-pinch-zoom rounded-lg select-none has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-[var(--ring)]"
        style={{ height: HEIGHT }}
        onPointerDown={follow}
        onPointerMove={follow}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') setActive(null);
        }}
      >
        <input
          type="range"
          className="sr-only"
          min={0}
          max={last}
          step={1}
          value={current}
          aria-label={`${name} over time`}
          aria-valuetext={`${say(readings[current].value)}, ${momentLabel(readings[current].at)}`}
          aria-describedby={hintId}
          onChange={(e) => setActive(Number(e.target.value))}
          onFocus={() => setActive((i) => i ?? last)}
          onBlur={() => setActive(null)}
        />
        <span id={hintId} className="sr-only">
          Use the arrow keys to go through the readings.
        </span>
        {chart && (
          <svg aria-hidden width={width} height={HEIGHT} className="absolute inset-0 block overflow-visible">
            {chart.grid.map((g) => (
              <g key={g.label}>
                <line x1={chart.left} x2={chart.right} y1={g.y} y2={g.y} stroke="var(--line)" strokeWidth={1} shapeRendering="crispEdges" />
                <text x={chart.left - 8} y={g.y} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--fg-3)" className="tabular-nums">
                  {g.label}
                </text>
              </g>
            ))}
            {chart.times.map((t) => (
              <text key={`${t.x}-${t.label}`} x={t.x} y={HEIGHT - 6} textAnchor="middle" fontSize={11} fill="var(--fg-3)" className="tabular-nums">
                {t.label}
              </text>
            ))}
            {chart.parts.map((part) => {
              if (part.length < 2) return null;
              const line = part.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('L');
              const floor = HEIGHT - BOTTOM;
              return (
                <g key={part[0].at}>
                  {/* Shading means "all of it, from 0", so only when the scale does start at 0. */}
                  {chart.fromZero && <path d={`M${line}L${part[part.length - 1].x.toFixed(1)},${floor}L${part[0].x.toFixed(1)},${floor}Z`} fill="var(--viz-1)" fillOpacity={0.16} />}
                  <path d={`M${line}`} fill="none" stroke="var(--viz-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                </g>
              );
            })}
            {chart.parts.map((part) =>
              part.length === 1 || chart.dots.length <= 12
                ? part.map((p) => <circle key={p.at} cx={p.x} cy={p.y} r={3} fill="var(--viz-1)" />)
                : null,
            )}
            {point && <line x1={point.x} x2={point.x} y1={TOP - 6} y2={HEIGHT - BOTTOM} stroke="var(--fg-3)" strokeWidth={1} shapeRendering="crispEdges" />}
            {[chart.dots[last], point].map((p, i) =>
              p ? <circle key={i} cx={p.x} cy={p.y} r={5} fill="var(--viz-1)" stroke="var(--canvas)" strokeWidth={2} /> : null,
            )}
          </svg>
        )}
        {point && active !== null && <Reading x={point.x} width={width} value={say(readings[current].value)} when={momentLabel(point.at)} />}
      </div>
      {chart && !chart.fromZero && (
        <p className="mt-2 text-[12px] text-fg-3 tabular-nums">The scale starts at {full(chart.base)}, not 0, so small changes are easier to see.</p>
      )}
    </div>
  );
}

/** The value under the pointer, above the drawing and always inside its edges. */
function Reading({ x, width, value, when }: { x: number; width: number; value: string; when: string }) {
  const [ref, own] = useWidth<HTMLDivElement>();
  const left = Math.max(0, Math.min(x - own / 2, width - own));
  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute top-0 flex h-7 items-center gap-2 rounded-lg border border-line-strong bg-overlay px-2.5 text-[12px] whitespace-nowrap tabular-nums"
      style={{ left, visibility: own ? 'visible' : 'hidden' }}
    >
      <span className="font-semibold text-fg">{value}</span>
      <span className="text-fg-3">{when}</span>
    </div>
  );
}
