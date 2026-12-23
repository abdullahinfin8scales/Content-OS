import { ArrowDownUp, ChartNoAxesColumn, ChevronDown, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { create } from 'zustand';
import { PageHeader, TopBar } from '../components/TopBar';
import { PlatformIcon, SpaceGlyph } from '../components/ui/Badges';
import { Button, cx } from '../components/ui/Button';
import { formatRelative, toISODate } from '../lib/dates';
import { SYNC_ENABLED } from '../lib/env';
import type { ID } from '../lib/types';
import { periods, postsIn } from '../metrics/dashboard';
import { compactNumber, engagementRate, fullNumber, percentLabel } from '../metrics/numbers';
import { Bone, EmptyPanel, Figure, NeedsAccount, NotConnected, useNow } from '../metrics/parts';
import { PostListHeader, PostRow, type ListedPost, type PostSort } from '../metrics/PostRow';
import { Problem } from '../metrics/Problem';
import type { IgAccount, IgKind, IgPost } from '../metrics/types';
import { useAuth } from '../state/auth';
import { openMenu, toast } from '../state/feedback';
import { docForPost, loadMetrics, refreshMetrics, useMetrics } from '../state/metrics';
import { useMe } from '../state/team';
import { useWorkspace } from '../state/workspace';

const SORTS: Record<PostSort, string> = {
  newest: 'Newest first',
  views: 'Most views',
  engagement: 'Highest engagement',
  watch: 'Longest watch time',
};

const KINDS: Record<IgKind, string> = { reel: 'Reels', carousel: 'Carousels', image: 'Images', video: 'Videos' };

/** Rows drawn at a time, so hundreds of posts don't slow the page down. */
const PAGE = 100;

/** How the list is set up, kept while the app is open: opening a post and coming back changes nothing. */
const useList = create<{ sort: PostSort; spaceId: ID | null; kind: IgKind | null; shown: number; scroll: number }>(() => ({
  sort: 'newest',
  spaceId: null,
  kind: null,
  shown: PAGE,
  scroll: 0,
}));

const setFilter = (patch: { sort?: PostSort; spaceId?: ID | null; kind?: IgKind | null }) => useList.setState({ ...patch, shown: PAGE });

export function PostsView() {
  // `account` is your own connection (the admin's); `board` the one whose numbers are shown, also to the rest of the team.
  const { loaded, error, account, board, posts, updating } = useMetrics();
  const admin = !!useMe()?.isAdmin;
  const now = useNow();
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (SYNC_ENABLED) void loadMetrics();
  }, []);

  // Back from a post: the list is where it was left.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = useList.getState().scroll;
    return () => useList.setState({ scroll: el.scrollTop });
  }, []);

  const refresh = async () => {
    const problem = await refreshMetrics();
    if (problem) toast(problem, { tone: 'error' });
  };

  let meta: ReactNode = null;
  let body: ReactNode;
  if (!SYNC_ENABLED) {
    body = <NeedsAccount />;
  } else if (!loaded) {
    body = error ? (
      <EmptyPanel
        title="Your posts couldn’t be loaded"
        body={error}
        action={<Button onClick={() => void loadMetrics()}>Try again</Button>}
      />
    ) : (
      <ListLoading />
    );
  } else if (!board && !posts.length) {
    body = (
      <>
        <Problem account={null} error={error} at={null} />
        <NotConnected />
      </>
    );
  } else {
    meta = board ? <AccountLine account={board} updating={updating} now={now} /> : 'Shared with you by your team';
    body = <Posts account={board} posts={posts} updating={updating} error={error} />;
  }

  return (
    <>
      <TopBar crumbs={[{ label: 'Posts', icon: <ChartNoAxesColumn size={14} /> }]} />
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto canvas-glow">
        <div className="mx-auto w-full max-w-[1180px] px-4 pt-8 pb-24 sm:px-8">
          <PageHeader
            eyebrow="Instagram"
            title="Posts"
            meta={meta}
            actions={
              !SYNC_ENABLED || !loaded ? undefined : account?.status === 'connected' && admin ? (
                <Button
                  disabled={updating}
                  aria-busy={updating}
                  icon={updating ? <LoaderCircle size={15} className="spinner motion-reduce:animate-none" /> : <RefreshCw size={15} />}
                  onClick={() => void refresh()}
                >
                  {updating ? 'Updating…' : 'Refresh now'}
                </Button>
              ) : undefined
            }
          />
          {body}
        </div>
      </div>
    </>
  );
}

function AccountLine({ account, updating, now }: { account: IgAccount; updating: boolean; now: number }) {
  const parts = [
    account.username && `@${account.username}`,
    account.followers !== null && `${fullNumber(account.followers)} follower${account.followers === 1 ? '' : 's'}`,
    updating ? 'Updating now' : account.lastSyncedAt !== null && `Updated ${formatRelative(account.lastSyncedAt, now)}`,
  ].filter(Boolean);
  return <span className="tabular-nums">{parts.join(' · ')}</span>;
}

