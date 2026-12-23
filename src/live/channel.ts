import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../sync/supabase';

/**
 * A private Realtime channel that keeps itself connected: it tries again after
 * the connection drops, or when the server refuses it for now (e.g. a document
 * that hasn't been uploaded yet). Who may join which channel is decided by the
 * database (`live_access`, migration 0004).
 */

const RETRY = [1, 2, 5, 10, 30, 60];

/** Channels being closed: the same one can't be opened again until that is done. */
const closing = new Map<string, Promise<unknown>>();

export interface LiveChannel {
  /** The channel while it is joined, else null. */
  current(): RealtimeChannel | null;
  rejoin(): void;
  close(): void;
}

export function openChannel(
  topic: string,
  opts: { presenceKey?: string; setup: (channel: RealtimeChannel) => void; onJoined: (joined: boolean) => void },
): LiveChannel {
  let channel: RealtimeChannel | null = null;
  let joined = false;
  let closed = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const setJoined = (value: boolean) => {
    if (joined === value) return;
    joined = value;
    opts.onJoined(value);
  };

  const drop = () => {
    const old = channel;
    channel = null;
    setJoined(false);
    if (!old) return;
    const done = supabase()
      .removeChannel(old)
      .catch(() => {})
      .finally(() => {
        if (closing.get(topic) === done) closing.delete(topic);
      });
    closing.set(topic, done);
  };

  const connect = async () => {
    clearTimeout(timer);
    timer = undefined;
    await closing.get(topic);
    if (closed || channel) return;
    const ch = supabase().channel(topic, {
      config: {
        private: true,
        broadcast: { self: false, ack: false },
        ...(opts.presenceKey ? { presence: { key: opts.presenceKey, enabled: true } } : {}),
      },
    });
    channel = ch;
    opts.setup(ch);
    ch.subscribe((status) => {
      if (closed || channel !== ch) return;
      if (status === 'SUBSCRIBED') {
        failures = 0;
        setJoined(true);
        return;
      }
      drop();
      retry();
    });
  };

  const retry = () => {
    if (closed || timer) return;
    timer = setTimeout(() => void connect(), RETRY[Math.min(failures++, RETRY.length - 1)] * 1000);
  };

  /** Back online, or back to the tab: don't wait for the next try. */
  const wake = () => {
    if (closed || channel || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    failures = 0;
    void connect();
  };
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);
  void connect();

  return {
    current: () => (joined ? channel : null),
    rejoin: () => {
      drop();
      void connect();
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      drop();
    },
  };
}
