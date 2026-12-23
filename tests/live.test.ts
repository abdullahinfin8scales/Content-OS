import 'fake-indexeddb/auto';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { docSchema } from '../src/editor/extensions';
import { toPlainText } from '../src/lib/content';
import { ContentDB } from '../src/lib/db';
import { Repo } from '../src/lib/repo';
import { TEMPLATES } from '../src/lib/templates';
import type { DocContent, RichNode } from '../src/lib/types';
import { colorOf, initials, writingLabel } from '../src/live/people';
import { LiveSession, type JoinRoom, type Packet, type PeerMeta, type RoomHandlers } from '../src/live/session';
import { keepUnsaved, recoverUnsaved } from '../src/live/unsaved';
import { carryOver, encode, FIELD, mergeContent, open, parse, seed, toJSON, writeNode } from '../src/live/ydoc';

const schema = getSchema([StarterKit]);
const text = (...lines: string[]): RichNode => ({ type: 'doc', content: lines.map((t) => ({ type: 'paragraph', ...(t ? { content: [{ type: 'text', text: t }] } : {}) })) });
const read = (s: { ydoc: Y.Doc }) => toPlainText(toJSON(s.ydoc));

/** Types into a line of a live document, as the editor would. */
function type(s: { ydoc: Y.Doc }, line: number, at: number | 'end', what: string) {
  const p = s.ydoc.getXmlFragment(FIELD).get(line) as Y.XmlElement;
  let t = p.get(0) as Y.XmlText | undefined;
  if (!t) p.insert(0, [(t = new Y.XmlText())]);
  t.insert(at === 'end' ? t.length : at, what);
}
function erase(s: { ydoc: Y.Doc }, line: number, at: number, count: number) {
  ((s.ydoc.getXmlFragment(FIELD).get(line) as Y.XmlElement).get(0) as Y.XmlText).delete(at, count);
}

/**
 * One document's room, like Supabase Realtime with the rules of migration 0004:
 * messages from people who can only view are refused, a person's presence is
 * replaced each time they announce themselves, everything travels as JSON.
 */
class FakeRoom {
  members = new Map<string, { h: RoomHandlers; canSend: () => boolean; online: boolean }>();
  presence = new Map<string, PeerMeta>();
  sent: Packet[] = [];
  /** Return true to lose a message. */
  lose: (k: Packet, to: string) => boolean = () => false;

  join(canSend: () => boolean = () => true): JoinRoom {
    return (id, h) => {
      this.members.set(id, { h, canSend, online: true });
      queueMicrotask(() => h.onJoined(true));
      return {
        send: (packet) => {
          const m = this.members.get(id);
          if (!m?.online || !m.canSend()) return;
          this.sent.push(packet);
          const wire = JSON.stringify(packet);
          for (const [other, o] of this.members) {
            if (other === id || !o.online || this.lose(packet, other)) continue;
            setTimeout(() => o.online && o.h.onPacket(JSON.parse(wire) as Packet), 20);
          }
        },
        track: (meta) => {
          this.presence.set(id, JSON.parse(JSON.stringify(meta)) as PeerMeta);
          this.sync();
        },
        rejoin: () => {
          this.drop(id);
          this.back(id);
        },
        leave: () => {
          this.members.delete(id);
          this.presence.delete(id);
          this.sync();
        },
      };
    };
  }
  sync() {
    for (const m of this.members.values()) setTimeout(() => m.online && m.h.onPeers(new Map(this.presence)), 20);
  }
  drop(id: string) {
    this.members.get(id)!.online = false;
    this.presence.delete(id);
    this.members.get(id)!.h.onJoined(false);
    this.sync();
  }
  back(id: string) {
    this.members.get(id)!.online = true;
    this.members.get(id)!.h.onJoined(true);
  }
}

const person = (name: string) => ({ uid: name.toLowerCase(), name, color: '#123456' });
const wait = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);

