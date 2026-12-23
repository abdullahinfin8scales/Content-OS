import { Cloud, KeyRound, LogOut, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Mark } from '../../brand/Logo';
import { clearAllData } from '../../lib/db';
import { formatRelative } from '../../lib/dates';
import { SYNC_ENABLED } from '../../lib/env';
import { hourLabel } from '../../lib/personalText';
import { navigate, paths } from '../../lib/router';
import type { DocFont } from '../../lib/types';
import { setNewPassword, signOut, useAuth } from '../../state/auth';
import { confirmDialog, toast } from '../../state/feedback';
import { db } from '../../state/repo';
import { useSettings, type ThemePref } from '../../state/settings';
import { syncNow, useSync } from '../../state/sync';
import { saveMyName } from '../../state/team';
import { useUI } from '../../state/ui';
import { Button, cx } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { InstagramSection } from './InstagramSection';
import { TeamSection } from './TeamSection';

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-b border-line py-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium text-fg">{title}</div>
        {hint && <div className="mt-0.5 text-[12.5px] leading-relaxed text-fg-3">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Choice<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-[10px] border border-line bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'h-7 rounded-lg px-3 text-[12.5px] font-medium transition-colors',
            value === o.value ? 'bg-raised text-fg ring-1 ring-line-strong' : 'text-fg-3 hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

export function SettingsDialog() {
  const open = useUI((s) => s.settingsOpen);
  const setUI = useUI((s) => s.set);
  const settings = useSettings();

  const close = () => setUI({ settingsOpen: false });

  const doErase = async () => {
    const ok = await confirmDialog({
      title: 'Delete all data?',
      message: SYNC_ENABLED
        ? 'Everything of yours — tasks, goals, non-negotiables, journal, notes, spaces, folders and documents — will be erased permanently, from your account and from this laptop. Spaces teammates shared with you stay theirs, and Instagram posts and numbers have their own Erase button above. This can’t be undone.'
        : 'Everything in this browser — tasks, goals, non-negotiables, journal, notes, spaces, folders and documents — will be erased permanently. This can’t be undone.',
      confirmLabel: 'Erase everything',
      danger: true,
    });
    if (!ok) return;
    await clearAllData(db);
    close();
    navigate(paths.home(), { replace: true });
    toast('All data erased');
  };

  return (
    <Modal open={open} onClose={close} title="Settings" width={640} labelledBy="settings-title">
      <div className="px-6 pb-6">
        {SYNC_ENABLED && <AccountSection onDone={close} />}
        {SYNC_ENABLED && <TeamSection />}
        {SYNC_ENABLED && <InstagramSection />}
        {/* The first section heading takes focus, so Settings opens at the top instead of jumping to "Your name". */}
        <div className={cx('label-display mb-1 outline-none', SYNC_ENABLED ? 'mt-7' : 'mt-3')} tabIndex={-1} data-autofocus>
          Profile
        </div>
        <Row title="Your name" hint={SYNC_ENABLED ? 'Used for the greeting, and shown to your team.' : 'Used for the greeting on the Content OS overview.'}>
          <input
            id="settings-name"
            value={settings.displayName}
            onChange={(e) => settings.set({ displayName: e.target.value })}
            onBlur={(e) => SYNC_ENABLED && e.target.value.trim() && void saveMyName(e.target.value)}
            placeholder="Your name"
            className="field w-full text-[13px] sm:w-[220px]"
            maxLength={40}
          />
        </Row>

        <div className="label-display mt-6 mb-1">Appearance & writing</div>
        <Row title="Theme" hint="Pure black or pure white. The infin8scale look is dark-first.">
          <Choice<ThemePref>
            value={settings.theme}
            onChange={(theme) => settings.set({ theme })}
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
              { value: 'system', label: 'System' },
            ]}
          />
        </Row>
        <Row title="Default font" hint="For new documents. Each document can switch in its Details panel.">
          <Choice<DocFont>
            value={settings.defaultFont}
            onChange={(defaultFont) => settings.set({ defaultFont })}
            options={[
              { value: 'sans', label: 'Sans' },
              { value: 'serif', label: 'Serif' },
              { value: 'mono', label: 'Mono' },
            ]}
          />
        </Row>
        <Row title="Day timeline" hint="The hours shown on each day. Tasks outside them still appear.">
          <div className="flex items-center gap-2 text-[12.5px] text-fg-3">
            <select
              value={settings.dayStart}
              onChange={(e) => settings.set({ dayStart: Math.min(Number(e.target.value), settings.dayEnd) })}
              className="field h-8! w-[96px]! tabular-nums"
              aria-label="Day starts at"
            >
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
            to
            <select
              value={settings.dayEnd}
              onChange={(e) => settings.set({ dayEnd: Math.max(Number(e.target.value), settings.dayStart) })}
              className="field h-8! w-[96px]! tabular-nums"
              aria-label="Day ends at"
            >
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          </div>
        </Row>
        <Row title="Speaking pace" hint={`Used for “spoken time” on scripts. Most creators land between 140 and 170 words per minute.`}>
          <div className="flex items-center gap-3">
            <input
              id="settings-wpm"
              type="range"
              min={100}
              max={220}
              step={5}
              value={settings.wpm}
              onChange={(e) => settings.set({ wpm: Number(e.target.value) })}
              className="w-[150px] accent-[var(--brand)]"
              aria-label="Words per minute"
            />
            <span className="w-[64px] text-right text-[12.5px] text-fg-2 tabular-nums">{settings.wpm} wpm</span>
          </div>
        </Row>

        <div className="label-display mt-6 mb-1">Data</div>
        <Row
          title="Erase everything"
          hint={SYNC_ENABLED ? 'Deletes all your spaces, documents and personal records from your account and this laptop.' : 'Deletes all spaces, documents and personal records from this browser.'}
        >
          <Button size="sm" variant="ghost" className="text-danger! hover:bg-danger/10!" onClick={() => void doErase()}>
            Delete all data
          </Button>
        </Row>

        <div className="mt-5 flex items-center gap-3 text-[12px] text-fg-4">
          <Mark className="h-3.5 w-auto text-fg-3" />
          <span>Infin8 OS · v0.3.0</span>
        </div>
      </div>
    </Modal>
  );
}

