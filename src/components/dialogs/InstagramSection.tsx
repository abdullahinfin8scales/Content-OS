import { KeyRound, Link2, Unlink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatDate, formatRelative, toISODate } from '../../lib/dates';
import type { IgAccount } from '../../metrics/types';
import { confirmDialog, toast } from '../../state/feedback';
import { disconnectInstagram, loadMetrics, useMetrics } from '../../state/metrics';
import { useMe } from '../../state/team';
import { useUI } from '../../state/ui';
import { Button } from '../ui/Button';

const SOON = 14 * 86_400_000;

function statusLine(account: IgAccount, updating: boolean): string {
  switch (account.status) {
    case 'needs_token':
      return 'Not updating: Instagram needs a new token.';
    case 'no_permission':
      return 'Not updating: the token isn’t allowed to read your numbers. “New token” shows how to fix it.';
    case 'disconnected':
      return 'Disconnected. Your posts and their numbers so far are kept.';
    default:
      return updating ? 'Connected. Getting the latest numbers…' : 'Connected. Numbers update by themselves.';
  }
}

/**
 * Settings → Instagram: the connected account, whether it is updating, and stopping it.
 * Only for the admin, whose account the whole team sees; and for anyone who still has a
 * connection of their own from before that rule, so they can take it out.
 */
export function InstagramSection() {
  const account = useMetrics((s) => s.account);
  const loaded = useMetrics((s) => s.loaded);
  const error = useMetrics((s) => s.error);
  const updating = useMetrics((s) => s.updating);
  const [busy, setBusy] = useState(false);
  const admin = !!useMe()?.isAdmin;

  useEffect(() => {
    void loadMetrics();
  }, []);

  // One dialog at a time: the setup takes the place of Settings.
  const connect = () => useUI.getState().set({ settingsOpen: false, connectInstagram: true });

  const stop = async (erase: boolean) => {
    const ok = await confirmDialog(
      erase
        ? {
            title: 'Erase all Instagram posts and numbers?',
            message:
              'Every post, its numbers over time and its cover are deleted from this app for good, and Instagram is disconnected. Nothing changes on Instagram, and your documents stay. If you connect again, your posts come back with today’s numbers, but not their history.',
            confirmLabel: 'Erase posts and numbers',
            danger: true,
          }
        : {
            title: 'Disconnect Instagram?',
            message: 'Your token is deleted and the numbers stop updating. Your posts and their numbers so far stay here.',
            confirmLabel: 'Disconnect',
            danger: true,
          },
    );
    if (!ok) return;
    setBusy(true);
    const problem = await disconnectInstagram(erase);
    setBusy(false);
    if (problem) toast(problem, { tone: 'error' });
    else toast(erase ? 'Instagram posts and numbers erased' : 'Instagram disconnected');
  };

  const off = account?.status === 'disconnected';
  // An older app's token is renewed long before this, so a date this close means nobody will renew it.
  const runsOut = account?.status === 'connected' && account.tokenExpiresAt && account.tokenExpiresAt - Date.now() < SOON ? account.tokenExpiresAt : null;

  if (!admin && !account) return null;

  return (
    <>
      <div className="label-display mt-7 mb-1">Instagram</div>
      <div className="flex flex-col gap-3 border-b border-line py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="truncate text-[13.5px] font-medium text-fg">{account ? `@${account.username || 'instagram'}` : 'Your posts and their numbers'}</div>
          <div className="mt-0.5 text-[12.5px] leading-relaxed text-fg-3">
            {account ? statusLine(account, updating) : loaded ? 'Connect your account to see views, likes and more for every post. Everyone on your team sees them too.' : error ? error : 'Loading…'}
            {account?.lastSyncedAt && <div>Last updated {formatRelative(account.lastSyncedAt)}</div>}
            {runsOut && <div className="text-fg">The token runs out on {formatDate(toISODate(new Date(runsOut)))}. Add a new one before then.</div>}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {account && !off ? (
            <>
              {admin && (
                <Button size="sm" variant={account.status === 'connected' ? 'secondary' : 'primary'} icon={<KeyRound size={14} />} disabled={busy} onClick={connect}>
                  New token
                </Button>
              )}
              <Button size="sm" variant="ghost" icon={<Unlink size={14} />} disabled={busy} onClick={() => void stop(false)}>
                Disconnect
              </Button>
            </>
          ) : (
            admin && (account || loaded) && (
              <Button size="sm" icon={<Link2 size={14} />} disabled={busy} onClick={connect}>
                Connect
              </Button>
            )
          )}
        </div>
      </div>
      {account && (
        <div className="flex flex-col gap-3 border-b border-line py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-fg">Erase Instagram posts and numbers</div>
            <div className="mt-0.5 text-[12.5px] leading-relaxed text-fg-3">
              {off ? 'Deletes them from this app.' : 'Deletes them from this app and disconnects.'} Your documents and Instagram itself aren’t touched.
            </div>
          </div>
          <Button size="sm" variant="ghost" className="text-danger! hover:bg-danger/10!" disabled={busy} onClick={() => void stop(true)}>
            Erase
          </Button>
        </div>
      )}
    </>
  );
}
