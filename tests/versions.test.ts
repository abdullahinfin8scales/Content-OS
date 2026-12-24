import { describe, expect, it } from 'vitest';
import { byDay, dayLabel, reasonLabel, type DocVersion } from '../src/lib/versions';

const NOW = new Date(2026, 11, 24, 15, 0).getTime();
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const v = (over: Partial<DocVersion>): DocVersion => ({ id: 1, title: 'T', editedAt: NOW, editorId: 'me', keptBy: 'me', why: 'session', ...over });
const name = (id: string) => (id === 'sara' ? 'Sara' : 'Someone');

describe('version history', () => {
  it('names days by the calendar, not by hours passed', () => {
    expect(dayLabel(at(2026, 12, 24, 0, 1), NOW)).toBe('Today');
    expect(dayLabel(at(2026, 12, 23, 23, 59), NOW)).toBe('Yesterday');
    expect(dayLabel(at(2026, 12, 21), NOW)).toMatch(/21/);
    expect(dayLabel(at(2026, 12, 21), NOW)).not.toMatch(/2026/);
    expect(dayLabel(at(2025, 12, 23), NOW)).toMatch(/2025/); // a document left alone for a year
  });

  it('groups them under their day and keeps the order', () => {
    const list = [v({ id: 4 }), v({ id: 3, editedAt: at(2026, 12, 24, 9) }), v({ id: 2, editedAt: at(2026, 12, 23) }), v({ id: 1, editedAt: at(2026, 12, 20) })];
    expect(byDay(list, NOW).map((d) => [d.label, d.versions.map((x) => x.id)])).toEqual([
      ['Today', [4, 3]],
      ['Yesterday', [2]],
      [dayLabel(at(2026, 12, 20), NOW), [1]],
    ]);
    expect(byDay([], NOW)).toEqual([]);
  });

  it('says what happened right after a version', () => {
    expect(reasonLabel(v({ keptBy: 'sara' }), 'me', name)).toBe('Before Sara’s changes');
    expect(reasonLabel(v({ editorId: 'sara', keptBy: 'me' }), 'me', name)).toBe('Before your changes');
    // From before versions were kept: nobody knows who wrote it, but a teammate's change is still worth saying.
    expect(reasonLabel(v({ editorId: null, keptBy: 'sara' }), 'me', name)).toBe('Before Sara’s changes');
    expect(reasonLabel(v({ editorId: null, keptBy: 'me' }), 'me', name)).toBeNull();
    expect(reasonLabel(v({}), 'me', name)).toBeNull(); // you, coming back to your own text
    expect(reasonLabel(v({ why: 'interval', keptBy: 'sara' }), 'me', name)).toBeNull();
    expect(reasonLabel(v({ why: 'loss' }), 'me', name)).toBe('Before a large part was deleted');
    expect(reasonLabel(v({ why: 'restore' }), 'me', name)).toBe('Before an older version was restored');
  });
});
