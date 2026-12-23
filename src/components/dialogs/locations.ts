import { containerKey } from '../../lib/tree';
import type { ID, Space } from '../../lib/types';
import type { Workspace } from '../../state/workspace';

export interface LocationOption {
  key: string;
  spaceId: ID;
  folderId: ID | null;
  space: Space;
  label: string;
  path: string;
  depth: number;
  thread: boolean;
}

/**
 * Every space and folder you can put things in, in sidebar order, flattened for
 * pickers. View-only spaces are never offered (mistake 016). Threads are left
 * out unless `threads` is set: only documents can go inside one. `owner` keeps
 * the list to one owner's spaces (`me` or a teammate's id): nothing moves
 * between your spaces and a teammate's.
 */
export function locationOptions(ws: Workspace, opts: { exclude?: Set<ID>; threads?: boolean; owner?: string } = {}): LocationOption[] {
  const { exclude, threads = false, owner } = opts;
  const out: LocationOption[] = [];
  for (const space of ws.spaces) {
    if (!ws.canEdit(space.id)) continue;
    if (owner !== undefined && ws.ownerOf(space.id) !== owner) continue;
    const share = ws.shares.get(space.id);
    const label = share ? `${space.name} (${share.ownerName})` : space.name;
    out.push({ key: `space:${space.id}`, spaceId: space.id, folderId: null, space, label, path: label, depth: 0, thread: false });
    const walk = (parentKey: string, depth: number, path: string) => {
      for (const folder of ws.foldersIn.get(parentKey) ?? []) {
        if (exclude?.has(folder.id) || (folder.kind === 'thread' && !threads)) continue;
        const p = `${path} / ${folder.name}`;
        out.push({ key: `folder:${folder.id}`, spaceId: space.id, folderId: folder.id, space, label: folder.name, path: p, depth, thread: folder.kind === 'thread' });
        walk(folder.id, depth + 1, p);
      }
    };
    walk(containerKey(space.id, null), 1, label);
  }
  return out;
}

export function optionKey(spaceId: ID, folderId: ID | null) {
  return folderId ? `folder:${folderId}` : `space:${spaceId}`;
}
