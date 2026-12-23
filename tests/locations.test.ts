import { describe, expect, it } from 'vitest';
import { locationOptions } from '../src/components/dialogs/locations';
import { containerKey, outsideThread } from '../src/lib/tree';
import type { Folder, Space } from '../src/lib/types';
import type { Workspace } from '../src/state/workspace';

const space = { id: 's1', name: 'Personal brand', order: 0 } as Space;
const folder = (id: string, parentId: string | null, name: string, kind?: 'thread'): Folder =>
  ({ id, spaceId: 's1', parentId, name, ...(kind ? { kind } : {}), createdAt: 0, updatedAt: 0, deletedAt: null, trashRootId: null }) as Folder;

const reels = folder('f1', null, 'Reels');
const thread = folder('t1', 'f1', 'Why I post', 'thread');
const folderById = new Map([reels, thread].map((f) => [f.id, f]));
const ws = {
  spaces: [space],
  shares: new Map(),
  canEdit: () => true,
  ownerOf: () => 'me',
  foldersIn: new Map([
    [containerKey('s1', null), [reels]],
    ['f1', [thread]],
  ]),
} as unknown as Workspace;

/** You own s1; Sara shared s2 to edit and s3 to view. */
const teamWs = (() => {
  const s2 = { id: 's2', name: 'Client', order: 0 } as Space;
  const s3 = { id: 's3', name: 'Archive', order: 0 } as Space;
  const shares = new Map([
    ['s2', { spaceId: 's2', ownerId: 'sara', ownerName: 'Sara', role: 'editor' }],
    ['s3', { spaceId: 's3', ownerId: 'sara', ownerName: 'Sara', role: 'viewer' }],
  ]);
  return {
    spaces: [space, s2, s3],
    shares,
    canEdit: (id: string) => shares.get(id)?.role !== 'viewer',
    ownerOf: (id: string) => shares.get(id)?.ownerId ?? 'me',
    foldersIn: new Map([[containerKey('s1', null), [reels]]]),
  } as unknown as Workspace;
})();

describe('new documents and threads', () => {
  it('puts new documents next to a thread, not inside it', () => {
    expect(outsideThread(folderById, { spaceId: 's1', folderId: 't1' })).toEqual({ spaceId: 's1', folderId: 'f1' });
    expect(outsideThread(folderById, { spaceId: 's1', folderId: 'f1' })).toEqual({ spaceId: 's1', folderId: 'f1' });
    expect(outsideThread(folderById, { spaceId: 's1', folderId: null })).toEqual({ spaceId: 's1', folderId: null });
  });

  it('offers threads as destinations only when asked (documents, not folders)', () => {
    expect(locationOptions(ws).map((o) => o.label)).toEqual(['Personal brand', 'Reels']);
    const withThreads = locationOptions(ws, { threads: true });
    expect(withThreads.map((o) => [o.label, o.thread])).toEqual([
      ['Personal brand', false],
      ['Reels', false],
      ['Why I post', true],
    ]);
    expect(locationOptions(ws, { threads: true, exclude: new Set(['f1']) }).map((o) => o.label)).toEqual(['Personal brand']);
  });
});

describe('destinations with shared spaces (mistake 016)', () => {
  it('never offers a view-only space, and names the owner of a shared one', () => {
    expect(locationOptions(teamWs).map((o) => o.label)).toEqual(['Personal brand', 'Reels', 'Client (Sara)']);
  });

  it('keeps moves within one owner', () => {
    expect(locationOptions(teamWs, { owner: 'me' }).map((o) => o.spaceId)).toEqual(['s1', 's1']);
    expect(locationOptions(teamWs, { owner: 'sara' }).map((o) => o.spaceId)).toEqual(['s2']);
  });
});
