import { ArrowUpRight, ChevronRight, Copy } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { navigate, paths } from '../../lib/router';
import type { IgAccount } from '../../metrics/types';
import { copyToClipboard } from '../../state/actions';
import { useAuth } from '../../state/auth';
import { toast } from '../../state/feedback';
import { connectInstagram, loadMetrics, useMetrics, type ConnectResult } from '../../state/metrics';
import { useUI } from '../../state/ui';
import { Button, cx } from '../ui/Button';
import { Modal } from '../ui/Modal';

/* ------------------------------ Setup steps ------------------------------ */

/** A button or menu name, exactly as Meta or Instagram shows it. */
const B = ({ children }: { children: ReactNode }) => <b className="font-semibold text-fg">{children}</b>;

/** Menus to open one after the other. */
const Path = ({ to }: { to: string[] }) => (
  <>
    {to.map((name, i) => (
      <span key={name}>
        {i > 0 && <span className="text-fg-3"> → </span>}
        <B>{name}</B>
      </span>
    ))}
  </>
);

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-fg underline underline-offset-2">
    {children}
    <ArrowUpRight size={12} className="ml-0.5 inline align-[-1px]" />
  </a>
);

/** Something to type or look for, letter by letter: click to copy. */
const Code = ({ children }: { children: string }) => (
  <button
    type="button"
    aria-label={`Copy ${children}`}
    onClick={() => void copyToClipboard(children, 'Copied')}
    className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line-strong bg-sunken px-1.5 py-px text-left font-mono text-[12px] break-all text-fg transition-colors hover:bg-hover"
  >
    {children}
    <Copy size={11} className="shrink-0 text-fg-3" />
  </button>
);

interface Step {
  id?: string;
  do: ReactNode;
  /** What to expect, or what to do when it looks different. */
  hint?: ReactNode;
}

const META_APPS = 'https://developers.facebook.com/apps';

