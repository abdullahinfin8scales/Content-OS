import { Ellipsis, Flag, Repeat, Target, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { cx, IconButton } from '../../components/ui/Button';
import { TimeRange } from '../../components/ui/TimeRange';
import { weekStartsOn } from '../../lib/dates';
import { nnDays } from '../../lib/personalRepo';
import { clockLabel, daysSummary, hourLabel, parseTaskInput, rangeLabel, timeFromMinutes } from '../../lib/personalText';
import { drawnEnd, layoutColumns, LAST_MINUTE, slotOf, type Slot } from '../../lib/schedule';
import type { Goal, NonNegotiable, Task } from '../../lib/types';
import { reportError } from '../../state/actions';
import { openMenu, type MenuItem } from '../../state/feedback';
import { deleteTaskWithUndo, dropTask, useNow } from '../../state/personal';
import { personal } from '../../state/repo';
import { useSettings } from '../../state/settings';
import { DeleteButton, TaskCheck } from './parts';
import { openPriorityMenu, PRIORITY, PriorityDot } from './priority';
import { startTaskDrag } from './taskDrag';
import { openTaskMenu } from './taskMenu';

/** How tall a minute is on the grid: an hour is 72px, so 5 minutes (a drag step) is 6px. */
export const PX_PER_MINUTE = 1.2;
const HOUR_PX = 60 * PX_PER_MINUTE;
const MIN_BLOCK_PX = 22;
/** A click on an empty spot starts a task at the quarter hour before it. */
const CLICK_STEP = 15;
/** Length of a task made by clicking an empty spot. */
const QUICK_MINUTES = 30;

const blockSelector = (id: string) => `[data-task-block][data-task-id="${CSS.escape(id)}"]`;

/**
 * The day's schedule as a time grid, like Google Calendar's day view: an hour is
 * a band of the page, and every task with a time is a block from its start to its
 * end (a task with no end is drawn 30 minutes long). Blocks that overlap sit
 * side by side. Drag a block to move it, drag its top or bottom edge to change
 * when it starts or ends, click it to edit, click an empty spot to add a task.
 */
export function Schedule({
  day,
  isToday,
  tasks,
  goalById,
  nnById,
  goals,
  today,
}: {
  day: string;
  isToday: boolean;
  /** Only the tasks that have a time. */
  tasks: Task[];
  goalById: Map<string, Goal>;
  nnById: Map<string, NonNegotiable>;
  goals: Goal[];
  today: string;
}) {
  const dayStart = useSettings((s) => s.dayStart);
  const dayEnd = useSettings((s) => s.dayEnd);
  const now = useNow();
  const layer = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState<number | null>(null);
  const [hint, setHint] = useState<number | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const items = useMemo(
    () =>
      tasks.flatMap((task) => {
        const slot = slotOf(task);
        return slot ? [{ task, slot, id: task.id, start: slot.start, end: drawnEnd(slot) }] : [];
      }),
    [tasks],
  );
  const columns = useMemo(() => layoutColumns(items), [items]);

  // The hours shown: the day's own (settings), stretched to hold any task outside them.
  const first = Math.min(dayStart, ...items.map((i) => Math.floor(i.start / 60)));
  const last = Math.min(23, Math.max(dayEnd, ...items.map((i) => Math.floor((i.end - 1) / 60))));
  const gridStart = first * 60;
  const gridEnd = (last + 1) * 60;
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const gridHeight = hours.length * HOUR_PX;
  const nowMinute = now.getHours() * 60 + now.getMinutes();
  const y = (minute: number) => (minute - gridStart) * PX_PER_MINUTE;

  const minuteAt = (clientY: number) => gridStart + (clientY - layer.current!.getBoundingClientRect().top) / PX_PER_MINUTE;
  const quarterAt = (clientY: number) => Math.min(LAST_MINUTE - QUICK_MINUTES + 1, Math.max(gridStart, Math.floor(minuteAt(clientY) / CLICK_STEP) * CLICK_STEP));

  const open = items.find((i) => i.id === openId);

  return (
    <section className="mb-12" aria-label="Schedule">
      <div className="mb-2 flex min-h-6 items-center">
        <span className="label-display">Schedule</span>
      </div>
      <div
        data-schedule-grid=""
        data-grid-start={gridStart}
        data-grid-end={gridEnd}
        data-ppm={PX_PER_MINUTE}
        className="relative border-b border-line"
        style={{ height: gridHeight + 1 }}
      >
        {hours.map((h) => {
          const current = isToday && nowMinute >= h * 60 && nowMinute < h * 60 + 60;
          return (
            <div key={h} data-hour={h} className="relative flex border-t border-line" style={{ height: HOUR_PX }}>
              <div className={cx('w-[60px] shrink-0 pt-1.5 text-[12px] tabular-nums sm:w-[72px]', current ? 'font-medium text-fg' : 'text-fg-3')}>{hourLabel(h)}</div>
              <div aria-hidden className="pointer-events-none absolute top-1/2 right-0 left-[60px] border-t border-dashed border-line opacity-60 sm:left-[72px]" />
            </div>
          );
        })}

        {isToday && nowMinute >= gridStart && nowMinute < gridEnd && (
          <div
            className="pointer-events-none absolute right-0 left-[60px] z-[6] flex -translate-y-1/2 items-center sm:left-[72px]"
            style={{ top: y(nowMinute) }}
            aria-label="Now"
            title={`Now, ${clockLabel(timeFromMinutes(nowMinute))}`}
          >
            <span className="-ml-[3.5px] h-[7px] w-[7px] shrink-0 rounded-full bg-fg" />
            <span className="h-px flex-1 bg-fg" />
          </div>
        )}

        <div
          ref={layer}
          data-schedule-layer=""
          className="absolute inset-y-0 right-0 left-[60px] sm:left-[72px]"
          onPointerMove={(e) => {
            if (e.pointerType !== 'mouse' || e.target !== e.currentTarget || adding !== null) return setHint(null);
            const m = quarterAt(e.clientY);
            setHint((cur) => (cur === m ? cur : m));
          }}
          onPointerLeave={() => setHint(null)}
          onClick={(e: ReactMouseEvent<HTMLDivElement>) => {
            if (e.target !== e.currentTarget) return;
            setOpenId(null);
            setHint(null);
            setAdding(quarterAt(e.clientY));
          }}
        >
          {hint !== null && adding === null && (
            <div
              aria-hidden
              className="pointer-events-none absolute right-2 left-0 flex items-start rounded-lg border border-dashed border-line-strong px-2.5 pt-[3px] text-[12.5px] text-fg-3"
              style={{ top: y(hint), height: QUICK_MINUTES * PX_PER_MINUTE - 2 }}
            >
              + Add at {clockLabel(timeFromMinutes(hint))}
            </div>
          )}

          {items.map(({ task, slot, id, start, end }) => {
            const place = columns.get(id)!;
            return (
              <TaskBlock
                key={id}
                task={task}
                slot={slot}
                nn={task.nnId ? nnById.get(task.nnId) : undefined}
                col={place.col}
                cols={place.cols}
                top={y(start)}
                height={Math.min(Math.max(MIN_BLOCK_PX, (end - start) * PX_PER_MINUTE - 2), gridHeight - y(start))}
                selected={id === openId}
                onOpen={() => {
                  setAdding(null);
                  setOpenId((cur) => (cur === id ? null : id));
                }}
                onBegin={() => setOpenId(null)}
              />
            );
          })}

          {adding !== null && <SlotAdd key={adding} day={day} minute={adding} top={y(adding)} onDone={() => setAdding(null)} />}
        </div>
      </div>

      {open && (
        <TaskPopover
          key={open.id}
          task={open.task}
          nn={open.task.nnId ? nnById.get(open.task.nnId) : undefined}
          goal={open.task.goalId ? goalById.get(open.task.goalId) : undefined}
          goals={goals}
          today={today}
          onClose={() => setOpenId(null)}
        />
      )}
    </section>
  );
}

/* -------------------------------- Block -------------------------------- */

function TaskBlock({
  task,
  slot,
  nn,
  col,
  cols,
  top,
  height,
  selected,
  onOpen,
  onBegin,
}: {
  task: Task;
  slot: Slot;
  nn?: NonNegotiable;
  col: number;
  cols: number;
  top: number;
  height: number;
  selected: boolean;
  onOpen: () => void;
  onBegin: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const isNN = !!task.nnId;
  const tall = height >= 44;
  const range = rangeLabel(task.time!, slot.hasEnd ? task.endTime : null);
  const lines = Math.max(1, Math.min(4, Math.floor((height - 30) / 18)));

  const press = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (isNN || !ref.current || target.closest('button, a, input, textarea')) return;
    const edge = target.closest<HTMLElement>('[data-resize]')?.dataset.resize as 'start' | 'end' | undefined;
    startTaskDrag(e, ref.current, {
      id: task.id,
      title: task.title,
      mode: edge ?? 'move',
      slot,
      onDrop: (landing) =>
        dropTask(task.id, landing).catch((err) => {
          reportError(err);
          return false;
        }),
      onTap: onOpen,
      onBegin,
    });
  };

  const key = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      onOpen();
    }
  };

  return (
    <div
      ref={ref}
      data-task-block=""
      data-task-id={task.id}
      data-time={task.time ?? ''}
      role="group"
      tabIndex={0}
      aria-label={`${task.title}, ${range}${task.done ? ', done' : ''}`}
      onPointerDown={press}
      onClick={isNN ? (e) => !(e.target as HTMLElement).closest('button, a') && onOpen() : undefined}
      onKeyDown={key}
      onContextMenu={(e) => (e.nativeEvent as PointerEvent).pointerType === 'touch' && e.preventDefault()}
      className={cx(
        'group/block absolute overflow-hidden rounded-lg border bg-canvas text-left select-none data-[dragging=true]:opacity-35',
        selected ? 'border-fg' : 'border-line-strong hover:border-fg-3',
        !isNN && 'cursor-grab',
      )}
      style={{ top, height, left: `${(col / cols) * 100}%`, width: `calc(${100 / cols}% - 4px)` }}
    >
      <span aria-hidden className="pointer-events-none absolute inset-0 bg-active" />
      {task.priority && <span aria-hidden className={cx('pointer-events-none absolute inset-y-0 left-0 w-[3px]', PRIORITY[task.priority].dot)} />}
      <div className="pointer-events-none relative flex items-start gap-2 pt-[2px] pr-2 pl-2">
        <span className="pointer-events-auto relative z-20">
          <TaskCheck priority={task.priority} done={task.done} label={task.done ? `Mark “${task.title}” not done` : `Mark “${task.title}” done`} onToggle={() => void personal.setDone(task.id, !task.done)} />
        </span>
        <div className={cx('min-w-0 flex-1', task.done && 'text-fg-3')}>
          {tall ? (
            <>
              <div
                className={cx('text-[13.5px] leading-[18px] break-words', task.done ? 'line-through decoration-fg-4' : 'text-fg')}
                style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: lines, overflow: 'hidden' }}
              >
                {task.title}
              </div>
              <div className="mt-px flex items-center gap-1.5 truncate text-[12px] leading-4 text-fg-3 tabular-nums">
                {range}
                {isNN && <Repeat size={11} aria-label="Repeats" className="shrink-0" />}
              </div>
            </>
          ) : (
            <div className="flex min-w-0 items-baseline gap-2 leading-[18px]">
              <span className={cx('truncate text-[13px]', task.done ? 'line-through decoration-fg-4' : 'text-fg')}>{task.title}</span>
              <span className="truncate text-[12px] text-fg-3 tabular-nums">{range}</span>
              {isNN && <Repeat size={11} aria-label="Repeats" className="shrink-0 self-center text-fg-3" />}
            </div>
          )}
        </div>
      </div>
      {!isNN && (
        <>
          <div data-resize="start" aria-hidden className="absolute inset-x-0 top-0 z-10 h-[7px] cursor-ns-resize touch-none" />
          <div data-resize="end" aria-hidden className="absolute inset-x-0 bottom-0 z-10 h-[9px] cursor-ns-resize touch-none">
            {/* A grip to show the edge can be pulled; blocks too short to spare the room go without. */}
            {height >= 32 && <span className="absolute bottom-[2px] left-1/2 h-[3px] w-6 -translate-x-1/2 rounded-full bg-fg-3 opacity-0 transition-opacity group-hover/block:opacity-70 max-lg:opacity-40" />}
          </div>
        </>
      )}
      {/* The nn's own days, for a screen reader (the Repeat icon is all a sighted user sees). */}
      {nn && <span className="sr-only">{daysSummary(nnDays(nn), weekStartsOn())}</span>}
    </div>
  );
}

