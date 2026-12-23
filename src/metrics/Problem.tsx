import { Button } from '../components/ui/Button';
import { useAuth } from '../state/auth';
import { loadMetrics } from '../state/metrics';
import { useMe } from '../state/team';
import { Notice, openConnect, useAdminName } from './parts';
import { dayLabel } from './scale';
import type { IgAccount } from './types';

/**
 * Why the numbers aren't moving, with the way out. One message at most, and no
 * connection comes first: the rest can't be fixed without it. `account` is the one
 * whose numbers are shown; only the admin can fix it, so everyone else is told who can,
 * also someone whose own old connection it is.
 */
export function Problem({ account, error, at }: { account: IgAccount | null; error: string | null; at: number | null }) {
  const me = useMe();
  // Before the team list is in, the account's owner counts as the admin.
  const mine = useAuth((s) => s.user?.id) === account?.ownerId && me?.isAdmin !== false;
  const admin = useAdminName();
  if (error) {
    return (
      <Notice
        tone="info"
        title="You’re seeing the last copy saved on this device"
        body={error}
        action={
          <Button size="sm" onClick={() => void loadMetrics()}>
            Try again
          </Button>
        }
      />
    );
  }
  if (!account || account.status === 'connected') return null;
  const since = at === null ? '' : ` The numbers below are from ${dayLabel(at)}.`;
  if (!mine) {
    return <Notice tone="info" title="The numbers aren’t updating right now" body={`Instagram has to be connected again by ${admin}.${since}`} />;
  }
  const connect = (label: string) => (
    <Button size="sm" variant="primary" onClick={openConnect}>
      {label}
    </Button>
  );
  if (account.status === 'needs_token') {
    return <Notice title="Instagram needs to be connected again" body={`Instagram stopped accepting the token, so updates have stopped.${since}`} action={connect('Reconnect')} />;
  }
  if (account.status === 'no_permission') {
    return (
      <Notice
        title="The app isn’t allowed to read your numbers"
        body={`The token was made without permission to read insights. A new token with that box ticked fixes it.${since}`}
        action={connect('Fix it')}
      />
    );
  }
  return <Notice tone="info" title="Updates are off" body={`You disconnected Instagram.${since}`} action={connect('Connect again')} />;
}
