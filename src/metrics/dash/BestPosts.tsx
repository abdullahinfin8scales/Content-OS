import { useMemo } from 'react';
import { Button, cx } from '../../components/ui/Button';
import { paths } from '../../lib/router';
import { Segmented } from '../charts/Segmented';
import { postValue, RANGES, topPosts, type Range } from '../dashboard';
import { compactNumber, KIND_LABEL, percentLabel, postTitle, watchLabel } from '../numbers';
import { Cover } from '../parts';
import { dayLabel } from '../scale';
import type { IgPost } from '../types';
import { FIGURE, Plain, Section } from './parts';
import type { Sort } from './prefs';
import { lengthOf } from './readings';

type Value = number | null;

/** Each way to rank: its name on the switch, how a post's number reads, and what to say when all are 0. */
export const RANKS: Record<Sort, { label: string; show: (n: Value) => string; unit: (n: Value) => string; none: string }> = {
  views: { label: 'Views', show: compactNumber, unit: (n) => (n === 1 ? 'view' : 'views'), none: 'None of these posts has been seen yet.' },
  engagement: { label: 'Engagement', show: percentLabel, unit: () => 'engagement', none: 'Nobody has liked, commented on, shared or saved these posts yet.' },
  shares: { label: 'Shares', show: compactNumber, unit: (n) => (n === 1 ? 'share' : 'shares'), none: 'None of these posts has been shared yet.' },
  saves: { label: 'Saves', show: compactNumber, unit: (n) => (n === 1 ? 'save' : 'saves'), none: 'None of these posts has been saved yet.' },
  watch: { label: 'Watch time', show: watchLabel, unit: () => 'watched on average', none: 'None of these posts has been watched yet.' },
};

/**
 * The best posts, and what they are ranked by. One post is always shown, with its
 * views: there is nothing to rank, and it must not vanish because it has no watch
 * time. A post with 0 saves isn't among the best by saves.
 */
export function bestOf(posts: IgPost[], sort: Sort, limit?: number): { by: Sort; top: { post: IgPost; value: Value }[] } {
  if (posts.length === 1) return { by: 'views', top: [{ post: posts[0], value: postValue(posts[0], 'views') }] };
  return { by: sort, top: topPosts(posts, sort, limit).filter((t) => t.value > 0) };
}

const OPTIONS = (Object.keys(RANKS) as Sort[]).map((value) => ({ value, label: RANKS[value].label }));

/** The posts of the period that did best by one number. Each opens its page. */
export function BestPosts({ posts, range, sort, onSort, longer, onLonger }: { posts: IgPost[]; range: Range; sort: Sort; onSort: (s: Sort) => void; longer: Range | null; onLonger: (r: Range) => void }) {
  const { by, top } = useMemo(() => bestOf(posts, sort), [posts, sort]);
  const rank = RANKS[by];
  if (!posts.length) {
    return (
      <Section id="dash-best" title="Best posts">
        <Plain
          action={
            longer && (
              <Button size="sm" onClick={() => onLonger(longer)}>
                {RANGES.find((r) => r.days === longer)!.long}
              </Button>
            )
          }
        >
          Nothing was posted in the last {lengthOf(range)}.
        </Plain>
      </Section>
    );
  }
  return (
    <Section
      id="dash-best"
      title={posts.length === 1 ? 'Latest post' : 'Best posts'}
      about={posts.length === 1 ? `The only one posted in the last ${lengthOf(range)}` : `Of the ${posts.length} posted in the last ${lengthOf(range)}`}
      action={posts.length > 1 && <Segmented size="sm" label="Rank by" value={sort} options={OPTIONS} onChange={onSort} />}
    >
      {top.length ? (
        // Phone: rows with a small cover. Wider: the covers side by side, best on the left.
        <ol aria-label={`Best posts by ${rank.label.toLowerCase()}`} className="grid grid-cols-1 gap-x-5 gap-y-1 @2xl:grid-cols-5 @2xl:gap-y-6">
          {top.map(({ post, value }) => {
            const title = postTitle(post);
            const about = `${KIND_LABEL[post.kind]} · ${dayLabel(post.postedAt)}`;
            return (
              <li key={post.id} className="min-w-0">
                <a href={paths.post(post.id)} className="group -mx-2 flex items-center gap-3.5 rounded-xl p-2 transition-colors hover:bg-hover @2xl:mx-0 @2xl:block @2xl:p-0 @2xl:hover:bg-transparent">
                  <Cover url={post.thumbUrl} kind={post.kind} glyph={20} className="aspect-[4/5] w-16 rounded-xl transition-colors group-hover:border-fg-4 @2xl:w-full" />
                  <span className="block min-w-0 flex-1 @2xl:mt-3">
                    <span className="block text-fg">
                      <span className={cx('text-[20px] leading-none', FIGURE)}>{rank.show(value)}</span>
                      <span className="text-[13px]"> {rank.unit(value)}</span>
                    </span>
                    <span className="mt-1 line-clamp-2 text-[13px] leading-snug break-words text-fg underline-offset-2 group-hover:underline">{title}</span>
                    {/* A post without a caption is already named after its kind and day. */}
                    {about !== title && <span className="mt-1 block text-[12px] text-fg-3">{about}</span>}
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      ) : (
        <Plain>
          {posts.some((p) => postValue(p, by) !== null)
            ? rank.none
            : by === 'watch'
              ? 'None of these posts has a watch time. Instagram gives it for reels only.'
              : `Instagram gave no ${rank.label.toLowerCase()} for these posts.`}
        </Plain>
      )}
    </Section>
  );
}
