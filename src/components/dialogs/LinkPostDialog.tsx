import { Link2, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { daysBetween, formatDate, formatRelative, toISODate } from '../../lib/dates';
import type { Doc } from '../../lib/types';
import { instagramShortcode, postTitle } from '../../metrics/numbers';
import type { IgPost } from '../../metrics/types';
import { useAuth } from '../../state/auth';
import { confirmDialog, toast } from '../../state/feedback';
import { linkDocToPost, postById, unlinkDoc, useMetrics } from '../../state/metrics';
import { repo } from '../../state/repo';
import { useUI } from '../../state/ui';
import { useWorkspace } from '../../state/workspace';
import { locationLabel } from '../docs/DocItems';
import { StatusDot } from '../ui/Badges';
import { cx } from '../ui/Button';
import { Modal } from '../ui/Modal';

/** How far a planned or real publish date may be from the post's day to count as "near". */
const NEAR_DAYS = 7;

/** Sorts the likeliest documents first; lower is likelier. */
function rank(doc: Doc, post: IgPost, day: string): [group: number, distance: number] {
  // Already the document of another Instagram post.
  if (instagramShortcode(doc.postUrl)) return [2, Math.abs(doc.updatedAt - post.postedAt)];
  if (doc.publishDate && (doc.status === 'posted' || doc.status === 'scheduled')) {
    const days = Math.abs(daysBetween(doc.publishDate, day));
    // On the same day, the one meant for Instagram wins.
    if (days <= NEAR_DAYS) return [0, days + (doc.platforms.includes('instagram') ? 0 : 0.5)];
  }
  // Otherwise, whatever was worked on around the time the post went out.
  return [1, Math.abs(doc.updatedAt - post.postedAt)];
}

function dateLabel(doc: Doc): string {
  if (!doc.publishDate) return `Edited ${formatRelative(doc.updatedAt)}`;
  const date = formatDate(doc.publishDate);
  return doc.status === 'posted' ? `Posted ${date}` : doc.status === 'scheduled' ? `Scheduled for ${date}` : `Planned for ${date}`;
}

/** Pick the document (script) an Instagram post came from. */
export function LinkPostDialog() {
  const ws = useWorkspace();
  const postId = useUI((s) => s.linkPostId);
  const set = useUI((s) => s.set);
  const posts = useMetrics((s) => s.posts);
  const team = useMetrics((s) => s.board?.ownerId);
  const myId = useAuth((s) => s.user?.id);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery('');
    setActive(0);
  }, [postId]);

  const post = postById(posts, postId);
  // The post left the list while this was open (erased, or no longer shared): nothing to link any more.
  useEffect(() => {
    if (postId && !post) set({ linkPostId: null });
  }, [postId, post, set]);

  const day = post ? toISODate(new Date(post.postedAt)) : '';

  // Documents you can change: any of them for a post of the account the whole team sees, else only its owner's.
  // `ws.docs` never holds trashed ones.
  const own = useMemo(() => {
    if (!post) return [];
    const owner = post.ownerId === myId ? 'me' : post.ownerId;
    return ws.docs.filter((d) => (post.ownerId === team || ws.ownerOf(d.spaceId) === owner) && ws.canEdit(d.spaceId));
  }, [ws, post, myId, team]);
  const linked = useMemo(() => (post ? own.filter((d) => instagramShortcode(d.postUrl) === post.shortcode) : []), [own, post]);

  const { candidates, notes } = useMemo(() => {
    if (!post) return { candidates: [], notes: 0 };
    const q = query.trim().toLowerCase();
    const found = own.filter((d) => !linked.includes(d) && (!q || (d.title || 'untitled').toLowerCase().includes(q) || d.excerpt.toLowerCase().includes(q)));
    const ranked = found
      .filter((d) => d.kind === 'content')
      .map((doc) => ({ doc, at: rank(doc, post, day) }))
      .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || b.doc.updatedAt - a.doc.updatedAt);
    return { candidates: ranked.slice(0, 60).map((r) => r.doc), notes: found.length - ranked.length };
  }, [own, linked, post, day, query]);

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const close = () => set({ linkPostId: null });

  const choose = async (doc: Doc) => {
    if (!post) return;
    close();
    if (doc.postUrl) {
      const ok = await confirmDialog({
        title: 'Replace its post link?',
        message: (
          <>
            “{doc.title || 'Untitled'}” already links to <span className="break-all">{doc.postUrl.replace(/^https?:\/\/(www\.)?/, '')}</span>. Linking it to this post replaces that link.
          </>
        ),
        confirmLabel: 'Replace link',
      });
      if (!ok) {
        // Back to the list, to pick another one.
        set({ linkPostId: post.id });
        return;
      }
    }
    // What linking replaces, for Undo: a wrong pick must not cost the document its date and status.
    const { status, publishDate, publishTime, platforms, postUrl } = doc;
    const replaced = linked.map((old) => ({ id: old.id, postUrl: old.postUrl }));
    const failed = (err: unknown) => toast(err instanceof Error && err.message ? err.message : 'The post couldn’t be linked. Please try again.', { tone: 'error' });
    const undo = async () => {
      try {
        await repo.updateDoc(doc.id, { status, publishDate, publishTime, platforms, postUrl });
        for (const old of replaced) await repo.updateDoc(old.id, { postUrl: old.postUrl });
      } catch (err) {
        failed(err);
      }
    };
    try {
      await linkDocToPost(doc.id, post, ws);
      // The new document takes over: with both linked, the post would switch back to the old one as soon as that was edited.
      for (const old of linked) await unlinkDoc(old.id);
      toast(`Linked to “${doc.title || 'Untitled'}”`, { tone: 'success', action: { label: 'Undo', run: () => void undo() } });
    } catch (err) {
      failed(err);
    }
  };

  return (
    <Modal
      open={!!post}
      onClose={close}
      title={linked.length ? 'Change the script' : 'Link to a script'}
      description={
        post && (
          <>
            Which document is “{postTitle(post)}” from? It will be marked as posted on {formatDate(day)}.
            {linked.length > 0 && ` It takes the place of “${linked[0].title || 'Untitled'}”${linked.length > 1 ? ` and ${linked.length - 1} more` : ''}.`}
          </>
        )
      }
      width={520}
      top
      labelledBy="link-post-title"
    >
      <div className="px-6 pt-2 pb-3">
        <label className="relative flex items-center">
          <Search size={14} className="pointer-events-none absolute left-3 text-fg-4" />
          <input
            id="link-post-search"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.max(0, Math.min(candidates.length - 1, a + 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              } else if (e.key === 'Enter' && candidates[active]) {
                e.preventDefault();
                void choose(candidates[active]);
              }
            }}
            placeholder="Find a document"
            aria-label="Find a document"
            aria-controls="link-post-list"
            aria-activedescendant={candidates[active] ? `link-post-${candidates[active].id}` : undefined}
            className="field h-9! pl-9! text-[13px]"
          />
        </label>
      </div>
      <div ref={list} id="link-post-list" className="max-h-[50vh] overflow-y-auto px-3 pb-3" role="listbox" aria-label="Documents">
        {candidates.length === 0 && (
          <div className="px-3 py-6 text-center text-[13px] text-fg-4">{query.trim() ? 'No documents match' : 'No documents to link yet'}</div>
        )}
        {candidates.map((d, i) => (
          <button
            key={d.id}
            id={`link-post-${d.id}`}
            data-index={i}
            role="option"
            aria-selected={i === active}
            onMouseMove={() => i !== active && setActive(i)}
            onClick={() => void choose(d)}
            className={cx('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors', i === active ? 'bg-hover' : '')}
          >
            <StatusDot status={d.status} className="h-1.5! w-1.5! shadow-none!" />
            <span className="min-w-0 flex-1">
              <span className={cx('block truncate text-[13.5px]', d.title ? 'text-fg' : 'text-fg-3')}>{d.title || 'Untitled'}</span>
              <span className="block truncate text-[12px] text-fg-4">
                {dateLabel(d)} · {locationLabel(ws, d)}
              </span>
            </span>
            {d.postUrl && (
              <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-fg-4" data-tip="Its post link will be replaced">
                <Link2 size={12} /> {instagramShortcode(d.postUrl) ? 'another post' : 'has a link'}
              </span>
            )}
          </button>
        ))}
        {notes > 0 && (query.trim() || candidates.length === 0) && (
          <p className="px-3 pt-2 pb-1 text-[12px] leading-relaxed text-fg-4">
            {notes === 1 ? '1 note isn’t' : `${notes} notes aren’t`} shown. To link a note, change its type to Content piece in Details first.
          </p>
        )}
      </div>
    </Modal>
  );
}
