import { TrendingDown, TrendingUp } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { cx } from '../../components/ui/Button';
import { useMetrics } from '../../state/metrics';
import { BarList, type BarRow } from '../charts/BarList';
import { metaToday, type Range } from '../dashboard';
import { useNow } from '../parts';
import type { IgAccount, IgPost } from '../types';
import { beforeOf, readings, type Reading, type Readings } from './readings';

/** A figure to read at a glance. Without kerning: that slides the point under a 7, and 57.1K reads as 571K. */
export const FIGURE = 'font-[560] tracking-[-0.01em] [font-kerning:none]';

/** How the change reads: an arrow and words, never a colour. */
export function Change({ reading, range, size = 14, className }: { reading: Reading; range: Range; size?: number | string; className?: string }) {
  const { change, way } = reading;
  if (!change) return null;
  const Arrow = way === 'up' ? TrendingUp : TrendingDown;
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-fg [font-kerning:none]', className)}>
      {way && <Arrow size={size} aria-hidden className="shrink-0" />}
      {change}
      {/* On screen this stands once above the tiles, instead of six times in them. */}
      <span className="sr-only">
        {' '}
        {change.startsWith('was') ? 'in' : 'vs'} {beforeOf(range)}
      </span>
    </span>
  );
}

/** A part of the page: a heading, a word about it, and what can be chosen. */
export function Section({ id, title, about, action, children, className }: { id: string; title: string; about?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={cx('min-w-0', className)}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 self-start">
          <h2 id={id} className="text-[17px] leading-snug font-[560] tracking-[-0.01em] text-fg">
            {title}
          </h2>
          {about && <p className="mt-0.5 text-[13px] text-fg-3">{about}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Ranked bars with their text in line with the headings: every row has 8 px of room around it. */
export function Bars(props: { rows: BarRow[]; label: string; color?: string }) {
  return (
    <div className="-mx-2">
      <BarList {...props} />
    </div>
  );
}

/** A sentence where numbers would be. */
export function Plain({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-line pt-4">
      <p className="max-w-[72ch] text-[14px] leading-relaxed text-fg">{children}</p>
      {action}
    </div>
  );
}

/** An update that has run longer than this has died. */
const UPDATE_LIMIT = 3 * 60_000;

/** Numbers are on their way: asked for here, or (for the rest of the team) running according to the account. */
export function useUpdating(board: IgAccount | null): boolean {
  // `updating` is about your own connection, which on an old account needn't be the one shown.
  const updating = useMetrics((s) => s.updating && s.account?.ownerId === board?.ownerId);
  const now = useNow();
  return updating || (!!board?.syncingSince && board.status === 'connected' && now - board.syncingSince < UPDATE_LIMIT);
}

export interface Board {
  /** The six numbers; null before there are any daily numbers. */
  all: Readings | null;
  /** The account's own posts: `posts` also holds teammates' that are shared with you. */
  posts: IgPost[];
}

/** What the dashboard and the wall screen show, worked out from the same rows. */
export function useBoard(range: Range): Board {
  const { board, posts, days } = useMetrics();
  // Moves on by itself when Meta's day ends: a wall screen stays open for weeks.
  useNow();
  const today = metaToday();
  const all = useMemo(() => (today ? readings(days, range) : null), [days, range, today]);
  const own = useMemo(() => posts.filter((p) => p.ownerId === board?.ownerId), [posts, board?.ownerId]);
  return { all, posts: own };
}

/** The clock on the wall: moves on when the minute does, not a minute after it was opened. */
export function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setTimeout(() => setNow(new Date()), 60_000 - (Date.now() % 60_000) + 50);
    return () => clearTimeout(timer);
  }, [now]);
  return now;
}
