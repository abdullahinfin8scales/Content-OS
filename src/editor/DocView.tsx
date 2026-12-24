import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { yCursorPluginKey, yUndoPluginKey } from '@tiptap/y-tiptap';
import {
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  CopyPlus,
  Ellipsis,
  FileDown,
  FileText,
  FolderInput,
  History,
  Maximize2,
  Minimize2,
  PanelRight,
  Pin,
  PinOff,
  Presentation,
  Plus,
  Printer,
  Spool,
  StickyNote,
  Trash,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { MOD } from '../components/sidebar/Sidebar';
import { nextPostMenu } from '../components/itemMenus';
import { TopBar, type Crumb } from '../components/TopBar';
import { PlatformStack, SpaceGlyph, StatusPill } from '../components/ui/Badges';
import { Button, cx, IconButton } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { countChars, countWords, emptyDoc, formatDuration, spokenSeconds, toMarkdown, toPlainText } from '../lib/content';
import { formatDate, formatTime } from '../lib/dates';
import { IS_PREVIEW, SYNC_ENABLED } from '../lib/env';
import { platformInfo } from '../lib/platforms';
import { SAVE_EVENT } from '../lib/events';
import { navigate, paths } from '../lib/router';
import { useMediaQuery } from '../lib/useMediaQuery';
import { folderChain } from '../lib/tree';
import { displayName, type Doc, type ID } from '../lib/types';
import { dayLabel, timeLabel, type DocVersion, type VersionText } from '../lib/versions';
import { colorOf, writingLabel } from '../live/people';
import { docRoom } from '../live/room';
import { LiveSession } from '../live/session';
import { forgetUnsaved, keepUnsaved } from '../live/unsaved';
import { parse } from '../live/ydoc';
import { useAuth } from '../state/auth';
import { copyToClipboard, downloadFile, duplicateDoc, rememberLocation, safeFileName, trashItem } from '../state/actions';
import { openMenu, toast, type MenuItem } from '../state/feedback';
import { db, repo } from '../state/repo';
import { useSettings } from '../state/settings';
import { syncSoon, uploaded } from '../state/sync';
import { useTeam } from '../state/team';
import { useUI } from '../state/ui';
import { keepVersion } from '../state/versions';
import { threadOf, useWorkspace, type Workspace } from '../state/workspace';
import { DetailsPanel, type LiveStats } from './DetailsPanel';
import { buildExtensions, docSchema } from './extensions';
import { LinkPopover } from './LinkPopover';
import { LivePeople, usePeople } from './LivePeople';
import { Teleprompter } from './Teleprompter';
import { Toolbar } from './Toolbar';
import { VersionHistory } from './VersionHistory';

export default function DocView({ id }: { id: ID }) {
  const ws = useWorkspace();
  const doc = ws.docById.get(id);

  if (!doc || (!doc.deletedAt && !ws.spaceById.get(doc.spaceId))) {
    return (
      <>
        <TopBar crumbs={[{ label: 'Not found' }]} />
        <EmptyState
          title="This document doesn’t exist"
          body="It may have been deleted permanently, or the link is wrong."
          action={<Button onClick={() => navigate(paths.content())}>Go to Content OS</Button>}
        />
      </>
    );
  }
  if (doc.deletedAt) {
    return (
      <>
        <TopBar crumbs={[{ label: doc.title || 'Untitled' }]} />
        <EmptyState
          icon={<Trash size={26} />}
          title="This document is in the Trash"
          body={ws.canEdit(doc.spaceId) ? 'Restore it to keep editing.' : 'Its space is view only for you, so only its owner can restore it.'}
          action={
            <div className="flex gap-2">
              <Button onClick={() => navigate(paths.trash())}>Open Trash</Button>
              {ws.canEdit(doc.spaceId) && (
                <Button variant="primary" icon={<ArchiveRestore size={15} />} onClick={() => void repo.restore('doc', doc.id)}>
                  Restore
                </Button>
              )}
            </div>
          }
        />
      </>
    );
  }
  return <DocLoader key={doc.id} doc={doc} ws={ws} />;
}

function crumbsFor(ws: Workspace, doc: Doc): Crumb[] {
  const space = ws.spaceById.get(doc.spaceId);
  const chain = folderChain(ws.folderById, doc.folderId);
  return [
    ...(space ? [{ label: space.name, href: paths.space(space.id), icon: <SpaceGlyph space={space} size="sm" /> }] : []),
    ...chain.map((f) => ({ label: f.name, href: paths.folder(f.id) })),
    { label: doc.title || 'Untitled' },
  ];
}

/** You, as others in the document see you: your team name and your colour. */
function useMyself(): { uid: string; name: string; color: string } {
  const user = useAuth((s) => s.user);
  const team = useTeam((s) => s.teammates);
  const localName = useSettings((s) => s.displayName);
  const uid = user?.id ?? 'local';
  const mine = team.find((t) => t.id === uid);
  const name = displayName({ name: mine?.name || localName, email: user?.email });
  const color = colorOf(uid, team);
  return useMemo(() => ({ uid, name, color }), [uid, name, color]);
}

function DocLoader({ doc, ws }: { doc: Doc; ws: Workspace }) {
  const [session, setSession] = useState<LiveSession | null>(null);
  const editable = ws.canEdit(doc.spaceId);
  const me = useMyself();
  const owner = ws.ownerOf(doc.spaceId);
  const ownerId = owner === 'me' ? me.uid : owner;

  useEffect(() => {
    let alive = true;
    let opened: LiveSession | null = null;
    void repo.getContent(doc.id).then((c) => {
      if (!alive) return;
      opened = new LiveSession(docSchema(), c ?? { json: emptyDoc() }, me, editable);
      if (SYNC_ENABLED && me.uid !== 'local') opened.connect(docRoom(ownerId, doc.id));
      setSession(opened);
    });
    return () => {
      alive = false;
      opened?.destroy();
    };
    // Name, colour and access are kept up to date below, without reopening the document.
  }, [doc.id, ownerId, me.uid]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => session?.setMe(me), [session, me]);
  useEffect(() => session?.setCanEdit(editable), [session, editable]);

  useEffect(() => {
    rememberLocation({ spaceId: doc.spaceId, folderId: doc.folderId }, ws);
  }, [doc.spaceId, doc.folderId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!session) {
    return (
      <>
        <TopBar crumbs={crumbsFor(ws, doc)} />
        <div className="mx-auto w-full max-w-[760px] px-6 pt-20">
          <div className="h-10 w-2/3 animate-pulse rounded-lg bg-hover" />
          <div className="mt-8 space-y-3">
            {[90, 75, 82, 60].map((w) => (
              <div key={w} className="h-4 animate-pulse rounded bg-hover" style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      </>
    );
  }
  return <DocEditor key={session.id} doc={doc} ws={ws} session={session} />;
}

type SaveState = 'saved' | 'saving' | 'unsaved';

function computeStats(editor: Editor): Pick<LiveStats, 'words' | 'chars'> {
  const text = toPlainText(editor.getJSON());
  return { words: countWords(text), chars: countChars(text) };
}

function selectionStats(editor: Editor): Pick<LiveStats, 'selWords' | 'selChars'> {
  const { from, to, empty } = editor.state.selection;
  if (empty) return { selWords: 0, selChars: 0 };
  const text = editor.state.doc.textBetween(from, to, '\n', ' ');
  return { selWords: countWords(text), selChars: countChars(text) };
}

function DocEditor({ doc, ws, session }: { doc: Doc; ws: Workspace; session: LiveSession }) {
  const detailsOpen = useUI((s) => s.detailsOpen);
  const focusMode = useUI((s) => s.focusMode);
  const setUI = useUI((s) => s.set);
  const wpm = useSettings((s) => s.wpm);
  // A teammate's space shared with you as view only: read, copy and present, never write.
  const editable = ws.canEdit(doc.spaceId);
  const share = ws.shares.get(doc.spaceId);

  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [stats, setStats] = useState<LiveStats>({ words: doc.wordCount, chars: doc.charCount, selWords: 0, selChars: 0 });
  const [linkAt, setLinkAt] = useState<{ left: number; top: number } | null>(null);
  const [prompterHtml, setPrompterHtml] = useState<string | null>(null);
  // Wide screens dock the panel (remembered); narrow screens overlay it on demand.
  const wide = useMediaQuery('(min-width: 1280px)');
  const [overlayDetails, setOverlayDetails] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const userId = useAuth((s) => s.user?.id);
  const owner = ws.ownerOf(doc.spaceId);
  const ownerId = owner === 'me' ? userId : owner;
  // The database keeps the versions, for whoever can edit the document.
  const hasHistory = SYNC_ENABLED && !!userId && !!ownerId && editable;

  const docId = doc.id;
  const pending = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const statsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const editorRef = useRef<Editor | null>(null);
  /** Goes up when the document continues on another history: the editor is rebuilt on it. */
  const [version, setVersion] = useState(0);
  /** Where the cursor was in the editor being replaced. */
  const caret = useRef<{ from: number; to: number; focused: boolean } | null>(null);
  const people = usePeople(session);

  const flush = useCallback(async () => {
    clearTimeout(saveTimer.current);
    const editor = editorRef.current;
    if (!pending.current || !editor) return;
    pending.current = false;
    setSaveState('saving');
    try {
      await repo.saveContent(docId, editor.getJSON(), session.snapshot());
      if (!pending.current) forgetUnsaved(docId);
      setSaveState(pending.current ? 'unsaved' : 'saved');
    } catch (err) {
      console.error(err);
      pending.current = true;
      setSaveState('unsaved');
      toast('Couldn’t save — your browser storage may be full', { tone: 'error' });
    }
  }, [docId, session]);

  const openLinkAtSelection = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return false;
    const { from } = editor.state.selection;
    const coords = editor.view.coordsAtPos(from);
    setLinkAt({ left: coords.left, top: coords.bottom + 8 });
    return true;
  }, []);

  const handlers = useRef<{ onLink: () => boolean; onSave: () => boolean }>({ onLink: () => false, onSave: () => false });
  handlers.current = {
    onLink: () => {
      const editor = editorRef.current;
      // With nothing selected, ⌘K stays the global search shortcut.
      if (!editor || (editor.state.selection.empty && !editor.isActive('link'))) return false;
      return openLinkAtSelection();
    },
    onSave: () => {
      void flush();
      return true;
    },
  };

  const extensions = useMemo(
    () =>
      buildExtensions(
        { onLink: () => handlers.current.onLink(), onSave: () => handlers.current.onSave() },
        { live: { ydoc: session.ydoc, awareness: session.awareness, user: session.user } },
      ),
    [session, version], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const editor = useEditor({
    extensions, // the text comes from the live document in here
    editable,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { spellcheck: 'true', 'aria-label': 'Document body', class: 'ProseMirror' },
      // ⌘C gives one line per paragraph (ProseMirror's default doubles them),
      // so copied captions paste into social apps exactly as written.
      clipboardTextSerializer: (slice) => toPlainText({ type: 'doc', content: slice.content.toJSON() ?? [] }),
    },
    onUpdate: () => {
      if (!statsTimer.current) {
        statsTimer.current = setTimeout(() => {
          statsTimer.current = undefined;
          if (editorRef.current) setStats((s) => ({ ...s, ...computeStats(editorRef.current!) }));
        }, 250);
      }
    },
    onSelectionUpdate: ({ editor: e }) => setStats((s) => ({ ...s, ...selectionStats(e) })),
  }, [extensions]);
  editorRef.current = editor;

  useEffect(() => {
    let checkTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = [
      session.on('edit', () => {
        pending.current = true;
        setSaveState('unsaved');
        clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => void flush(), 700);
      }),
      // Someone else typed. They save it themselves; if that hasn't arrived a few
      // seconds after they stop (they closed the page, or went offline), save it here.
      session.on('remote', () => {
        clearTimeout(checkTimer);
        checkTimer = setTimeout(async () => {
          if (pending.current || !(await repo.canEditDoc(docId)) || session.savedIn(await repo.getContent(docId))) return;
          pending.current = true;
          void flush();
        }, 5000 + Math.random() * 3000);
      }),
      session.on('heavy', () => void flush().then(syncSoon)),
      // A key you just pressed may have moved the cursor on screen a moment before the
      // editor hears of it; it must know before their change redraws the text, or your
      // cursor would jump back.
      session.on('incoming', () => {
        const e = editorRef.current;
        if (e && !e.isDestroyed && !e.view.composing) (e.view as unknown as { domObserver: { flush: () => void } }).domObserver.flush();
      }),
      session.on('doc', () => {
        const e = editorRef.current;
        if (e && !e.isDestroyed) caret.current = { from: e.state.selection.from, to: e.state.selection.to, focused: e.isFocused };
        setVersion((v) => v + 1);
      }),
      session.on('cursors', () => {
        const e = editorRef.current;
        if (!e || e.isDestroyed) return;
        try {
          e.view.dispatch(e.state.tr.setMeta(yCursorPluginKey, { awarenessUpdated: true }));
        } catch (err) {
          if (!(err instanceof RangeError)) throw err; // a cursor in text that hasn't arrived yet; the next move draws it
        }
      }),
      // Their name shows on their cursor while they write, then fades (see `.live-caret-name`).
      session.on('active', (id) => {
        for (const el of document.querySelectorAll(`.live-caret[data-person="${id}"]`)) for (const a of el.getAnimations({ subtree: true })) a.currentTime = 0;
      }),
    ];
    return () => {
      clearTimeout(checkTimer);
      for (const f of stop) f();
    };
  }, [session, docId, flush]);

  // A rebuilt editor gets the cursor of the one it replaced.
  useEffect(() => {
    const at = caret.current;
    if (!editor || !at) return;
    caret.current = null;
    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection({ from: Math.min(at.from, end), to: Math.min(at.to, end) });
    if (at.focused) editor.view.focus();
  }, [editor]);

  // Accurate counts once the editor has parsed the content.
  useEffect(() => {
    if (editor) setStats((s) => ({ ...s, ...computeStats(editor) }));
  }, [editor]);

  // Access can change while the page is open (the owner switches you to view only).
  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);
  }, [editor, editable]);

  // The saved copy changed (another device, or a teammate's save arriving by sync):
  // merge it in. This also covers anything a live message missed.
  const stored = useLiveQuery(() => db.contents.get(docId), [docId]);
  useEffect(() => {
    if (stored) session.takeStored(stored, pending.current);
  }, [session, stored]);

  // Save on leave, tab hide and explicit ⌘S from anywhere on the page.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    const onSave = () => void flush();
    const onClose = () => {
      // The page may be gone before the save finishes (see src/live/unsaved.ts).
      if (pending.current) keepUnsaved(docId, session.snapshot());
      void flush();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onClose);
    window.addEventListener(SAVE_EVENT, onSave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onClose);
      window.removeEventListener(SAVE_EVENT, onSave);
      clearTimeout(statsTimer.current);
      void flush();
    };
  }, [flush, docId, session]);

  // Leaving the page always exits focus mode.
  useEffect(() => () => useUI.getState().set({ focusMode: false }), []);

  const title = useRef(doc.title);
  title.current = doc.title;
  const now = (): VersionText => ({ title: title.current, json: editorRef.current!.getJSON() });

  /** Puts a text and title in place of the ones here, as an ordinary edit: it is saved, and reaches everyone in the document. */
  const putBack = (v: VersionText): boolean => {
    const e = editorRef.current;
    if (!e || e.isDestroyed) return false;
    yUndoPluginKey.getState(e.state)?.undoManager.stopCapturing(); // Ctrl+Z takes back this alone, not the typing before it
    e.commands.setContent(parse(docSchema(), v.json).toJSON());
    if (v.title !== title.current) {
      session.sendTitle(v.title);
      void repo.updateDoc(docId, { title: v.title });
    }
    return true;
  };

  const restoreVersion = async (v: VersionText, from: DocVersion) => {
    // First what is on this screen now, teammates' last words included, becomes a version of its own.
    pending.current = true;
    await flush();
    if (pending.current || !(await uploaded([`doc:${docId}`, `content:${docId}`]))) {
      throw new Error('Nothing was changed: what you have now couldn’t be saved to the cloud first. Check the connection and try again.');
    }
    await keepVersion(ownerId!, docId);
    const before = now();
    putBack(v);
    await flush();
    toast(`Restored the version from ${dayLabel(from.editedAt).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())}, ${timeLabel(from.editedAt)}`, {
      tone: 'success',
      action: { label: 'Undo', run: () => void (putBack(before) || toast('Open the document again: what you had is the newest one in its version history')) },
    });
  };

  const plainText = () => (editor ? toPlainText(editor.getJSON()) : '');

  // Downloads and printing are blocked inside the claude.ai preview frame.
  const fileItems: MenuItem[] = IS_PREVIEW
    ? []
    : [
        { type: 'separator' },
        {
          label: 'Download .md',
          icon: <FileDown size={15} />,
          onSelect: () => downloadFile(`${safeFileName(doc.title)}.md`, toMarkdown(editor?.getJSON(), doc, (id) => platformInfo(ws.platforms, id).name), 'text/markdown;charset=utf-8'),
        },
        {
          label: 'Download .txt',
          icon: <FileDown size={15} />,
          onSelect: () => downloadFile(`${safeFileName(doc.title)}.txt`, (doc.title ? doc.title + '\n\n' : '') + plainText() + '\n'),
        },
        { label: 'Print / Save as PDF', icon: <Printer size={15} />, onSelect: () => window.print() },
      ];

  const copyItems: MenuItem[] = [
    { label: 'Copy as plain text', icon: <ClipboardCopy size={15} />, onSelect: () => void copyToClipboard(plainText(), 'Copied as plain text — ready to paste') },
    {
      label: 'Copy as Markdown',
      icon: <FileText size={15} />,
      onSelect: () => void copyToClipboard(toMarkdown(editor?.getJSON()), 'Copied as Markdown'),
    },
    ...fileItems,
  ];
  const moreMenu = (): MenuItem[] => (!editable ? copyItems : [
    ...copyItems,
    { type: 'separator' as const },
    {
      label: doc.pinned ? 'Unpin from Home' : 'Pin to Home',
      icon: doc.pinned ? <PinOff size={15} /> : <Pin size={15} />,
      onSelect: () => void repo.updateDoc(doc.id, { pinned: !doc.pinned }),
    },
    {
      label: 'Duplicate',
      icon: <CopyPlus size={15} />,
      onSelect: async () => {
        await flush();
        void duplicateDoc(doc.id);
      },
    },
    { label: 'Move to…', icon: <FolderInput size={15} />, onSelect: () => setUI({ moveItem: { kind: 'doc', id: doc.id } }) },
    ...(hasHistory ? [{ label: 'Version history', icon: <History size={15} />, onSelect: () => setHistoryOpen(true) }] : []),
    { type: 'separator' as const },
    { label: 'Delete', icon: <Trash size={15} />, danger: true, onSelect: () => void trashItem('doc', doc.id, ws) },
  ]);

  const openPrompter = async () => {
    if (!editor) return;
    await flush();
    if (!plainText().trim()) {
      toast('Write something first — the teleprompter reads this document');
      return;
    }
    setPrompterHtml(editor.getHTML());
  };

  const showDetails = !focusMode && (wide ? detailsOpen : overlayDetails);
  const setDetails = (open: boolean) => (wide ? setUI({ detailsOpen: open }) : setOverlayDetails(open));

  return (
    <div className="flex min-h-0 flex-1 print:block">
      <div className="relative flex min-w-0 flex-1 flex-col print:block">
        <TopBar
          crumbs={focusMode ? [] : crumbsFor(ws, doc)}
          actions={
            <>
              <LivePeople people={people} />
              <IconButton label={focusMode ? 'Exit focus mode' : 'Focus mode'} shortcut={`${MOD} ⇧ F`} active={focusMode} onClick={() => setUI({ focusMode: !focusMode })}>
                {focusMode ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </IconButton>
              <IconButton label="Teleprompter" onClick={() => void openPrompter()}>
                <Presentation size={16} />
              </IconButton>
              <IconButton label="Copy as plain text" className="max-sm:hidden" onClick={() => void copyToClipboard(plainText(), 'Copied as plain text — ready to paste')}>
                <ClipboardCopy size={16} />
              </IconButton>
              <IconButton label="More" onClick={(e) => openMenu(e.currentTarget, moreMenu(), { align: 'end', minWidth: 220 })}>
                <Ellipsis size={16} />
              </IconButton>
              {!focusMode && (
                <IconButton label={showDetails ? 'Hide details' : 'Show details'} active={showDetails} onClick={() => setDetails(!showDetails)}>
                  <PanelRight size={16} />
                </IconButton>
              )}
            </>
          }
        />
        {editor && editable && <Toolbar editor={editor} subtle={focusMode} onLink={(el) => {
          const r = el.getBoundingClientRect();
          setLinkAt({ left: r.left, top: r.bottom + 8 });
        }} />}
        <div
          data-print-scroll
          className="min-h-0 flex-1 overflow-y-auto canvas-glow print:overflow-visible"
          onMouseDown={(e) => {
            // Clicking the empty canvas below the text puts the caret at the end.
            if (e.target === e.currentTarget && editor && editable) {
              e.preventDefault();
              editor.commands.focus('end');
            }
          }}
        >
          <div
            data-print-page
            className={cx(
              'mx-auto w-full px-5 pt-8 pb-16 sm:px-10 sm:pt-12',
              focusMode ? 'max-w-[760px]' : 'max-w-[860px] lg:mt-8 lg:mb-24 lg:rounded-[22px] lg:border lg:border-line lg:bg-raised lg:px-16 lg:pt-14 lg:shadow-card',
            )}
          >
            {!focusMode && <ThreadBar doc={doc} ws={ws} />}
            {!focusMode && <MetaChips doc={doc} ws={ws} onOpen={() => setDetails(true)} />}
            <TitleField doc={doc} editor={editor} readOnly={!editable} session={session} />
            <div className="prose-editor mt-6" data-font={doc.font}>
              {editor && <EditorContent editor={editor} />}
            </div>
          </div>
        </div>
        <StatusBar stats={stats} wpm={wpm} save={saveState} writing={writingLabel(people.filter((p) => p.writing).map((p) => p.name))} note={share ? (editable ? `Shared by ${share.ownerName}` : `View only · shared by ${share.ownerName}`) : undefined} readOnly={!editable} />
      </div>

      {showDetails && (
        <>
          <div className="fixed inset-0 z-20 bg-black/40 xl:hidden" data-print-hide onClick={() => setDetails(false)} />
          <DetailsPanel doc={doc} ws={ws} stats={stats} onClose={() => setDetails(false)} />
        </>
      )}
      {historyOpen && hasHistory && editor && (
        <VersionHistory doc={doc} ownerId={ownerId} me={userId} current={now} onRestore={restoreVersion} onClose={() => setHistoryOpen(false)} />
      )}
      {linkAt && editor && <LinkPopover editor={editor} at={linkAt} onClose={() => setLinkAt(null)} />}
      {prompterHtml !== null && <Teleprompter title={doc.title} html={prompterHtml} onClose={() => setPrompterHtml(null)} />}
    </div>
  );
}