/** Who is signed in, whether the cloud copy is up to date, and signing out. */
function AccountSection({ onDone }: { onDone: () => void }) {
  const user = useAuth((s) => s.user);
  const { phase, pending, failed, lastSyncedAt, message } = useSync();
  const [changing, setChanging] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const status =
    phase === 'syncing'
      ? 'Syncing…'
      : phase === 'offline'
        ? `Offline — ${pending} change${pending === 1 ? '' : 's'} waiting on this laptop`
        : phase === 'reauth'
          ? 'Sign-in expired — sign out and back in to keep syncing'
          : phase === 'error'
            ? `Problem: ${message ?? 'retrying'}`
            : pending
              ? `${pending} change${pending === 1 ? '' : 's'} waiting to upload`
              : lastSyncedAt
                ? `Up to date · synced ${formatRelative(lastSyncedAt)}`
                : 'Up to date';

  const doSignOut = async () => {
    setBusy(true);
    let res = await signOut();
    if (res.pending) {
      const ok = await confirmDialog({
        title: 'Sign out with unsynced changes?',
        message: `${res.pending} change${res.pending === 1 ? '' : 's'} haven’t reached your account yet (you may be offline). If you sign out now, ${res.pending === 1 ? 'it' : 'they'} will be lost.`,
        confirmLabel: 'Sign out anyway',
        danger: true,
      });
      if (!ok) {
        setBusy(false);
        return;
      }
      res = await signOut({ discard: true });
    }
    setBusy(false);
    if (res.error) {
      toast(res.error, { tone: 'error' });
      return;
    }
    onDone();
  };

  const savePassword = async () => {
    if (password.length < 8) {
      toast('Use at least 8 characters.', { tone: 'error' });
      return;
    }
    setBusy(true);
    const err = await setNewPassword(password);
    setBusy(false);
    if (err) {
      toast(err, { tone: 'error' });
      return;
    }
    setChanging(false);
    setPassword('');
    toast('Password changed', { tone: 'success' });
  };

  return (
    <>
      <div className="label-display mt-3 mb-1 outline-none" tabIndex={-1} data-autofocus>
        Account
      </div>
      <Row title="Signed in" hint={user?.email ?? ''}>
        <Button size="sm" icon={<LogOut size={14} />} disabled={busy} onClick={() => void doSignOut()}>
          Sign out
        </Button>
      </Row>
      <Row title="Cloud sync" hint={failed ? `${status}. ${failed} item${failed === 1 ? '' : 's'} refused by the cloud (a very large image, or a teammate’s space you can no longer edit).` : status}>
        <Button size="sm" icon={phase === 'syncing' ? <Cloud size={14} /> : <RefreshCw size={14} />} disabled={phase === 'syncing'} onClick={() => void syncNow()}>
          Sync now
        </Button>
      </Row>
      <Row title="Password" hint="Change the password you sign in with.">
        {changing ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void savePassword();
            }}
          >
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="New password"
              aria-label="New password"
              className="field h-8! w-[170px] text-[13px]"
              autoFocus
            />
            <Button size="sm" variant="primary" type="submit" disabled={busy}>
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setChanging(false)}>
              Cancel
            </Button>
          </form>
        ) : (
          <Button size="sm" icon={<KeyRound size={14} />} onClick={() => setChanging(true)}>
            Change
          </Button>
        )}
      </Row>
    </>
  );
}
