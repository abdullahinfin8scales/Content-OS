import { updateYFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import * as Y from 'yjs';
import type { DocContent, DocLive, RichNode } from '../lib/types';

/**
 * A document's mergeable form.
 *
 * Live editing keeps the text in a Yjs document: every keystroke is a small
 * update that can be applied on any copy, in any order, and all copies end up
 * the same. That only works between copies that share a history, so each one
 * carries a `sid` naming its history, and two are merged only when it matches.
 *
 * It is stored next to the JSON (`contents.live`). A document from before live
 * editing has none; `seed` builds one from its JSON, in a way that gives every
 * device the same history from the same JSON.
 */

/** The Yjs field TipTap's Collaboration extension writes to. */
export const FIELD = 'default';

/**
 * Raise this whenever the same JSON could turn into a different Yjs document
 * (an editor schema change, a new y-tiptap version): two devices must never build
 * different content under the same `sid`.
 */
const SEED_VERSION = 1;

/* -------------------------------- base64 -------------------------------- */

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/* --------------------------------- seed --------------------------------- */

/** Two independent 32-bit FNV-style hashes, as one 16-character name. */
function hash(text: string): { name: string; number: number } {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b) ^ (b >>> 13);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return { name: hex(a) + hex(b), number: a >>> 0 };
}

/** JSON with its keys in a fixed order: the cloud (jsonb) stores them in another order than the device. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined && o[k] !== null)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The editor always keeps an empty line at the end; adding it here means opening a document never edits it. */
function withLastLine(json: RichNode): RichNode {
  const content = json.content ?? [];
  if (content.length && content[content.length - 1].type === 'paragraph') return json;
  return { ...json, content: [...content, { type: 'paragraph' }] };
}

function checked(schema: Schema, json: RichNode): PMNode | null {
  try {
    const node = schema.nodeFromJSON(json);
    node.check();
    return node;
  } catch {
    return null;
  }
}

/** Reads stored JSON as an editor document. A block the editor can't show becomes plain text, so its words are kept. */
export function parse(schema: Schema, json: RichNode): PMNode {
  const whole = checked(schema, withLastLine(json));
  if (whole) return whole;
  const words = (n: RichNode): string => (n.type === 'text' ? (n.text ?? '') : n.type === 'hardBreak' ? '\n' : (n.content ?? []).map(words).join(''));
  const blocks = (json.content ?? []).flatMap((block): RichNode[] =>
    checked(schema, { type: 'doc', content: [block] })
      ? [block]
      : words(block)
          .split('\n')
          .map((t) => ({ type: 'paragraph', ...(t ? { content: [{ type: 'text', text: t }] } : {}) })),
  );
  return schema.nodeFromJSON(withLastLine({ type: 'doc', content: blocks }));
}

export interface OpenDoc {
  sid: string;
  ydoc: Y.Doc;
}

/** Builds the mergeable form of a document that has none. The same JSON always gives the same one. */
export function seed(schema: Schema, json: RichNode): OpenDoc {
  const node = parse(schema, json);
  const { name, number } = hash(`${SEED_VERSION}:${stable(node.toJSON())}`);
  const first = new Y.Doc();
  first.clientID = number;
  writeNode(first, node);
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(first));
  first.destroy();
  return { sid: `s${SEED_VERSION}-${name}`, ydoc };
}

/** Opens stored content: its mergeable form, or one seeded from the JSON. */
export function open(schema: Schema, content: Pick<DocContent, 'json' | 'live'>): OpenDoc {
  if (content.live) {
    const ydoc = decode(content.live);
    if (ydoc) return { sid: content.live.sid, ydoc };
  }
  return seed(schema, content.json);
}

/* ---------------------------- read and write ---------------------------- */

export function encode({ sid, ydoc }: OpenDoc): DocLive {
  return { sid, y: toBase64(Y.encodeStateAsUpdate(ydoc)) };
}

