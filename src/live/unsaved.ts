import type { Schema } from '@tiptap/pm/model';
import * as Y from 'yjs';
import type { Repo } from '../lib/repo';
import type { DocLive, ID } from '../lib/types';
import { encode, fromBase64, open, toJSON } from './ydoc';

/**
 * Typing from the last moment before a page closes. The browser's database can't
 * be relied on to finish a write while the page is closing, so it is also put in
 * localStorage (which is immediate) and merged in when the app opens again.
 */

const PREFIX = 'infin8.unsaved.';

export function keepUnsaved(id: ID, live: DocLive) {
  try {
    localStorage.setItem(PREFIX + id, JSON.stringify(live));
  } catch {
    // Too big (images) or storage is off: the normal save may still finish.
  }
}

export function forgetUnsaved(id: ID) {
  try {
    localStorage.removeItem(PREFIX + id);
  } catch {
    // Storage is off.
  }
}

/** Merges in what earlier pages couldn't finish saving. Returns how many documents changed. */
export async function recoverUnsaved(repo: Repo, schema: Schema): Promise<number> {
  let keys: string[] = [];
  try {
    keys = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX));
  } catch {
    return 0;
  }
  let recovered = 0;
  for (const key of keys) {
    const id = key.slice(PREFIX.length);
    try {
      const live = JSON.parse(localStorage.getItem(key) ?? '') as DocLive;
      const content = await repo.getContent(id);
      if (content && (await repo.canEditDoc(id))) {
        const doc = open(schema, content);
        let changed = false;
        doc.ydoc.on('update', () => (changed = true));
        if (doc.sid === live.sid) Y.applyUpdate(doc.ydoc, fromBase64(live.y));
        if (changed) {
          await repo.saveContent(id, toJSON(doc.ydoc), encode(doc));
          recovered++;
        }
        doc.ydoc.destroy();
      }
    } catch (err) {
      console.warn('Could not recover unsaved typing', err);
    }
    forgetUnsaved(id);
  }
  return recovered;
}