// Put together from Meta's documentation and recent guides (Dec 2026), for apps made since Meta's change of October 2026.
const PARTS: { title: string; note?: string; steps: Step[] }[] = [
  {
    title: 'Your Instagram account',
    steps: [
      {
        do: (
          <>
            In the Instagram app, open your profile, then the menu, then <Path to={['Account type and tools', 'Switch to professional account']} />. Choose <B>Creator</B> or <B>Business</B>.
          </>
        ),
        hint: 'Already a professional account? Skip this step. Keep the account public.',
      },
    ],
  },
  {
    title: 'A free business portfolio at Meta',
    steps: [
      {
        do: (
          <>
            Open <Out href="https://business.facebook.com">business.facebook.com</Out>, log in with Facebook, and create a business portfolio.
          </>
        ),
        hint: 'Already have one? Use that. Your business doesn’t need to be verified.',
      },
      {
        do: (
          <>
            Open <Path to={['Settings', 'Business settings', 'Accounts', 'Instagram accounts']} />.
          </>
        ),
      },
      {
        do: (
          <>
            Press <B>+ Add</B> and log in to your Instagram account.
          </>
        ),
        hint: 'You should now see your Instagram username in that list.',
      },
    ],
  },
  {
    title: 'Your own app at Meta',
    note: 'Only a key to your own numbers. Nobody else sees the key; your team sees the numbers.',
    steps: [
      {
        do: (
          <>
            Open <Out href={META_APPS}>developers.facebook.com/apps</Out> and press <B>Create app</B>.
          </>
        ),
      },
      { do: <>Type a name, like “My post numbers”, and your email.</> },
      {
        do: (
          <>
            Choose <B>Manage messaging & content on Instagram</B>.
          </>
        ),
      },
      {
        do: (
          <>
            Choose your business portfolio, then press <B>Create app</B>.
          </>
        ),
        hint: 'You should now see your new app’s page. Leave the app unpublished: it doesn’t need Meta’s review for your own account.',
      },
    ],
  },
  {
    title: 'What it may read',
    steps: [
      {
        do: (
          <>
            In your app, open <Path to={['Use cases', 'Customize', 'API setup with Unified login']} /> and press <B>Create new configuration</B>.
          </>
        ),
      },
      {
        do: (
          <>
            Open the preview of the configuration and press <B>Edit permissions</B>.
          </>
        ),
        hint: 'You should now see a list of names with tick boxes.',
      },
      {
        id: 'insights',
        do: (
          <>
            Tick <Code>instagram_manage_insights</Code> and keep <Code>instagram_basic</Code> ticked.
          </>
        ),
        hint: 'This is the one people miss: without it your posts show up, but not their numbers. You can untick ads and publishing. Messaging may be locked on, which is fine.',
      },
      {
        do: (
          <>
            Check that <B>Expiration</B> says <B>Never</B>.
          </>
        ),
        hint: 'Meta often sets this by itself, and then there is nothing to press. If it shows a number of days, change it, or the token stops working after a while.',
      },
      {
        do: (
          <>
            Check that your configuration is marked <B>Selected</B>. If it isn’t, press <B>Use this configuration</B>.
          </>
        ),
        hint: (
          <>
            Leave the redirect URL empty. Only if Meta insists on one, paste <Code>https://localhost/</Code>
          </>
        ),
      },
    ],
  },
  {
    title: 'Invite your own account',
    steps: [
      {
        do: (
          <>
            On the same page, under <B>Generate access tokens</B>, press the word <B>Roles</B>.
          </>
        ),
        hint: 'Can’t press it? Use the menu on the left: App roles, then Roles.',
      },
      {
        do: (
          <>
            Press <B>Add People</B>, choose <B>Instagram Tester</B>, and type your Instagram username.
          </>
        ),
        hint: 'The names may differ a little at Meta. What matters is that your account gets the Instagram Tester role.',
      },
      {
        do: (
          <>
            Open <Out href="https://www.instagram.com">instagram.com</Out> in your browser, not in the app, logged in to that account.
          </>
        ),
      },
      {
        do: (
          <>
            Open <Path to={['Settings', 'Website permissions', 'Apps and websites', 'Tester Invites']} /> and press <B>Accept</B>.
          </>
        ),
        hint: 'No invite there? Check that the browser is logged in to the account you invited.',
      },
    ],
  },
  {
    title: 'The token',
    steps: [
      {
        do: (
          <>
            Go back to <B>API setup with Unified login</B> at Meta, refresh it, and press <B>Generate token</B> beside your account.
          </>
        ),
        hint: 'Your account isn’t listed? Press Add account first. An empty page? See the note below.',
      },
      { do: <>Choose your business portfolio and your Instagram account.</> },
      {
        do: <>Copy the token and paste it below.</>,
        hint: 'It is one very long line that starts with EAA. Meta shows it only once. You can skip webhooks and App Review on that page.',
      },
    ],
  },
];

const ALL_STEPS = PARTS.flatMap((p) => p.steps);
const INSIGHTS_STEP = ALL_STEPS.findIndex((s) => s.id === 'insights') + 1;

