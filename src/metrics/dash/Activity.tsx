import { useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/ui/Button';
import { addDays, formatDate, toISODate, todayISO, weekStartsOn } from '../../lib/dates';
import type { Workspace } from '../../state/workspace';
import { postDay } from '../dashboard';
import type { IgPost } from '../types';
import { Section } from './parts';

/** Half a year of weeks, oldest on the left. */
const WEEKS = 26;

/**
 * How many posts went out on each day. Instagram's own list counts, so everyone on
 * the team sees the same; documents marked posted add what went out elsewhere (one
 * for Instagram would be counted twice). Without an Instagram account, documents only.
 */
function countPosts(ws: Workspace, posts: IgPost[]): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (day: string) => counts.set(day, (counts.get(day) ?? 0) + 1);
  for (const p of posts) if (!p.gone) add(postDay(p));
  for (const d of ws.docs) {
    if (d.kind !== 'content' || d.status !== 'posted' || !d.publishDate) continue;
    if (!posts.length || !d.platforms.includes('instagram')) add(d.publishDate);
  }
  return counts;
}

export function Activity({ ws, posts }: { ws: Workspace; posts: IgPost[] }) {
  const today = todayISO();
  const [active, setActive] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // A reading left by a finger stays until something else is touched.
  useEffect(() => {
    if (active === null) return;
    const clear = (e: globalThis.PointerEvent) => !box.current?.contains(e.target as Node) && setActive(null);
    document.addEventListener('pointerdown', clear);
    return () => document.removeEventListener('pointerdown', clear);
  }, [active]);

  const { days, total, streak, max } = useMemo(() => {
    const counts = countPosts(ws, posts);
    const now = new Date();
    const offset = (now.getDay() - weekStartsOn() + 7) % 7;
    const first = addDays(now, -offset - (WEEKS - 1) * 7);
    const days = Array.from({ length: WEEKS * 7 }, (_, i) => {
      const iso = toISODate(addDays(first, i));
      return { iso, count: iso > today ? 0 : (counts.get(iso) ?? 0), future: iso > today };
    });
    // Weeks in a row (ending this week or last) with at least one post.
    let streak = 0;
    for (let w = WEEKS - 1; w >= 0; w--) {
      if (days.slice(w * 7, w * 7 + 7).some((d) => d.count > 0)) streak++;
      else if (w < WEEKS - 1) break;
    }
    return { days, total: days.reduce((n, d) => n + d.count, 0), streak, max: Math.max(0, ...days.map((d) => d.count)) };
  }, [ws, posts, today]);

  const ahead = days.findIndex((d) => d.future);
  const last = (ahead < 0 ? days.length : ahead) - 1;
  const say = (i: number) => `${days[i].count === 0 ? 'No posts' : `${days[i].count} post${days[i].count === 1 ? '' : 's'}`}, ${formatDate(days[i].iso, { weekday: true })}`;
  const level = (n: number) => (n === 0 ? 0 : max <= 1 ? 4 : Math.min(4, Math.ceil((n / max) * 4)));
  const shades = ['var(--active)', ...[52, 68, 84].map((p) => `color-mix(in srgb, var(--viz-1) ${p}%, var(--canvas))`), 'var(--viz-1)'];

  return (
    <Section id="dash-activity" title="Posting activity" about="The last 6 months, a column for each week">
      <div ref={box} className="relative rounded-md has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-[var(--ring)]">
        {/* A day is read by pointing, by touch, or with the arrow keys through this hidden slider. */}
        <input
          type="range"
          className="sr-only"
          min={0}
          max={last}
          value={active ?? last}
          aria-label="Posts by day"
          aria-valuetext={say(active ?? last)}
          onChange={(e) => setActive(Number(e.target.value))}
          onFocus={() => setActive((i) => i ?? last)}
          onBlur={() => setActive(null)}
        />
        <div aria-hidden className="grid grid-flow-col grid-rows-7 gap-[3px]" onPointerLeave={(e) => e.pointerType !== 'touch' && setActive(null)}>
          {days.map((d, i) => (
            <span
              key={d.iso}
              onPointerEnter={() => !d.future && setActive(i)}
              className={cx('aspect-square min-w-0 rounded-[3px]', d.future && 'opacity-30', i === active && 'outline-2 outline-offset-1 outline-fg')}
              style={{ background: shades[level(d.count)] }}
            />
          ))}
        </div>
      </div>
      <p className="mt-3.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px] text-fg">
        {active !== null ? (
          <span aria-hidden>{say(active)}</span>
        ) : (
          <>
            <span>
              <span className="font-medium">{total}</span> post{total === 1 ? '' : 's'}
            </span>
            {streak > 1 && (
              <span>
                <span className="font-medium">{streak}</span> weeks in a row
              </span>
            )}
          </>
        )}
      </p>
    </Section>
  );
}
