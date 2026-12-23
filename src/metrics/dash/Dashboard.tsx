import { LoaderCircle } from 'lucide-react';
import { useEffect, useMemo, type ReactNode } from 'react';
import { PlatformIcon } from '../../components/ui/Badges';
import { Button } from '../../components/ui/Button';
import { addDays, toISODate, todayISO } from '../../lib/dates';
import { SYNC_ENABLED } from '../../lib/env';
import { loadMetrics, useMetrics } from '../../state/metrics';
import { useMe } from '../../state/team';
import { useWorkspace, type Workspace } from '../../state/workspace';
import { postsIn, RANGES } from '../dashboard';
import { Bone, EmptyPanel, NeedsAccount, NotConnected } from '../parts';
import { Problem } from '../Problem';
import type { IgAccount } from '../types';
import { Activity } from './Activity';
import { Audience } from './Audience';
import { BestPosts } from './BestPosts';
import { BigChart } from './BigChart';
import { AccountLine, Controls, Header } from './Header';
import { Kinds, Mix } from './Kinds';
import { Plain, useBoard, useUpdating } from './parts';
import { choose, useDashboard } from './prefs';
import { marksIn, periodLine, usualMissing } from './readings';
import { Tiles } from './Tiles';
import { useWall } from './useWall';
import { Wall } from './Wall';

/**
 * The team's dashboard: the numbers of the one Instagram account the admin
 * connected. Everyone on the team sees the same; only the admin can change where
 * they come from.
 */
export function Dashboard() {
  const ws = useWorkspace();
  const { loaded, error, board } = useMetrics();

  useEffect(() => {
    if (SYNC_ENABLED) void loadMetrics();
  }, []);

  if (board) return <Numbers board={board} ws={ws} error={error} />;

  let body: ReactNode;
  if (!SYNC_ENABLED) body = <NeedsAccount />;
  else if (loaded) {
    body = (
      <>
        <Problem account={null} error={error} at={null} />
        <NotConnected />
      </>
    );
  } else if (error) body = <EmptyPanel title="The numbers couldn’t be loaded" body={error} action={<Button onClick={() => void loadMetrics()}>Try again</Button>} />;
  else body = <Loading />;

  return (
    <>
      <Header line={writingLine(ws)} />
      {body}
      {(!SYNC_ENABLED || loaded || error) && ws.docs.some((d) => d.status === 'posted') && (
        <div className="mt-14 max-w-[640px]">
          <Activity ws={ws} posts={[]} />
        </div>
      )}
    </>
  );
}

/** Without numbers the greeting tells what is being written, as it did before. */
function writingLine(ws: Workspace): string {
  if (!ws.spaces.length) return 'Your workspace is empty. Create a space in the sidebar to start.';
  if (!ws.docs.length) return 'Your space is ready. Start a document with “New document” in the sidebar.';
  const today = todayISO();
  const monthAgo = toISODate(addDays(new Date(), -30));
  const content = ws.docs.filter((d) => d.kind === 'content');
  const ideas = content.filter((d) => d.status === 'idea').length;
  const upcoming = content.filter((d) => d.publishDate && d.publishDate >= today && d.status !== 'posted').length;
  const posted = content.filter((d) => d.status === 'posted' && d.publishDate && d.publishDate >= monthAgo).length;
  const parts = [ideas && `${ideas} idea${ideas === 1 ? '' : 's'} waiting`, upcoming && `${upcoming} coming up`, posted && `${posted} posted in the last 30 days`].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'What are you making today?';
}

