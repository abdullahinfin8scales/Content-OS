import { Copy, Ellipsis, KeyRound, RotateCcw, UserMinus, UserPlus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { displayName, type Teammate } from '../../lib/types';
import { copyToClipboard } from '../../state/actions';
import { useAuth } from '../../state/auth';
import { openMenu, toast, type MenuItem } from '../../state/feedback';
import { inviteTeammate, loadTeam, removeTeammate, signInLink, useMe, useTeam } from '../../state/team';
import { Button, cx, IconButton } from '../ui/Button';

/** A one-time link the admin copies and sends (nothing is emailed). */
function LinkBox({ link, who, kind }: { link: string; who: string; kind: 'invite' | 'signin' }) {
  return (
    <div className="mt-3 rounded-xl border border-line-strong bg-sunken p-3">
      <div className="text-[12.5px] text-fg-2">
        {kind === 'invite' ? `Invite link for ${who}` : `Sign-in link for ${who}`}: send it to them (WhatsApp, email…). It works once, for 24 hours.
      </div>
      <div className="mt-2 flex items-center gap-2">
        <input readOnly value={link} aria-label="Link" className="field h-8! min-w-0 flex-1 font-mono text-[11.5px]" onFocus={(e) => e.currentTarget.select()} />
        <Button size="sm" variant="primary" icon={<Copy size={13} />} onClick={() => void copyToClipboard(link, 'Link copied — paste it into a message to them')}>
          Copy
        </Button>
      </div>
    </div>
  );
}

/** Settings → Team: who is on the team; the admin invites people and manages their access. */
export function TeamSection() {
  const myId = useAuth((s) => s.user?.id);
  const me = useMe();
  const teammates = useTeam((s) => s.teammates);
  const loaded = useTeam((s) => s.loaded);
  const [inviting, setInviting] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ link: string; who: string; kind: 'invite' | 'signin' } | null>(null);

  useEffect(() => {
    void loadTeam();
  }, []);

  const admin = !!me?.isAdmin;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await inviteTeammate(name, email);
    setBusy(false);
    if (res.error || !res.link) {
      setError(res.error ?? 'Could not make an invite.');
      return;
    }
    const who = name.trim() || email.trim();
    setLink({ link: res.link, who, kind: res.restored ? 'signin' : 'invite' });
    setInviting(false);
    setName('');
    setEmail('');
    if (res.restored) toast(`${who} is back on the team`);
  };

  const menu = (t: Teammate): MenuItem[] =>
    t.removed
      ? [
          {
            label: 'Bring back to the team',
            icon: <RotateCcw size={15} />,
            onSelect: async () => {
              const res = await inviteTeammate(t.name, t.email);
              if (res.error || !res.link) toast(res.error ?? 'Could not bring them back.', { tone: 'error' });
              else setLink({ link: res.link, who: displayName(t), kind: 'signin' });
            },
          },
        ]
      : [
          {
            label: 'New sign-in link',
            icon: <KeyRound size={15} />,
            onSelect: async () => {
              const res = await signInLink(t.id);
              if (res.error || !res.link) toast(res.error ?? 'Could not make a link.', { tone: 'error' });
              else setLink({ link: res.link, who: displayName(t), kind: 'signin' });
            },
          },
          { type: 'separator' },
          { label: 'Remove from team', icon: <UserMinus size={15} />, danger: true, onSelect: () => void removeTeammate(t) },
        ];

  return (
    <>
      <div className="label-display mt-7 mb-1">Team</div>
      <div className="border-b border-line py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 text-[12.5px] leading-relaxed text-fg-3">
            {admin
              ? 'Everyone here has their own Personal and Content OS, and sees the Instagram dashboard. Share a space with them from its ⋯ menu → Share.'
              : 'Everyone here has their own Personal and Content OS. Spaces they share with you show under “Shared with me”.'}
          </div>
          {admin && !inviting && (
            <Button size="sm" icon={<UserPlus size={14} />} onClick={() => (setInviting(true), setLink(null), setError(null))}>
              Invite
            </Button>
          )}
        </div>

        {inviting && (
          <form onSubmit={(e) => void submit(e)} className="mt-3 rounded-xl border border-line p-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Their name" aria-label="Their name" className="field h-8! min-w-0 flex-1 text-[13px]" autoFocus maxLength={80} />
              <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Their email" aria-label="Their email" type="email" required className="field h-8! min-w-0 flex-1 text-[13px]" />
            </div>
            {error && <p role="alert" className="mt-2 text-[12.5px] text-danger">{error}</p>}
            <div className="mt-2.5 flex items-center justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setInviting(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={busy || !email.trim()}>
                {busy ? 'Making link…' : 'Make invite link'}
              </Button>
            </div>
          </form>
        )}
        {link && <LinkBox {...link} />}

        <ul className="mt-3 space-y-0.5">
          {!loaded && <li className="py-2 text-[12.5px] text-fg-4">Loading the team…</li>}
          {teammates.map((t) => (
            <li key={t.id} className={cx('flex items-center gap-3 rounded-lg px-1 py-1.5', t.removed && 'opacity-55')}>
              <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line-strong text-[12px] font-medium text-fg-2">
                {displayName(t).slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] text-fg">
                  {displayName(t)}
                  {t.id === myId && <span className="ml-1.5 text-[11.5px] text-fg-4">You</span>}
                  {t.isAdmin && <span className="ml-1.5 text-[11.5px] text-fg-4">Admin</span>}
                  {t.removed && <span className="ml-1.5 text-[11.5px] text-fg-4">Removed</span>}
                </div>
                <div className="truncate text-[12px] text-fg-4">{t.email}</div>
              </div>
              {admin && t.id !== myId && (
                <IconButton label={`Options for ${displayName(t)}`} size="sm" onClick={(e) => openMenu(e.currentTarget, menu(t), { align: 'end' })}>
                  <Ellipsis size={15} />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
