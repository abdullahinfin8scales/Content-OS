import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { uid } from '../lib/ids';
import type { DocContent, DocLive, RichNode } from '../lib/types';
import { carryOver, encode, fromBase64, open, parse, sameEdits, toBase64, toJSON, writeNode, type OpenDoc } from './ydoc';

/**
 * One open document, live with everyone else who has it open.
 *
 * - Typing is sent to the others in the document's room (see room.ts) a few
 *   times a second, only while someone else is there.
 * - Whoever arrives is sent what they are missing, and sends back what the
 *   others are missing, so typing done offline is merged too.
 * - The text is still saved on the device and synced like everything else; the
 *   saved copy merges in as well (`takeStored`), so nothing depends on a live
 *   message arriving.
 *
 * People who can only view join and receive, but the server refuses anything
 * they would send, and this class never sends or saves for them.
 *
 * Histories: copies merge only when they share a `sid` (see ydoc.ts). When two
 * people opened different versions of a document from before live editing, the
 * one who was there first keeps theirs, and the other takes it and re-applies
 * what they typed.
 */

/** What each person in the room tells the others (Realtime presence; at most 10 fields). */
export interface PeerMeta {
  uid: string;
  name: string;
  role: 'edit' | 'view';
  /** When they opened the document (ms): the first editor's history wins. */
  since: number;
  sid: string;
  /** Their Yjs client, to match their cursor. */
  cid: number;
  /** What they have (a Yjs state vector, base64). */
  sv: string;
  /** Counts how often they announced themselves; a new number means "tell me what I'm missing". */
  n: number;
  /** The first answer didn't arrive: everyone should answer, not just one. */
  all: boolean;
}

/** One live message. */
export interface Packet {
  /** Who sent it. */
  p: string;
  sid: string;
  /** Meant for one person only. */
  to?: string;
  /** Yjs update, base64. */
  u?: string;
  /** `u` is the whole document, not just a change. */
  full?: boolean;
  /** An answer to someone who arrived: everything the sender has (a Yjs snapshot, base64). */
  snap?: string;
  /** Cursor and selection (y-protocols awareness, base64). */
  a?: string;
  /** The title as it is being typed. */
  t?: string;
}

export interface Room {
  send(packet: Packet): void;
  track(meta: PeerMeta): void;
  /** Joins again (what you may do in the document changed). */
  rejoin(): void;
  leave(): void;
}

export interface RoomHandlers {
  onJoined(joined: boolean): void;
  /** Everyone in the room, by peer id (including this page). */
  onPeers(peers: Map<string, PeerMeta>): void;
  onPacket(packet: Packet): void;
}

export type JoinRoom = (peerId: string, handlers: RoomHandlers) => Room;

/** Someone else with the document open. */
export interface Person {
  id: string;
  uid: string;
  name: string;
  role: 'edit' | 'view';
  writing: boolean;
}

interface Events {
  /** Something from someone else is about to change the document or its cursors. */
  incoming: () => void;
  /** A new history was taken: the editor must be rebuilt on `session.ydoc`. */
  doc: () => void;
  /** Typed here: save it. */
  edit: () => void;
  /** Typed by someone else: they save it, so only check later that it was. */
  remote: () => void;
  /** Too big to send live (an image): save and upload it now, so the others get it that way. */
  heavy: () => void;
  people: () => void;
  title: (title: string) => void;
  /** Other people's cursors moved: draw them again. */
  cursors: () => void;
  /** This person (peer id) just typed or moved their cursor. */
  active: (id: string) => void;
}

/** Marks edits that came from the room or from the saved copy. */
const REMOTE = Symbol('remote');
const STORED = Symbol('stored');

/** Messages go out at most this often per person (the free Supabase plan has a monthly message allowance). */
const SEND_EVERY = 200;
/** Bigger changes go through the saved copy instead (Supabase refuses messages over 256 KB). */
const MAX_LIVE_BYTES = 60_000;
const WRITING_FOR = 2500;
const ASK_AFTER = [1500, 4000, 9000, 20_000];

