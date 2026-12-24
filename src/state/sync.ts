import { liveQuery } from 'dexie';
import { create } from 'zustand';
import type { PingHandlers, PingKind } from '../live/pings';
import { getMeta, LAST_SYNC_KEY, pullChanges, pushPending, reconcileShared, setMeta, SyncError, syncShares, type SyncServer } from '../sync/engine';
import { db } from './repo';

/**
 * Runs sync in the background while signed in:
 * - uploads 1.5 s after the last change (at most 10 s after the first),
 * - downloads as soon as the cloud says something changed (see src/live/pings.ts),
 *   and also on start, when the window regains focus, when the connection comes
 *   back, and every minute while the app is visible, in case a ping is missed,
 * - checks which spaces are shared with this account when told they changed and
 *   at least every half minute it runs, and every few minutes drops copies of
 *   rows that left a shared space,
 * - backs off on errors and keeps every change queued until it is accepted.
 */

export type SyncPhase = 'off' | 'syncing' | 'synced' | 'offline' | 'error' | 'reauth';

interface SyncState {
  phase: SyncPhase;
  /** Changes on this laptop not yet in the cloud. */
  pending: number;
  /** Changes the cloud refused (shown in Settings). */
  failed: number;
  lastSyncedAt: number | null;
  message: string | null;
}

export const useSync = create<SyncState>(() => ({ phase: 'off', pending: 0, failed: 0, lastSyncedAt: null, message: null }));

const PUSH_DELAY = 1500;
const MAX_WAIT = 10_000;
const POLL = 60_000;
const FOCUS_GAP = 15_000;
const RECONCILE_EVERY = 5 * 60_000;
const SHARES_EVERY = 30_000;
/** After a ping: wait a moment for others that belong to the same change, and leave a second between downloads. */
const PING_DELAY = 120;
const PING_GAP = 1000;
const BACKOFF = [5, 15, 30, 60, 120, 300];

let lastReconcileAt = 0;
let lastSharesAt = 0;
/** When to download because of a ping (0: no ping waiting). */
let pingDueAt = 0;
/** Called after each sync run that changed which spaces are shared with this account. */
let onSharesChanged: (() => void) | null = null;
/** Called when the Instagram numbers changed in the cloud (they aren't records: nothing to sync). */
let onMetricsChanged: (() => void) | null = null;

let server: SyncServer | null = null;
let refreshSession: (() => Promise<boolean>) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let dueAt = 0;
let firstWaitingAt = 0;
let running: Promise<void> | null = null;
let lastRunAt = 0;
let failures = 0;
let teardown: (() => void)[] = [];

function setTimer(at: number) {
  if (timer) clearTimeout(timer);
  dueAt = at;
  timer = setTimeout(() => {
    timer = null;
    void syncNow();
  }, Math.max(0, at - Date.now()));
}

/** Sync no later than `delay` from now. */
function soon(delay: number) {
  if (!server) return;
  const at = Date.now() + delay;
  if (timer && dueAt <= at) return;
  setTimer(at);
}

function onPending(count: number) {
  useSync.setState({ pending: count });
  if (!server) return;
  if (!count) {
    firstWaitingAt = 0;
    return;
  }
  const now = Date.now();
  if (!firstWaitingAt) firstWaitingAt = now;
  const phase = useSync.getState().phase;
  if (phase === 'offline' || phase === 'error' || phase === 'reauth') return; // retry timer already set
  setTimer(Math.min(now + PUSH_DELAY, firstWaitingAt + MAX_WAIT, pingDueAt || Infinity));
}

/** The cloud says something changed: fetch it now. */
function onPing(kind: PingKind) {
  if (!server) return;
  if (kind === 'metrics') {
    onMetricsChanged?.();
    return;
  }
  if (kind === 'shares') {
    lastSharesAt = 0;
    onSharesChanged?.();
  }
  if (kind === 'left') lastReconcileAt = 0;
  if (!pingDueAt) pingDueAt = Math.max(Date.now() + PING_DELAY, lastRunAt + PING_GAP);
  if (!running) soon(pingDueAt - Date.now()); // a run in progress looks at `pingDueAt` when it ends
}

/** Uploads what is waiting right away (something the others in a document are waiting for). */
export function syncSoon() {
  soon(0);
}

/** Uploads these records (`kind:id`) and waits for it. False when the cloud can't be reached, or wouldn't take one. */
export async function uploaded(keys: string[]): Promise<boolean> {
  const waiting = async () => (await db.outbox.bulkGet(keys)).some(Boolean);
  // A run that was already going may have started before the last change, and a teammate typing can queue another.
  for (let i = 0; i < 4 && (await waiting()); i++) await syncNow();
  return !(await waiting());
}

async function countFailed() {
  return db.outbox.filter((e) => !!e.error).count();
}

