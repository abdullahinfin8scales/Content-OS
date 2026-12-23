import { Minimize2, Pause, Play } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Mark } from '../../brand/Logo';
import { cx } from '../../components/ui/Button';
import { formatDate, formatLongDate, formatRelative, todayISO } from '../../lib/dates';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { loadMetrics } from '../../state/metrics';
import { Sparkline } from '../charts/Sparkline';
import { TrendChart, type TrendMark } from '../charts/TrendChart';
import { firstDay, METRIC_ORDER, METRICS, RANGES, type DayMetric, type Range } from '../dashboard';
import { KIND_LABEL, postTitle } from '../numbers';
import { Cover } from '../parts';
import { dayLabel } from '../scale';
import type { IgAccount, IgPost } from '../types';
import { bestOf, RANKS } from './BestPosts';
import { Change, FIGURE, useClock } from './parts';
import type { Sort } from './prefs';
import { coverage, datesOf, unitOf, usualMissing, type Reading, type Readings } from './readings';

/** Each number stays on the big chart this long. */
const TURN = 20_000;
/** The pings bring changes at once; this is for one that was missed. */
const RELOAD = 10 * 60_000;
/** The pointer goes away when the mouse rests. */
const IDLE = 3_000;

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

/**
 * Everything is measured in `--u`: one pixel of a 1920 × 1080 drawing, so it fills
 * any screen the same way, from 720p to 4K. Upright screens have a drawing of their
 * own (900 × 1600), and phones a narrower one with larger text. Never under half a
 * pixel: a phone lying on its side scrolls rather than become unreadable.
 * Tailwind's spacing follows it, so `p-12` is 48 of them.
 */
const SCALE = '[--u:max(0.5px,min(calc(100vw/1920),calc(100dvh/1080)))] portrait:[--u:min(calc(100vw/900),calc(100dvh/1600))] max-sm:portrait:[--u:calc(100vw/640)] [--spacing:calc(var(--u)*4)]';

