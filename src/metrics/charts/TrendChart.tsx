import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { METRICS, type Series } from '../dashboard';
import { nearestIndex, tickLabels } from '../scale';
import { barLayout, calloutIndex, canStillChange, dateLabels, groupMarks, headsFor, placeMarks, trendScale, wallScale, type Spot } from './layout';
import { Reading, spoken } from './Reading';
import { BarMarks, Callout, Gaps, Key, LineMarks, Pointer, PostCounts, PostDot, useSize } from './trendParts';

/** A post that went out that day. */
export interface TrendMark {
  day: string;
  label: string;
  href: string;
  cover: string | null;
}

/**
 * One number over a period: bars for amounts per day, a line for levels, the
 * period before in blue behind it, and a pink dot under each day a post went out.
 * A day is read by hovering, by dragging a finger along the chart, or with the
 * arrow keys through a hidden slider. The reading sits above the drawing and its
 * posts are links: moving up to it holds it still, a click pins it.
 */
export function TrendChart({
  series,
  compare,
  marks,
  height,
  big = false,
}: {
  series: Series;
  /** Also draw the period before. */
  compare: boolean;
  marks?: TrendMark[];
  /** Of everything together, the key and the dates included. */
  height?: number;
  /** For a screen on the wall: the same chart with everything on it larger. */
  big?: boolean;
}): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const size = useSize(plot);
  const hintId = useId();

  const [active, setActive] = useState<number | null>(null);
  /** Clicked: stays until it is closed, whatever the pointer does. */
  const [pinned, setPinned] = useState(false);

  const { metric, points } = series;
  const info = METRICS[metric];
  const last = points.length - 1;
  const weekly = points.some((p) => p.from !== p.to);

  // One factor for everything, so the big screen gets the same chart and not another one.
  const u = big ? wallScale({ width: window.innerWidth, height: window.innerHeight }, size.width) : 1;

  const posts = useMemo(() => groupMarks(points, marks ?? []), [points, marks]);
  const counts = useMemo(() => posts.map((p) => p.length), [posts]);
  const most = Math.max(0, ...counts);
  // Over 12 months nearly every week has posts: only their numbers say something, and those need room.
  const under = most === 0 ? null : !weekly ? 'dots' : (size.width - 70 * u) / points.length >= (String(most).length * 7 + 3) * u ? 'counts' : null;

  // A week and its posts don't fit next to each other on a phone. Under each other they need more room above the drawing.
  const stacked = weekly && size.width < 460 * u;

  const chart = useMemo(() => {
    if (size.width <= 0 || size.height <= 0 || !points.length) return null;
    const scale = trendScale({ metric, points }, compare);
    const labels = tickLabels(scale.ticks, info.short, info.full);
    const char = 6.4 * u;
    const left = Math.ceil(Math.max(...labels.map((l) => l.length)) * char + 10 * u);
    // A line's last number stands next to its end.
    const end = info.form === 'line' ? calloutIndex(points, true) : -1;
    const right = Math.max(left + 40, size.width - (end < 0 ? 4 * u : info.full(points[end].value).length * char + 6 * u));
    const top = (stacked && most > 0 ? 30 : 16) * u;
    const floor = size.height - (under ? 38 : 24) * u;
    const { slot, bar, xs } = barLayout(points.length, left, right, { cap: 24 * u, gap: 2 * u });
    const y = (v: number) => top + (1 - (Math.max(scale.min, v) - scale.min) / (scale.max - scale.min)) * (floor - top);
    return { scale, labels, left, right, top, floor, slot, bar, xs, y, dates: dateLabels(points, xs, size.width, 6.2 * u) };
  }, [size.width, size.height, points, metric, compare, info, under, stacked, most, u]);

  /* ------------------------------ reading ------------------------------ */

  /** Where the pointer was when it came to the day being read, and how high it got since. */
  const from = useRef<(Spot & { top: number }) | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const byTouch = useRef(false);

  const close = () => {
    clearTimeout(hold.current);
    setActive(null);
    setPinned(false);
  };
  useEffect(() => () => clearTimeout(hold.current), []);

  // Another period has other days: what was read no longer means anything.
  const period = `${series.now.from} ${series.now.to}`;
  const [readIn, setReadIn] = useState(period);
  if (readIn !== period) {
    setReadIn(period);
    setActive(null);
    setPinned(false);
  }

  // A reading left by a finger, or pinned, stays until something else is touched.
  const open = active !== null;
  useEffect(() => {
    if (!open) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const spot = (e: { clientX: number; clientY: number }): Spot => {
    const box = root.current!.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const inCard = (e: { target: EventTarget }) => !!card.current?.contains(e.target as Node);
  const inPlot = (e: { target: EventTarget }) => !!plot.current?.contains(e.target as Node);

  const onMove = (e: PointerEvent) => {
    if (!chart) return;
    if (inCard(e)) {
      clearTimeout(hold.current);
      from.current = null;
      return;
    }
    if (pinned && e.pointerType !== 'touch') return;
    // The key is above the drawing: passing over it opens nothing.
    if (!open && !inPlot(e)) return;
    const to = spot(e);
    const next = nearestIndex(chart.xs, to.x);
    if (next === active) {
      clearTimeout(hold.current);
      return;
    }
    const start = from.current;
    if (start && active !== null && posts[active]?.length && card.current && e.pointerType !== 'touch') {
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = card.current;
      if (headsFor(start, to, { left: offsetLeft, right: offsetLeft + offsetWidth, bottom: offsetTop + offsetHeight })) {
        // On its way up to the posts: the days it crosses don't take the reading away, as long as it keeps rising.
        if (to.y >= start.top) return;
        start.top = to.y;
        clearTimeout(hold.current);
        hold.current = setTimeout(() => {
          from.current = { ...to, top: to.y };
          setActive(next);
        }, 350);
        return;
      }
    }
    clearTimeout(hold.current);
    from.current = { ...to, top: to.y };
    setActive(next);
  };

  const onClick = (e: MouseEvent) => {
    // A finger's reading already stays by itself.
    if (!chart || byTouch.current) return;
    clearTimeout(hold.current);
    const at = nearestIndex(chart.xs, spot(e).x);
    if (pinned && at === active) return close();
    setActive(at);
    setPinned(true);
    // From here the arrow keys and Escape work too.
    slider.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !open) return;
    // Only the reading closes, not what the chart is in.
    e.stopPropagation();
    e.preventDefault();
    if (inCard(e)) slider.current?.focus({ preventScroll: true });
    else close();
  };

  /* -------------------------------- drawing ------------------------------- */

  const current = Math.min(active ?? last, last);
  const point = active === null ? null : (points[current] ?? null);
  const known = points.some((p) => p.value !== null || (compare && p.before !== null));
  const moving = points.map((p) => p.value !== null && canStillChange(metric, p.to));

  return (
    <div
      ref={root}
      className="relative flex w-full cursor-default touch-pan-y touch-pinch-zoom flex-col rounded-lg select-none has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-4 has-[input:focus-visible]:outline-[var(--ring)]"
      style={{ height: height ?? (big ? 560 : 340), fontSize: 12 * u }}
      // Clicking must not take the focus away from the slider, or the reading would close first.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        byTouch.current = e.pointerType === 'touch';
        if (!inCard(e) && inPlot(e) && byTouch.current && chart) {
          setPinned(false);
          setActive(nearestIndex(chart.xs, spot(e).x));
        }
      }}
      onPointerMove={onMove}
      onPointerLeave={(e) => {
        from.current = null;
        if (e.pointerType !== 'touch' && !pinned) close();
      }}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (!root.current?.contains(e.relatedTarget)) close();
      }}
    >
      {last >= 0 && (
        <>
          <input
            ref={slider}
            type="range"
            className="sr-only"
            min={0}
            max={last}
            step={1}
            value={current}
            aria-label={`${info.label}, ${weekly ? 'week by week' : 'day by day'}`}
            aria-valuetext={spoken(series, points[current], posts[current], moving[current])}
            aria-describedby={hintId}
            onChange={(e) => setActive(Number(e.target.value))}
            onFocus={() => setActive((i) => i ?? last)}
          />
          <span id={hintId} className="sr-only">
            Use the arrow keys to go through the {weekly ? 'weeks' : 'days'}
            {most > 0 && ', and Tab to reach the posts of the one you are on'}.
          </span>
        </>
      )}

      <Key points={points} metric={metric} days={series.now.days} compare={compare} moving={moving.includes(true)} posts={under} hidden={open} />

      <div ref={plot} className="relative min-h-0 flex-1" onClick={onClick}>
        {chart && (
          <svg aria-hidden width={size.width} height={size.height} className="absolute inset-0 block overflow-visible">
            {chart.scale.ticks.map((t, i) => (
              <g key={t}>
                <line x1={chart.left} x2={chart.right} y1={chart.y(t)} y2={chart.y(t)} stroke={i ? 'var(--line)' : 'var(--line-strong)'} strokeWidth={Math.max(1, Math.round(u / 1.4))} shapeRendering="crispEdges" />
                <text x={chart.left - 8 * u} y={chart.y(t)} dy="0.32em" textAnchor="end" fontSize={11 * u} fill="var(--fg-3)" className="tabular-nums">
                  {chart.labels[i]}
                </text>
              </g>
            ))}
            {chart.dates.map((d) => (
              <text key={`${d.x}-${d.label}`} x={d.x} y={size.height - 6 * u} textAnchor="middle" fontSize={11 * u} fill="var(--fg-3)" className="tabular-nums">
                {d.label}
              </text>
            ))}
            <Gaps points={points} chart={chart} u={u} />
            {active !== null && <Pointer x={chart.xs[current]} chart={chart} u={u} />}
            {/* Remounted for another number or period, so the bars grow again; new numbers for the same days just move. */}
            <g key={`${metric} ${series.now.days}`}>
              {info.form === 'bars' ? (
                <BarMarks points={points} compare={compare} moving={moving} active={active === null ? null : current} chart={chart} u={u} />
              ) : (
                <LineMarks points={points} compare={compare} moving={moving} active={active === null ? null : current} chart={chart} u={u} />
              )}
            </g>
            <Callout points={points} chart={chart} u={u} line={info.form === 'line'} label={info.full} />
            {under === 'counts' && <PostCounts counts={counts} xs={chart.xs} y={chart.floor + 11 * u} u={u} />}
            {under === 'dots' &&
              placeMarks(counts, chart.xs, chart.bar, { dot: 6 * u, char: 7 * u, gap: 2 * u }).map((m) => <PostDot key={m.index} mark={m} y={chart.floor + 11 * u} u={u} />)}
          </svg>
        )}
        {!known && <p className="absolute inset-0 flex items-center justify-center px-4 text-center text-[1.1em] text-fg-3">{points.some((p) => p.quiet) ? 'Too few views in these days to tell' : 'No numbers for these days yet'}</p>}
      </div>

      {chart && chart.scale.min > 0 && (
        <p className="mt-2 text-fg-3 tabular-nums">The scale starts at {info.full(chart.scale.min)}, not 0, so small changes are easier to see.</p>
      )}

      {point && chart && (
        <Reading
          card={card}
          series={series}
          point={point}
          posts={posts[current]}
          compare={compare}
          moving={moving[current]}
          pinned={pinned}
          onPin={() => setPinned(true)}
          onClose={close}
          x={chart.xs[current]}
          width={size.width}
          stacked={stacked}
        />
      )}
    </div>
  );
}