async function handleError(err: unknown) {
  const e = err instanceof SyncError ? err : new SyncError(err instanceof Error ? err.message : String(err), 'server');
  failures++;
  const wait = BACKOFF[Math.min(failures - 1, BACKOFF.length - 1)] * 1000;
  if (e.kind === 'auth') {
    if (failures <= 2 && refreshSession && (await refreshSession())) {
      soon(1000);
      return;
    }
    useSync.setState({ phase: 'reauth', message: e.message });
    return;
  }
  const offline = e.kind === 'network' || (typeof navigator !== 'undefined' && navigator.onLine === false);
  useSync.setState({ phase: offline ? 'offline' : 'error', message: e.message });
  soon(wait);
}

/** Uploads waiting changes, then downloads new ones. Concurrent calls share one run. */
export function syncNow(): Promise<void> {
  if (!server) return Promise.resolve();
  if (running) return running;
  const s = server;
  running = (async () => {
    lastRunAt = Date.now();
    const pinged = pingDueAt > 0;
    pingDueAt = 0;
    // Fetching a teammate's change stays quiet: the status is about this laptop's own changes.
    const quiet = pinged && useSync.getState().phase === 'synced' && useSync.getState().pending === 0;
    if (!quiet) useSync.setState({ phase: 'syncing' });
    try {
      await pushPending(db, s);
      let changedShares = false;
      if (!pinged || Date.now() - lastSharesAt > SHARES_EVERY) {
        lastSharesAt = Date.now();
        const shares = await syncShares(db, s);
        changedShares = shares.added.length + shares.removed.length > 0;
      }
      await pullChanges(db, s);
      if (changedShares || Date.now() - lastReconcileAt > RECONCILE_EVERY) {
        await reconcileShared(db, s);
        lastReconcileAt = Date.now();
      }
      if (changedShares) onSharesChanged?.();
      failures = 0;
      firstWaitingAt = 0;
      const now = Date.now();
      await setMeta(db, LAST_SYNC_KEY, now);
      if (server === s) useSync.setState({ phase: 'synced', lastSyncedAt: now, message: null, failed: await countFailed() });
      // Changes made while this ran are uploaded next.
      const waiting = (await db.outbox.toArray()).some((e) => !e.error);
      if (waiting) soon(PUSH_DELAY);
      if (pingDueAt) soon(pingDueAt - Date.now());
    } catch (err) {
      if (server === s) await handleError(err);
    } finally {
      running = null;
    }
  })();
  return running;
}

export function startSync(
  s: SyncServer,
  opts: {
    refreshSession: () => Promise<boolean>;
    onSharesChanged?: () => void;
    onMetricsChanged?: () => void;
    /** Listens for changes made elsewhere; returns how to stop. */
    listen?: (h: PingHandlers) => () => void;
  },
) {
  stopSync();
  server = s;
  refreshSession = opts.refreshSession;
  onSharesChanged = opts.onSharesChanged ?? null;
  onMetricsChanged = opts.onMetricsChanged ?? null;
  failures = 0;
  lastReconcileAt = 0;
  lastSharesAt = 0;
  pingDueAt = 0;
  void getMeta<number>(db, LAST_SYNC_KEY).then((t) => useSync.setState({ lastSyncedAt: t ?? null }));
  void countFailed().then((failed) => useSync.setState({ failed }));

  const sub = liveQuery(() => db.outbox.count()).subscribe({ next: onPending, error: () => {} });
  const onOnline = () => soon(0);
  const onFocus = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastRunAt > FOCUS_GAP) soon(0);
  };
  const poll = setInterval(() => {
    if (document.visibilityState === 'visible') soon(0);
  }, POLL);
  window.addEventListener('online', onOnline);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onFocus);
  teardown = [
    () => sub.unsubscribe(),
    () => clearInterval(poll),
    () => window.removeEventListener('online', onOnline),
    () => window.removeEventListener('focus', onFocus),
    () => document.removeEventListener('visibilitychange', onFocus),
    opts.listen?.({
      onPing,
      onReady: () => {
        onPing('left');
        onPing('metrics');
      },
    }) ?? (() => {}),
  ];
  useSync.setState({ phase: 'syncing', message: null });
  soon(0);
}

export function stopSync() {
  for (const f of teardown) f();
  teardown = [];
  if (timer) clearTimeout(timer);
  timer = null;
  server = null;
  refreshSession = null;
  onSharesChanged = null;
  onMetricsChanged = null;
  firstWaitingAt = 0;
  useSync.setState({ phase: 'off', message: null });
}

/** First download on this laptop, with progress (rows received so far). */
export async function downloadAll(s: SyncServer, onProgress: (rows: number) => void) {
  await syncShares(db, s);
  await pullChanges(db, s, onProgress);
  await setMeta(db, LAST_SYNC_KEY, Date.now());
}