export function Wall({
  board,
  error,
  all,
  posts,
  marks,
  range,
  first,
  compare,
  sort,
  onLeave,
}: {
  board: IgAccount;
  /** The cloud can't be read: what is shown is the last copy. */
  error: string | null;
  all: Readings | null;
  posts: IgPost[];
  marks: TrendMark[];
  range: Range;
  /** The number to start with: the one chosen on the page. */
  first: DayMetric;
  compare: boolean;
  sort: Sort;
  onLeave: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const clock = useClock();
  const awake = useAwake(box);
  const [over, setOver] = useState(false);
  const turn = useTurn(all, first, awake && over);
  const phone = useMediaQuery('(max-width: 639px)');
  useKeepOpen();

  // The page behind it is out of reach, for the keyboard and for screen readers.
  useLayoutEffect(() => {
    const root = document.getElementById('root');
    if (root) root.inert = true;
    box.current?.focus({ preventScroll: true });
    return () => {
      if (root) root.inert = false;
    };
  }, []);

  // Nobody can change the ranking here, so one without any posts gives way to views.
  const { by, top } = useMemo(() => {
    const best = bestOf(posts, sort, 4);
    return best.top.length ? best : bestOf(posts, 'views', 4);
  }, [posts, sort]);
  const long = RANGES.find((r) => r.days === range)!.long;
  const reading = all?.[turn.metric];
  // Old numbers must not pass for today's.
  const stopped = error ? 'No connection, these are the last numbers saved here' : board.status !== 'connected' ? (board.lastSyncedAt === null ? 'Not updating' : `Not updating since ${dayLabel(board.lastSyncedAt)}`) : null;

  return createPortal(
    <div
      ref={box}
      data-wall=""
      role="dialog"
      aria-modal="true"
      aria-label="Dashboard in full screen"
      tabIndex={-1}
      className={cx('fixed inset-0 z-[60] overflow-y-auto bg-canvas text-fg outline-none', SCALE, !awake && 'cursor-none [&_*]:cursor-none!')}
    >
      <div className="flex min-h-full flex-col gap-8 px-12 pt-9 pb-10 landscape:h-full landscape:min-h-[600px] portrait:gap-6 portrait:px-8 portrait:pt-7 portrait:pb-8">
        <header className="flex items-center gap-6 portrait:flex-wrap portrait:gap-y-3">
          <Mark className="h-9 w-auto shrink-0" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[calc(var(--u)*32)] leading-tight font-[560] tracking-[-0.02em]">{board.username ? `@${board.username}` : board.name || 'Instagram'}</h1>
            <p className="text-[calc(var(--u)*20)] leading-snug text-fg-3 landscape:truncate">
              {[all ? `${long}, ${datesOf(all.views.series.now)}` : long, !stopped && board.lastSyncedAt !== null && `Updated ${formatRelative(board.lastSyncedAt, clock.getTime())}`].filter(Boolean).join(' · ')}
              {stopped && <span className="text-fg"> · {stopped}</span>}
            </p>
          </div>
          <div className="text-right portrait:hidden">
            <p className="text-[calc(var(--u)*32)] leading-tight font-[560] tracking-[-0.02em]">{time.format(clock)}</p>
            <p className="text-[calc(var(--u)*20)] leading-snug text-fg-3">{formatLongDate(clock)}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {all && (
              <WallButton label={turn.playing ? 'Pause' : 'Play'} hint={turn.playing ? 'Stay on this number' : 'Go through the numbers'} onClick={turn.toggle}>
                {turn.playing ? <Pause aria-hidden className="h-6 w-6" /> : <Play aria-hidden className="h-6 w-6" />}
              </WallButton>
            )}
            <WallButton label="Leave full screen" hint="Leave full screen (Escape)" onClick={onLeave}>
              <Minimize2 aria-hidden className="h-6 w-6" />
            </WallButton>
          </div>
        </header>

        {all ? (
          <WallTiles all={all} range={range} metric={turn.metric} running={turn.running} round={turn.round} onPick={turn.pick} />
        ) : (
          <p className="border-y border-line py-10 text-[calc(var(--u)*30)] leading-snug">Views, followers and visits day by day arrive with the next update from Instagram.</p>
        )}

        <div className={cx('grid min-h-0 flex-1 gap-16 portrait:grid-cols-1 portrait:gap-6', reading && top.length > 0 && 'portrait:grid-rows-[minmax(0,1fr)_auto] landscape:grid-cols-[minmax(0,1fr)_calc(var(--u)*520)]')}>
          {reading && (
            <section aria-labelledby="wall-metric" className="flex min-h-0 min-w-0 flex-col portrait:min-h-[calc(var(--u)*250)] max-sm:portrait:min-h-[300px]" onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
              <h2 id="wall-metric" className="text-[calc(var(--u)*30)] leading-tight font-[560] tracking-[-0.02em]">
                {METRICS[turn.metric].label}
              </h2>
              <p className="mt-1 mb-5 text-[calc(var(--u)*20)] leading-snug text-fg-3">{METRICS[turn.metric].hint}</p>
              <Fill>{(height) => <TrendChart key={turn.metric} series={reading.series} compare={compare} marks={marks} height={height} big={!phone} />}</Fill>
            </section>
          )}
          {top.length > 0 && (
            <section aria-labelledby="wall-best" className="flex min-h-0 min-w-0 flex-col">
              <h2 id="wall-best" className="text-[calc(var(--u)*30)] leading-tight font-[560] tracking-[-0.02em]">
                {posts.length === 1 ? 'Latest post' : 'Best posts'}
              </h2>
              <p className="mt-1 mb-5 text-[calc(var(--u)*20)] leading-snug text-fg-3">
                {/* Posts go up to today, the numbers next to them to Instagram's latest full day. */}
                {posts.length === 1 ? 'The only one' : 'Posted'} since {formatDate(firstDay(range, todayISO()))}
                {posts.length > 1 && `, by ${RANKS[by].label.toLowerCase()}`}
              </p>
              {/* Next to the chart a list; with the screen to themselves, large covers side by side. */}
              <ol className={reading ? 'flex min-h-0 flex-1 flex-col gap-5 portrait:gap-4' : 'grid grid-cols-4 gap-10 portrait:grid-cols-3 portrait:gap-6'}>
                {top.map(({ post, value }, i) => (
                  <li key={post.id} className={cx('min-w-0', reading && 'flex items-center gap-5', i > 2 && 'portrait:hidden')}>
                    <Cover
                      url={post.thumbUrl}
                      kind={post.kind}
                      glyph={28}
                      className={cx('rounded-[calc(var(--u)*12)]', reading ? 'h-28 w-[calc(var(--u)*90)] portrait:h-20 portrait:w-16' : 'mb-5 aspect-[4/5] w-full')}
                    />
                    <div className="min-w-0">
                      <p>
                        <span className={cx('text-[calc(var(--u)*34)] leading-none', FIGURE)}>{RANKS[by].show(value)}</span>
                        <span className="text-[calc(var(--u)*20)]"> {RANKS[by].unit(value)}</span>
                      </p>
                      <p className="mt-1.5 line-clamp-1 text-[calc(var(--u)*21)] leading-snug break-words">{postTitle(post)}</p>
                      <p className="mt-0.5 text-[calc(var(--u)*18)] leading-snug text-fg-3">
                        {KIND_LABEL[post.kind]} · {dayLabel(post.postedAt)}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function WallButton({ label, hint, onClick, children }: { label: string; hint: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={hint}
      onClick={onClick}
      className="flex h-13 min-h-[40px] w-13 min-w-[40px] items-center justify-center rounded-[calc(var(--u)*14)] border border-line-strong text-fg transition-colors hover:border-fg-4 hover:bg-hover"
    >
      {children}
    </button>
  );
}

/* --------------------------------- Tiles --------------------------------- */

function WallTiles({ all, range, metric, running, round, onPick }: { all: Readings; range: Range; metric: DayMetric; running: boolean; round: number; onPick: (m: DayMetric) => void }) {
  const usual = usualMissing(all);
  return (
    <div role="group" aria-label="Show on the chart" className="grid grid-cols-6 gap-x-8 portrait:grid-cols-3 portrait:gap-y-8 max-sm:portrait:grid-cols-2 max-sm:portrait:gap-y-3">
      {METRIC_ORDER.map((m) => (
        <WallTile key={m} reading={all[m]} range={range} on={m === metric} running={running} round={round} days={all[m].series.missing === usual ? null : coverage(all[m].series)} onPick={() => onPick(m)} />
      ))}
    </div>
  );
}

function WallTile({ reading, range, on, running, round, days, onPick }: { reading: Reading; range: Range; on: boolean; running: boolean; round: number; days: string | null; onPick: () => void }) {
  const info = METRICS[reading.metric];
  const [box, { width, height }] = useBox<HTMLSpanElement>();
  const unit = reading.series.total !== null && unitOf(reading.metric);
  // Drawn at its size on a 1080p screen and enlarged from there, or its line is a hair on a 4K one.
  const scale = Math.max(1, height / 44);
  return (
    <button type="button" aria-pressed={on} onClick={onPick} className="relative flex min-w-0 flex-col items-start pt-5 text-left outline-offset-4">
      <Bar on={on} running={running} round={round} />
      <span className="max-w-full truncate text-[calc(var(--u)*22)] leading-snug">{info.label}</span>
      <span className={cx('mt-2 text-[calc(var(--u)*64)] leading-none', FIGURE)}>
        {info.short(reading.series.total)}
        {unit && <span className="text-[calc(var(--u)*24)] font-normal tracking-normal text-fg-3"> {unit}</span>}
      </span>
      <span className="mt-3 flex min-h-[calc(var(--u)*30)] flex-wrap items-center gap-x-3 text-[calc(var(--u)*22)] leading-snug">
        <Change reading={reading} range={range} size="1.1em" />
        {days && <span className="text-fg-3">{days}</span>}
      </span>
      <span ref={box} className="mt-4 block h-11 w-full max-sm:portrait:hidden">
        {width > 0 && (
          <span className="block origin-top-left" style={{ width: width / scale, transform: `scale(${scale})` }}>
            <Sparkline values={reading.series.points.map((p) => p.value)} form={info.form} width={width / scale} height={height / scale} />
          </span>
        )}
      </span>
    </button>
  );
}

/** The line over a tile: strong on the chosen one, filling up while its turn runs. */
function Bar({ on, running, round }: { on: boolean; running: boolean; round: number }) {
  const fill = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!on || !running) return;
    const moving = fill.current?.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: TURN, fill: 'both' });
    return () => moving?.cancel();
  }, [on, running, round]);
  return (
    <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-line-strong">
      {on && <span ref={fill} className="block h-full origin-left bg-viz-1" />}
    </span>
  );
}

/* --------------------------------- Chart --------------------------------- */

/** An element's size in pixels, kept up to date (0 until it is measured). */
function useBox<T extends HTMLElement>(): [RefObject<T | null>, { width: number; height: number }] {
  const box = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [box, size];
}

/** Gives a chart the height that is left. */
function Fill({ children }: { children: (height: number) => ReactNode }) {
  const [box, { height }] = useBox<HTMLDivElement>();
  const plain = { '--spacing': '0.25rem' } as CSSProperties;
  return (
    <div ref={box} className="relative min-h-0 flex-1">
      {/* Out of the flow: the chart may never push its own box taller. */}
      <div className="absolute inset-0" style={plain}>
        {height > 0 && children(height)}
      </div>
    </div>
  );
}

/* --------------------------------- Hooks --------------------------------- */

/** Goes through the numbers by itself, one every 20 seconds; not with reduced motion, unless asked to. */
function useTurn(all: Readings | null, first: DayMetric, reading: boolean) {
  const calm = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [playing, setPlaying] = useState(!calm);
  const [metric, setMetric] = useState(first);
  /** Counts turns, so picking the same number again starts its time anew. */
  const [round, setRound] = useState(0);
  // Someone looking a day up on the chart isn't interrupted.
  const running = playing && !reading && !!all;

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => {
      const known = METRIC_ORDER.filter((m) => all?.[m].series.total !== null);
      setMetric((m) => known[(known.indexOf(m) + 1) % Math.max(1, known.length)] ?? m);
      setRound((n) => n + 1);
    }, TURN);
    return () => clearTimeout(timer);
    // `all` changes with every new number; that must not start the 20 seconds again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, round]);

  const pick = (m: DayMetric) => {
    setMetric(m);
    setRound((n) => n + 1);
  };
  return { metric, playing, running, round, pick, toggle: () => setPlaying((p) => !p) };
}

/** False once the mouse has rested for a few seconds. */
function useAwake(box: RefObject<HTMLElement | null>): boolean {
  const [awake, setAwake] = useState(true);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let timer = setTimeout(() => setAwake(false), IDLE);
    const wake = () => {
      setAwake(true);
      clearTimeout(timer);
      timer = setTimeout(() => setAwake(false), IDLE);
    };
    el.addEventListener('pointermove', wake);
    el.addEventListener('pointerdown', wake);
    return () => {
      clearTimeout(timer);
      el.removeEventListener('pointermove', wake);
      el.removeEventListener('pointerdown', wake);
    };
  }, [box]);
  return awake;
}

/** Keeps the numbers fresh and the screen on, for as long as someone can see it. */
function useKeepOpen() {
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === 'visible' && void loadMetrics(), RELOAD);
    let open = true;
    let lock: WakeLockSentinel | null = null;
    // The browser lets go of it whenever the tab is hidden, so it is taken again on the way back.
    const stayOn = async () => {
      if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      try {
        const got = await navigator.wakeLock?.request('screen');
        if (!open) void got?.release();
        else lock = got ?? null;
      } catch {
        // Not allowed (low battery, for one): the screen may dim, nothing else changes.
      }
    };
    void stayOn();
    document.addEventListener('visibilitychange', stayOn);
    return () => {
      open = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', stayOn);
      void lock?.release().catch(() => {});
    };
  }, []);
}
