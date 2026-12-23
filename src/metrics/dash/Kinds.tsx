import { useMemo } from 'react';
import { SplitBar } from '../charts/SplitBar';
import { byKind, interactionMix, MIX_LABEL, type KindRow, type MixKey } from '../dashboard';
import { compactNumber, fullNumber, percentLabel } from '../numbers';
import type { IgKind, IgPost } from '../types';
import { Bars, Plain, Section } from './parts';

const KINDS: Record<IgKind, string> = { reel: 'Reels', carousel: 'Carousels', image: 'Images', video: 'Videos' };

/** In the bar's order: only neighbours need to stay well apart. */
const MIX_COLOR: Record<MixKey, string> = { likes: 'var(--viz-1)', comments: 'var(--viz-2)', shares: 'var(--viz-3)', saves: 'var(--viz-4)', reposts: 'var(--viz-5)' };

const about = (r: KindRow) => [`${r.posts} post${r.posts === 1 ? '' : 's'}`, r.engagement !== null && `${percentLabel(r.engagement)} engagement`].filter(Boolean).join(' · ');

/** Which kind of post does best on average. */
export function Kinds({ posts }: { posts: IgPost[] }) {
  const rows = useMemo(() => byKind(posts), [posts]);
  const [only] = rows;
  return (
    <Section id="dash-kinds" title="By kind of post" about={rows.length > 1 ? 'Average views per post' : undefined}>
      {rows.length === 1 ? (
        // One bar has nothing to be compared with, so it is a sentence.
        <Plain>
          All {only.posts} are {KINDS[only.kind].toLowerCase()}
          {only.views !== null && `, with ${compactNumber(only.views)} views on average`}. Another kind shows up here next to them.
        </Plain>
      ) : (
        <Bars
          label="Average views per post, by kind"
          rows={rows.map((r) => ({ key: r.kind, name: KINDS[r.kind], value: r.views ?? 0, valueLabel: r.views === null ? 'No views yet' : compactNumber(r.views), hint: about(r) }))}
        />
      )}
    </Section>
  );
}

/** What people do with the posts: likes, comments, shares, saves and reposts as parts of a whole. */
export function Mix({ posts }: { posts: IgPost[] }) {
  const mix = useMemo(() => interactionMix(posts), [posts]);
  const all = mix.reduce((n, m) => n + m.count, 0);
  return (
    <Section id="dash-mix" title="What people do" about={all ? `${fullNumber(all)} interaction${all === 1 ? '' : 's'} on these posts` : undefined}>
      {mix.length ? (
        <SplitBar label="What people do with these posts" parts={mix.map((m) => ({ key: m.key, name: MIX_LABEL[m.key], value: m.count, valueLabel: percentLabel(m.share), color: MIX_COLOR[m.key] }))} />
      ) : (
        <Plain>Nobody has liked, commented, shared or saved these posts yet.</Plain>
      )}
    </Section>
  );
}