describe('mergeable documents', () => {
  it('two devices build the same history from the same text, in any key order', () => {
    const a = seed(schema, { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Hi' }] }] });
    const b = seed(schema, { content: [{ content: [{ text: 'Hi', type: 'text' }], attrs: { level: 2 }, type: 'heading' }], type: 'doc' });
    expect(a.sid).toBe(b.sid);
    type(a, 0, 'end', ' there');
    type(b, 1, 'end', 'Below');
    Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc));
    Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc));
    expect(read(a)).toBe('Hi there\nBelow');
    expect(read(b)).toBe(read(a));
    expect(seed(schema, text('Hi')).sid).not.toBe(a.sid);
  });

  it('keeps marks, attributes and structure', () => {
    const json: RichNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', marks: [{ type: 'bold' }, { type: 'italic' }], text: 'point' }] }] }] },
        { type: 'paragraph', content: [{ type: 'text', marks: [{ type: 'link', attrs: { href: 'https://x.com' } }], text: 'link' }, { type: 'hardBreak' }, { type: 'text', text: 'end' }] },
      ],
    };
    const s = open(schema, { json, live: encode(seed(schema, json)) });
    expect(parse(schema, toJSON(s.ydoc)).eq(parse(schema, json))).toBe(true);
  });

  it('every template and kind of block opens exactly as it was saved', () => {
    const full = docSchema();
    const p = (t: string, attrs?: Record<string, unknown>): RichNode => ({ type: 'paragraph', ...(attrs ? { attrs } : {}), content: [{ type: 'text', text: t }] });
    const everything: RichNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 3, textAlign: 'center' }, content: [{ type: 'text', text: 'H' }] },
        p('right', { textAlign: 'right', hint: 'Say why' }),
        { type: 'paragraph', attrs: { hint: 'Ghost' } },
        { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p('one'), { type: 'bulletList', content: [{ type: 'listItem', content: [p('deep')] }] }] }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('done')] }, { type: 'taskItem', attrs: { checked: false }, content: [p('open')] }] },
        { type: 'blockquote', content: [p('quote')] },
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'a\n  b' }] },
        { type: 'horizontalRule' },
        { type: 'image', attrs: { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'x' } },
        { type: 'paragraph', content: ['bold', 'italic', 'underline', 'strike', 'highlight', 'code'].map((m) => ({ type: 'text', marks: [{ type: m }], text: m })) },
      ],
    };
    for (const json of [everything, ...TEMPLATES.map((t) => t.build())]) {
      const doc = seed(full, json);
      const again = open(full, { json, live: encode(doc) });
      expect(parse(full, toJSON(again.ydoc)).toJSON()).toEqual(parse(full, json).toJSON());
      expect(toPlainText(toJSON(again.ydoc))).toBe(toPlainText(json));
    }
  });

  it('a block the editor can’t show keeps its words, and the rest its formatting', () => {
    const s = seed(schema, { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] }, { type: 'mystery', content: [{ type: 'text', text: 'words' }] }] });
    expect(toJSON(s.ydoc).content?.map((b) => b.type)).toEqual(['heading', 'paragraph']);
    expect(read(s)).toBe('Title\nwords');
  });

  it('falls back to the text when the live form can’t be read', () => {
    const s = open(schema, { json: text('Safe'), live: { sid: 'x', y: 'not base64!' } });
    expect(read(s)).toBe('Safe');
  });

  it('merges typing done in two places, and says who has to upload', () => {
    const base = seed(schema, text('One', 'Two'));
    const start: DocContent = { id: 'd', json: text('One', 'Two'), live: encode(base) };
    const a = open(schema, start);
    const b = open(schema, start);
    type(a, 0, 'end', ' (a)');
    type(b, 1, 'end', ' (b)');
    const A: DocContent = { id: 'd', json: toJSON(a.ydoc), live: encode(a) };
    const B: DocContent = { id: 'd', json: toJSON(b.ydoc), live: encode(b) };
    const m = mergeContent(A, B)!;
    expect(toPlainText(m.content.json)).toBe('One (a)\nTwo (b)');
    expect([m.ahead, m.behind]).toEqual([true, true]);
    expect(mergeContent(start, B)).toMatchObject({ ahead: false, behind: true });
    expect(mergeContent(A, start)).toMatchObject({ ahead: true, behind: false });
    expect(mergeContent(A, A)).toMatchObject({ ahead: false, behind: false });
    expect(mergeContent(A, { id: 'd', json: text('One') })).toBeNull();
  });

  it('carries typing over to a different version of the text', () => {
    const n = (...l: string[]) => parse(schema, text(...l));
    const lines = (d: ReturnType<typeof n>) => toPlainText(d.toJSON() as RichNode);
    expect(lines(carryOver(n('One', 'Two'), n('One!', 'Two'), n('One', 'Two', 'Three')))).toBe('One!\nTwo\nThree');
    expect(lines(carryOver(n('One', 'Two'), n('One', 'Two!'), n('Zero', 'One', 'Two')))).toBe('Zero\nOne\nTwo!');
    expect(lines(carryOver(n('One'), n('One'), n('Other')))).toBe('Other');
    // Both rewrote the same line: nothing is lost.
    const both = lines(carryOver(n('One'), n('One mine'), n('One theirs')));
    expect(both).toContain('theirs');
    expect(both).toContain('mine');
  });
});