function decode(live: DocLive): Y.Doc | null {
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, fromBase64(live.y));
    if (ydoc.getXmlFragment(FIELD).length > 0) return ydoc;
  } catch (err) {
    console.warn('Could not read the live form of a document; using its text instead.', err);
  }
  ydoc.destroy();
  return null;
}

/** Turns the document into `node` with the smallest edit that does it. */
export function writeNode(ydoc: Y.Doc, node: PMNode, origin?: unknown) {
  ydoc.transact(() => {
    updateYFragment(ydoc, ydoc.getXmlFragment(FIELD), node, { mapping: new Map(), isOMark: new Map() });
  }, origin);
}

export function toJSON(ydoc: Y.Doc): RichNode {
  return yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(FIELD)) as RichNode;
}

/** Whether two documents of the same history hold exactly the same edits. */
export function sameEdits(a: Y.Doc, b: Y.Doc): boolean {
  return Y.equalSnapshots(Y.snapshot(a), Y.snapshot(b));
}

/* --------------------------------- merge -------------------------------- */

export interface Merged {
  content: DocContent;
  /** This device had edits the other copy lacks (so the merged one must be uploaded). */
  ahead: boolean;
  /** The other copy had edits this device lacked. */
  behind: boolean;
}

/** Merges two stored copies of a document. Null when they don't share a history (then the newer one wins, as for everything else). */
export function mergeContent(mine: DocContent, theirs: DocContent): Merged | null {
  if (!mine.live || !theirs.live || mine.live.sid !== theirs.live.sid) return null;
  if (mine.live.y === theirs.live.y) return { content: theirs, ahead: false, behind: false };
  const a = decode(mine.live);
  const b = decode(theirs.live);
  if (!a || !b) return null;
  try {
    const both = new Y.Doc();
    Y.applyUpdate(both, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(both, Y.encodeStateAsUpdate(a));
    const ahead = !sameEdits(both, b);
    const behind = !sameEdits(both, a);
    if (!ahead) return { content: theirs, ahead, behind };
    if (!behind) return { content: mine, ahead, behind };
    return { content: { ...theirs, json: toJSON(both), live: encode({ sid: theirs.live.sid, ydoc: both }) }, ahead, behind };
  } finally {
    a.destroy();
    b.destroy();
  }
}

/**
 * Carries edits made on one history over to another: what changed from `base` to
 * `mine` is applied to `theirs`. Used when two devices opened different versions
 * of a document from before live editing, and one has to take the other's.
 */
export function carryOver(base: PMNode, mine: PMNode, theirs: PMNode): PMNode {
  const start = base.content.findDiffStart(mine.content);
  if (start === null) return theirs; // nothing changed here
  const end = base.content.findDiffEnd(mine.content);
  if (!end) return theirs;
  // The two ends can overlap when the change repeats the text next to it.
  const overlap = start - Math.min(end.a, end.b);
  const endBase = end.a + Math.max(0, overlap);
  const endMine = end.b + Math.max(0, overlap);

  // Where that range is in `theirs`, given what they changed.
  const tStart = base.content.findDiffStart(theirs.content);
  let from = start;
  let to = endBase;
  if (tStart !== null) {
    const tEnd = base.content.findDiffEnd(theirs.content)!;
    const tOverlap = Math.max(0, tStart - Math.min(tEnd.a, tEnd.b));
    const tEndBase = tEnd.a + tOverlap;
    const shift = tEnd.b - tEnd.a;
    if (start >= tEndBase) {
      from += shift;
      to += shift;
    } else if (endBase > tStart) {
      // Both changed the same place: keep theirs and put this device's text right after it.
      from = to = Math.min(tEndBase + shift, theirs.content.size);
    }
  }
  try {
    const out = theirs.replace(from, to, mine.slice(start, endMine));
    out.check();
    return out;
  } catch {
    // The pieces don't fit together there: add this device's blocks at the end instead of losing them.
    const added: PMNode[] = [];
    mine.forEach((block, offset) => {
      if (offset < endMine && offset + block.nodeSize > start) added.push(block);
    });
    return theirs.copy(theirs.content.append(mine.content.cut(0, 0)).append(mine.type.create(null, added).content));
  }
}