export class LiveSession {
  readonly id = uid(12);
  private readonly since = Date.now();
  private current: OpenDoc;
  private aware: Awareness;
  /** The text when this history was opened, to find what was typed here since. */
  private base: PMNode;
  private typedHere = false;
  private seen: string;

  private room: Room | null = null;
  private joined = false;
  private peers = new Map<string, PeerMeta>();
  private firstPeers = true;
  private synced = false;
  private announced = 0;
  private asks = 0;
  private askTimer: ReturnType<typeof setTimeout> | undefined;

  private updates: Uint8Array[] = [];
  private awarenessDirty = false;
  private title: string | undefined;
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSent = 0;

  private wrote = new Map<string, number>();
  private writingTimer: ReturnType<typeof setTimeout> | undefined;
  private listeners: { [K in keyof Events]: Set<Events[K]> } = {
    incoming: new Set(),
    doc: new Set(),
    edit: new Set(),
    remote: new Set(),
    heavy: new Set(),
    people: new Set(),
    title: new Set(),
    cursors: new Set(),
    active: new Set(),
  };
  private dead = false;

  constructor(
    private readonly schema: Schema,
    content: Pick<DocContent, 'json' | 'live'>,
    private me: { uid: string; name: string; color: string },
    private canEdit: boolean,
  ) {
    this.current = open(schema, content);
    this.base = this.node();
    this.seen = this.keyOf(content);
    this.aware = this.watch(this.current.ydoc);
  }

  /* ------------------------------ for the page ------------------------------ */

  get ydoc(): Y.Doc {
    return this.current.ydoc;
  }
  get awareness(): Awareness {
    return this.aware;
  }
  get sid(): string {
    return this.current.sid;
  }

  /** You, as the others see your cursor. */
  get user(): { id: string; name: string; color: string } {
    return { id: this.id, name: this.me.name, color: this.me.color };
  }

  /** Your name or colour is known now (the team list loads a moment after the page). */
  setMe(me: { uid: string; name: string; color: string }) {
    if (me.name === this.me.name && me.color === this.me.color) return;
    const renamed = me.name !== this.me.name;
    this.me = me;
    this.aware.setLocalStateField('user', this.user);
    if (renamed && this.joined) this.announce();
  }

  on<K extends keyof Events>(event: K, fn: Events[K]): () => void {
    this.listeners[event].add(fn);
    return () => this.listeners[event].delete(fn);
  }

  /** Goes live. Without it (offline, no account), the session is just this device's document. */
  connect(join: JoinRoom) {
    if (this.room || this.dead) return;
    this.room = join(this.id, {
      onJoined: (joined) => this.onJoined(joined),
      onPeers: (peers) => this.onPeers(peers),
      onPacket: (packet) => this.onPacket(packet),
    });
  }

  /** The document's mergeable form, to save next to its JSON. */
  snapshot(): DocLive {
    const live = encode(this.current);
    this.seen = live.y;
    return live;
  }

  /** Whether the saved copy already has everything on this page. */
  savedIn(content: DocContent | undefined): boolean {
    if (!content?.live || content.live.sid !== this.sid) return false;
    const saved = open(this.schema, content);
    try {
      return saved.sid === this.sid && sameEdits(saved.ydoc, this.ydoc);
    } finally {
      saved.ydoc.destroy();
    }
  }

  setCanEdit(canEdit: boolean) {
    if (this.canEdit === canEdit) return;
    this.canEdit = canEdit;
    this.updates = [];
    this.room?.rejoin(); // the server checks what you may send when you join
  }

  /** Everyone else in the document, earliest first. */
  people(): Person[] {
    const now = Date.now();
    return [...this.peers]
      .sort(([a, x], [b, y]) => x.since - y.since || (a < b ? -1 : 1))
      .map(([id, p]) => ({ id, uid: p.uid, name: p.name, role: p.role, writing: now - (this.wrote.get(id) ?? 0) < WRITING_FOR }));
  }

  /** Shows the title to the others while it is being typed (it is saved separately). */
  sendTitle(title: string) {
    this.title = title;
    this.queue();
  }