/** Shown on posts inside a thread: where this post sits, with previous/next. */
function ThreadBar({ doc, ws }: { doc: Doc; ws: Workspace }) {
  const place = threadOf(ws, doc);
  if (!place) return null;
  const { thread, posts, index } = place;
  const prev = posts[index - 1];
  const next = posts[index + 1];
  return (
    <div data-print-hide className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-2 rounded-xl border border-line bg-sunken py-1.5 pr-1.5 pl-3 text-[12.5px]">
      <Spool size={14} className="shrink-0 text-fg-3" />
      <a href={paths.folder(thread.id)} className="min-w-0 truncate font-medium text-fg hover:underline">
        {thread.name}
      </a>
      <span className="shrink-0 text-fg-4 tabular-nums">
        · Post {index + 1} of {posts.length}
      </span>
      <span className="flex-1" />
      <IconButton label="Go to previous post" size="sm" disabled={!prev} onClick={() => prev && navigate(paths.doc(prev.id))}>
        <ChevronLeft size={15} />
      </IconButton>
      <IconButton label="Go to next post" size="sm" disabled={!next} onClick={() => next && navigate(paths.doc(next.id))}>
        <ChevronRight size={15} />
      </IconButton>
      {ws.canEdit(doc.spaceId) && (
        <Button size="sm" icon={<Plus size={14} />} onClick={(e) => openMenu(e.currentTarget, nextPostMenu(ws, doc), { align: 'end' })}>
          Add post
        </Button>
      )}
    </div>
  );
}