/* -------------------------------- List -------------------------------- */

/** Highest first; posts without the number go last, newest first among equals. */
const by = (of: (item: ListedPost) => number | null) => (a: ListedPost, b: ListedPost) =>
  (of(b) ?? -1) - (of(a) ?? -1) || b.post.postedAt - a.post.postedAt;

const COMPARE: Record<PostSort, (a: ListedPost, b: ListedPost) => number> = {
  newest: (a, b) => b.post.postedAt - a.post.postedAt,
  views: by((i) => i.post.views),
  engagement: by((i) => i.engagement),
  watch: by((i) => i.post.avgWatchMs),
};

function Posts({ account, posts, updating, error }: { account: IgAccount | null; posts: IgPost[]; updating: boolean; error: string | null }) {
  const ws = useWorkspace();
  const me = useAuth((s) => s.user?.id);
  const shown = account?.ownerId ?? me;
  const { sort, kind, spaceId, shown: rows } = useList();

  const items = useMemo<ListedPost[]>(() => {
    const names = new Map([...ws.shares.values()].map((s) => [s.ownerId, s.ownerName]));
    return posts.map((post) => {
      const doc = docForPost(post, ws);
      return {
        post,
        engagement: engagementRate(post),
        script: doc && { title: doc.title, spaceId: doc.spaceId },
        from: post.ownerId === shown ? null : (names.get(post.ownerId) ?? 'Teammate'),
      };
    });
  }, [posts, ws, shown]);

  // A filter is only offered when it can change something, and a space that is gone filters nothing.
  const kinds = useMemo(() => (Object.keys(KINDS) as IgKind[]).filter((k) => posts.some((p) => p.kind === k)), [posts]);
  const space = spaceId ? (ws.spaces.find((s) => s.id === spaceId) ?? null) : null;
  const canFilterSpace = !!space || items.some((i) => i.script);
  const canFilterKind = !!kind || kinds.length > 1;

  const list = useMemo(
    () => items.filter((i) => (!space || i.script?.spaceId === space.id) && (!kind || i.post.kind === kind)).sort(COMPARE[sort]),
    [items, space, kind, sort],
  );
  const main = useMemo(() => posts.filter((p) => p.ownerId === shown), [posts, shown]);
  const visible = list.slice(0, rows);

  return (
    <>
      <Problem account={account} error={error} at={account?.lastSyncedAt ?? null} />
      {!posts.length ? (
        <NoPosts account={account} updating={updating} />
      ) : (
        <>
          <Summary posts={main} />
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {canFilterSpace && (
              <FilterButton
                name="Space"
                label={space ? space.name : 'All spaces'}
                icon={space ? <SpaceGlyph space={space} size="sm" /> : undefined}
                active={!!space}
                onClick={(el) =>
                  openMenu(el, [
                    { label: 'All spaces', checked: !space, onSelect: () => setFilter({ spaceId: null }) },
                    { type: 'separator' },
                    ...ws.spaces.map((s) => ({
                      label: s.name,
                      icon: <SpaceGlyph space={s} size="sm" />,
                      checked: space?.id === s.id,
                      onSelect: () => setFilter({ spaceId: s.id }),
                    })),
                  ])
                }
              />
            )}
            {canFilterKind && (
              <FilterButton
                name="Kind"
                label={kind ? KINDS[kind] : 'All kinds'}
                active={!!kind}
                onClick={(el) =>
                  openMenu(el, [
                    { label: 'All kinds', checked: !kind, onSelect: () => setFilter({ kind: null }) },
                    { type: 'separator' },
                    ...kinds.map((k) => ({ label: KINDS[k], checked: kind === k, onSelect: () => setFilter({ kind: k }) })),
                  ])
                }
              />
            )}
            <span className="flex-1" />
            <FilterButton
              name="Sort"
              label={SORTS[sort]}
              icon={<ArrowDownUp size={13} />}
              onClick={(el) =>
                openMenu(
                  el,
                  (Object.keys(SORTS) as PostSort[]).map((k) => ({ label: SORTS[k], checked: sort === k, onSelect: () => setFilter({ sort: k }) })),
                  { align: 'end' },
                )
              }
            />
          </div>
          {list.length ? (
            <>
              <div className="overflow-hidden rounded-2xl border border-line bg-raised shadow-card">
                <PostListHeader sort={sort} />
                <ul role="list" aria-label={`Posts, ${SORTS[sort].toLowerCase()}`}>
                  {visible.map((i) => (
                    <PostRow key={`${i.post.ownerId}-${i.post.id}`} item={i} sort={sort} />
                  ))}
                </ul>
              </div>
              <div className="mt-3 flex min-h-7 items-center justify-between gap-3 text-[12px] text-fg-3 tabular-nums">
                <span>{list.length < posts.length ? `${list.length} of ${posts.length} posts` : `${posts.length} post${posts.length === 1 ? '' : 's'}`}</span>
                {visible.length < list.length && (
                  <Button size="sm" onClick={() => useList.setState({ shown: rows + PAGE })}>
                    Show {Math.min(PAGE, list.length - visible.length)} more
                  </Button>
                )}
              </div>
            </>
          ) : (
            <EmptyPanel
              title="No posts match"
              body={space && !kind ? `Posts show up under ${space.name} once they are linked to a document in it.` : 'Try another space or kind.'}
              action={<Button onClick={() => setFilter({ spaceId: null, kind: null })}>Show all posts</Button>}
            />
          )}
        </>
      )}
    </>
  );
}

