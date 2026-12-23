import { formatDuration, makeExcerpt } from '../lib/content';
import { formatDate, toISODate } from '../lib/dates';
import { durationLabel } from '../lib/personalText';
import type { IgPost, IgStats } from './types';

/** Shown where Instagram gives no number (0 is a real value, so it is never used for that). */
const NONE = '–';

// Always the English forms: in some regions "compact" means lakhs ("1.2L"), which reads as a different number.
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

const isNumber = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** 1234 -> "1.2K"; null -> "–". */
export function compactNumber(n: number | null | undefined): string {
  // Whole numbers only, so 999.6 is "1K" and not "999.6". Intl itself moves 999,950 on to "1M".
  return isNumber(n) ? compact.format(Math.round(n)) : NONE;
}

/** 1234567 -> "1,234,567"; null -> "–". */
export function fullNumber(n: number | null | undefined): string {
  return isNumber(n) ? full.format(n) : NONE;
}

/** Instagram says 0 views for some old posts that people did see (June 2024, 330 reached): that is "no number", not zero. */
export function knownViews(views: number | null | undefined, reach: number | null | undefined): number | null {
  if (!isNumber(views)) return null;
  return views === 0 && isNumber(reach) && reach > 0 ? null : views;
}

/** (likes + comments + shares + saves) / views, in percent; null without views. */
export function engagementRate(s: IgStats): number | null {
  if (!isNumber(s.views) || s.views <= 0) return null;
  const known = [s.likes, s.comments, s.shares, s.saves].filter(isNumber);
  if (!known.length) return null;
  return (known.reduce((sum, n) => sum + n, 0) / s.views) * 100;
}

/** 4.25 -> "4.3%", 12.6 -> "13%"; null -> "–". */
export function percentLabel(n: number | null | undefined): string {
  if (!isNumber(n)) return NONE;
  // Round first, then choose the form: 9.96 is "10%", not "10.0%".
  const tenths = Math.round(n * 10) / 10;
  if (tenths >= 10) return `${full.format(Math.round(n))}%`;
  if (tenths === 0 && n > 0) return '<0.1%';
  return `${tenths}%`;
}

/** 7400 -> "7.4s", 72_000 -> "1:12"; null -> "–". For an average watch time. */
export function watchLabel(ms: number | null | undefined): string {
  if (!isNumber(ms)) return NONE;
  const tenths = Math.max(0, Math.round(ms / 100));
  // Decided after rounding: 59.96 s is "1:00", not "60s".
  return tenths < 600 ? `${tenths / 10}s` : formatDuration(tenths / 10);
}

/** 9_000_000 -> "2 hr 30 min", 45_000 -> "45 sec"; null -> "–". For a total watch time. */
export function watchTotalLabel(ms: number | null | undefined): string {
  if (!isNumber(ms)) return NONE;
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.round(ms / 60_000);
  // From 100 hours on, minutes are noise: "1,234 hr".
  return minutes < 6000 ? durationLabel(minutes) : `${full.format(ms / 3_600_000)} hr`;
}

/** First path segments that are Instagram's own pages, not a username: what follows them is not a post's code. */
const NOT_A_USER = new Set(['share', 'stories', 'explore']);

/**
 * The shortcode in an Instagram post, reel or IGTV link (any form, with or without a username or query), or null.
 * Matched from the start, so a lookalike address (notinstagram.com, instagram.com.evil.com,
 * evil.com/instagram.com/p/…) never counts. Codes are case-sensitive.
 * `ig_shortcode` in migration 0005 follows the same rule.
 */
export function instagramShortcode(url: string): string | null {
  const m = /^(?:(?:https?:)?\/\/)?(?:(?:www|m)\.)?(?:instagram\.com|instagr\.am)\/(?:([a-z0-9._]{1,64})\/)?(p|reels?|tv)\/([a-z0-9_-]{1,64})(?:[/?#\s]|$)/i.exec((url ?? '').trim());
  if (!m) return null;
  const [, user, kind, code] = m;
  if (user && NOT_A_USER.has(user.toLowerCase())) return null;
  // instagram.com/reels/audio/<number> is a sound's page.
  if (kind.toLowerCase() === 'reels' && code === 'audio') return null;
  return code;
}

/** A line people would read: it has a letter, a number or an emoji (captions often start with a lone "."). */
const READABLE = /[\p{L}\p{N}\p{Extended_Pictographic}]/u;

/** A one-line name for a post: the first line of its caption, or "Reel · Dec 3". */
export function postTitle(p: IgPost): string {
  const line = p.caption.split(/\r?\n/).find((l) => READABLE.test(l));
  return line ? makeExcerpt(line, 120) : `${KIND_LABEL[p.kind]} · ${formatDate(toISODate(new Date(p.postedAt)))}`;
}

/** "Reel", "Carousel", "Image", "Video". */
export const KIND_LABEL = { reel: 'Reel', carousel: 'Carousel', image: 'Image', video: 'Video' } as const;
