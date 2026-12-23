import { UserPlus } from 'lucide-react';
import { useEffect } from 'react';
import { displayName, type ShareRole } from '../../lib/types';
import { useAuth } from '../../state/auth';
import { loadTeam, setShare, useMe, useTeam } from '../../state/team';
import { useUI } from '../../state/ui';
import { useWorkspace } from '../../state/workspace';
import { SpaceGlyph } from '../ui/Badges';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';

type Choice = ShareRole | 'none';

/** Shares one of your spaces with teammates: no access, can view, or can edit. */
export function ShareDialog() {
  const ws = useWorkspace();
  const spaceId = useUI((s) => s.shareSpaceId);
  const set = useUI((s) => s.set);
  const myId = useAuth((s) => s.user?.id);
  const me = useMe();
  const teammates = useTeam((s) => s.teammates);
  const loaded = useTeam((s) => s.loaded);
  const outgoing = useTeam((s) => s.outgoing);
  const space = spaceId ? ws.spaceById.get(spaceId) : undefined;

  useEffect(() => {
    if (spaceId) void loadTeam();
  }, [spaceId]);

  const close = () => set({ shareSpaceId: null });
  const others = teammates.filter((t) => t.id !== myId && !t.removed);
  const roleOf = (memberId: string): Choice => outgoing.find((o) => o.spaceId === spaceId && o.memberId === memberId)?.role ?? 'none';
  const count = outgoing.filter((o) => o.spaceId === spaceId).length;

  return (
    <Modal
      open={!!space}
      onClose={close}
      title={space ? `Share “${space.name}”` : 'Share'}
      description="Teammates you share with find it under “Shared with me”. Editors can add and change folders and documents; only you rename, share or delete the space."
      width={520}
      labelledBy="share-title"
      footer={
        <>
          <span className="mr-auto text-[12.5px] text-fg-3">{count ? `Shared with ${count} ${count === 1 ? 'person' : 'people'}` : 'Only you can see it'}</span>
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className="px-6 pt-2 pb-5">
        {space && (
          <div className="mb-3 flex items-center gap-2.5 text-[13px] text-fg-2">
            <SpaceGlyph space={space} size="sm" />
            <span className="truncate">{space.name}</span>
          </div>
        )}
        {!loaded ? (
          <p className="py-6 text-center text-[13px] text-fg-4">Loading the team…</p>
        ) : others.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center">
            <p className="text-[13px] text-fg-2">No teammates yet.</p>
            <p className="mt-1 text-[12.5px] text-fg-4">{me?.isAdmin ? 'Invite someone first, then share this space with them.' : 'Ask your team admin to invite people.'}</p>
            {me?.isAdmin && (
              <Button size="sm" className="mt-3" icon={<UserPlus size={14} />} onClick={() => set({ shareSpaceId: null, settingsOpen: true })}>
                Invite in Settings → Team
              </Button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {others.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line-strong text-[12.5px] font-medium text-fg-2">
                  {displayName(t).slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] text-fg">{displayName(t)}</div>
                  <div className="truncate text-[12px] text-fg-4">{t.email}</div>
                </div>
                <select
                  value={roleOf(t.id)}
                  aria-label={`Access for ${displayName(t)}`}
                  onChange={(e) => {
                    if (!spaceId) return;
                    const v = e.target.value as Choice;
                    void setShare(spaceId, t.id, v === 'none' ? null : v);
                  }}
                  className="field h-8! w-[132px]! text-[12.5px]"
                >
                  <option value="none">No access</option>
                  <option value="viewer">Can view</option>
                  <option value="editor">Can edit</option>
                </select>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
