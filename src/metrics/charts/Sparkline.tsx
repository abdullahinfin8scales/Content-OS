import type { ReactNode } from 'react';
import { useWidth } from '../parts';
import { lineParts } from '../scale';
import { barLayout, barPath, thin } from './layout';

/**
 * A tiny trend without axes. Only a picture: the number next to it says it in
 * words. As wide as the place it is in, unless it is given a width.
 */
export function Sparkline({
  values,
  form,
  width,
  height = 32,
  className,
}: {
  /** Oldest first; null is a gap. */
  values: (number | null)[];
  form: 'bars' | 'line';
  width?: number;
  height?: number;
  className?: string;
}): ReactNode {
  const [box, own] = useWidth<HTMLSpanElement>();
  const w = width ?? own;
  return (
    <span ref={box} aria-hidden className={`block max-w-full overflow-hidden ${className ?? ''}`} style={{ width: width ?? '100%', height }}>
      {w > 0 && (
        <svg width={w} height={height} className="block">
          {form === 'bars' ? <Bars values={values} width={w} height={height} /> : <Line values={values} width={w} height={height} />}
        </svg>
      )}
    </span>
  );
}

function Bars({ values, width, height }: { values: (number | null)[]; width: number; height: number }) {
  // Under 4 px a bar it is a grey blur: neighbours are drawn as their average.
  const shown = thin(values, width / 4);
  const { xs, bar } = barLayout(shown.length, 0, width, { cap: 8, gap: 1.5 });
  const max = Math.max(0, ...shown.map((v) => v ?? 0));
  return shown.map((v, i) => {
    if (v === null) return null;
    // A 0 is a thin line on the floor, a missing day is nothing.
    const y = max > 0 ? Math.min(height - 1, (1 - Math.max(0, v) / max) * height) : height - 1;
    return <path key={i} d={barPath(xs[i], y, bar, height, 1.5) ?? undefined} fill="var(--viz-1)" />;
  });
}

function Line({ values, width, height }: { values: (number | null)[]; width: number; height: number }) {
  const shown = thin(values, width / 3);
  const known = shown.filter((v): v is number => v !== null);
  if (!known.length) return null;
  const [low, high] = [Math.min(...known), Math.max(...known)];
  const pad = 4;
  const x = (i: number) => (shown.length > 1 ? pad + (i / (shown.length - 1)) * (width - 2 * pad) : width - pad);
  // From the lowest to the highest: on a tile the shape matters, not the size. Nothing moved: a line through the middle.
  const y = (v: number) => (high > low ? pad + (1 - (v - low) / (high - low)) * (height - 2 * pad) : height / 2);
  const parts = lineParts(shown.map((value, i) => ({ value, x: x(i), y: value === null ? 0 : y(value) })));
  const end = parts.flat().at(-1)!;
  return (
    <>
      {parts.map((part) =>
        part.length > 1 ? (
          <polyline key={part[0].x} points={part.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')} fill="none" stroke="var(--viz-1)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
        ) : (
          <circle key={part[0].x} cx={part[0].x} cy={part[0].y} r={1.25} fill="var(--viz-1)" />
        ),
      )}
      <circle cx={end.x} cy={end.y} r={2.5} fill="var(--viz-1)" />
    </>
  );
}
