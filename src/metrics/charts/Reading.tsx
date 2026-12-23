import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { cx } from '../../components/ui/Button';
import { METRICS, type Series, type SeriesPoint } from '../dashboard';
import { Cover } from '../parts';
import { dayBefore, difference, readingLeft, sayPoint, spanLabel } from './layout';
import type { TrendMark } from './TrendChart';

/** Posts listed before "+3": two rows are as high as the numbers next to them, so the card stays off the drawing. */
const FEW = 2;

/** A button that takes the card's whole height. */
const SIDE = 'shrink-0 border-l border-line font-medium text-fg transition-colors last:rounded-r-[0.8em] hover:bg-hover focus-visible:outline-offset-[-2px]';

interface ReadingProps {
  card: RefObject<HTMLDivElement | null>;
  series: Series;
  point: SeriesPoint;
  posts: TrendMark[];
  /** The period before is drawn, so its number says which mark it is. */
  compare: boolean;
  moving: boolean;
  pinned: boolean;
  onPin: () => void;
  onClose: () => void;
  /** The day it points at, and the room it has to stay inside. */
  x: number;
  width: number;
  /** Too narrow for both side by side: the posts go under the numbers, one of them to start with. */
  stacked: boolean;
}

/**
 * One day (or week) in full, above the drawing and always inside its edges: the
 * number, the one before it, and the posts that went out. The numbers are read
 * out by the slider, so only the posts are there for a screen reader.
 */
export function Reading({ card, series, point, posts, compare, moving, pinned, onPin, onClose, x, width, stacked }: ReadingProps) {
  const { metric } = series;
  const day = spanLabel(point.from, point.to);
  const [own, setOwn] = useState(0);
  // The day whose posts are all listed.
  const [all, setAll] = useState('');
  const few = stacked ? 1 : FEW;
  const list = useRef<HTMLUListElement>(null);
  const shown = all === day ? posts : posts.slice(0, few);

  // Its size depends on what it says: measured after every change, before it is painted.
  useLayoutEffect(() => {
    const now = card.current?.offsetWidth ?? 0;
    if (now !== own) setOwn(now);
  });

  // The button that listed them all is gone then: the keyboard goes on at the first post it added.
  const goOn = useRef(false);
  useEffect(() => {
    if (all && goOn.current) list.current?.querySelectorAll('a')[few]?.focus({ preventScroll: true });
    goOn.current = false;
  }, [all, few]);

  const earlier = dayBefore(point, series.now.days);
  const change = difference(metric, point.value, point.before);
  const Arrow = change?.way === 'down' ? ArrowDown : ArrowUp;
  return (
    <div
      ref={card}
      className="absolute top-0 z-10 flex max-w-full rounded-[0.85em] border border-line-strong bg-overlay leading-[1.35] tabular-nums"
      style={{ left: readingLeft(x, own, width), visibility: own ? 'visible' : 'hidden' }}
    >
      <div className={cx('flex min-w-0', stacked && 'flex-col')}>
        <div aria-hidden className="shrink-0 px-[0.85em] py-[0.6em] whitespace-nowrap">
          <p className="text-fg-3">
            {day}
            {moving && ' · can still change'}
          </p>
          <p className="mt-[0.1em] flex items-baseline gap-[0.6em]">
            <span className="text-[1.3em] font-[560] text-fg">{point.value === null ? (point.quiet ? 'Too few views to tell' : 'No number') : sayPoint(metric, point.value, point)}</span>
            {change && (
              <span className="inline-flex items-center gap-[0.15em] text-fg">
                {change.way !== 'same' && <Arrow className="size-[1em]" strokeWidth={2.2} />}
                {change.label}
              </span>
            )}
          </p>
          {point.before !== null && (
            <p className="mt-[0.15em] flex items-center gap-[0.5em] text-fg-3">
              {compare && <span className="h-[0.14em] w-[1em] rounded-full bg-viz-2" />}
              {METRICS[metric].full(point.before)} on {spanLabel(earlier.from, earlier.to)}
            </p>
          )}
        </div>
        {posts.length > 0 && (
          <div className={cx('min-w-0 border-line p-[0.35em]', stacked ? 'border-t' : 'border-l', all === day && 'max-h-[19em] overflow-y-auto')}>
            <ul ref={list} role="list" aria-label={`Posts, ${day}`} className={cx('flex h-full max-w-full flex-col justify-center', stacked ? 'w-full' : 'w-[21em]')}>
              {shown.map((post, i) => (
                <li key={`${post.href} ${i}`}>
                  <a href={post.href} draggable={false} className="flex items-center gap-[0.65em] rounded-[0.6em] p-[0.25em] text-fg transition-colors hover:bg-hover focus-visible:outline-offset-[-2px]">
                    <Cover url={post.cover} kind="image" glyph={13} className={posts.length === 1 && !stacked ? 'h-[3.6em] w-[2.9em] rounded-[0.45em]' : 'h-[2.2em] w-[1.8em] rounded-[0.35em]'} />
                    <span className={cx('min-w-0 leading-[1.2] font-medium break-words', posts.length === 1 && !stacked ? 'line-clamp-3' : 'line-clamp-2')}>{post.label}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {shown.length < posts.length && (
        <button
          type="button"
          aria-label={`Show all ${posts.length} posts`}
          onClick={(e) => {
            goOn.current = e.detail === 0; // pressed with a key, not clicked
            setAll(day);
            onPin();
          }}
          className={cx(SIDE, 'px-[0.8em]')}
        >
          +{posts.length - shown.length}
        </button>
      )}
      {pinned && (
        <button type="button" aria-label="Close" onClick={onClose} className={cx(SIDE, 'px-[0.6em]')}>
          <X className="size-[1.1em]" />
        </button>
      )}
    </div>
  );
}

/** The same reading for a screen reader, as the slider's value. */
export function spoken(series: Series, point: SeriesPoint, posts: TrendMark[], moving: boolean): string {
  const { metric, now } = series;
  const earlier = dayBefore(point, now.days);
  const change = difference(metric, point.value, point.before);
  return [
    spanLabel(point.from, point.to),
    point.value === null ? (point.quiet ? 'too few views to tell' : 'no number') : `${sayPoint(metric, point.value, point)}${moving ? ', can still change' : ''}`,
    point.before !== null && `${sayPoint(metric, point.before, point)} on ${spanLabel(earlier.from, earlier.to)}${change ? `, ${change.words}` : ''}`,
    posts.length > 0 && `${posts.length} ${posts.length === 1 ? 'post' : 'posts'} went out`,
  ]
    .filter(Boolean)
    .join('. ');
}
