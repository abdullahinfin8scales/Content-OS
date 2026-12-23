import { DEVICE_ID } from '../sync/supabase';
import { openChannel } from './channel';

/**
 * What the database says changed (migrations 0004 and 0005, `live_ping`):
 * - `rows`: something to download;
 * - `left`: something left a space shared with you;
 * - `shares`: which spaces are shared changed;
 * - `metrics`: your Instagram numbers or account changed (not part of the synced records).
 */
export type PingKind = 'rows' | 'left' | 'shares' | 'metrics';

export interface PingHandlers {
  onPing: (kind: PingKind) => void;
  /** Listening (again): anything may have changed in between. */
  onReady: () => void;
}

/** Listens for changes to this account's data made anywhere else. Returns how to stop. */
export function listenForPings(userId: string, h: PingHandlers): () => void {
  const live = openChannel(`user:${userId}`, {
    onJoined: (joined) => joined && h.onReady(),
    setup: (ch) => {
      ch.on('broadcast', { event: 'changed' }, ({ payload }) => {
        const ping = payload as { k?: PingKind; from?: string | null };
        if (!ping.k || (ping.k === 'rows' && ping.from === DEVICE_ID)) return; // this page's own change
        h.onPing(ping.k);
      });
    },
  });
  return live.close;
}