describe('live session', () => {
  let room: FakeRoom;
  let sessions: LiveSession[];
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    room = new FakeRoom();
    sessions = [];
  });
  afterEach(() => {
    for (const s of sessions) s.destroy();
    vi.useRealTimers();
  });
  const enter = async (name: string, content: Pick<DocContent, 'json' | 'live'>, canEdit = true, connect = true) => {
    await wait(10);
    const s = new LiveSession(schema, content, person(name), canEdit);
    sessions.push(s);
    if (connect) s.connect(room.join(() => canEdit));
    await wait(300);
    return s;
  };

  it('shows typing to the other person, both ways, including in the same line', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    const b = await enter('Bob', { json: text('Hello') });
    type(a, 0, 'end', ' world');
    type(b, 0, 0, '> ');
    await wait(400);
    expect(read(a)).toBe('> Hello world');
    expect(read(b)).toBe('> Hello world');
    expect(a.people()).toMatchObject([{ name: 'Bob', role: 'edit', writing: true }]);
    await wait(3000);
    expect(a.people()).toMatchObject([{ name: 'Bob', writing: false }]);
  });

  it('sends nothing while nobody else is there', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    type(a, 0, 'end', ' world');
    a.sendTitle('Title');
    await wait(2000);
    expect(room.sent).toEqual([]);
  });

  it('batches typing instead of sending every key', async () => {
    const a = await enter('Ann', { json: text('') });
    const b = await enter('Bob', { json: text('') });
    await wait(500);
    room.sent = [];
    for (const c of 'a sentence of some length') {
      type(a, 0, 'end', c);
      await wait(40);
    }
    await wait(400);
    expect(read(b)).toBe('a sentence of some length');
    expect(room.sent.length).toBeLessThanOrEqual(7);
  });

  it('gives someone who arrives later what they are missing, even from an old copy', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    const old = a.snapshot();
    type(a, 0, 'end', ' world');
    const b = await enter('Bob', { json: text('Hello'), live: old });
    expect(read(b)).toBe('Hello world');
    type(b, 0, 'end', '!');
    await wait(400);
    expect(read(a)).toBe('Hello world!');
  });

  it('merges typing done offline when the connection comes back', async () => {
    const a = await enter('Ann', { json: text('One', 'Two') });
    const b = await enter('Bob', { json: text('One', 'Two') });
    room.drop(b.id);
    await wait();
    expect(a.people()).toEqual([]);
    type(b, 1, 'end', ' offline');
    type(a, 0, 'end', ' online');
    await wait();
    room.back(b.id);
    await wait();
    expect(read(a)).toBe('One online\nTwo offline');
    expect(read(b)).toBe('One online\nTwo offline');
  });

  it('recovers from lost messages', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    const b = await enter('Bob', { json: text('Hello') });
    let lost = 0;
    room.lose = (k, to) => to === b.id && !!k.u && lost++ < 1;
    type(a, 0, 'end', ' one');
    await wait(400);
    type(a, 0, 'end', ' two');
    await wait(400);
    expect(read(b)).toBe('Hello'); // the second depends on the lost first
    await wait(3000);
    expect(read(b)).toBe('Hello one two');
  });

  it('asks again when the answer on arrival is lost', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    const old = a.snapshot();
    type(a, 0, 'end', ' world');
    await wait(500);
    let lost = 0;
    room.lose = (k) => !!k.snap && lost++ < 1;
    const b = await enter('Bob', { json: text('Hello'), live: old });
    expect(read(b)).toBe('Hello');
    await wait(2500);
    expect(read(b)).toBe('Hello world');
  });

  it('someone who can only view sees the typing, and nothing they do is sent', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    const v = await enter('Vic', { json: text('Hello') }, false);
    let edits = 0;
    v.on('edit', () => edits++);
    type(a, 0, 'end', ' world');
    type(v, 0, 0, 'x');
    await wait(3000);
    expect(read(v)).toContain('Hello world');
    expect(read(a)).toBe('Hello world');
    expect(edits).toBe(0);
    expect(room.sent.every((k) => k.p !== v.id)).toBe(true);
    expect(a.people()).toMatchObject([{ name: 'Vic', role: 'view', writing: false }]);
  });

  it('two different old versions end as one, keeping what was typed', async () => {
    const a = await enter('Ann', { json: text('New version', 'Second') });
    const b = await enter('Bob', { json: text('Old version', 'Second') }, true, false);
    type(b, 1, 'end', ' plus Bob');
    let rebuilt = 0;
    b.on('doc', () => rebuilt++);
    b.connect(room.join());
    await wait(3000);
    expect(b.sid).toBe(a.sid);
    expect(rebuilt).toBe(1);
    expect(read(a)).toBe('New version\nSecond plus Bob');
    expect(read(b)).toBe(read(a));
    type(b, 0, 'end', '!');
    await wait(400);
    expect(read(a)).toBe('New version!\nSecond plus Bob');
  });

  it('three people, one of them viewing with a different old version', async () => {
    const a = await enter('Ann', { json: text('Now') });
    const b = await enter('Bob', { json: text('Now') });
    const v = await enter('Vic', { json: text('Before') }, false);
    await wait(2500);
    expect(v.sid).toBe(a.sid);
    type(a, 0, 'end', ' a');
    type(b, 0, 'end', ' b');
    await wait(500);
    expect(read(v)).toBe(read(a));
    expect(read(b)).toBe(read(a));
    expect(read(a)).toMatch(/^Now( a b| b a)$/);
  });

  it('shows the title while it is typed', async () => {
    const a = await enter('Ann', { json: text('') });
    const b = await enter('Bob', { json: text('') });
    const titles: string[] = [];
    b.on('title', (t) => titles.push(t));
    a.sendTitle('Launch');
    a.sendTitle('Launch post');
    await wait(400);
    expect(titles).toEqual(['Launch post']);
    expect(b.people()[0].writing).toBe(true);
  });

  it('sends images through the saved copy, and typing after one still arrives', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    const b = await enter('Bob', { json: text('Hello') });
    let heavy = 0;
    a.on('heavy', () => heavy++);
    type(a, 0, 'end', 'x'.repeat(70_000));
    await wait(400);
    type(a, 0, 0, 'Hi. ');
    await wait(400);
    expect(heavy).toBe(1);
    expect(room.sent.every((k) => (k.u?.length ?? 0) < 90_000)).toBe(true);
    b.takeStored({ id: 'd', json: toJSON(a.ydoc), live: a.snapshot() }, false);
    expect(read(b)).toBe(read(a));
  });

  it('takes in the saved copy: same history merges, even with unsaved typing', async () => {
    const a = await enter('Ann', { json: text('Hello') }, true, false);
    const other = open(schema, { json: text('Hello'), live: a.snapshot() });
    type(other, 0, 'end', ' from my phone');
    type(a, 0, 0, '> ');
    a.takeStored({ id: 'd', json: toJSON(other.ydoc), live: encode(other) }, true);
    expect(read(a)).toBe('> Hello from my phone');
  });

  it('takes in a copy saved by an app version without live editing, unless there is unsaved typing', async () => {
    const a = await enter('Ann', { json: text('Hello') }, true, false);
    a.takeStored({ id: 'd', json: text('Rewritten') }, false);
    expect(read(a)).toBe('Rewritten');
    type(a, 0, 'end', '!');
    a.takeStored({ id: 'd', json: text('Again') }, true);
    expect(read(a)).toBe('Rewritten!');
  });

  it('with several people here, such a copy is brought in once, not once per person', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    const b = await enter('Bob', { json: text('Hello') });
    const outside: DocContent = { id: 'd', json: text('Hello', 'From an old app') };
    a.takeStored(outside, false);
    b.takeStored(outside, false);
    await wait(500);
    expect(read(a)).toBe('Hello\nFrom an old app');
    expect(read(b)).toBe('Hello\nFrom an old app');
  });

  it('opening a document changes nothing', async () => {
    let edits = 0;
    const s = new LiveSession(schema, { json: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Only a heading' }] }] } }, person('Ann'), true);
    sessions.push(s);
    s.on('edit', () => edits++);
    writeNode(s.ydoc, parse(schema, toJSON(s.ydoc)));
    expect(edits).toBe(0);
    const kept = s.snapshot();
    expect(s.savedIn({ id: 'd', json: text(), live: kept })).toBe(true);
    type(s, 1, 'end', 'x');
    expect(s.savedIn({ id: 'd', json: text(), live: kept })).toBe(false);
    erase(s, 1, 0, 1);
    expect(s.savedIn({ id: 'd', json: text(), live: kept })).toBe(false);
  });

  it('someone switched to view only stops sending', async () => {
    const a = await enter('Ann', { json: text('Hello') });
    let may = true;
    const b = new LiveSession(schema, { json: text('Hello') }, person('Bob'), true);
    sessions.push(b);
    b.connect(room.join(() => may));
    await wait(500);
    may = false;
    b.setCanEdit(false);
    await wait(500);
    room.sent = [];
    type(b, 0, 'end', ' sneaky');
    await wait(3000);
    expect(read(a)).toBe('Hello');
    expect(room.sent.filter((k) => k.p === b.id)).toEqual([]);
    expect(a.people()).toMatchObject([{ name: 'Bob', role: 'view' }]);
  });
});