function MetaChips({ doc, ws, onOpen }: { doc: Doc; ws: Workspace; onOpen: () => void }) {
  const chip = 'inline-flex h-7 items-center gap-1.5 rounded-full border border-line px-2.5 text-[12px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg';
  return (
    <div className="mb-5 flex flex-wrap items-center gap-1.5" data-print-hide>
      {doc.kind === 'content' ? (
        <button onClick={onOpen} className="rounded-full">
          <StatusPill status={doc.status} />
        </button>
      ) : (
        <button onClick={onOpen} className={chip}>
          <StickyNote size={12} /> Note
        </button>
      )}
      {doc.kind === 'content' && doc.platforms.length > 0 && (
        <button onClick={onOpen} className={chip}>
          <PlatformStack platforms={doc.platforms} size={12} max={7} className="text-current" />
        </button>
      )}
      {doc.kind === 'content' && doc.publishDate && (
        <button onClick={onOpen} className={chip}>
          {formatDate(doc.publishDate, { weekday: true })}
          {doc.publishTime && ` · ${formatTime(doc.publishTime)}`}
        </button>
      )}
      {doc.tags.slice(0, 4).map((t) => (
        <button key={t} onClick={onOpen} className={chip}>
          #{t}
        </button>
      ))}
      {doc.kind === 'content' && !doc.platforms.length && !doc.publishDate && ws.canEdit(doc.spaceId) && (
        <button onClick={onOpen} className={cx(chip, 'border-dashed')}>
          Add platforms & date
        </button>
      )}
      {doc.kind === 'content' && !threadOf(ws, doc) && ws.canEdit(doc.spaceId) && (
        <button
          onClick={(e) => openMenu(e.currentTarget, nextPostMenu(ws, doc))}
          className={cx(chip, 'border-dashed')}
          data-tip="Add or connect a post after this one"
        >
          <Spool size={12} /> Start a thread
        </button>
      )}
    </div>
  );
}