  destroy() {
    if (this.dead) return;
    this.flushNow();
    this.dead = true;
    clearTimeout(this.askTimer);
    clearTimeout(this.sendTimer);
    clearTimeout(this.writingTimer);
    this.room?.leave();
    this.room = null;
    this.release(this.current.ydoc, this.aware);
  }

  /**
   * The saved copy changed (another device, a teammate, or this page's own save).
   * With the same history it simply merges. Otherwise it was written without live
   * editing: it replaces this text, unless there is unsaved typing here (which is
   * then saved over it, as for everything else).
   */
  takeStored(content: DocContent, unsaved: boolean) {
    if (this.dead) return;
    const key = this.keyOf(content);
    if (key === this.seen) return;
    this.seen = key;
    if (content.live?.sid === this.sid) {
      Y.applyUpdate(this.ydoc, fromBase64(content.live.y), STORED);
      return;
    }
    const editors = this.editors().filter(([id]) => id !== this.id);
    if (editors.length) {
      const winner = this.winner();
      if (winner && winner.sid !== this.sid) {
        // We need the others' history, and this copy has it.
        if (content.live?.sid === winner.sid) this.adopt(open(this.schema, content));
        return;
      }
      // Someone outside the room changed it. One person brings it in, or it would be added once per person.
      if (content.live && editors.some(([, p]) => p.sid === content.live!.sid)) return;
      const leader = this.leader();
      if (this.canEdit && leader === this.id) writeNode(this.ydoc, parse(this.schema, content.json));
      return;
    }
    if (this.canEdit && unsaved) return;
    if (parse(this.schema, content.json).eq(this.node())) {
      if (content.live) this.adopt(open(this.schema, content), false);
      return;
    }
    this.adopt(open(this.schema, content), false);
  }

  /* --------------------------------- document ------------------------------- */

  private emit<K extends keyof Events>(event: K, ...args: Parameters<Events[K]>) {
    for (const fn of [...this.listeners[event]]) (fn as (...a: Parameters<Events[K]>) => void)(...args);
  }

  private node(doc = this.current.ydoc): PMNode {
    return parse(this.schema, toJSON(doc));
  }

  private keyOf(content: Pick<DocContent, 'json' | 'live'>): string {
    return content.live?.y ?? JSON.stringify(content.json);
  }

  private watch(ydoc: Y.Doc): Awareness {
    ydoc.on('update', this.onUpdate);
    const aware = new Awareness(ydoc);
    aware.setLocalStateField('user', this.user);
    // Who is here comes from the room, so cursors need no regular "still here" messages.
    clearInterval(aware._checkInterval as ReturnType<typeof setInterval>);
    aware.on('update', this.onAwareness);
    return aware;
  }

  private release(ydoc: Y.Doc, aware: Awareness) {
    ydoc.off('update', this.onUpdate);
    aware.off('update', this.onAwareness);
    aware.destroy();
    ydoc.destroy();
  }

