import { Extension, getSchema, type Editor } from '@tiptap/react';
import type { Schema } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import Typography from '@tiptap/extension-typography';
import Image from '@tiptap/extension-image';
import FileHandler from '@tiptap/extension-file-handler';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import type { Awareness } from 'y-protocols/awareness';
import type * as Y from 'yjs';
import { toast } from '../state/feedback';
import { fileToDataUrl } from './images';

/**
 * Template "ghost hints": a `hint` attribute on paragraphs, shown as faint
 * placeholder text while the paragraph is empty. Never part of the content.
 */
const ParagraphHint = Extension.create({
  name: 'paragraphHint',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph'],
        attributes: {
          hint: {
            default: null,
            keepOnSplit: false,
            parseHTML: (el) => el.getAttribute('data-hint'),
            renderHTML: (attrs) => (attrs.hint ? { 'data-hint': attrs.hint } : {}),
          },
        },
      },
    ];
  },
});

/** Editor-level shortcuts that need app context. */
function AppShortcuts(handlers: { onLink: () => boolean; onSave: () => boolean }) {
  return Extension.create({
    name: 'appShortcuts',
    addKeyboardShortcuts() {
      return {
        'Mod-k': () => handlers.onLink(),
        'Mod-s': () => handlers.onSave(),
      };
    },
  });
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

async function insertImages(editor: Editor, files: File[], pos?: number) {
  for (const file of files) {
    try {
      const src = await fileToDataUrl(file);
      const node = { type: 'image', attrs: { src, alt: file.name.replace(/\.[^.]+$/, '') } };
      if (pos === undefined) editor.chain().focus().insertContent(node).run();
      else editor.chain().focus().insertContentAt(pos, node).run();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not add that image', { tone: 'error' });
    }
  }
}

/** A live document (src/live): the text lives in `ydoc`, shared with everyone who has it open. */
export interface LiveBinding {
  ydoc: Y.Doc;
  awareness: Awareness;
  /** You, as the others see your cursor. */
  user: { id: string; name: string; color: string };
}

/**
 * The cursor plugin redraws everyone's cursors a moment after any of them moves,
 * your own included. A key pressed in that moment could be undone by the redraw,
 * so it isn't told; DocView draws them itself, at once, when someone else's moves.
 */
function withoutRedraws(awareness: Awareness): Awareness {
  const quiet = Object.create(awareness) as Awareness;
  quiet.on = ((name: 'change' | 'update', fn: () => void) => void (name !== 'change' && awareness.on(name, fn))) as Awareness['on'];
  quiet.off = ((name: 'change' | 'update', fn: () => void) => void (name !== 'change' && awareness.off(name, fn))) as Awareness['off'];
  return quiet;
}

/** A teammate's cursor: a thin line with their name on top, shown while they write (see `.live-caret` in index.css). */
function renderCaret(user: Record<string, unknown>): HTMLElement {
  const caret = document.createElement('span');
  caret.className = 'live-caret';
  caret.dataset.person = String(user.id ?? '');
  caret.dataset.active = '';
  caret.style.setProperty('--who', String(user.color ?? '#808080'));
  const label = document.createElement('span');
  label.className = 'live-caret-name';
  label.textContent = String(user.name ?? '');
  // Zero-width characters on both sides keep the line's height and the text cursor right.
  caret.append('\u2060', label, '\u2060');
  return caret;
}

export function buildExtensions(handlers: { onLink: () => boolean; onSave: () => boolean }, opts: { placeholder?: string; live?: LiveBinding } = {}) {
  const { live } = opts;
  return [
    StarterKit.configure({
      // A live document has its own undo, which only takes back your own typing.
      ...(live ? { undoRedo: false as const } : {}),
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https', HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' } },
      dropcursor: { color: 'var(--fg-2)', width: 2 },
    }),
    ParagraphHint,
    Placeholder.configure({
      showOnlyCurrent: false,
      includeChildren: true,
      placeholder: ({ editor, node }) => {
        if (node.type.name === 'paragraph' && typeof node.attrs.hint === 'string' && node.attrs.hint) return node.attrs.hint;
        if (editor.isEmpty) return opts.placeholder ?? 'Start writing…';
        if (node.type.name === 'heading') return 'Heading';
        return '';
      },
    }),
    Highlight,
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Typography.configure({
      copyright: false,
      trademark: false,
      servicemark: false,
      registeredTrademark: false,
      oneHalf: false,
      oneQuarter: false,
      threeQuarters: false,
      plusMinus: false,
      notEqual: false,
      laquo: false,
      raquo: false,
      multiplication: false,
      superscriptTwo: false,
      superscriptThree: false,
    }),
    Image.configure({ allowBase64: true, inline: false }),
    FileHandler.configure({
      allowedMimeTypes: IMAGE_TYPES,
      onPaste: (editor, files) => void insertImages(editor, files),
      onDrop: (editor, files, pos) => void insertImages(editor, files, pos),
    }),
    AppShortcuts(handlers),
    ...(live
      ? [
          Collaboration.configure({ document: live.ydoc }),
          CollaborationCaret.configure({
            provider: { awareness: withoutRedraws(live.awareness) },
            user: live.user,
            render: renderCaret,
            selectionRender: (user) => ({ class: 'live-selection', style: `--who: ${user.color}` }),
          }),
        ]
      : []),
  ];
}

let schema: Schema | null = null;

/** The documents' schema, for reading stored text without an editor. */
export function docSchema(): Schema {
  schema ??= getSchema(buildExtensions({ onLink: () => false, onSave: () => false }));
  return schema;
}

export { IMAGE_TYPES, insertImages };