function FilterButton({ name, label, icon, active, onClick }: { name: string; label: string; icon?: ReactNode; active?: boolean; onClick: (el: HTMLElement) => void }) {
  return (
    <button
      type="button"
      aria-label={`${name}: ${label}`}
      aria-haspopup="menu"
      onClick={(e) => onClick(e.currentTarget)}
      className={cx(
        'flex h-8 items-center gap-1.5 rounded-[10px] border px-2.5 text-[12.5px] transition-colors',
        active ? 'border-fg-4 bg-active text-fg' : 'border-line text-fg-2 hover:border-line-strong hover:text-fg',
      )}
    >
      {icon}
      <span className="max-w-[140px] truncate">{label}</span>
      <ChevronDown size={13} aria-hidden className="text-fg-4" />
    </button>
  );
}

/* ------------------------------- Summary ------------------------------- */

function totals(posts: IgPost[]) {
  const views = posts.flatMap((p) => (p.views === null ? [] : [p.views]));
  const rates = posts.flatMap((p) => engagementRate(p) ?? []);
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  return {
    posts: posts.length,
    views: views.length ? sum(views) : null,
    engagement: rates.length ? sum(rates) / rates.length : null,
  };
}

/** The posts of the last 30 days next to those of the 30 days before. */
function Summary({ posts }: { posts: IgPost[] }) {
  const now = useNow();
  const { recent, before } = useMemo(() => {
    // The same days as "Best posts" on the overview, so both count the same posts.
    const today = toISODate(new Date(now));
    return { recent: totals(postsIn(posts, 30, today)), before: totals(postsIn(posts, 30, periods(30, today).before.to)) };
  }, [posts, now]);
  if (!recent.posts && !before.posts) return null;
  const was = (known: boolean, value: string) => (known ? `was ${value}` : undefined);
  return (
    <section aria-labelledby="posts-summary" className="mb-6">
      <h2 id="posts-summary" className="label-display mb-3">
        Posted in the last 30 days, compared with the 30 before
      </h2>
      <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.6fr)] gap-4 rounded-2xl border border-line bg-raised px-4 py-3.5 sm:px-5">
        <Figure size="lg" label="Posts" value={fullNumber(recent.posts)} hint={was(true, fullNumber(before.posts))} />
        <Figure size="lg" label="Views" value={compactNumber(recent.views)} hint={was(before.views !== null, compactNumber(before.views))} />
        <Figure size="lg" label="Average engagement" value={percentLabel(recent.engagement)} hint={was(before.engagement !== null, percentLabel(before.engagement))} />
      </dl>
    </section>
  );
}

/* -------------------------------- States ------------------------------- */

function NoPosts({ account, updating }: { account: IgAccount | null; updating: boolean }) {
  if (account && account.status !== 'connected') {
    return <EmptyPanel title="No posts here yet" body="They show up once Instagram is connected again." />;
  }
  if (updating || !account || account.lastSyncedAt === null) {
    return (
      <EmptyPanel
        icon={<LoaderCircle size={22} className="spinner motion-reduce:animate-none" />}
        title="Getting the posts from Instagram"
        body="The first time takes a little longer. You can leave this page, it carries on without you."
      />
    );
  }
  return <EmptyPanel icon={<PlatformIcon platform="instagram" size={24} />} title="No posts yet" body="New posts on Instagram show up here by themselves, usually within the hour." />;
}

function ListLoading() {
  return (
    <div role="status" aria-label="Loading the posts" className="overflow-hidden rounded-2xl border border-line bg-raised">
      {[56, 40, 64, 48, 60].map((w) => (
        <div key={w} className="flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0">
          <Bone className="h-12 w-10 shrink-0 rounded-lg!" />
          <div className="min-w-0 flex-1">
            <div style={{ width: `${w}%` }}>
              <Bone className="h-3.5" />
            </div>
            <Bone className="mt-2 h-3 w-24" />
          </div>
          <Bone className="h-3.5 w-12" />
        </div>
      ))}
    </div>
  );
}
