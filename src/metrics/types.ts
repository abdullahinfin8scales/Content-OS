/**
 * Instagram posts and their numbers. They live in their own Supabase tables
 * (`ig_accounts`, `ig_posts`, `ig_post_stats`, `ig_followers`; migration 0005),
 * filled by the `instagram` Edge Function, and are read-only here: they are not
 * part of the synced `records`. A number is null when Instagram gives none
 * (never 0, which is a real value).
 */

/**
 * - `connected`: numbers update by themselves.
 * - `needs_token`: Instagram no longer accepts the token; paste a new one.
 * - `no_permission`: the token can't read insights (made without `instagram_manage_insights`).
 * - `disconnected`: updates stopped by the user; posts and numbers are kept.
 */
export type IgStatus = 'connected' | 'needs_token' | 'no_permission' | 'disconnected';

/** A connected Instagram account: yours, or the company's (the admin's), whose numbers the whole team sees. */
export interface IgAccount {
  /** Whose it is: an account id of this app. */
  ownerId: string;
  igId: string;
  username: string;
  name: string;
  followers: number | null;
  mediaCount: number | null;
  status: IgStatus;
  /** Why it isn't updating, in plain words, if it isn't. */
  statusNote: string | null;
  /** When the token stops working (ms); null = never. */
  tokenExpiresAt: number | null;
  /** When the numbers were last brought up to date (ms). */
  lastSyncedAt: number | null;
  /** An update is running since (ms). Older than 3 minutes means it died. */
  syncingSince: number | null;
}

export type IgKind = 'reel' | 'video' | 'image' | 'carousel';

/** The latest numbers of one post. */
export interface IgStats {
  views: number | null;
  /** Accounts that saw it. */
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  /** Reels only: average watch time per play (ms). */
  avgWatchMs: number | null;
  /** Reels only: total watch time (ms). */
  totalWatchMs: number | null;
}

export interface IgPost extends IgStats {
  /** Whose post it is: your account id, or a teammate's (a post linked to a document in a space they share with you). */
  ownerId: string;
  /** Instagram's media id. */
  id: string;
  /** The code in its link: instagram.com/reel/<shortcode>/. */
  shortcode: string;
  permalink: string;
  kind: IgKind;
  caption: string;
  /** When it was posted (ms). */
  postedAt: number;
  /** Our own copy of its cover image. */
  thumbUrl: string | null;
  /** No longer on Instagram; the last numbers are kept. */
  gone: boolean;
  /** Reels only: share of viewers who skipped in the first 3 seconds (percent). */
  skipRate: number | null;
  reposts: number | null;
  /** Images and carousels only. */
  follows: number | null;
  profileVisits: number | null;
  /** When the numbers were last read (ms). */
  statsAt: number | null;
  /** Why there are no insights: posted before the account became professional, or Instagram has none. */
  note: 'before_professional' | 'unavailable' | null;
}

/**
 * The whole account on one of Meta's days (US Pacific time). A number is null
 * when Instagram gave none; the last two days can still change.
 */
export interface IgDay {
  /** "2026-12-22". */
  day: string;
  views: number | null;
  /** People who saw something that day (better than `reach`, but not known for older tokens). */
  viewers: number | null;
  reach: number | null;
  /** All followers at the end of the day. */
  followers: number | null;
  /** People who followed that day (people who left aren't taken off). */
  newFollowers: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  reposts: number | null;
  interactions: number | null;
  profileViews: number | null;
  linkTaps: number | null;
}

export type AudienceKind = 'age' | 'gender' | 'country' | 'city';

export interface AudienceSlice {
  /** As Instagram names it: "18-24", "F", "PK", "Karachi, Sindh". */
  key: string;
  /** Percent of the followers. */
  share: number;
}

/** Who follows the account, largest first. A kind is missing when Instagram gave nothing (under 100 followers). */
export type IgAudience = Partial<Record<AudienceKind, AudienceSlice[]>>;

/** The numbers at one moment, for charts. */
export interface IgPoint extends IgStats {
  at: number;
}