/**
 * Moves the caret from the title into the body. Enter lands on the first
 * writable line: past leading headings (templates) into an empty paragraph,
 * or a fresh line at the top when the body already starts with text.
 */
function focusBodyFromTitle(editor: Editor, fromEnter: boolean) {
  // Focus synchronously — TipTap's focus command waits a frame, and keys
  // typed right after Enter must land in the body.
  editor.view.focus();
  if (!fromEnter) {
    editor.commands.focus('start');
    return;
  }
  const { doc } = editor.state;
  let pos = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const node = doc.child(i);
    if (node.type.name === 'heading' || node.type.name === 'horizontalRule') {
      pos += node.nodeSize;
      continue;
    }
    if (node.type.name === 'paragraph' && node.content.size === 0) {
      editor.commands.focus(pos + 1);
      return;
    }
    break;
  }
  editor.chain().insertContentAt(0, { type: 'paragraph' }).focus(1).run();
}

/** How long after a keystroke the title still counts as being typed (by you, or live by someone else). */
const TITLE_SETTLE = 3000;

function TitleField({ doc, editor, readOnly, session }: { doc: Doc; editor: Editor | null; readOnly: boolean; session: LiveSession }) {
  const [value, setValue] = useState(doc.title);
  /** When you, or someone else, last typed in the title. */
  const typedAt = useRef(0);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(doc.title);
  const ref = useRef<HTMLTextAreaElement>(null);
  const docId = doc.id;

  /** Shows a title typed elsewhere, keeping the cursor where it was. */
  const show = useCallback((title: string) => {
    const el = ref.current;
    const at = el && document.activeElement === el ? el.selectionStart : null;
    latest.current = title;
    setValue(title);
    if (el && at !== null) requestAnimationFrame(() => el.setSelectionRange(Math.min(at, title.length), Math.min(at, title.length)));
  }, []);

  // The saved title: shown at once, or once nobody has typed in it for a moment
  // (the saved one is a little behind what is being typed).
  const saved = useRef(doc.title);
  useEffect(() => {
    saved.current = doc.title;
    clearTimeout(settle.current);
    const apply = () => {
      if (!timer.current && saved.current !== latest.current.trim()) show(saved.current);
    };
    const wait = typedAt.current + TITLE_SETTLE - Date.now();
    if (wait > 0) settle.current = setTimeout(apply, wait);
    else apply();
    return () => clearTimeout(settle.current);
  }, [doc.title, show]);

  // Someone else is typing the title right now.
  useEffect(
    () =>
      session.on('title', (title) => {
        if (timer.current) return; // you are typing it too: the last one saved stays
        typedAt.current = Date.now();
        show(title);
      }),
    [session, show],
  );

  // Auto-grow.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [value, doc.font]);

  // New, empty docs start with the cursor in the title.
  useEffect(() => {
    if (!doc.title && !readOnly && ref.current) ref.current.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    void repo.updateDoc(docId, { title: latest.current.trim() });
  }, [docId]);

  useEffect(
    () => () => {
      if (timer.current) commit();
    },
    [commit],
  );

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      readOnly={readOnly}
      placeholder="Untitled"
      aria-label="Title"
      data-font={doc.font}
      className="doc-title block w-full resize-none overflow-hidden bg-transparent text-fg outline-none placeholder:text-fg-4"
      style={{ minHeight: '1.15em' } as CSSProperties}
      onBlur={() => {
        if (timer.current) commit();
      }}
      onChange={(e) => {
        const next = e.target.value.replace(/\n/g, ' ');
        setValue(next);
        latest.current = next;
        typedAt.current = Date.now();
        session.sendTitle(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(commit, 400);
      }}
      onKeyDown={(e) => {
        if (readOnly) return;
        const atEnd = e.currentTarget.selectionStart === e.currentTarget.value.length;
        if (e.key === 'Enter' || (e.key === 'ArrowDown' && atEnd)) {
          e.preventDefault();
          if (editor) focusBodyFromTitle(editor, e.key === 'Enter');
        }
      }}
    />
  );
}