  private onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === STORED) return;
    if (origin === REMOTE) {
      this.emit('remote');
      return;
    }
    if (!this.canEdit) return;
    this.typedHere = true;
    this.updates.push(update);
    this.queue();
    this.emit('edit');
  };

  private onAwareness = (_change: unknown, origin: unknown) => {
    if (origin !== 'local') return;
    this.awarenessDirty = true;
    this.queue();
  };

  /** Continues on another history, re-applying what was typed here (unless `keepTyping` is false). */
  private adopt(next: OpenDoc, keepTyping = true) {
    const mine = keepTyping && this.canEdit && this.typedHere ? this.node() : null;
    const old = { ydoc: this.current.ydoc, aware: this.aware };
    const theirs = this.node(next.ydoc);
    const merged = mine ? carryOver(this.base, mine, theirs) : theirs;
    this.current = next;
    this.base = theirs;
    this.typedHere = false;
    this.updates = [];
    this.aware = this.watch(next.ydoc);
    this.emit('doc');
    if (!merged.eq(theirs)) writeNode(next.ydoc, merged); // counts as typing here: sent and saved
    // After `doc`, so the old editor is still whole while the page reads its cursor.
    this.release(old.ydoc, old.aware);
    if (this.joined) this.announce();
  }

  /* ----------------------------------- room --------------------------------- */

  private onJoined(joined: boolean) {
    this.joined = joined;
    if (joined) {
      this.firstPeers = true;
      this.synced = false;
      this.asks = 0;
      this.announce();
      return;
    }
    clearTimeout(this.askTimer);
    if (this.peers.size) {
      this.dropCursors([...this.peers.values()].map((p) => p.cid));
      this.peers.clear();
      this.emit('people');
    }
  }

  private announce(all = false) {
    this.room?.track({
      uid: this.me.uid,
      name: this.me.name,
      role: this.canEdit ? 'edit' : 'view',
      since: this.since,
      sid: this.sid,
      cid: this.ydoc.clientID,
      sv: toBase64(Y.encodeStateVector(this.ydoc)),
      n: ++this.announced,
      all,
    });
    this.showCursor();
  }

  /** Everyone who can edit (this page too), earliest first. */
  private editors(): [string, PeerMeta | { since: number; sid: string }][] {
    const list: [string, PeerMeta | { since: number; sid: string }][] = [...this.peers].filter(([, p]) => p.role === 'edit');
    if (this.canEdit) list.push([this.id, { since: this.since, sid: this.sid }]);
    return list.sort(([a, x], [b, y]) => x.since - y.since || (a < b ? -1 : 1));
  }

  /** The history everyone should be on: the first editor's. */
  private winner(): { id: string; sid: string } | null {
    const first = this.editors()[0];
    return first ? { id: first[0], sid: first[1].sid } : null;
  }

  /** Who answers someone arriving (`except`): the first other editor already on the right history. */
  private leader(except?: string): string | null {
    const sid = this.winner()?.sid;
    return this.editors().find(([id, p]) => id !== except && p.sid === sid)?.[0] ?? null;
  }

  private onPeers(all: Map<string, PeerMeta>) {
    if (this.dead || !this.joined) return;
    const before = this.peers;
    const first = this.firstPeers;
    if (first && !all.has(this.id)) return; // the list doesn't have us yet
    this.firstPeers = false;
    this.peers = new Map([...all].filter(([id]) => id !== this.id));

    const cids = new Set([...this.peers.values()].map((p) => p.cid));
    this.dropCursors([...before.values()].map((p) => p.cid).filter((c) => !cids.has(c)));

    const others = this.editors().some(([id]) => id !== this.id);
    if (!others) this.synced = true;
    const mySid = this.winner()?.sid === this.sid;
    for (const [id, p] of this.peers) {
      if (before.get(id)?.n === p.n) continue;
      // Those already here when we arrive answer us, not the other way round, unless they need our history.
      if (first && !(mySid && p.sid !== this.sid)) continue;
      this.answer(id, p);
    }
    this.askIfMissing();
    this.emit('people');
  }

  /** Sends someone who just arrived what they are missing. */
  private answer(id: string, p: PeerMeta) {
    if (!this.canEdit) return;
    this.showCursor();
    if (this.winner()?.sid !== this.sid || (!p.all && this.leader(id) !== this.id)) return;
    const same = p.sid === this.sid;
    const u = Y.encodeStateAsUpdate(this.ydoc, same ? fromBase64(p.sv) : undefined);
    if (u.length > MAX_LIVE_BYTES) {
      this.emit('heavy');
      return;
    }
    this.room?.send({ p: this.id, sid: this.sid, to: id, u: toBase64(u), snap: toBase64(Y.encodeSnapshot(Y.snapshot(this.ydoc))), ...(same ? {} : { full: true }) });
  }

  private onPacket(k: Packet) {
    if (this.dead || k.p === this.id) return;
    const from = this.peers.get(k.p);
    if (k.u || k.a) this.emit('incoming');
    if (k.t !== undefined) {
      this.mark(k.p);
      this.emit('title', k.t);
    }
    if (k.sid !== this.sid) {
      // Someone on another history. Take theirs if they were here first.
      if (k.u && k.full && k.to === this.id && this.winner()?.sid === k.sid) {
        const ydoc = new Y.Doc();
        Y.applyUpdate(ydoc, fromBase64(k.u));
        this.adopt({ sid: k.sid, ydoc });
        this.synced = true;
        this.askIfMissing();
      } else this.askIfMissing();
      return;
    }
    if (k.u && (!k.to || k.to === this.id)) {
      Y.applyUpdate(this.ydoc, fromBase64(k.u), REMOTE);
      if (k.snap) this.giveBack(k.snap);
      else if (from) this.mark(k.p);
      this.askIfMissing();
    }
    if (k.a) {
      applyAwarenessUpdate(this.aware, fromBase64(k.a), REMOTE);
      this.emit('cursors');
      this.emit('active', k.p);
    }
  }

  /** After an answer: sends the others anything only this page has. */
  private giveBack(snap: string) {
    this.synced = true;
    this.asks = 0;
    if (!this.canEdit) return;
    const theirs = Y.decodeSnapshot(fromBase64(snap));
    if (Y.equalSnapshots(theirs, Y.snapshot(this.ydoc))) return;
    const u = Y.encodeStateAsUpdate(this.ydoc, Y.encodeStateVector(theirs.sv));
    if (u.length > MAX_LIVE_BYTES) this.emit('heavy');
    else this.room?.send({ p: this.id, sid: this.sid, u: toBase64(u) });
  }

  /** Live messages can get lost: if something is missing, ask everyone again after a moment. */
  private askIfMissing() {
    clearTimeout(this.askTimer);
    if (!this.missing() || this.asks >= ASK_AFTER.length) return;
    this.askTimer = setTimeout(() => {
      if (this.dead || !this.joined || !this.missing()) return;
      this.asks++;
      this.announce(true);
      this.askIfMissing();
    }, ASK_AFTER[this.asks]);
  }

  private missing(): boolean {
    if (!this.editors().some(([id]) => id !== this.id)) return false;
    return !this.synced || this.winner()?.sid !== this.sid || this.ydoc.store.pendingStructs !== null;
  }

  /* --------------------------------- sending -------------------------------- */

  /** Sends this page's cursor again, for someone who just arrived. */
  private showCursor() {
    if (this.canEdit) this.aware.setLocalState(this.aware.getLocalState());
  }

  private queue() {
    if (this.sendTimer || !this.room) return;
    this.sendTimer = setTimeout(() => this.flushNow(), Math.max(40, this.lastSent + SEND_EVERY - Date.now()));
  }

  private flushNow() {
    clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
    const updates = this.updates;
    const { awarenessDirty, title } = this;
    this.updates = [];
    this.awarenessDirty = false;
    this.title = undefined;
    // Nobody to tell: whoever arrives next is sent everything they miss.
    if (this.dead || !this.room || !this.joined || !this.canEdit || !this.peers.size) return;
    const packet: Packet = { p: this.id, sid: this.sid };
    if (updates.length) {
      const u = updates.length === 1 ? updates[0] : Y.mergeUpdates(updates);
      if (u.length > MAX_LIVE_BYTES) this.emit('heavy');
      else packet.u = toBase64(u);
    }
    if (awarenessDirty) packet.a = toBase64(encodeAwarenessUpdate(this.aware, [this.ydoc.clientID]));
    if (title !== undefined) packet.t = title;
    if (packet.u === undefined && packet.a === undefined && packet.t === undefined) return;
    this.lastSent = Date.now();
    this.room.send(packet);
  }

  /* --------------------------------- people --------------------------------- */

  private dropCursors(cids: number[]) {
    if (!cids.length) return;
    removeAwarenessStates(this.aware, cids, REMOTE);
    this.emit('incoming');
    this.emit('cursors');
  }

  /** Someone is writing: say so until they pause. */
  private mark(id: string) {
    const now = Date.now();
    const already = now - (this.wrote.get(id) ?? 0) < WRITING_FOR;
    this.wrote.set(id, now);
    if (!already) this.emit('people');
    clearTimeout(this.writingTimer);
    this.writingTimer = setTimeout(() => this.emit('people'), WRITING_FOR + 50);
  }

  /** For tests. */
  text(): RichNode {
    return toJSON(this.ydoc);
  }
}
