import { durationLabel, minutesOf, timeFromMinutes } from '../../lib/personalText';
import { cx } from './Button';
import { TimePicker } from './TimePicker';

/**
 * A task's time as "from … to …": two time pickers side by side, like Google
 * Calendar's event time. Without a start the task is Anytime and only "from"
 * shows. The end list only offers times after the start and says how long each
 * would make it ("10:30 AM  1 hr 20 min"). It reports each half on its own: the
 * owner keeps the length when the start moves (`PersonalRepo.updateTask`).
 */
export function TimeRange({
  start,
  end,
  onStart,
  onEnd,
  label = 'Task',
  suggest = '09:00',
  startOpen,
  startPlaceholder = 'Anytime',
  className,
}: {
  start: string | null;
  end: string | null;
  onStart: (value: string | null) => void;
  onEnd: (value: string | null) => void;
  /** Names the two buttons for screen readers: "<label> start", "<label> end". */
  label?: string;
  /** Where the start list scrolls to when there is no start yet (HH:MM). */
  suggest?: string;
  /** Open the start list straight away. */
  startOpen?: boolean;
  startPlaceholder?: string;
  className?: string;
}) {
  const length = start && end ? minutesOf(end) - minutesOf(start) : 0;
  return (
    <div className={cx('flex flex-wrap items-center gap-1.5', className)}>
      <TimePicker
        label={`${label} start`}
        value={start}
        onChange={onStart}
        placeholder={startPlaceholder}
        allowClear
        clearLabel="Anytime"
        suggest={suggest}
        defaultOpen={startOpen}
      />
      {start && (
        <>
          <span className="text-[12px] text-fg-3" aria-hidden>
            to
          </span>
          <TimePicker
            label={`${label} end`}
            value={end}
            onChange={onEnd}
            placeholder="No end"
            allowClear
            clearLabel="No end time"
            suggest={timeFromMinutes(minutesOf(start) + 30)}
            min={start}
            detail={(v) => durationLabel(minutesOf(v) - minutesOf(start))}
            iconless
          />
          {length > 0 && <span className="text-[12px] text-fg-3 tabular-nums">{durationLabel(length)}</span>}
        </>
      )}
    </div>
  );
}
