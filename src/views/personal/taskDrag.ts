import type { PointerEvent as ReactPointerEvent } from 'react';
import { rangeLabel, timeFromMinutes } from '../../lib/personalText';
import { DEFAULT_MINUTES, LAST_MINUTE, MIN_MINUTES, SNAP_MINUTES, snapMinutes, type DropLanding, type Slot } from '../../lib/schedule';

/**
 * Dragging tasks on the day. Pointer events, so it works with a mouse, a pen and
 * a finger (the browser's own drag-and-drop does nothing on touch). Three kinds:
 *
 * - `move`: a block on the grid, or a row from the Anytime list, goes to another
 *   time (to the nearest 5 minutes, keeping its length), or back to Anytime.
 * - `start` / `end`: stretches a block from its top or bottom edge.
 *
 * The page marks what it has:
 * - `[data-schedule-grid]` with `data-grid-start`, `data-grid-end` (minutes) and
 *   `data-ppm` (pixels per minute), holding a `[data-schedule-layer]` for the blocks.
 * - `[data-drop-zone="anytime"]` holding the Anytime rows, each a `[data-task-row]`
 *   with `data-task-id`.
 *
 * While dragging, a preview block (or a line, in Anytime) shows exactly where the
 * task will land and the time it will get. On drop the landing goes to `onDrop`.
 * The preview stays until the day re-renders with the task there
 * (`resetDragStyles`, from a layout effect), so there is no flash of the old place.
 */

export type DragMode = 'move' | 'start' | 'end';

export interface DragTask {
  id: string;
  title: string;
  mode: DragMode;
  /** Where the task sits on the grid now. Missing for a row in the Anytime list. */
  slot?: Slot;
  onDrop: (landing: DropLanding) => Promise<boolean | void>;
  /** A press that never turned into a drag. */
  onTap?: () => void;
  /** The drag has started (the press moved). */
  onBegin?: () => void;
}

let dragging = false;
let resetTimer: ReturnType<typeof setTimeout> | undefined;
let preview: HTMLElement | null = null;
let chip: HTMLElement | null = null;
let marker: HTMLElement | null = null;

const GRID = '[data-schedule-grid]';
const LAYER = '[data-schedule-layer]';
const ANYTIME = '[data-drop-zone="anytime"]';
const ROW = '[data-task-row]';
const MOVE_THRESHOLD = 4;
const LONG_PRESS_MS = 280; // a finger on a block waits this long before it drags (until then it scrolls)
const LONG_PRESS_SLOP = 10; // px the finger may drift while waiting
const EDGE = 64; // px from the top or bottom of the page where it starts to scroll
const SCROLL_SPEED = 16; // px per frame at the very edge