describe('people', () => {
  const team = ['u1', 'u2', 'u3'].map((id) => ({ id, email: '', name: id, isAdmin: false, removed: false }));
  it('gives each person their own colour, the same for everyone', () => {
    expect(new Set(team.map((t) => colorOf(t.id, team))).size).toBe(3);
    expect(colorOf('zz', [])).toBe(colorOf('zz', team));
  });
  it('labels', () => {
    expect([initials('Sara Khan'), initials('sara'), initials('')]).toEqual(['SK', 'S', '?']);
    expect(writingLabel([])).toBeNull();
    expect(writingLabel(['Sara', 'Sara'])).toBe('Sara is writing…');
    expect(writingLabel(['Sara', 'Ali'])).toBe('Sara and Ali are writing…');
    expect(writingLabel(['Sara', 'Ali', 'Omar'])).toBe('3 people are writing…');
  });
});

describe('typing right before the page closes', () => {
  it('is merged in at the next start, also into a document from before live editing', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      setItem: (k: string, v: string) => void store.set(k, v),
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => void store.delete(k),
    });
    // Object.keys(localStorage) lists the stored keys in a browser.
    const keys = vi.spyOn(Object, 'keys').mockImplementation((o) => (o === globalThis.localStorage ? [...store.keys()] : Reflect.ownKeys(o as object).filter((k): k is string => typeof k === 'string' && Object.prototype.propertyIsEnumerable.call(o, k))));
    try {
      const repo = new Repo(new ContentDB(`unsaved-${Math.random()}`));
      const space = await repo.createSpace({ name: 'S' });
      const doc = await repo.createDoc({ spaceId: space.id, content: text('Hello') });
      const page = open(schema, (await repo.getContent(doc.id))!);
      type(page, 0, 'end', ' world');
      keepUnsaved(doc.id, encode(page));
      keepUnsaved('gone', encode(page));
      expect(await recoverUnsaved(repo, schema)).toBe(1);
      expect(toPlainText((await repo.getContent(doc.id))!.json)).toBe('Hello world');
      expect(store.size).toBe(0);
      keepUnsaved(doc.id, encode(page)); // already saved after all: nothing to do
      expect(await recoverUnsaved(repo, schema)).toBe(0);
    } finally {
      keys.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