function SetupSteps() {
  let n = 0;
  return (
    <div className="space-y-6">
      {PARTS.map((part) => (
        <section key={part.title}>
          <div className="label-display">{part.title}</div>
          {part.note && <p className="mt-0.5 text-[12.5px] text-fg-3">{part.note}</p>}
          <ol start={n + 1} className="mt-2.5 space-y-3">
            {part.steps.map((step) => {
              n += 1;
              return (
                <li key={n} id={step.id ? `ig-step-${step.id}` : undefined} className="flex gap-3 text-[13.5px] leading-relaxed text-fg">
                  <span className="mt-px flex h-[21px] w-[21px] shrink-0 items-center justify-center rounded-full border border-line-strong text-[11.5px] font-medium tabular-nums">{n}</span>
                  <div className="min-w-0 flex-1">
                    {step.do}
                    {step.hint && <div className="mt-0.5 text-[12.5px] text-fg-3">{step.hint}</div>}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

function Fold({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className="border-b border-line">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-2 py-3 text-left text-[13px] font-medium text-fg">
        <ChevronRight size={14} className={cx('shrink-0 text-fg-3 transition-transform', open && 'rotate-90')} />
        {title}
      </button>
      {open && <div className="pb-4 pl-[22px] text-[13px] leading-relaxed text-fg">{children}</div>}
    </div>
  );
}

/* -------------------------------- Dialog --------------------------------- */

/** Why a new token is needed, when the account was connected before. */
function reconnectNote(account: IgAccount): string {
  switch (account.status) {
    case 'needs_token':
      return 'Instagram stopped accepting the last token, so it needs a new one. Your posts and their numbers are still here.';
    case 'no_permission':
      return `The last token can’t read your numbers. In your app’s configuration, tick the box from step ${INSIGHTS_STEP} below, then make a new token.`;
    case 'disconnected':
      return 'Your posts and their numbers are still here. A new token starts the updates again.';
    default:
      return 'The new token takes the place of the one in use. Your posts and their numbers stay.';
  }
}

/** Walks through making an Instagram token at Meta (once), then takes the token. */
export function ConnectInstagramDialog() {
  const open = useUI((s) => s.connectInstagram);
  const set = useUI((s) => s.set);
  const current = useMetrics((s) => s.account);
  // The account as it was before this attempt, so the dialog doesn't change shape in the moment it succeeds.
  const [account, setAccount] = useState(current);
  // Only ever in this field's memory: cleared on close and as soon as it was accepted.
  const [token, setToken] = useState('');
  const email = useAuth((s) => s.user?.email);
  const [igId, setIgId] = useState('');
  const [needId, setNeedId] = useState(false);
  const [accounts, setAccounts] = useState<NonNullable<ConnectResult['accounts']>>([]);
  const [failure, setFailure] = useState<{ code: ConnectResult['code']; message?: string; olderApp: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stepsOpen, setStepsOpen] = useState<boolean | null>(null);
  const [olderOpen, setOlderOpen] = useState(false);
  const [blankOpen, setBlankOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  /** Goes up when the dialog closes, so a late reply knows nobody is looking any more. */
  const visit = useRef(0);

  useEffect(() => {
    if (!open) return;
    void loadMetrics();
    return () => {
      visit.current += 1;
      setToken('');
      setIgId('');
      setNeedId(false);
      setAccounts([]);
      setFailure(null);
      setBusy(false);
      setStepsOpen(null);
      setOlderOpen(false);
      setBlankOpen(false);
    };
  }, [open]);

  useEffect(() => {
    if (!busy) setAccount(current);
  }, [busy, current]);

  // These two need another token, so the field is empty again and waits for it.
  useEffect(() => {
    if (failure?.code === 'bad_token' || failure?.code === 'no_insights') field.current?.focus();
  }, [failure]);

  const close = () => set({ connectInstagram: false });
  // Connected before: the Meta app exists already, so start at the token.
  const again = !!account;
  const showSteps = stepsOpen ?? !again;
  const typed = token.replace(/\s+/g, '');
  const odd = typed.length > 0 && !/^(EAA|IG)/.test(typed);

  const changeToken = (value: string) => {
    setToken(value);
    setFailure(null);
    setAccounts([]);
    setNeedId(false);
    setIgId('');
  };

  const showStep = (id: string) => {
    setStepsOpen(true);
    requestAnimationFrame(() => document.getElementById(`ig-step-${id}`)?.scrollIntoView({ block: 'center' }));
  };

  const connect = async (chosenId?: string) => {
    if (busy || !typed) return;
    const now = visit.current;
    const gaveId = !!chosenId;
    setBusy(true);
    let res: ConnectResult;
    try {
      res = await connectInstagram(typed, chosenId);
    } catch {
      res = { ok: false, code: 'other' };
    }
    const closed = visit.current !== now;

    if (res.ok) {
      const name = useMetrics.getState().account?.username;
      toast(`${name ? `@${name}` : 'Instagram'} is connected. Your posts are being fetched.`, { tone: 'success' });
      if (closed) return;
      close();
      navigate(paths.posts());
      return;
    }
    if (closed) {
      toast(res.error ?? 'Instagram wasn’t connected. Please try again.', { tone: 'error' });
      return;
    }

    setBusy(false);
    if (res.code === 'pick_account' && res.accounts?.length) {
      setFailure(null);
      setAccounts(res.accounts);
      return;
    }
    setAccounts([]);
    if (res.code === 'need_id' || res.code === 'pick_account') {
      setNeedId(true);
      setFailure(gaveId ? { code: 'need_id', message: res.error, olderApp: false } : null);
      return;
    }
    setFailure({ code: res.code ?? 'other', message: res.error, olderApp: /^IG/.test(typed) });
    // A different token is needed; for anything else the same one can be tried again.
    if (res.code === 'bad_token' || res.code === 'no_insights') {
      setToken('');
      setIgId('');
      setNeedId(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (accounts.length) return;
    void connect(needId ? igId : undefined);
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={again ? 'New Instagram token' : 'Connect Instagram'}
      description={again ? reconnectNote(account) : 'You do this once. After that, your posts and their numbers update by themselves.'}
      width={640}
      labelledBy="connect-instagram-title"
    >
      <div className="px-6 pt-2 pb-6">
        {again && (
          <ol className="mb-2 list-decimal space-y-1.5 pl-5 text-[13.5px] leading-relaxed text-fg">
            <li>
              Open <Out href={META_APPS}>developers.facebook.com/apps</Out> and choose your app.
            </li>
            <li>
              Open <Path to={['Use cases', 'Customize', 'API setup with Unified login']} />.
            </li>
            <li>
              Under <B>Generate access tokens</B>, press <B>Generate token</B>, choose your account, and copy the token.
            </li>
          </ol>
        )}

        {again ? (
          <Fold title="All the steps, from the start" open={showSteps} onToggle={() => setStepsOpen(!showSteps)}>
            <SetupSteps />
          </Fold>
        ) : (
          <>
            {/* Focus rests here, so the dialog opens at step 1 instead of jumping down to the token field. */}
            <p tabIndex={-1} data-autofocus className="mb-5 text-[12.5px] leading-relaxed text-fg-3 outline-none">
              Instagram only gives out numbers through a free app you make at Meta, its owner. Links open in a new tab, so you can keep this page beside them. Meta sometimes renames its buttons: if a name differs a little, pick the closest one.
            </p>
            <SetupSteps />
          </>
        )}

        <div className={cx(!again && 'mt-6 border-t border-line')}>
          <Fold title="I already have an older Meta app" open={olderOpen} onToggle={() => setOlderOpen(!olderOpen)}>
            If your app shows <B>API setup with Instagram login</B>, use that page: add all the permissions, press <B>Add account</B>, accept the invite on instagram.com, then press <B>Generate token</B>. That token starts with IG. It lasts 60 days, and this app renews it for you.
          </Fold>
          <Fold title="Generate token shows a blank page" open={blankOpen} onToggle={() => setBlankOpen(!blankOpen)}>
            This is a known fault at Meta. Refresh the page and try again, then try another browser with pop-up and ad blockers off. If it stays blank, stop here and get help: the other way needs your app’s secret key, and guides on the web may ask you to put that key or your token somewhere it doesn’t belong.
          </Fold>
        </div>

        <form onSubmit={submit} autoComplete="off" className="mt-6">
          <label htmlFor="ig-token" className="text-[13.5px] font-medium text-fg">
            Paste the token
          </label>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-fg-3">It is kept encrypted in the app’s database and never shown again, here or anywhere else.</p>
          {/* Someone with two accounts here connected Instagram to the one without their documents. */}
          {email && (
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg">
              Your posts will belong to <B>{email}</B>, the account signed in here. Use the one that has your documents.
            </p>
          )}
          {/* Dots by CSS instead of type="password", so the browser doesn't offer to save the token as a password. */}
          <input
            ref={field}
            id="ig-token"
            type="text"
            value={token}
            onChange={(e) => changeToken(e.target.value)}
            readOnly={busy}
            placeholder="EAA…"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-autofocus={again ? '' : undefined}
            aria-describedby={failure ? 'ig-token-problem' : undefined}
            className="field mt-2.5 w-full font-mono text-[12.5px] [-webkit-text-security:disc] placeholder:[-webkit-text-security:none]"
          />
          {odd && !failure && <p className="mt-2 text-[12.5px] text-fg-3">This doesn’t look like a token: it should start with EAA (or IG, from an older app). Check that you copied all of it.</p>}

          {needId && (
            <div className="mt-4">
              <label htmlFor="ig-account-id" className="text-[13.5px] font-medium text-fg">
                Your Instagram account ID
              </label>
              <p className="mt-0.5 text-[12.5px] leading-relaxed text-fg-3">
                Meta didn’t say which account this token is for. The ID is a long number, usually starting with 1784. Look beside your username on the page where you pressed <B>Generate token</B>, or in{' '}
                <Out href="https://business.facebook.com">business.facebook.com</Out> under <Path to={['Settings', 'Business settings', 'Accounts', 'Instagram accounts']} />.
              </p>
              <input
                id="ig-account-id"
                autoFocus
                inputMode="numeric"
                autoComplete="off"
                value={igId}
                onChange={(e) => {
                  setIgId(e.target.value.replace(/\D/g, ''));
                  setFailure(null);
                }}
                readOnly={busy}
                placeholder="1784…"
                className="field mt-2.5 w-full text-[13px] tabular-nums sm:w-[260px]"
              />
            </div>
          )}

          {accounts.length > 0 && (
            <div className="mt-4" role="group" aria-labelledby="ig-pick-account">
              <div id="ig-pick-account" className="text-[13.5px] font-medium text-fg">
                Which account is it?
              </div>
              <p className="mt-0.5 text-[12.5px] text-fg-3">This token reaches more than one Instagram account.</p>
              <div className="mt-2.5 overflow-hidden rounded-xl border border-line-strong">
                {accounts.map((a, i) => (
                  <button
                    key={a.id}
                    type="button"
                    autoFocus={i === 0}
                    disabled={busy}
                    onClick={() => void connect(a.id)}
                    className="flex w-full items-center justify-between gap-3 border-b border-line px-3.5 py-2.5 text-left text-[13.5px] text-fg transition-colors last:border-b-0 hover:bg-hover disabled:opacity-40"
                  >
                    <span className="truncate">@{a.username}</span>
                    <ChevronRight size={14} className="shrink-0 text-fg-3" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {failure && (
            <div role="alert" id="ig-token-problem" className="mt-3 text-[13px] leading-relaxed text-fg">
              <Problem failure={failure} onShowStep={showStep} />
            </div>
          )}

          <div className="mt-4 flex items-center justify-end gap-2">
            {busy && <span className="mr-auto text-[12.5px] text-fg-3">Checking with Instagram…</span>}
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            {accounts.length === 0 && (
              <Button variant="primary" type="submit" disabled={busy || !typed || (needId && igId.length < 5)}>
                {busy ? 'Connecting…' : 'Connect'}
              </Button>
            )}
          </div>
        </form>
      </div>
    </Modal>
  );
}

/** What went wrong with a token, and the one thing to do about it. */
function Problem({ failure, onShowStep }: { failure: { code: ConnectResult['code']; message?: string; olderApp: boolean }; onShowStep: (id: string) => void }) {
  if (failure.code === 'no_insights') {
    return (
      <>
        <p className="text-danger">This token can’t read your numbers.</p>
        {failure.olderApp ? (
          <p className="mt-1">
            The permission <Code>instagram_business_manage_insights</Code> is missing. Add it on the <B>API setup with Instagram login</B> page, press <B>Generate token</B> again, and paste the new token here. The old one can’t be fixed.
          </p>
        ) : (
          <>
            <p className="mt-1">
              The box <Code>instagram_manage_insights</Code> wasn’t ticked (step {INSIGHTS_STEP}). Tick it, press <B>Use this configuration</B>, then <B>Generate token</B> again, and paste the new token here. The old one can’t be fixed.
            </p>
            <Button size="sm" className="mt-2.5" onClick={() => onShowStep('insights')}>
              Show step {INSIGHTS_STEP}
            </Button>
          </>
        )}
      </>
    );
  }
  if (failure.code === 'bad_token') {
    return (
      <>
        <p className="text-danger">{failure.message ?? 'Instagram didn’t accept this token.'}</p>
        <p className="mt-1">Copy the whole token and paste it again. If you no longer have it, press <B>Generate token</B> at Meta for a new one.</p>
      </>
    );
  }
  if (failure.code === 'need_id') {
    return <p className="text-danger">{failure.message ?? 'That ID didn’t work with this token. Check the number and try again.'}</p>;
  }
  return <p className="text-danger">{failure.message ?? 'Instagram couldn’t be connected. Please try again in a moment.'}</p>;
}