function StatusBar({ stats, wpm, save, note, writing, readOnly }: { stats: LiveStats; wpm: number; save: SaveState; note?: string; writing: string | null; readOnly?: boolean }) {
  const selected = stats.selChars > 0;
  const words = selected ? stats.selWords : stats.words;
  const label = save === 'saved' ? 'Saved on this device' : save === 'saving' ? 'Saving…' : 'Editing';
  return (
    <div data-print-hide className="flex h-8 shrink-0 items-center gap-3 border-t border-line px-4 text-[11.5px] text-fg-4 tabular-nums">
      {!readOnly && (
        <span className="flex items-center gap-1.5" aria-live="polite">
          <span className={cx('h-1.5 w-1.5 rounded-full transition-colors', save === 'saved' ? 'bg-[var(--st-posted)]' : 'bg-[var(--st-drafting)]')} />
          {label}
        </span>
      )}
      {writing ? (
        <span className="truncate text-fg-2">{writing}</span>
      ) : (
        note && <span className={cx('truncate', readOnly && 'text-fg-3')}>{note}</span>
      )}
      <span className="flex-1" />
      {selected && <span className="font-medium text-fg-2">Selection</span>}
      <span>
        <span className="text-fg-2">{words.toLocaleString()}</span> words
      </span>
      <span className="max-sm:hidden">
        <span className="text-fg-2">{(selected ? stats.selChars : stats.chars).toLocaleString()}</span> characters
      </span>
      <span data-tip={`At ${wpm} words per minute — change it in Settings`}>
        <span className="text-fg-2">{formatDuration(spokenSeconds(words, wpm))}</span> spoken
      </span>
    </div>
  );
}

