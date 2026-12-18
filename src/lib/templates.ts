import type { DocKind, Platform, RichNode, Status } from './types';

/* Small builders for rich-text JSON. `hint` renders as faint ghost text in the
   editor while the paragraph is empty, so templates guide without clutter. */
const text = (value: string): RichNode => ({ type: 'text', text: value });
const p = (value = '', hint?: string): RichNode => ({
  type: 'paragraph',
  ...(hint ? { attrs: { hint } } : {}),
  ...(value ? { content: [text(value)] } : {}),
});
const hint = (value: string) => p('', value);
const h = (level: 1 | 2 | 3, value: string): RichNode => ({ type: 'heading', attrs: { level }, content: [text(value)] });
const item = (child: RichNode): RichNode => ({ type: 'listItem', content: [child] });
const bullets = (...children: RichNode[]): RichNode => ({ type: 'bulletList', content: children.map(item) });
const tasks = (...children: RichNode[]): RichNode => ({
  type: 'taskList',
  content: children.map((child) => ({ type: 'taskItem', attrs: { checked: false }, content: [child] })),
});
const hr = (): RichNode => ({ type: 'horizontalRule' });
const doc = (...content: RichNode[]): RichNode => ({ type: 'doc', content });

export type TemplateIcon = 'file' | 'clapperboard' | 'layers' | 'briefcase' | 'thread' | 'lightbulb' | 'note';

export interface Template {
  id: string;
  name: string;
  description: string;
  icon: TemplateIcon;
  kind: DocKind;
  status: Status;
  platforms: Platform[];
  /** Title prefilled for the new doc ('' leaves it empty). */
  title: string;
  build: () => RichNode;
}

export const TEMPLATES: Template[] = [
  {
    id: 'blank',
    name: 'Blank document',
    description: 'Start from an empty page.',
    icon: 'file',
    kind: 'content',
    status: 'drafting',
    platforms: [],
    title: '',
    build: () => doc(p()),
  },
  {
    id: 'short-video',
    name: 'Short-form script',
    description: 'Instagram Reels — hook, value, payoff, CTA and a shot list.',
    icon: 'clapperboard',
    kind: 'content',
    status: 'drafting',
    platforms: ['instagram'],
    title: '',
    build: () =>
      doc(
        h(2, 'Hook · 0–3s'),
        hint('The first line that stops the scroll — a bold claim, a question, or the result up front.'),
        h(2, 'Setup'),
        hint('Why should they care? Name the problem or the stakes in a line or two.'),
        h(2, 'Value'),
        bullets(hint('Point one'), hint('Point two'), hint('Point three')),
        h(2, 'Payoff'),
        hint('Deliver on the hook — the result, the “aha”, the proof.'),
        h(2, 'Call to action'),
        hint('Follow for part 2, comment a keyword, save this for later…'),
        hr(),
        h(3, 'Shot list'),
        tasks(hint('A-roll: talking head'), hint('B-roll'), hint('On-screen text')),
        h(3, 'Caption'),
        hint('Caption and hashtags'),
      ),
  },
  {
    id: 'carousel',
    name: 'Carousel',
    description: 'Slide-by-slide copy for Instagram or LinkedIn carousels.',
    icon: 'layers',
    kind: 'content',
    status: 'drafting',
    platforms: ['instagram', 'linkedin'],
    title: '',
    build: () =>
      doc(
        h(3, 'Slide 1 · Hook'),
        hint('A big promise in under eight words'),
        h(3, 'Slide 2'),
        hint('The problem or the context'),
        h(3, 'Slide 3'),
        p(),
        h(3, 'Slide 4'),
        p(),
        h(3, 'Slide 5'),
        p(),
        h(3, 'Slide 6'),
        hint('The key takeaway'),
        h(3, 'Slide 7 · CTA'),
        hint('Save it, share it, follow for more'),
        hr(),
        h(3, 'Caption'),
        hint('Caption and hashtags'),
      ),
  },
  {
    // The id stays 'linkedin' (it was the LinkedIn post template); it now serves every text post.
    id: 'linkedin',
    name: 'Text post',
    description: 'For LinkedIn, X or Skool: a hook, short lines, a takeaway and a question.',
    icon: 'briefcase',
    kind: 'content',
    status: 'drafting',
    platforms: [],
    title: '',
    build: () =>
      doc(
        hint('Hook line — earn the “…see more” click.'),
        p(),
        hint('Short lines. One idea per line.'),
        p(),
        hint('The lesson or the takeaway.'),
        p(),
        hint('Close with a question to start the conversation.'),
      ),
  },
  {
    id: 'thread',
    name: 'Thread',
    description: 'A numbered thread for X.',
    icon: 'thread',
    kind: 'content',
    status: 'drafting',
    platforms: ['x'],
    title: '',
    build: () =>
      doc(
        hint('1/ The hook — promise the payoff.'),
        hr(),
        hint('2/'),
        hr(),
        hint('3/'),
        hr(),
        hint('4/'),
        hr(),
        hint('5/ Recap and CTA — follow, or repost the first post.'),
      ),
  },
  {
    id: 'idea',
    name: 'Idea',
    description: 'Capture an idea fast: the angle, the format, references.',
    icon: 'lightbulb',
    kind: 'content',
    status: 'idea',
    platforms: [],
    title: '',
    build: () =>
      doc(
        h(2, 'The idea'),
        hint('One sentence. What is the post?'),
        h(2, 'Angle'),
        hint('Why you, why now? What makes it different?'),
        h(2, 'Format'),
        hint('Reel, carousel, thread, long-form…'),
        h(2, 'References'),
        bullets(hint('Links, screenshots, inspiration')),
      ),
  },
  {
    id: 'note',
    name: 'Note',
    description: 'Reference material kept out of the pipeline — strategy, voice, research.',
    icon: 'note',
    kind: 'note',
    status: 'drafting',
    platforms: [],
    title: '',
    build: () => doc(p()),
  },
];

export function getTemplate(id: string): Template {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}
