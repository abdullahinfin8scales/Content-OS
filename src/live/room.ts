import type { ID } from '../lib/types';
import { openChannel } from './channel';
import type { JoinRoom, Packet, PeerMeta } from './session';

/** The room of one document: `doc:<owner id>:<doc id>`. */
export function docRoom(ownerId: string, docId: ID): JoinRoom {
  return (peerId, h) => {
    const live = openChannel(`doc:${ownerId}:${docId}`, {
      presenceKey: peerId,
      onJoined: h.onJoined,
      setup: (ch) => {
        ch.on('broadcast', { event: 'm' }, ({ payload }) => h.onPacket(payload as Packet));
        ch.on('presence', { event: 'sync' }, () => {
          const peers = new Map<string, PeerMeta>();
          for (const [id, metas] of Object.entries(ch.presenceState<PeerMeta>())) {
            // While someone updates what they announced, both versions can be listed for a moment.
            const latest = metas.reduce((a, b) => (b.n > a.n ? b : a));
            peers.set(id, latest);
          }
          h.onPeers(peers);
        });
      },
    });
    return {
      send: (packet) => void live.current()?.send({ type: 'broadcast', event: 'm', payload: packet }),
      track: (meta) => void live.current()?.track(meta),
      rejoin: live.rejoin,
      leave: live.close,
    };
  };
}
