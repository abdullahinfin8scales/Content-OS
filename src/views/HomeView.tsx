import { House } from 'lucide-react';
import { useMemo } from 'react';
import { Mark } from '../brand/Logo';
import { TopBar } from '../components/TopBar';
import { cx } from '../components/ui/Button';
import { addDays, formatLongDate, greeting, parseISODate, toISODate, todayISO, weekStartsOn } from '../lib/dates';
import type { Status } from '../lib/types';
import { useSettings } from '../state/settings';
import { useWorkspace, type Workspace } from '../state/workspace';

/**
 * The Content OS overview: a greeting and the posting activity. The dashboard
 * that used to be here (quick-create cards, stat tiles, pinned, continue
 * writing, up next) was removed to make room for the new metrics overview
 * (removed feature 009).
 */
export function HomeView() {
  const ws = useWorkspace();
  const name = useSettings((s) => s.displayName.trim());
  const today = todayISO();

  const data = useMemo(() => {
    const content = ws.docs.filter((d) => d.kind === 'content');
    const by = (s: Status) => content.filter((d) => d.status === s).length;
    const monthAgo = toISODate(addDays(new Date(), -30));
    return {
      ideas: by('idea'),
      upcoming: content.filter((d) => d.publishDate && d.publishDate >= today && d.status !== 'posted').length,
      posted30: content.filter((d) => d.status === 'posted' && d.publishDate && d.publishDate >= monthAgo).length,
    };
  }, [ws, today]);

  const noSpaces = ws.spaces.length === 0;
  const noDocs = ws.docs.length === 0;

  const subtitle = [
    data.ideas && `${data.ideas} idea${data.ideas === 1 ? '' : 's'} waiting`,
    data.upcoming && `${data.upcoming} coming up`,
    data.posted30 && `${data.posted30} posted in the last 30 days`,
  ].filter(Boolean);

  return (
    <>
      <TopBar crumbs={[{ label: 'Content OS', icon: <House size={14} /> }]} />
      <div className="min-h-0 flex-1 overflow-y-auto canvas-glow">
        <div className="mx-auto w-full max-w-[1180px] px-4 pt-10 pb-24 sm:px-8 sm:pt-14">
          <section className="relative mb-10 overflow-hidden">
            <Mark className="pointer-events-none absolute -top-4 right-0 hidden h-[150px] w-auto text-fg opacity-[0.045] lg:block" />
            <div className="label-display mb-4">{formatLongDate(new Date())}</div>
            <h1 className="max-w-[760px] text-[34px] leading-[1.08] font-[560] tracking-[-0.035em] text-fg sm:text-[46px]">
              {greeting()}
              {name ? `, ${name}` : ''}.
            </h1>
            <p className="mt-3 text-[15px] text-fg-3">
              {noSpaces
                ? 'Your workspace is empty. Create a space in the sidebar to start.'
                : noDocs
                  ? 'Your space is ready. Start a document with “New document” in the sidebar.'
                  : subtitle.length
                    ? subtitle.join(' · ')
                    : 'What are you making today?'}
            </p>
          </section>

          {!noDocs && (
            <section className="max-w-[760px]">
              <div className="label-display mb-3">Posting activity</div>
              <Activity ws={ws} />
            </section>
          )}
        </div>
      </div>
    </>
  );
}

/** Half a year of weeks, oldest on the left. */
const WEEKS = 26;

function Activity({ ws }: { ws: Workspace }) {
  const { weeks, total, streak, max } = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of ws.docs) if (d.kind === 'content' && d.status === 'posted' && d.publishDate) counts.set(d.publishDate, (counts.get(d.publishDate) ?? 0) + 1);
    const start = weekStartsOn();
    const now = new Date();
    const offset = (now.getDay() - start + 7) % 7;
    const firstDay = addDays(now, -offset - (WEEKS - 1) * 7);
    const weeks: { iso: string; count: number; future: boolean }[][] = [];
    let total = 0;
    let max = 0;
    const todayIso = toISODate(now);
    for (let w = 0; w < WEEKS; w++) {
      const col = [];
      for (let d = 0; d < 7; d++) {
        const iso = toISODate(addDays(firstDay, w * 7 + d));
        const count = counts.get(iso) ?? 0;
        total += count;
        max = Math.max(max, count);
        col.push({ iso, count, future: iso > todayIso });
      }
      weeks.push(col);
    }
    // Consecutive weeks (ending this week or last) with at least one post.
    let streak = 0;
    for (let w = WEEKS - 1; w >= 0; w--) {
      const has = weeks[w].some((c) => c.count > 0);
      if (has) streak++;
      else if (w === WEEKS - 1) continue;
      else break;
    }
    return { weeks, total, streak, max };
  }, [ws]);

  const level = (n: number) => (n === 0 ? 0 : max <= 1 ? 4 : Math.min(4, Math.ceil((n / max) * 4)));
  const shades = ['var(--active)', 'color-mix(in oklab, var(--fg) 28%, transparent)', 'color-mix(in oklab, var(--fg) 48%, transparent)', 'color-mix(in oklab, var(--fg) 72%, transparent)', 'var(--fg)'];

  return (
    <div className="rounded-2xl border border-line bg-raised p-4 shadow-card">
      <div className="flex gap-[3px] overflow-hidden">
        {weeks.map((col, i) => (
          <div key={i} className="flex flex-1 flex-col gap-[3px]">
            {col.map((c) => (
              <span
                key={c.iso}
                data-tip={`${c.count} post${c.count === 1 ? '' : 's'} · ${parseISODate(c.iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`}
                className={cx('aspect-square w-full rounded-[3px]', c.future && 'opacity-30')}
                style={{ background: shades[level(c.count)] }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-between text-[12px] text-fg-3">
        <span>
          <span className="font-semibold text-fg">{total}</span> posted in the last 6 months
        </span>
        <span>
          {streak > 0 ? (
            <>
              <span className="font-semibold text-fg">{streak}</span>-week streak
            </>
          ) : (
            'Log posts to build a streak'
          )}
        </span>
      </div>
    </div>
  );
}
