import { cx } from '../../components/ui/Button';
import { Sparkline } from '../charts/Sparkline';
import { METRIC_ORDER, METRICS, type DayMetric, type Range } from '../dashboard';
import { useWidth } from '../parts';
import { Change, FIGURE } from './parts';
import { coverage, unitOf, usualMissing, type Reading, type Readings } from './readings';

/** The six numbers. The pressed one is drawn in full underneath. */
export function Tiles({ all, range, metric, onPick }: { all: Readings; range: Range; metric: DayMetric; onPick: (m: DayMetric) => void }) {
  const usual = usualMissing(all);
  // Without anything to compare with, the line for it isn't kept empty in all six.
  const second = METRIC_ORDER.some((m) => all[m].change !== null || all[m].series.missing !== usual);
  return (
    <div role="group" aria-label="Show on the chart" className="grid grid-cols-2 gap-px border-b border-line bg-line @2xl:grid-cols-3 @5xl:grid-cols-6">
      {METRIC_ORDER.map((m) => (
        <Tile key={m} reading={all[m]} range={range} on={m === metric} second={second} differs={all[m].series.missing !== usual} onPick={() => onPick(m)} />
      ))}
    </div>
  );
}

function Tile({ reading, range, on, second, differs, onPick }: { reading: Reading; range: Range; on: boolean; second: boolean; differs: boolean; onPick: () => void }) {
  const [box, width] = useWidth<HTMLSpanElement>();
  const { series, metric } = reading;
  const info = METRICS[metric];
  // Only where it isn't what the line above the tiles already says.
  const days = differs ? coverage(series) : null;
  const unit = series.total !== null && unitOf(metric);
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={cx(
        'relative flex min-w-0 flex-col items-start bg-canvas px-4 pt-3.5 pb-4 text-left focus-visible:z-10 focus-visible:-outline-offset-2',
        // The mark of the chosen one is a bar in the colour of the chart it opens, not only a shade.
        'after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:bg-viz-1 after:transition-opacity',
        on ? 'after:opacity-100' : 'after:opacity-0 hover:after:opacity-40',
      )}
    >
      <span className={cx('max-w-full truncate text-[13px] text-fg', on && 'font-medium')}>{info.label}</span>
      <span className={cx('mt-1.5 text-[28px] leading-none text-fg', FIGURE)}>
        {info.short(series.total)}
        {unit && <span className="text-[13px] font-normal tracking-normal text-fg-3"> {unit}</span>}
      </span>
      {second && (
        <span className="mt-2 flex min-h-[18px] flex-wrap items-center gap-x-2 text-[12.5px] leading-[18px]">
          <Change reading={reading} range={range} />
          {days && <span className="text-fg-3 tabular-nums">{days}</span>}
        </span>
      )}
      <span ref={box} className="mt-3 block h-7 w-full">
        {width > 0 && <Sparkline values={series.points.map((p) => p.value)} form={info.form} width={width} height={28} />}
      </span>
    </button>
  );
}
