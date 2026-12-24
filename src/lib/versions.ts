import { addDays, formatDate, formatTime, toISODate } from './dates';
import type { RichNode } from './types';

/**
 * Older versions of a document. The database keeps them (migration
 * `0007_doc_versions.sql`); this is how the app names and groups them.
 */

/** Why a version was kept: someone started editing, a big deletion, every so often while writing, or an older version was put back. */
export type VersionReason = 'session' | 'loss' | 'interval' | 'restore';

export interface DocVersion {
  id: number;
  title: string;
  /** When this version was last changed (ms), and by whom (null: from before versions were kept). */
  editedAt: number;
  editorId: string | null;
  /** Whose change came next. */
  keptBy: string | null;
  why: VersionReason;
}

/** What a version holds. */
export interface VersionText {
  title: string;
  json: RichNode;
}

/** "Today", "Yesterday", "Mon, Dec 21", or with the year when it isn't this one. */
export function dayLabel(ts: number, now = Date.now()): string {
  const day = toISODate(new Date(ts));
  const today = new Date(now);
  if (day === toISODate(today)) return 'Today';
  if (day === toISODate(addDays(today, -1))) return 'Yesterday';
  return formatDate(day, { weekday: day.slice(0, 4) === String(today.getFullYear()) });
}

export function timeLabel(ts: number): string {
  const d = new Date(ts);
  return formatTime(`${d.getHours()}:${d.getMinutes()}`);
}

/** What makes a version worth picking: what happened to the document right after it. */
export function reasonLabel(v: Pick<DocVersion, 'why' | 'editorId' | 'keptBy'>, me: string, nameOf: (id: string) => string): string | null {
  if (v.why === 'restore') return 'Before an older version was restored';
  if (v.why === 'loss') return 'Before a large part was deleted';
  if (v.why === 'session' && v.keptBy && v.keptBy !== v.editorId && (v.editorId || v.keptBy !== me)) {
    return v.keptBy === me ? 'Before your changes' : `Before ${nameOf(v.keptBy)}’s changes`;
  }
  return null;
}

/** Versions under the day they were last changed, in the order given (newest first). */
export function byDay(versions: DocVersion[], now = Date.now()): { label: string; versions: DocVersion[] }[] {
  const out: { label: string; versions: DocVersion[] }[] = [];
  for (const v of versions) {
    const label = dayLabel(v.editedAt, now);
    const last = out[out.length - 1];
    if (last?.label === label) last.versions.push(v);
    else out.push({ label, versions: [v] });
  }
  return out;
}
