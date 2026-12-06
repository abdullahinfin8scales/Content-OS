import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpToLine, CalendarOff, CalendarX, Clock, Repeat, Sun, Trash2, X } from 'lucide-react';
import { addDays, parseISODate, toISODate } from '../../lib/dates';
import { nnDays } from '../../lib/personalRepo';
import { weekdayName } from '../../lib/personalText';
import { navigate, paths } from '../../lib/router';
import type { Goal, NonNegotiable, Task } from '../../lib/types';
import { reportError } from '../../state/actions';
import { openMenu, toast, type MenuItem } from '../../state/feedback';
import { dayWords, deleteTaskWithUndo, moveTaskWithUndo, removeNonNegWithUndo, skipDayWords } from '../../state/personal';
import { personal } from '../../state/repo';

export const shiftDate = (date: string, days: number) => toISODate(addDays(parseISODate(date), days));

/**
 * The ⋯ menu of a task, on a row in the Anytime list or on a block in the
 * schedule. A day's copy of a non-negotiable gets its own menu (skip the day,
 * change its days); your own tasks can move up and down in a list, change their
 * time, move to another day, change goal, or be deleted.
 */
export function openTaskMenu(
  anchor: HTMLElement,
  o: {
    task: Task;
    nn?: NonNegotiable;
    goals: Goal[];
    today: string;
    /** Where the task sits in the Anytime list, and how many are there: adds "Move up / down". */
    zone?: { index: number; size: number };
    /** Adds "Change time" / "Set a time" (left out where the time can already be edited). */
    onEditTime?: () => void;
  },
) {
  const { task, nn, goals, today, zone, onEditTime } = o;
  const upcoming = task.date >= today;
  const skipWords = skipDayWords(task.date, today);
  const remove = () => void deleteTaskWithUndo(task, today);

  if (task.nnId) {
    const weekday = parseISODate(task.date).getDay();
    const days = nn ? nnDays(nn) : [];
    openMenu(
      anchor,
      upcoming
        ? [
            { label: `Skip ${skipWords}`, icon: <CalendarOff size={14} />, onSelect: remove },
            ...(nn && days.length > 1
              ? [
                  {
                    label: `Off every ${weekdayName(weekday, 'long')}`,
                    icon: <CalendarX size={14} />,
                    onSelect: () => {
                      personal
                        .updateNonNeg(nn.id, { days: days.filter((d) => d !== weekday) }, today)
                        .then(() =>
                          toast(`“${nn.title}” is off on ${weekdayName(weekday, 'long')}s`, {
                            action: { label: 'Undo', run: () => void personal.updateNonNeg(nn.id, { days }, today).catch(reportError) },
                          }),
                        )
                        .catch(reportError);
                    },
                  },
                ]
              : []),
            { label: 'Edit non-negotiables', icon: <Repeat size={14} />, onSelect: () => navigate(paths.nonnegotiables()) },
            { type: 'separator' },
            { label: 'Remove from every day', icon: <Trash2 size={14} />, danger: true, onSelect: () => void removeNonNegWithUndo({ id: task.nnId!, title: task.title }, today) },
          ]
        : [
            { label: 'Edit non-negotiables', icon: <Repeat size={14} />, onSelect: () => navigate(paths.nonnegotiables()) },
            { type: 'separator' },
            { label: 'Delete from this day', icon: <Trash2 size={14} />, danger: true, onSelect: remove },
          ],
      { align: 'end', minWidth: 230 },
    );
    return;
  }

  const prevDay = shiftDate(task.date, -1);
  const nextDay = shiftDate(task.date, 1);
  const moveToDay = (to: string) => void moveTaskWithUndo(task, to, today);
  const moveTo = (to: 'top' | 'up' | 'down') => void personal.moveTask(task.id, to).catch(reportError);
  openMenu(
    anchor,
    [
      ...(zone && zone.size > 1
        ? [
            ...(zone.index > 0 ? [{ label: 'Move to top', icon: <ArrowUpToLine size={14} />, onSelect: () => moveTo('top') }] : []),
            ...(zone.index > 1 ? [{ label: 'Move up', icon: <ArrowUp size={14} />, onSelect: () => moveTo('up') }] : []),
            ...(zone.index < zone.size - 1 ? [{ label: 'Move down', icon: <ArrowDown size={14} />, onSelect: () => moveTo('down') }] : []),
            { type: 'separator' as const },
          ]
        : []),
      ...(onEditTime ? [{ label: task.time ? 'Change time' : 'Set a time', icon: <Clock size={14} />, onSelect: onEditTime }] : []),
      ...(task.time ? [{ label: 'Make it anytime', icon: <X size={14} />, onSelect: () => void personal.updateTask(task.id, { time: null }).catch(reportError) }] : []),
      { label: `Move to ${dayWords(prevDay, today)}`, icon: <ArrowLeft size={14} />, onSelect: () => moveToDay(prevDay) },
      { label: `Move to ${dayWords(nextDay, today)}`, icon: <ArrowRight size={14} />, onSelect: () => moveToDay(nextDay) },
      ...(task.date !== today && prevDay !== today && nextDay !== today ? [{ label: 'Move to today', icon: <Sun size={14} />, onSelect: () => moveToDay(today) }] : []),
      ...(goals.length
        ? [
            { type: 'separator' as const },
            { type: 'label' as const, label: 'Goal' },
            { label: 'No goal', checked: !task.goalId, onSelect: () => void personal.updateTask(task.id, { goalId: null }) },
            ...goals.map<MenuItem>((g) => ({ label: g.title, checked: g.id === task.goalId, onSelect: () => void personal.updateTask(task.id, { goalId: g.id }) })),
          ]
        : []),
      { type: 'separator' },
      { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onSelect: remove },
    ],
    { align: 'end', minWidth: 220 },
  );
}
