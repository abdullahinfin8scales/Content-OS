import { EditorContent, useEditor } from '@tiptap/react';
import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, cx } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { displayName, type Doc } from '../lib/types';
import { byDay, reasonLabel, timeLabel, type DocVersion, type VersionText } from '../lib/versions';
import { parse } from '../live/ydoc';
import { useTeam } from '../state/team';
import { getVersion, listVersions } from '../state/versions';
import { buildExtensions, docSchema } from './extensions';

const say = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Please try again.');

/** A document's older versions: pick one to read it, then put it back (⋯ → Version history). */
export function VersionHistory({
  doc,
  ownerId,
  me,
  current,
  onRestore,
  onClose,
}: {
  doc: Doc;
  ownerId: string;
  me: string;
  /** The document as it is now. */
  current: () => VersionText;
  /** Puts a version back; rejects when it couldn't. */
  onRestore: (version: VersionText, from: DocVersion) => Promise<void>;
  onClose: () => void;
}) {
  const team = useTeam((s) => s.teammates);
  const [versions, setVersions] = useState<DocVersion[] | null>(null);
  /** The version being read; null is the current one. */
  const [picked, setPicked] = useState<number | null>(null);
  const [texts, setTexts] = useState<Record<number, VersionText>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now] = useState(current);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const list = await listVersions(ownerId, doc.id);
      if (!alive.current) return;
      setVersions(list);
      setPicked(list[0]?.id ?? null);
    } catch (err) {
      if (alive.current) setError(say(err));
    }
  }, [ownerId, doc.id]);
  useEffect(() => void load(), [load]);

  const version = versions?.find((v) => v.id === picked) ?? null;
  const shown = version ? texts[version.id] : now;

  const read = useCallback(async (id: number) => {
    setError(null);
    try {
      const text = await getVersion(id);
      if (!alive.current) return;
      if (text) setTexts((t) => ({ ...t, [id]: text }));
      else setError('This version is no longer kept.');
    } catch (err) {
      if (alive.current) setError(say(err));
    }
  }, []);
  const missing = version && !shown ? version.id : null;
  useEffect(() => {
    if (missing !== null) void read(missing);
  }, [missing, read]);

  const nameOf = useCallback((id: string) => displayName(team.find((t) => t.id === id)), [team]);
  const days = useMemo(() => byDay(versions ?? []), [versions]);

  const restore = async () => {
    if (!version || !shown || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onRestore(shown, version);
      onClose();
    } catch (err) {
      if (!alive.current) return;
      setError(say(err));
      setBusy(false);
    }
  };

  const row = (on: boolean) => cx('block w-full rounded-lg px-3 py-2 text-left transition-colors', on ? 'bg-active' : 'hover:bg-hover');
  return (
    <Modal
      open
      onClose={onClose}
      width={1080}
      labelledBy="versions-title"
      title="Version history"
      description={versions?.length === 0 ? undefined : 'Pick a version to read it, then restore it if it’s the one you want.'}
      footer={
        <>
          <p className="mr-auto min-w-0 text-[12.5px] leading-snug text-fg-3" role={error ? 'alert' : undefined}>
            {error ? <span className="text-danger">{error}</span> : version ? 'What you have now is kept as a version too, so you can always come back to it.' : null}
          </p>
          {error && !busy && (
            <Button onClick={() => void (versions && version ? read(version.id) : load())}>Try again</Button>
          )}
          <Button variant="primary" icon={<RotateCcw size={15} />} disabled={!version || !shown || busy} onClick={() => void restore()}>
            {busy ? 'Restoring…' : 'Restore this version'}
          </Button>
        </>
      }
    >
      <div className="mt-3 flex h-[min(68vh,700px)] flex-col border-t border-line md:flex-row-reverse">
        <nav aria-label="Versions" className="max-h-[38%] shrink-0 overflow-y-auto border-line p-2 max-md:border-b md:max-h-none md:w-[290px] md:border-l">
          <button type="button" aria-current={version ? undefined : 'true'} className={row(!version)} onClick={() => setPicked(null)}>
            <span className="block text-[13.5px] font-medium text-fg">Current version</span>
          </button>
          {versions?.length === 0 && (
            <p className="px-3 py-3 text-[13px] leading-relaxed text-fg-3">
              No older versions yet. From now on, one is kept each time someone starts editing, and every 10 minutes while they write.
            </p>
          )}
          {!versions && !error && [60, 75, 55].map((w) => <div key={w} className="mx-3 my-4 h-4 animate-pulse rounded bg-hover" style={{ width: `${w}%` }} />)}
          {days.map((d) => (
            <section key={`${d.label}-${d.versions[0].id}`} aria-label={d.label}>
              <h3 className="px-3 pt-4 pb-1 text-[12px] font-medium text-fg-3">{d.label}</h3>
              {d.versions.map((v) => {
                const reason = reasonLabel(v, me, nameOf);
                return (
                  <button key={v.id} type="button" aria-current={v.id === picked ? 'true' : undefined} className={row(v.id === picked)} onClick={() => setPicked(v.id)}>
                    <span className="flex items-baseline gap-2">
                      <span className="text-[13.5px] font-medium text-fg tabular-nums">{timeLabel(v.editedAt)}</span>
                      {v.editorId && <span className="min-w-0 truncate text-[12.5px] text-fg-3">{v.editorId === me ? 'You' : nameOf(v.editorId)}</span>}
                    </span>
                    {reason && <span className="mt-0.5 block text-[12.5px] leading-snug text-fg">{reason}</span>}
                  </button>
                );
              })}
            </section>
          ))}
        </nav>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-6 md:px-10" data-version-text>
          {shown ? (
            <Reading key={version?.id ?? 'now'} text={shown} font={doc.font} />
          ) : (
            !error && [70, 90, 80, 85].map((w) => <div key={w} className="mb-4 h-4 animate-pulse rounded bg-hover" style={{ width: `${w}%` }} />)
          )}
        </div>
      </div>
    </Modal>
  );
}

/** A version as the document page would show it, read only. */
function Reading({ text, font }: { text: VersionText; font: Doc['font'] }) {
  const editor = useEditor({
    extensions: useMemo(() => buildExtensions({ onLink: () => false, onSave: () => false }), []),
    content: useMemo(() => parse(docSchema(), text.json).toJSON(), [text]),
    editable: false,
    immediatelyRender: true,
    editorProps: { attributes: { 'aria-label': 'Text of this version', class: 'ProseMirror' } },
  });
  return (
    <>
      <h1 data-font={font} className="doc-title text-fg">
        {text.title || <span className="text-fg-4">Untitled</span>}
      </h1>
      <div className="prose-editor mt-6" data-font={font}>
        <EditorContent editor={editor} />
      </div>
    </>
  );
}
