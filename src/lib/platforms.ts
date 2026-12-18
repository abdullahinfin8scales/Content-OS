import { PLATFORM_META } from './meta';
import { PLATFORMS, RETIRED_PLATFORMS, type BuiltinPlatform, type CustomPlatform, type Platform, type PlatformIconData } from './types';

/** Everything the UI needs to show a platform, built-in or custom. */
export interface PlatformInfo {
  id: Platform;
  name: string;
  icon: PlatformIconData;
  /** Character limit for a post, if known. */
  limit: number | null;
  limitLabel: string;
  custom: boolean;
  url?: string;
  domain?: string;
}

export const CUSTOM_PLATFORM_PREFIX = 'custom-';

export function isCustomPlatformId(id: string): boolean {
  return id.startsWith(CUSTOM_PLATFORM_PREFIX);
}

export function isBuiltinPlatform(id: string): id is BuiltinPlatform {
  return (PLATFORMS as readonly string[]).includes(id);
}

export function builtinInfo(id: BuiltinPlatform): PlatformInfo {
  const meta = PLATFORM_META[id];
  // The hand-drawn LinkedIn tile cuts its letters out with even-odd filling.
  const icon: PlatformIconData = meta.path
    ? { kind: 'path', path: meta.path, ...(id === 'linkedin' ? { evenOdd: true } : {}) }
    : { kind: 'monogram', text: meta.letter ?? meta.name.charAt(0) };
  return { id, name: meta.name, icon, limit: meta.limit, limitLabel: meta.limitLabel, custom: false };
}

export function customInfo(p: CustomPlatform): PlatformInfo {
  return { id: p.id, name: p.name, icon: p.icon, limit: p.limit, limitLabel: 'post', custom: true, url: p.url, domain: p.domain };
}

/** Shown for a platform id that no longer exists (e.g. a custom platform that was deleted). */
export function missingPlatform(id: string): PlatformInfo {
  return { id, name: 'Removed platform', icon: { kind: 'monogram', text: '?' }, limit: null, limitLabel: 'post', custom: true };
}

export interface PlatformRegistry {
  /** The platforms offered in pickers and filters: the built-ins, in a fixed order. */
  list: PlatformInfo[];
  /** Every platform a post may carry: the offered ones, retired built-ins and custom platforms from older versions. */
  byId: Map<string, PlatformInfo>;
  /** The id a platform counts as: a custom platform on skool.com is the built-in Skool. */
  canonical: (id: string) => string;
}

/** A platform added from a skool.com link before Skool was built in. */
function isSkool(p: CustomPlatform): boolean {
  return /(^|\.)skool\.com$/i.test(p.domain.trim()) || p.name.trim().toLowerCase() === 'skool';
}

export function buildPlatformRegistry(custom: CustomPlatform[]): PlatformRegistry {
  const list = PLATFORMS.map(builtinInfo);
  const byId = new Map<string, PlatformInfo>([...list, ...RETIRED_PLATFORMS.map(builtinInfo)].map((p) => [p.id, p]));
  const aliases = new Map<string, string>();
  for (const p of [...custom].sort((a, b) => a.createdAt - b.createdAt)) {
    if (isSkool(p)) {
      // Shown as the built-in one, so a post never carries two Skools; the post switches over for good the next time its platforms are edited.
      aliases.set(p.id, 'skool');
      byId.set(p.id, byId.get('skool')!);
    } else {
      byId.set(p.id, customInfo(p));
    }
  }
  return { list, byId, canonical: (id) => aliases.get(id) ?? id };
}

/** A post's platforms as they are shown and edited: custom Skool resolved to the built-in one, each once. */
export function canonicalPlatforms(registry: PlatformRegistry, ids: readonly Platform[]): Platform[] {
  return [...new Set(ids.map(registry.canonical))];
}

export function platformInfo(registry: PlatformRegistry, id: string): PlatformInfo {
  return registry.byId.get(id) ?? missingPlatform(id);
}
