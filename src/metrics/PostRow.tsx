import { FileText } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '../components/ui/Button';
import { paths } from '../lib/router';
import { compactNumber, KIND_LABEL, percentLabel, postTitle, watchLabel } from './numbers';
import { Cover } from './parts';
import { dayLabel } from './scale';
import type { IgPost } from './types';

export type PostSort = 'newest' | 'views' | 'engagement' | 'watch';

/** A post with what the list needs to know about it. */
export interface ListedPost {
  post: IgPost;
  engagement: number | null;
  /** The document it is linked to, if any. */
  script: { title: string; spaceId: string } | null;
  /** The teammate it belongs to; null when it is yours. */
  from: string | null;
}

// Phone: the post and its views. Tablet: likes and engagement join. Wide: everything.
const COLUMNS =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-3 md:grid-cols-[minmax(0,1fr)_76px_72px_92px] xl:grid-cols-[minmax(0,1fr)_84px_76px_88px_96px_96px]';

export function PostListHeader({ sort }: { sort: PostSort }) {
  const name = (label: string, key: PostSort | null, className?: string) => (
    <span className={cx('text-right', key === sort && 'text-fg', className)}>{label}</span>
  );
  // Every row says its own numbers in words, so screen readers skip this line.
  return (
    <div aria-hidden className={cx(COLUMNS, 'border-b border-line py-2 text-[11px] font-medium tracking-wide text-fg-4 uppercase')}>
      <span>Post</span>
      {name('Views', 'views')}
      {name('Likes', null, 'max-md:hidden')}
      {name('Comments', null, 'max-xl:hidden')}
      {name('Avg. watch', 'watch', 'max-xl:hidden')}
      {name('Engagement', 'engagement', 'max-md:hidden')}
    </div>
  );
}

export function PostRow({ item, sort }: { item: ListedPost; sort: PostSort }) {
  const { post, engagement, script, from } = item;
  const title = postTitle(post);
  // A post without a caption is already named after its kind and day.
  const about = [KIND_LABEL[post.kind], dayLabel(post.postedAt)].join(' · ');
  return (
    <li className="border-b border-line last:border-b-0">
      <a href={paths.post(post.id)} className={cx(COLUMNS, 'py-2.5 transition-colors hover:bg-hover focus-visible:outline-offset-[-2px]')}>
        <span className="flex min-w-0 items-center gap-3">
          <Cover url={post.thumbUrl} kind={post.kind} className="h-12 w-10 rounded-lg" />
          <span className="min-w-0">
            <span className="block truncate text-[13.5px] font-medium text-fg">{title}</span>
            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] text-fg-3 tabular-nums">
              <span className="truncate">
                {[about === title ? 'No caption' : about, from, post.gone && 'Removed from Instagram'].filter(Boolean).join(' · ')}
              </span>
              {script && (
                <span data-tip={`Script: ${script.title || 'Untitled'}`} className="inline-flex shrink-0 text-fg">
                  <FileText size={12} aria-hidden />
                  <span className="sr-only">, linked to a script</span>
                </span>
              )}
            </span>
          </span>
        </span>
        <span className="text-right">
          <Value shown={compactNumber(post.views)} known={post.views !== null} unit="views" className="font-medium" />
          <PhoneExtra item={item} sort={sort} />
        </span>
        <Value shown={compactNumber(post.likes)} known={post.likes !== null} unit="likes" className="max-md:hidden" />
        <Value shown={compactNumber(post.comments)} known={post.comments !== null} unit="comments" className="max-xl:hidden" />
        <Value shown={watchLabel(post.avgWatchMs)} known={post.avgWatchMs !== null} unit="average watch time" className="max-xl:hidden" />
        <Value shown={percentLabel(engagement)} known={engagement !== null} unit="engagement" className="max-md:hidden" />
      </a>
    </li>
  );
}

function Value({ shown, known, unit, className }: { shown: string; known: boolean; unit: string; className?: string }) {
  return (
    <span className={cx('block text-right text-[13px] tabular-nums', known ? 'text-fg' : 'text-fg-4', className)}>
      <span aria-hidden={!known}>{shown}</span>
      <span className="sr-only">{known ? ` ${unit}, ` : `No ${unit}, `}</span>
    </span>
  );
}

/** On a phone only views have a column, so the number the list is sorted by sits under them. */
function PhoneExtra({ item, sort }: { item: ListedPost; sort: PostSort }) {
  let text: ReactNode = null;
  if (sort === 'engagement' && item.engagement !== null) text = `${percentLabel(item.engagement)} engaged`;
  else if (sort === 'watch' && item.post.avgWatchMs !== null) text = `${watchLabel(item.post.avgWatchMs)} watched`;
  if (!text) return null;
  return <span className="mt-0.5 block text-[12px] text-fg-3 tabular-nums md:hidden">{text}</span>;
}
