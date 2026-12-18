import { describe, expect, it } from 'vitest';
import { buildPlatformRegistry, canonicalPlatforms, platformInfo } from '../src/lib/platforms';
import type { CustomPlatform } from '../src/lib/types';

const custom = (id: string, name: string, domain: string, createdAt = 1): CustomPlatform => ({
  id,
  name,
  url: domain ? `https://${domain}` : '',
  domain,
  icon: { kind: 'monogram', text: name.charAt(0) },
  limit: null,
  createdAt,
  updatedAt: createdAt,
});

describe('platform registry', () => {
  it('offers only the platforms in use: Instagram, X, LinkedIn and Skool', () => {
    const reg = buildPlatformRegistry([custom('custom-b', 'Bluesky', 'bsky.app')]);
    expect(reg.list.map((p) => p.id)).toEqual(['instagram', 'x', 'linkedin', 'skool']);
    expect(platformInfo(reg, 'x').limit).toBe(280);
    expect(platformInfo(reg, 'skool')).toMatchObject({ name: 'Skool', icon: { kind: 'monogram', text: 'S' }, limit: null });
  });

  it('still shows retired and custom platforms on the posts that carry them, and marks missing ones', () => {
    const reg = buildPlatformRegistry([custom('custom-b', 'Bluesky', 'bsky.app')]);
    expect(platformInfo(reg, 'youtube').name).toBe('YouTube');
    expect(platformInfo(reg, 'tiktok').icon.kind).toBe('path');
    expect(platformInfo(reg, 'custom-b').name).toBe('Bluesky');
    expect(platformInfo(reg, 'custom-gone').name).toBe('Removed platform');
  });

  it('counts a Skool added from a link as the built-in Skool, once', () => {
    const reg = buildPlatformRegistry([custom('custom-s', 'Skool', 'skool.com'), custom('custom-s2', 'My community', 'www.skool.com', 2)]);
    expect(reg.canonical('custom-s')).toBe('skool');
    expect(reg.canonical('custom-s2')).toBe('skool');
    expect(reg.canonical('x')).toBe('x');
    expect(platformInfo(reg, 'custom-s').name).toBe('Skool');
    expect(canonicalPlatforms(reg, ['instagram', 'custom-s', 'skool', 'custom-s2'])).toEqual(['instagram', 'skool']);
  });
});