/* ----------------------------- Add on the grid ----------------------------- */

/** A dashed block where an empty spot was clicked, with its own text box. Enter adds the task (30 minutes long); Escape or leaving it empty cancels. */
function SlotAdd({ day, minute, top, onDone }: { day: string; minute: number; top: number; onDone: () => void }) {
  const [text, setText] = useState('');
  const finished = useRef(false);
  const time = timeFromMinutes(minute);

  const finish = (value: string) => {
    if (finished.current) return;
    finished.current = true;
    onDone(); // close first, then save: nothing typed meanwhile lands in a box that is going away
    const parsed = parseTaskInput(value);
    if (!parsed.title.trim()) return;
    const end = minute + QUICK_MINUTES <= LAST_MINUTE ? timeFromMinutes(minute + QUICK_MINUTES) : null;
    personal
      .createTask(parsed.time ? { date: day, title: parsed.title, time: parsed.time } : { date: day, title: parsed.title, time, endTime: end })
      .catch(reportError);
  };

  return (
    <div
      className="absolute right-2 left-0 z-30 flex items-start rounded-lg border border-dashed border-fg-3 bg-canvas px-2.5"
      style={{ top, height: QUICK_MINUTES * PX_PER_MINUTE - 2 }}
    >
      <input
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish(text);
          if (e.key === 'Escape') finish('');
        }}
        onBlur={() => finish(text)}
        placeholder={`Task at ${clockLabel(time, { compact: true })}`}
        aria-label={`New task at ${clockLabel(time, { compact: true })}`}
        className="h-[28px] min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-fg-3"
      />
    </div>
  );
}

