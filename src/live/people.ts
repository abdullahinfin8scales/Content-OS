import type { Teammate } from '../lib/types';

/** Cursor colours: readable with white text, on black and on white. */
const COLORS = ['#2f74d0', '#c93a68', '#17854f', '#b85c00', '#7c4ff0', '#0b7d8a', '#c0392b', '#a5359a'] as const;

/**
 * A person's colour, the same on everyone's screen: by their place on the team
 * list (so the first eight people all differ), or from their id if it isn't loaded.
 */
export function colorOf(uid: string, team: Teammate[]): string {
  const place = team.findIndex((t) => t.id === uid);
  if (place >= 0) return COLORS[place % COLORS.length];
  let n = 0;
  for (let i = 0; i < uid.length; i++) n = (n * 31 + uid.charCodeAt(i)) >>> 0;
  return COLORS[n % COLORS.length];
}

/** "Sara Khan" → "SK", "sara" → "S". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = [...(words[0] ?? '?')][0];
  const last = words.length > 1 ? [...words[words.length - 1]][0] : '';
  return (first + last).toUpperCase();
}

/** "Sara is writing…", "Sara and Ali are writing…", "3 people are writing…" */
export function writingLabel(names: string[]): string | null {
  const unique = [...new Set(names)];
  if (!unique.length) return null;
  if (unique.length === 1) return `${unique[0]} is writing…`;
  if (unique.length === 2) return `${unique[0]} and ${unique[1]} are writing…`;
  return `${unique.length} people are writing…`;
}
