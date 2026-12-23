import { LoaderCircle, Maximize2, RefreshCw } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { Button } from '../../components/ui/Button';
import { formatRelative, greeting } from '../../lib/dates';
import { toast } from '../../state/feedback';
import { refreshMetrics } from '../../state/metrics';
import { useSettings } from '../../state/settings';
import { Segmented } from '../charts/Segmented';
import { RANGES, type Range } from '../dashboard';
import { fullNumber } from '../numbers';
import { useNow } from '../parts';
import type { IgAccount } from '../types';

export function Header({ line, children }: { line: ReactNode; children?: ReactNode }) {
  const name = useSettings((s) => s.displayName.trim());
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
      <div className="min-w-0">
        <h1 className="text-[26px] leading-tight font-[560] tracking-[-0.025em] text-fg sm:text-[30px]">
          {greeting()}
          {name ? `, ${name}` : ''}.
        </h1>
        <p className="mt-1.5 text-[13.5px] text-fg-3">{line}</p>
      </div>
      {children}
    </header>
  );
}

/** Whose numbers these are, and how fresh. */
export function AccountLine({ board, updating }: { board: IgAccount; updating: boolean }) {
  const now = useNow();
  const parts = [
    board.username && `@${board.username}`,
    board.followers !== null && `${fullNumber(board.followers)} follower${board.followers === 1 ? '' : 's'}`,
    updating ? 'Updating now' : board.lastSyncedAt !== null && `Updated ${formatRelative(board.lastSyncedAt, now)}`,
  ].filter(Boolean);
  return <span className="tabular-nums">{parts.join(' · ')}</span>;
}

/** What the whole page is set by: the period, the full screen, and for the admin fresh numbers. */
export function Controls({
  range,
  onRange,
  onWall,
  wallButton,
  canRefresh,
  updating,
}: {
  range: Range;
  onRange: (r: Range) => void;
  onWall: () => void;
  wallButton: RefObject<HTMLButtonElement | null>;
  canRefresh: boolean;
  updating: boolean;
}) {
  const refresh = async () => {
    const problem = await refreshMetrics();
    if (problem) toast(problem, { tone: 'error' });
  };
  return (
    <div className="flex items-center gap-2 max-sm:w-full">
      <Segmented label="Period" value={range} options={RANGES.map((r) => ({ value: r.days, label: r.label, title: r.long }))} onChange={onRange} />
      <span className="flex-1 sm:hidden" />
      {/* On a phone only the icons fit next to the period. */}
      <Button ref={wallButton} aria-label="Full screen" aria-keyshortcuts="F" data-tip="Fill the whole screen" data-tip-key="F" className="max-sm:w-9 max-sm:px-0!" icon={<Maximize2 size={15} />} onClick={onWall}>
        <span className="max-sm:hidden">Full screen</span>
      </Button>
      {canRefresh && (
        <Button
          aria-label={updating ? 'Updating…' : 'Refresh now'}
          disabled={updating}
          aria-busy={updating}
          className="max-sm:w-9 max-sm:px-0!"
          icon={updating ? <LoaderCircle size={15} className="spinner motion-reduce:animate-none" /> : <RefreshCw size={15} />}
          onClick={() => void refresh()}
        >
          <span className="max-sm:hidden">{updating ? 'Updating…' : 'Refresh now'}</span>
        </Button>
      )}
    </div>
  );
}