/* --------------------------------- Popover --------------------------------- */

const POPOVER_WIDTH = 340;

/**
 * Edits one task from its block, like Google Calendar's event card: title, the
 * time as From / To, priority, goal, and the ⋯ menu. It sits under the block
 * (above when there is no room) and follows it while the time changes.
 */
function TaskPopover({
  task,
  nn,
  goal,
  goals,
  today,
  onClose,
}: {
  task: Task;
  nn?: NonNegotiable;
  goal?: Goal;
  goals: Goal[];
  today: string;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [title, setTitle] = useState(task.title);
  const isNN = !!task.nnId;
  const latest = useRef({ title, task, onClose });
  latest.current = { title, task, onClose };

  const commitTitle = useCallback(() => {
    const { title: typed, task: t } = latest.current;
    const clean = typed.replace(/\s+/g, ' ').trim();
    if (!t.nnId && clean && clean !== t.title) personal.updateTask(t.id, { title: clean }).catch(reportError);
  }, []);

  const place = useCallback(() => {
    const block = document.querySelector<HTMLElement>(blockSelector(latest.current.task.id));
    const box = panel.current;
    if (!block || !box) return;
    const r = block.getBoundingClientRect();
    const { height } = box.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left + 28, window.innerWidth - POPOVER_WIDTH - 8));
    let top = r.bottom + 8;
    if (top + height > window.innerHeight - 8) top = r.top - height - 8;
    if (top < 8) top = Math.max(8, window.innerHeight - height - 8);
    setPos((cur) => (cur && cur.left === left && cur.top === top ? cur : { left, top }));
  }, []);

  // Follow the block: when it moves because its time changed, when the page scrolls, and when the window changes.
  useLayoutEffect(place, [place, task.time, task.endTime, task.title, task.priority, task.goalId]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t || panel.current?.contains(t) || t.closest?.('[data-layer], [data-task-block]')) return;
      latest.current.onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      latest.current.onClose();
      document.querySelector<HTMLElement>(blockSelector(latest.current.task.id))?.focus({ preventScroll: true }); // keyboard users stay where they were
    };
    const onScroll = (e: Event) => !panel.current?.contains(e.target as Node) && place();
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    panel.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
      commitTitle(); // leaving with a half-typed title keeps it
    };
  }, [place, commitTitle]);

  const priorityButton = (
    <button
      type="button"
      aria-label={task.priority ? `Priority: ${PRIORITY[task.priority].label}` : 'Set a priority'}
      onClick={(e) => openPriorityMenu(e.currentTarget, task.priority, (p) => void personal.updateTask(task.id, { priority: p }).catch(reportError))}
      className={cx('flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[12px] transition-colors', task.priority ? 'border-line-strong text-fg' : 'border-line text-fg-3 hover:text-fg')}
    >
      {task.priority ? <PriorityDot priority={task.priority} /> : <Flag size={13} className="shrink-0" />}
      <span className="truncate">{task.priority ? PRIORITY[task.priority].label : 'Priority'}</span>
    </button>
  );

  const goalButton = goals.length > 0 && (
    <button
      type="button"
      onClick={(e) =>
        openMenu(
          e.currentTarget,
          [
            { type: 'label', label: 'Moves a goal forward' },
            { label: 'No goal', checked: !task.goalId, onSelect: () => void personal.updateTask(task.id, { goalId: null }).catch(reportError) },
            ...goals.map<MenuItem>((g) => ({ label: g.title, checked: g.id === task.goalId, onSelect: () => void personal.updateTask(task.id, { goalId: g.id }).catch(reportError) })),
          ],
          { minWidth: 220 },
        )
      }
      className={cx('flex h-7 max-w-[150px] items-center gap-1.5 rounded-lg border px-2 text-[12px] transition-colors', goal ? 'border-line-strong text-fg' : 'border-line text-fg-3 hover:text-fg')}
    >
      <Target size={13} className="shrink-0" />
      <span className="truncate">{goal ? goal.title : 'Goal'}</span>
    </button>
  );

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={`Edit “${task.title}”`}
      tabIndex={-1}
      data-task-popover=""
      className="fixed z-[65] rounded-xl border border-line-strong bg-overlay p-3 shadow-pop outline-none animate-pop"
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, width: POPOVER_WIDTH, maxWidth: 'calc(100vw - 16px)', visibility: pos ? 'visible' : 'hidden' }}
    >
      <div className="flex items-center gap-2">
        {isNN ? (
          <div className="min-w-0 flex-1 truncate px-1 text-[15px] font-medium text-fg">{task.title}</div>
        ) : (
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commitTitle();
                (e.target as HTMLInputElement).blur();
              }
              if (e.key === 'Escape') {
                setTitle(task.title); // Escape leaves without the change
                latest.current.title = task.title;
              }
            }}
            aria-label="Task title"
            className="h-8 min-w-0 flex-1 rounded-lg bg-transparent px-1 text-[15px] font-medium text-fg outline-none hover:bg-hover focus:bg-hover"
          />
        )}
        <IconButton label="Close" size="xs" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>

      <div className="mt-2.5 px-1">
        {isNN ? (
          <div className="flex flex-col gap-1 text-[13px] text-fg">
            <span className="tabular-nums">{rangeLabel(task.time!, task.endTime)}</span>
            <span className="inline-flex items-center gap-1.5 text-[12px] text-fg-3">
              <Repeat size={12} /> {nn ? daysSummary(nnDays(nn), weekStartsOn()) : 'Repeats'} · change it on the Non-negotiables page
            </span>
          </div>
        ) : (
          <TimeRange
            label="Task"
            start={task.time}
            end={task.endTime ?? null}
            suggest={task.time ?? '09:00'}
            onStart={(v) => void personal.updateTask(task.id, { time: v }).catch(reportError)}
            onEnd={(v) => void personal.updateTask(task.id, { endTime: v }).catch(reportError)}
          />
        )}
      </div>

      <div className="mt-3 flex items-center gap-1.5">
        {!isNN && priorityButton}
        {!isNN && goalButton}
        <span className="flex-1" />
        <IconButton label="Task options" size="sm" tip={false} className="text-fg-3!" onClick={(e) => openTaskMenu(e.currentTarget, { task, nn, goals, today })}>
          <Ellipsis size={15} />
        </IconButton>
        <DeleteButton
          label={isNN && task.date >= today ? `Skip “${task.title}” this day` : `Delete “${task.title}”`}
          onClick={() => {
            onClose();
            void deleteTaskWithUndo(task, today);
          }}
        />
      </div>
    </div>,
    document.body,
  );
}
