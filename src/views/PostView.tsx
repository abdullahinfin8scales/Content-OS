import { ArrowUpRight, ChartNoAxesColumn, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { TopBar } from '../components/TopBar';
import { SpaceGlyph } from '../components/ui/Badges';
import { Button, cx } from '../components/ui/Button';
import { formatRelative } from '../lib/dates';
import { SYNC_ENABLED } from '../lib/env';
import { navigate, paths } from '../lib/router';
import type { Doc } from '../lib/types';
import { GrowthChart } from '../metrics/GrowthChart';
import { compactNumber, engagementRate, fullNumber, KIND_LABEL, percentLabel, postTitle, watchLabel, watchTotalLabel } from '../metrics/numbers';
import { Bone, Cover, EmptyPanel, Figure, LINK_BUTTON, NeedsAccount, Notice, useNow, useWidth } from '../metrics/parts';
import { Problem } from '../metrics/Problem';
import { momentLabel } from '../metrics/scale';
import type { IgAccount, IgPoint, IgPost } from '../metrics/types';
import { reportError } from '../state/actions';
import { useAuth } from '../state/auth';
import { confirmDialog, toast } from '../state/feedback';
import { docForPost, loadHistory, loadMetrics, postById, refreshMetrics, unlinkDoc, useMetrics } from '../state/metrics';
import { repo } from '../state/repo';
import { useMe } from '../state/team';
import { useUI } from '../state/ui';
import { useWorkspace, type Workspace } from '../state/workspace';

export function PostView({ id }: { id: string }) {
  const { error, board, posts } = useMetrics();
  /** The cloud has answered since this page opened: only then is an unknown post really unknown. */
  const [checked, setChecked] = useState(false);
  const post = postById(posts, id);

  useEffect(() => {
    if (!SYNC_ENABLED) return;
    let open = true;
    void loadMetrics().finally(() => open && setChecked(true));
    return () => {
      open = false;
    };
  }, [id]);

  let title = 'Post';
  let body: ReactNode;
  if (!SYNC_ENABLED) {
    body = <NeedsAccount />;
  } else if (post) {
    title = postTitle(post);
    body = <Post key={`${post.ownerId}-${post.id}`} post={post} board={board} error={error} />;
  } else if (!checked) {
    body = <PostLoading />;
  } else if (error) {
    body = <EmptyPanel title="This post couldn’t be loaded" body={error} action={<Button onClick={() => void loadMetrics()}>Try again</Button>} />;
  } else {
    title = 'Not found';
    body = (
      <EmptyPanel
        title="This post isn’t here"
        body="It may have been taken out of the app, or it is no longer shared with you."
        action={<Button onClick={() => navigate(paths.posts())}>All posts</Button>}
      />
    );
  }

  return (
    <>
      <TopBar crumbs={[{ label: 'Posts', href: paths.posts(), icon: <ChartNoAxesColumn size={14} /> }, { label: title }]} />
      <div className="min-h-0 flex-1 overflow-y-auto canvas-glow">
        <div className="mx-auto w-full max-w-[960px] px-4 pt-8 pb-24 sm:px-8">{body}</div>
      </div>
    </>
  );
}

function Post({ post, board, error }: { post: IgPost; board: IgAccount | null; error: string | null }) {
  const ws = useWorkspace();
  const mine = useAuth((s) => s.user?.id) === post.ownerId;
  const admin = !!useMe()?.isAdmin;
  /** A post of the account the whole team looks at (yours, or the admin's). */
  const shared = post.ownerId === board?.ownerId;
  const from = mine || shared ? null : ([...ws.shares.values()].find((s) => s.ownerId === post.ownerId)?.ownerName ?? 'Teammate');
  /** Its numbers still move by themselves (another teammate's connection isn't known here, so theirs is taken as working). */
  const updating = !post.gone && (!shared || board?.status === 'connected');
  const caption = post.caption.trim();

  return (
    <article>
      <Problem account={shared && !post.gone ? board : null} error={error} at={post.statsAt} />
      {post.gone && <Notice tone="info" title="This post is no longer on Instagram" body="These are the last numbers from before it was removed." />}
      <Header post={post} from={from} canRefresh={mine && admin && updating} />
      <Numbers post={post} updating={updating} />
      <Growth post={post} updating={updating} />
      <Script post={post} mine={mine} shared={shared} ws={ws} />
      {/* A short caption is already the title. */}
      {caption && caption !== postTitle(post) && <Caption text={caption} />}
    </article>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-8">
      <div className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="label-display">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const CARD = 'rounded-2xl border border-line bg-raised shadow-card';

/* -------------------------------- Header ------------------------------- */

function Header({ post, from, canRefresh }: { post: IgPost; from: string | null; canRefresh: boolean }) {
  const now = useNow();
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    setBusy(true);
    const problem = await refreshMetrics(post.id);
    setBusy(false);
    if (problem) toast(problem, { tone: 'error' });
  };

  const tall = post.kind === 'reel' || post.kind === 'video';
  return (
    <header className="mb-8 flex flex-wrap items-start gap-x-6 gap-y-5">
      <div className="flex min-w-0 flex-1 basis-[340px] items-start gap-4 sm:gap-5">
        <Cover url={post.thumbUrl} kind={post.kind} glyph={22} className={cx('w-[76px] rounded-xl sm:w-[92px]', tall ? 'aspect-[9/16]' : 'aspect-[4/5]')} />
        <div className="min-w-0 pt-0.5">
          <div className="label-display mb-2">{[KIND_LABEL[post.kind], from].filter(Boolean).join(' · ')}</div>
          <h1 className="line-clamp-3 text-[21px] leading-snug font-[560] tracking-[-0.02em] break-words text-fg sm:text-[25px]">{postTitle(post)}</h1>
          <p className="mt-2 text-[13px] text-fg-3 tabular-nums">
            Posted {momentLabel(post.postedAt)}
            {post.statsAt !== null && <span className="block">Updated {formatRelative(post.statsAt, now)}</span>}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {canRefresh && (
          <Button
            disabled={busy}
            aria-busy={busy}
            icon={busy ? <LoaderCircle size={15} className="spinner motion-reduce:animate-none" /> : <RefreshCw size={15} />}
            onClick={() => void refresh()}
          >
            {busy ? 'Refreshing…' : 'Refresh'}
          </Button>
        )}
        {!post.gone && post.permalink.startsWith('https://') && (
          <a href={post.permalink} target="_blank" rel="noopener noreferrer" className={LINK_BUTTON}>
            Open on Instagram
            <ArrowUpRight size={15} aria-hidden />
          </a>
        )}
      </div>
    </header>
  );
}

/* ------------------------------- Numbers ------------------------------- */

function Numbers({ post, updating }: { post: IgPost; updating: boolean }) {
  // Instagram gives different numbers for each kind of post. What it doesn't give is left out, not shown as a dash.
  const figures = (
    [
      ['Reach', post.reach, fullNumber, 'accounts that saw it'],
      ['Likes', post.likes, fullNumber],
      ['Comments', post.comments, fullNumber],
      ['Shares', post.shares, fullNumber],
      ['Saves', post.saves, fullNumber],
      ['Engagement', engagementRate(post), percentLabel, 'likes, comments, shares and saves for every 100 views'],
      ['Average watch time', post.avgWatchMs, watchLabel, 'each time it was played'],
      ['Total watch time', post.totalWatchMs, watchTotalLabel],
      ['Skip rate', post.skipRate, percentLabel, 'left in the first 3 seconds'],
      ['Follows', post.follows, fullNumber, 'from this post'],
      ['Profile visits', post.profileVisits, fullNumber, 'from this post'],
    ] as [string, number | null, (n: number | null) => string, string?][]
  ).filter(([, value]) => value !== null);

  let note: string | null = null;
  if (post.note === 'before_professional') {
    note = 'This was posted before the account became a professional one. Instagram only counts likes and comments for posts from that time.';
  } else if (post.note === 'unavailable') {
    note = 'Instagram has no detailed numbers for this post.';
  } else if (post.views === null && !figures.length) {
    note = updating ? 'The first numbers arrive with the next update.' : 'There are no numbers for this post.';
  }

  return (
    <Section title="Numbers">
      <div className={cx(CARD, 'px-5 py-5 sm:px-6 sm:py-6')}>
        <div className="flex flex-col gap-x-10 gap-y-6 md:flex-row">
          {post.views !== null && (
            <dl className="shrink-0 md:min-w-[210px] md:border-r md:border-line md:pr-8">
              <Figure size="hero" label="Views" value={fullNumber(post.views)} />
            </dl>
          )}
          {figures.length > 0 && (
            <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3">
              {figures.map(([label, value, show, hint]) => (
                <Figure key={label} label={label} value={show(value)} hint={hint} />
              ))}
            </dl>
          )}
        </div>
        {note && <p className={cx('text-[13px] leading-relaxed text-fg-3', (post.views !== null || figures.length > 0) && 'mt-5 border-t border-line pt-4')}>{note}</p>}
      </div>
    </Section>
  );
}

/* -------------------------------- Growth ------------------------------- */

const count = (one: string, many: string) => (n: number) => `${fullNumber(n)} ${n === 1 ? one : many}`;

const LINES = [
  { key: 'views', label: 'Views', say: count('view', 'views') },
  { key: 'likes', label: 'Likes', say: count('like', 'likes') },
  { key: 'comments', label: 'Comments', say: count('comment', 'comments') },
  { key: 'saves', label: 'Saves', say: count('save', 'saves') },
  { key: 'avgWatchMs', label: 'Watch time', say: (n: number) => `${watchLabel(n)} on average` },
] as const;

type LineKey = (typeof LINES)[number]['key'];

function Growth({ post, updating }: { post: IgPost; updating: boolean }) {
  const [history, setHistory] = useState<IgPoint[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [picked, setPicked] = useState<LineKey>('views');

  // `post` is the same object until something about it changes, so this reads again exactly when there is news.
  // The chart that is there stays while it does.
  useEffect(() => {
    let open = true;
    loadHistory(post).then(
      (points) => {
        if (!open) return;
        setHistory(points);
        setProblem(null);
      },
      (err: unknown) => open && setProblem(err instanceof Error ? err.message : 'The numbers over time couldn’t be loaded.'),
    );
    return () => {
      open = false;
    };
  }, [post, tries]);

  const lines = useMemo(() => LINES.filter((l) => history?.some((p) => p[l.key] !== null)), [history]);
  const line = lines.find((l) => l.key === picked) ?? lines[0];
  const points = useMemo(() => (line && history ? history.map((p) => ({ at: p.at, value: p[line.key] })) : []), [history, line]);
  const readings = points.filter((p) => p.value !== null);
  const timed = line?.key === 'avgWatchMs';
  // Tenths of a second can only be told apart below a minute.
  const least = timed ? (readings.some((p) => p.value! >= 60_000) ? 1000 : 100) : 1;

  let body: ReactNode;
  if (line) {
    body = (
      <>
        <GrowthChart
          key={line.key}
          points={points}
          name={line.label}
          say={line.say}
          full={timed ? watchLabel : fullNumber}
          short={timed ? watchLabel : compactNumber}
          least={least}
        />
        {readings.length <= 2 && (
          <p className="mt-3 text-[13px] text-fg-3">
            {updating ? 'The chart starts now. It fills in by itself as new numbers arrive.' : 'There are only a few readings of this post.'}
          </p>
        )}
      </>
    );
  } else if (history) {
    body = <p className="py-6 text-center text-[13px] text-fg-3">{updating ? 'The chart starts with the first numbers.' : 'There is nothing to draw for this post.'}</p>;
  } else if (!problem) {
    body = (
      <div role="status" aria-label="Loading the chart">
        <Bone className="h-[264px] rounded-xl!" />
      </div>
    );
  }

  return (
    <Section
      title={line ? `${line.label} over time` : 'Over time'}
      action={
        lines.length > 1 && (
          <div role="group" aria-label="Show on the chart" className="flex flex-wrap items-center gap-1 rounded-[10px] border border-line bg-sunken p-0.5">
            {lines.map((l) => (
              <button
                key={l.key}
                type="button"
                aria-pressed={l === line}
                onClick={() => setPicked(l.key)}
                className={cx(
                  'flex h-7 items-center rounded-lg px-2 text-[12px] font-medium transition-colors sm:px-2.5',
                  l === line ? 'bg-active text-fg' : 'text-fg-3 hover:text-fg',
                )}
              >
                {l.label}
              </button>
            ))}
          </div>
        )
      }
    >
      <div className={cx(CARD, 'px-4 py-4 sm:px-6 sm:py-5')}>
        {body}
        {problem && (
          <div role="status" className={cx('flex flex-wrap items-center justify-between gap-3 text-[13px] text-fg-3', history && 'mt-3')}>
            <span>{problem}</span>
            <Button size="sm" onClick={() => setTries((n) => n + 1)}>
              Try again
            </Button>
          </div>
        )}
      </div>
    </Section>
  );
}

/* -------------------------------- Script ------------------------------- */

function Script({ post, mine, shared, ws }: { post: IgPost; mine: boolean; shared: boolean; ws: Workspace }) {
  const doc = docForPost(post, ws);
  // Only the post's owner links it: which script a post came from is theirs to say.
  const canRemove = !!doc && ws.canEdit(doc.spaceId);
  const pick = () => useUI.getState().set({ linkPostId: post.id });

  const remove = async (linked: Doc) => {
    if (!mine && !shared) {
      const sure = await confirmDialog({
        title: 'Remove the link?',
        message: 'You only see this post because it is linked to a document shared with you. Without the link it leaves your Posts.',
        confirmLabel: 'Remove link',
        danger: true,
      });
      if (!sure) return;
    }
    try {
      await unlinkDoc(linked.id);
    } catch (err) {
      reportError(err);
      return;
    }
    toast('Link removed', { action: { label: 'Undo', run: () => void repo.updateDoc(linked.id, { postUrl: linked.postUrl }).catch(reportError) } });
  };

  if (!doc) {
    if (!mine) return null;
    return (
      <Section title="Script">
        <div className={cx(CARD, 'flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-3.5 sm:px-6')}>
          <p className="text-[13.5px] text-fg">Not linked to a script yet.</p>
          <Button size="sm" onClick={pick}>
            Link to a script
          </Button>
        </div>
      </Section>
    );
  }
  const space = ws.spaceById.get(doc.spaceId);
  return (
    <Section title="Script">
      <div className={cx(CARD, 'flex flex-wrap items-center gap-x-3 gap-y-2 p-2')}>
        <a href={paths.doc(doc.id)} className="flex min-w-0 flex-1 basis-[220px] items-center gap-3 rounded-[10px] px-2 py-2 transition-colors hover:bg-hover sm:px-4">
          {space && <SpaceGlyph space={space} />}
          <span className="min-w-0">
            <span className="block truncate text-[13.5px] font-medium text-fg">{doc.title || 'Untitled'}</span>
            {space && <span className="block truncate text-[12px] text-fg-3">{space.name}</span>}
          </span>
        </a>
        {canRemove && (
          <span className="flex items-center gap-1 pr-1">
            {mine && (
              <Button size="sm" variant="ghost" onClick={pick}>
                Change
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void remove(doc)}>
              Remove link
            </Button>
          </span>
        )}
      </div>
    </Section>
  );
}

/* ------------------------------- Caption ------------------------------- */

function Caption({ text }: { text: string }) {
  const [ref, width] = useWidth<HTMLParagraphElement>();
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  // Measured, as five lines hold far more on a wide screen than on a phone.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [ref, text, width, open]);
  return (
    <Section title="Caption">
      <p ref={ref} id="post-caption" className={cx('max-w-[680px] text-[14px] leading-relaxed break-words whitespace-pre-line text-fg', !open && 'line-clamp-5')}>
        {text}
      </p>
      {long && (
        <Button size="sm" variant="ghost" className="mt-2 -ml-2.5" aria-expanded={open} aria-controls="post-caption" onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </Button>
      )}
    </Section>
  );
}

function PostLoading() {
  return (
    <div role="status" aria-label="Loading the post">
      <div className="mb-8 flex items-start gap-5">
        <Bone className="aspect-[4/5] w-[76px] rounded-xl! sm:w-[92px]" />
        <div className="flex-1 pt-1">
          <Bone className="h-3 w-14" />
          <Bone className="mt-3 h-6 w-3/5" />
          <Bone className="mt-3 h-3 w-40" />
        </div>
      </div>
      <Bone className="mb-8 h-[170px] rounded-2xl!" />
      <Bone className="h-[300px] rounded-2xl!" />
    </div>
  );
}