function Numbers({ board, ws, error }: { board: IgAccount; ws: Workspace; error: string | null }) {
  const { range, metric, compare, view, sort, audience: side } = useDashboard();
  const { account, audience } = useMetrics();
  // A teammate may still have an old connection of their own: that isn't the one shown.
  const mine = account?.ownerId === board.ownerId;
  // Unknown until the team list is in: then nothing only an admin may do is offered.
  const admin = !!useMe()?.isAdmin;
  const updating = useUpdating(board);
  const { all, posts } = useBoard(range);
  const today = todayISO();

  const recent = useMemo(() => postsIn(posts, range, today), [posts, range, today]);
  const longer = useMemo(() => RANGES.find((r) => r.days > range && postsIn(posts, r.days, today).length)?.days ?? null, [posts, range, today]);
  const marks = useMemo(() => (all ? marksIn(posts, all.views.series.now) : []), [posts, all]);

  const something = !!all || posts.length > 0;
  const wall = useWall(something);

  return (
    <>
      <Header line={<AccountLine board={board} updating={updating} />}>
        {something && (
          <Controls range={range} onRange={(r) => choose({ range: r })} onWall={wall.enter} wallButton={wall.button} canRefresh={admin && mine && board.status === 'connected'} updating={updating} />
        )}
      </Header>
      <Problem account={board} error={error} at={board.lastSyncedAt} />

      {!something ? (
        <FirstTime board={board} updating={updating} />
      ) : (
        <div className="flex flex-col gap-14">
          {all ? (
            <div>
              <p className="mb-3 text-[13px] text-fg-3 tabular-nums">{periodLine(all, range, today)}</p>
              <div className="overflow-hidden rounded-2xl border border-line">
                <Tiles all={all} range={range} metric={metric} onPick={(m) => choose({ metric: m })} />
                <BigChart
                  reading={all[metric]}
                  range={range}
                  differs={all[metric].series.missing !== usualMissing(all)}
                  marks={marks}
                  compare={compare}
                  view={view}
                  onCompare={(on) => choose({ compare: on })}
                  onView={(v) => choose({ view: v })}
                />
              </div>
            </div>
          ) : (
            <Plain>
              {board.status === 'connected'
                ? 'Views, followers and visits day by day arrive with the next update, usually within the hour.'
                : 'Views, followers and visits day by day show up once Instagram is connected again.'}
            </Plain>
          )}

          <BestPosts posts={recent} range={range} sort={sort} onSort={(s) => choose({ sort: s })} longer={longer} onLonger={(r) => choose({ range: r })} />

          {recent.length > 0 && (
            <div className="grid grid-cols-1 gap-x-16 gap-y-14 @3xl:grid-cols-2">
              {/* One post says nothing about its kind. */}
              {recent.length > 1 && <Kinds posts={recent} />}
              <Mix posts={recent} />
            </div>
          )}

          <div className="grid grid-cols-1 gap-x-16 gap-y-14 @3xl:grid-cols-2">
            <Audience
              audience={audience}
              followers={board.followers}
              title={mine ? 'Who follows you' : `Who follows ${board.username ? `@${board.username}` : 'the account'}`}
              kind={side}
              onKind={(k) => choose({ audience: k })}
            />
            <Activity ws={ws} posts={posts} />
          </div>
        </div>
      )}

      {wall.open && <Wall board={board} error={error} all={all} posts={recent} marks={marks} range={range} first={metric} compare={compare} sort={sort} onLeave={wall.leave} />}
    </>
  );
}

/** Connected, but nothing has arrived yet. */
function FirstTime({ board, updating }: { board: IgAccount; updating: boolean }) {
  if (board.status !== 'connected') return <EmptyPanel title="No numbers here yet" body="They show up once Instagram is connected again." />;
  if (updating || board.lastSyncedAt === null) {
    return (
      <EmptyPanel
        icon={<LoaderCircle size={22} className="spinner motion-reduce:animate-none" />}
        title="Getting the numbers from Instagram"
        body="The first time takes a little longer. You can leave this page, it carries on without you."
      />
    );
  }
  return <EmptyPanel icon={<PlatformIcon platform="instagram" size={24} className="text-viz-1" />} title="Nothing to show yet" body="The numbers start with the first post on Instagram." />;
}

function Loading() {
  return (
    <div role="status" aria-label="Loading the numbers">
      <div className="overflow-hidden rounded-2xl border border-line">
        <div className="grid grid-cols-2 gap-px border-b border-line bg-line @2xl:grid-cols-3 @5xl:grid-cols-6">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-canvas px-4 pt-4 pb-4">
              <Bone className="h-3.5 w-20" />
              <Bone className="mt-3 h-7 w-24" />
              <Bone className="mt-3 h-3.5 w-16" />
              <Bone className="mt-3 h-7" />
            </div>
          ))}
        </div>
        <div className="px-6 pt-6 pb-6">
          <Bone className="h-4 w-28" />
          <Bone className="mt-5 h-[300px] rounded-lg!" />
        </div>
      </div>
    </div>
  );
}
