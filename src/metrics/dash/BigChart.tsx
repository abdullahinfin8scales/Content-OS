import { useId, useMemo } from 'react';
import { cx } from '../../components/ui/Button';
import { formatDate } from '../../lib/dates';
import { Segmented } from '../charts/Segmented';
import { TrendChart, type TrendMark } from '../charts/TrendChart';
import { METRICS, type Range } from '../dashboard';
import { beforeOf, coverage, datesOf, type Reading } from './readings';

/** The chosen number day by day, as a chart or as a table of the same numbers. */
export function BigChart({
  reading,
  range,
  differs,
  marks,
  compare,
  view,
  onCompare,
  onView,
}: {
  reading: Reading;
  range: Range;
  /** It misses other days than most of the six numbers (what those miss is said above the tiles). */
  differs: boolean;
  marks: TrendMark[];
  compare: boolean;
  view: 'chart' | 'table';
  onCompare: (on: boolean) => void;
  onView: (view: 'chart' | 'table') => void;
}) {
  const title = useId();
  const { series, metric } = reading;
  const info = METRICS[metric];
  const canCompare = series.points.some((p) => p.before !== null);
  const both = canCompare && compare;
  const known = series.points.some((p) => p.value !== null);
  return (
    <section aria-labelledby={title} className="px-4 pt-5 pb-5 @2xl:px-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 id={title} className="text-[17px] leading-snug font-[560] tracking-[-0.01em] text-fg">
            {info.label}
          </h2>
          <p className="mt-0.5 text-[13px] text-fg-3">
            {info.hint}
            {both && series.was !== null && (
              <span className="text-fg">
                {' '}
                · {info.full(series.total)} now, {info.full(series.was)} before
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {canCompare && <CompareSwitch on={compare} range={range} onChange={onCompare} />}
          <Segmented
            size="sm"
            label="Show as"
            value={view}
            onChange={onView}
            options={[
              { value: 'chart', label: 'Chart' },
              { value: 'table', label: 'Table' },
            ]}
          />
        </div>
      </div>
      {!known ? (
        <p className="py-16 text-center text-[14px] text-fg">
          {series.points.some((p) => p.quiet) ? `Too few views in these ${series.now.days} days to tell.` : `Instagram gave no number for this in these ${series.now.days} days.`}
        </p>
      ) : view === 'chart' ? (
        <TrendChart series={series} compare={both} marks={marks} height={340} />
      ) : (
        <Table reading={reading} compare={both} marks={marks} />
      )}
      {known && differs && series.missing > 0 && (
        <p className="mt-3 text-[12.5px] text-fg-3">Instagram gave this number for {coverage(series)}. The others are left out, not counted as 0.</p>
      )}
    </section>
  );
}

function CompareSwitch({ on, range, onChange }: { on: boolean; range: Range; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="group flex h-8 items-center gap-2.5 rounded-lg text-[13px] text-fg">
      <span aria-hidden className={cx('relative h-[18px] w-8 shrink-0 rounded-full border transition-colors', on ? 'border-fg bg-fg' : 'border-fg-3 group-hover:border-fg')}>
        <span className={cx('absolute top-0.5 left-0.5 h-3 w-3 rounded-full transition-transform', on ? 'translate-x-[14px] bg-canvas' : 'bg-fg')} />
      </span>
      <span>
        Compare
        {/* Too long next to the other switch on a phone. */}
        <span className="@max-2xl:sr-only"> with {beforeOf(range)}</span>
      </span>
    </button>
  );
}

/** The same numbers as text, newest first. Long ones scroll inside, under a header that stays. */
function Table({ reading: { series, metric }, compare, marks }: { reading: Reading; compare: boolean; marks: TrendMark[] }) {
  const info = METRICS[metric];
  const rows = useMemo(() => [...series.points].reverse(), [series]);
  const weeks = rows[0].from !== rows[0].to;
  const cell = 'border-b border-line py-2 pr-4 text-right align-top tabular-nums';
  const head = 'sticky top-0 border-b border-line-strong bg-canvas py-2 pr-4 text-[12px] font-medium text-fg-3';
  const value = (n: number | null, quiet?: boolean) => (n === null ? <span className="text-fg-3">{quiet ? 'Too few views' : 'No number'}</span> : info.full(n));
  return (
    // Focusable, so it can be scrolled with the keyboard.
    <div tabIndex={0} role="region" aria-label={`${info.label}, ${weeks ? 'week by week' : 'day by day'}`} className="max-h-[420px] overflow-y-auto rounded-sm">
      <table className="w-full border-separate border-spacing-0 text-[13px] text-fg">
        <caption className="sr-only">
          {info.label}, {datesOf(series.now)}
        </caption>
        <thead>
          <tr>
            <th scope="col" className={cx(head, 'text-left')}>
              {weeks ? 'Week' : 'Day'}
            </th>
            <th scope="col" className={cx(head, 'text-right')}>
              {info.label}
            </th>
            {compare && (
              <th scope="col" className={cx(head, 'text-right')}>
                Period before
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const posted = marks.filter((m) => m.day >= p.from && m.day <= p.to);
            return (
              <tr key={p.from}>
                <th scope="row" className="border-b border-line py-2 pr-4 text-left font-normal">
                  {weeks ? `${formatDate(p.from)} to ${formatDate(p.to)}` : formatDate(p.from, { weekday: true })}
                  {posted.map((m) => (
                    <a key={m.href} href={m.href} className="mt-0.5 line-clamp-1 max-w-[46ch] text-[12.5px] text-fg-3 underline-offset-2 hover:text-fg hover:underline">
                      Posted: {m.label}
                    </a>
                  ))}
                </th>
                <td className={cell}>{value(p.value, p.quiet)}</td>
                {compare && <td className={cell}>{value(p.before)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