/** Removes the preview, the landing line and the chip, and un-fades the original. Does nothing while a drag is in progress. */
export function resetDragStyles() {
  if (dragging) return;
  clearTimeout(resetTimer);
  preview?.remove();
  chip?.remove();
  marker?.remove();
  preview = chip = marker = null;
  for (const el of document.querySelectorAll<HTMLElement>('[data-dragging]')) delete el.dataset.dragging;
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

const distanceTo = (y: number, r: DOMRect) => (y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0);

/** The minute of the day under height `y`, on the grid as it is laid out right now. */
function minuteAt(grid: HTMLElement, y: number): number {
  return Number(grid.dataset.gridStart) + (y - grid.getBoundingClientRect().top) / Number(grid.dataset.ppm);
}

interface Resolved {
  landing: DropLanding;
  where: 'grid' | 'anytime';
  /** Grid: the block's start and drawn end (minutes) and its place inside the layer. Anytime: the line (viewport pixels). */
  start: number;
  end: number;
  top: number;
  left: number;
  width: number;
  label: string;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function makePreview(layer: HTMLElement): HTMLElement {
  const el = document.createElement('div');
  el.dataset.dragPreview = '';
  Object.assign(el.style, {
    position: 'absolute',
    boxSizing: 'border-box',
    zIndex: '40',
    pointerEvents: 'none',
    overflow: 'hidden',
    display: 'flex',
    gap: '2px 8px',
    padding: '3px 8px 3px 10px',
    border: '1px solid var(--fg)',
    borderRadius: '8px',
    background: 'var(--canvas)',
    boxShadow: 'var(--shadow-pop)',
    font: '500 13px/18px var(--font-sans, inherit)',
    color: 'var(--fg)',
    fontVariantNumeric: 'tabular-nums',
  });
  for (const part of ['title', 'time']) {
    const span = document.createElement('span');
    span.dataset.part = part;
    Object.assign(span.style, { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: '0' });
    if (part === 'time') Object.assign(span.style, { color: 'var(--fg-3)', fontWeight: '400', fontSize: '12px' });
    el.appendChild(span);
  }
  layer.appendChild(el);
  return el;
}

function makeMarker(): HTMLElement {
  const el = document.createElement('div');
  el.dataset.dragMarker = '';
  Object.assign(el.style, { position: 'fixed', height: '2px', borderRadius: '1px', background: 'var(--fg)', zIndex: '55', pointerEvents: 'none', display: 'none' });
  const pill = document.createElement('span');
  Object.assign(pill.style, {
    position: 'absolute',
    right: '0',
    bottom: '4px',
    padding: '0 8px',
    borderRadius: '9px',
    background: 'var(--fg)',
    color: 'var(--canvas)',
    font: '500 11px/18px var(--font-sans, inherit)',
    whiteSpace: 'nowrap',
  });
  pill.textContent = 'Anytime';
  el.appendChild(pill);
  document.body.appendChild(el);
  return el;
}

function makeChip(title: string, left: number, width: number): HTMLElement {
  const el = document.createElement('div');
  el.dataset.dragGhost = '';
  el.setAttribute('aria-hidden', 'true');
  el.textContent = title;
  Object.assign(el.style, {
    position: 'fixed',
    left: `${left}px`,
    width: `${width}px`,
    boxSizing: 'border-box',
    zIndex: '60',
    pointerEvents: 'none',
    display: 'none',
    padding: '6px 12px',
    border: '1px solid var(--line-strong)',
    borderRadius: '8px',
    background: 'var(--canvas)',
    boxShadow: 'var(--shadow-pop)',
    font: '400 14.5px/22px var(--font-sans, inherit)',
    color: 'var(--fg)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  });
  document.body.appendChild(el);
  return el;
}

/**
 * Starts a drag from a press on `handle` (the event's own target). `el` is the
 * block or row being dragged: it fades while the preview shows where it will land.
 */
export function startTaskDrag(e: ReactPointerEvent<HTMLElement>, el: HTMLElement, task: DragTask) {
  if (dragging || (e.pointerType === 'mouse' && e.button !== 0)) return;

  const handle = e.currentTarget;
  try {
    handle.setPointerCapture(e.pointerId);
  } catch {
    /* the pointer is already gone */
  }
  clearTimeout(resetTimer);
  resetDragStyles();

  const rect = el.getBoundingClientRect();
  const startX = e.clientX;
  const startY = e.clientY;
  const grabY = startY - rect.top;
  const scroller = scrollParent(el);
  const bounds = scroller?.getBoundingClientRect();
  // Keep the chip and landing line inside the visible page, even when the place they point at has scrolled out of sight.
  const within = (y: number, height: number) => (bounds ? Math.max(bounds.top, Math.min(bounds.bottom - height, y)) : y);
  // A finger on a block scrolls the page until it has rested there for a moment; a spot that stops scrolling (touch-action: none, set on the
  // grip and the block's edges) drags at once. The pressed element may be an icon inside it, so look up the tree as far as `handle`.
  const touch = e.pointerType === 'touch';
  const stopsScrolling = () => {
    for (let n = e.target as Element | null; n; n = n.parentElement) {
      if (getComputedStyle(n).touchAction === 'none') return true;
      if (n === handle) break;
    }
    return false;
  };
  const longPress = touch && !stopsScrolling();
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  let pointerY = startY;
  let started = false;
  let raf = 0;
  let landing: Resolved | null = null;
  let refMinute = 0; // the minute under the pointer when the press began: later moves are measured from it

  dragging = true;

  const blockScroll = (ev: TouchEvent) => {
    if (ev.cancelable) ev.preventDefault();
  };

  /** Where a drop at height `y` would land, and how to draw it. */
  const resolve = (y: number): Resolved | null => {
    const grid = document.querySelector<HTMLElement>(GRID);
    const anytime = document.querySelector<HTMLElement>(ANYTIME);
    const useGrid = !!grid && (task.mode !== 'move' || !anytime || distanceTo(y, grid.getBoundingClientRect()) < distanceTo(y, anytime.getBoundingClientRect()));
    if (grid && useGrid) return resolveGrid(grid, y);
    return anytime ? resolveAnytime(anytime, y) : null;
  };

  const resolveGrid = (grid: HTMLElement, y: number): Resolved | null => {
    const layer = grid.querySelector<HTMLElement>(LAYER);
    if (!layer) return null;
    const first = Number(grid.dataset.gridStart);
    const last = Math.min(Number(grid.dataset.gridEnd), LAST_MINUTE);
    const slot = task.slot;
    const delta = minuteAt(grid, y) - refMinute;
    const still = Math.abs(delta) < SNAP_MINUTES / 2; // not moved enough to change anything: keep the exact time it has
    let start: number;
    let end: number;
    let endTime: number | null;

    if (task.mode === 'move') {
      const length = slot ? slot.end - slot.start : DEFAULT_MINUTES;
      const hasEnd = slot ? slot.hasEnd : true;
      const raw = slot ? (still ? slot.start : snapMinutes(slot.start + delta)) : snapMinutes(minuteAt(grid, y - Math.min(grabY, 14)));
      start = clamp(raw, first, Math.max(first, last - (hasEnd ? length : SNAP_MINUTES)));
      end = start + length;
      endTime = hasEnd ? end : null;
    } else if (slot && task.mode === 'end') {
      start = slot.start;
      end = Math.max(slot.start + MIN_MINUTES, Math.min(last, still ? slot.end : snapMinutes(slot.end + delta)));
      endTime = !slot.hasEnd && end === slot.end ? null : end;
    } else if (slot) {
      start = Math.min(slot.end - MIN_MINUTES, Math.max(first, still ? slot.start : snapMinutes(slot.start + delta)));
      end = slot.end;
      endTime = !slot.hasEnd && start === slot.start ? null : end;
    } else {
      return null;
    }

    const time = timeFromMinutes(start);
    const endLabel = endTime === null ? null : timeFromMinutes(endTime);
    // A block that is not the one being dragged keeps its place; this one takes the width its column has now.
    const left = slot && el.offsetParent === layer ? el.offsetLeft : 0;
    const width = slot && el.offsetParent === layer ? el.offsetWidth : layer.clientWidth - 8;
    return {
      landing: { kind: 'time', time, endTime: endLabel },
      where: 'grid',
      start,
      end,
      top: (start - first) * Number(grid.dataset.ppm),
      left,
      width,
      label: rangeLabel(time, endLabel),
    };
  };

  const resolveAnytime = (zone: HTMLElement, y: number): Resolved => {
    const rows = [...zone.querySelectorAll<HTMLElement>(ROW)].filter((r) => r.dataset.taskId !== task.id);
    const rects = rows.map((r) => r.getBoundingClientRect());
    const zr = zone.getBoundingClientRect();
    const j = rects.reduce((n, r) => (r.top + r.height / 2 < y ? n + 1 : n), 0);
    const top = rows.length === 0 ? zr.top + 4 : j === 0 ? rects[0].top : rects[j - 1].bottom + 1;
    return {
      landing: { kind: 'anytime', afterId: rows[j - 1]?.dataset.taskId ?? null, beforeId: rows[j]?.dataset.taskId ?? null },
      where: 'anytime',
      start: 0,
      end: 0,
      top,
      left: zr.left,
      width: zr.width,
      label: 'Anytime',
    };
  };

  const paint = (r: Resolved | null) => {
    const onGrid = r?.where === 'grid';
    if (preview) preview.style.display = onGrid ? 'flex' : 'none';
    if (marker) marker.style.display = r && !onGrid ? 'block' : 'none';
    if (chip) chip.style.display = r && !onGrid && task.mode === 'move' ? 'block' : 'none';
    if (!r) return;
    if (onGrid && preview) {
      const grid = document.querySelector<HTMLElement>(GRID)!;
      const height = Math.max(22, (r.end - r.start) * Number(grid.dataset.ppm) - 2);
      Object.assign(preview.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${height}px`, flexDirection: height < 44 ? 'row' : 'column' });
      (preview.querySelector('[data-part="title"]') as HTMLElement).textContent = task.title;
      (preview.querySelector('[data-part="time"]') as HTMLElement).textContent = r.label;
    } else if (marker && chip) {
      Object.assign(marker.style, { left: `${r.left}px`, width: `${r.width}px`, top: `${within(r.top - 1, 2)}px` });
      chip.style.top = `${within(pointerY - grabY, 34)}px`;
    }
  };

  const begin = () => {
    started = true;
    task.onBegin?.();
    document.body.dataset.taskDrag = 'true'; // tooltips stay quiet while dragging
    document.body.style.cursor = task.mode === 'move' ? 'grabbing' : 'ns-resize';
    document.body.style.userSelect = 'none';
    if (touch) window.addEventListener('touchmove', blockScroll, { passive: false });
    const grid = document.querySelector<HTMLElement>(GRID);
    if (grid) {
      refMinute = minuteAt(grid, longPress ? pointerY : startY); // a finger may have drifted while waiting; a mouse is measured from where it pressed
      const layer = grid.querySelector<HTMLElement>(LAYER);
      if (layer) preview = makePreview(layer);
    }
    marker = makeMarker();
    chip = makeChip(task.title, rect.left, Math.min(rect.width, 560));
    el.dataset.dragging = 'true';
    frame();
  };

  const frame = () => {
    raf = requestAnimationFrame(frame);
    if (scroller) {
      const r = scroller.getBoundingClientRect();
      const v = pointerY < r.top + EDGE ? -(r.top + EDGE - pointerY) / EDGE : pointerY > r.bottom - EDGE ? (pointerY - (r.bottom - EDGE)) / EDGE : 0;
      if (v) scroller.scrollTop += Math.max(-1, Math.min(1, v)) * SCROLL_SPEED;
    }
    landing = resolve(pointerY);
    paint(landing);
  };

  const onMove = (ev: PointerEvent) => {
    pointerY = ev.clientY;
    const moved = Math.hypot(ev.clientX - startX, ev.clientY - startY);
    if (started) return;
    if (longPress) {
      if (moved > LONG_PRESS_SLOP) end(false, false); // the finger is scrolling the page
    } else if (moved > MOVE_THRESHOLD) {
      begin();
    }
  };

  const end = (commit: boolean, tap = commit) => {
    clearTimeout(pressTimer);
    cancelAnimationFrame(raf);
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    handle.removeEventListener('pointercancel', onCancel);
    handle.removeEventListener('lostpointercapture', onCancel);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('touchmove', blockScroll);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    delete document.body.dataset.taskDrag;
    try {
      handle.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    dragging = false;

    if (!started) {
      resetDragStyles();
      if (tap) task.onTap?.();
      return;
    }
    if (commit) {
      landing = resolve(pointerY) ?? landing; // exactly where it was let go
      if (landing) paint(landing);
    }
    if (!commit || !landing) {
      resetDragStyles();
      return;
    }
    // Settle the chip into its line (Anytime), then hand over the drop. The grid's preview is already in place.
    if (landing.where === 'anytime' && chip) {
      chip.style.transition = 'top 120ms ease';
      chip.style.top = `${within(landing.top, 34)}px`;
    }
    // The re-render removes them; this is only for a drop that changes nothing or fails.
    resetTimer = setTimeout(resetDragStyles, 1500);
    task
      .onDrop(landing.landing)
      .then((changed) => {
        if (changed === false) resetDragStyles();
      })
      .catch(() => resetDragStyles());
  };

  const onUp = () => end(true);
  const onCancel = () => end(false);
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return;
    ev.stopPropagation();
    end(false);
  };

  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
  handle.addEventListener('pointercancel', onCancel);
  handle.addEventListener('lostpointercapture', onCancel);
  window.addEventListener('keydown', onKey, true);
  if (longPress) pressTimer = setTimeout(begin, LONG_PRESS_MS);
}
