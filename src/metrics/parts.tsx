import { Clapperboard, GalleryHorizontalEnd, Image as ImageIcon, Info, Play, TriangleAlert } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { PlatformIcon } from '../components/ui/Badges';
import { Button, cx } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { LIVE_URL } from '../lib/env';
import { useMe, useTeam } from '../state/team';
import { useUI } from '../state/ui';
import type { IgKind } from './types';

/* -------------------------------- Hooks -------------------------------- */

/** The current time, moving on every minute, so "5m ago" stays true while a page is open. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** An element's width in pixels, kept up to date (0 until it is measured). */
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width];
}

/* -------------------------------- Cover -------------------------------- */

const KIND_ICON = { reel: Clapperboard, video: Play, carousel: GalleryHorizontalEnd, image: ImageIcon } as const;

/** A post's cover; its kind's glyph when there is no picture or it doesn't load. Decorative: the title is always next to it. */
export function Cover({ url, kind, className, glyph = 16 }: { url: string | null; kind: IgKind; className?: string; glyph?: number }) {
  const [broken, setBroken] = useState<string | null>(null);
  const Icon = KIND_ICON[kind] ?? ImageIcon;
  return (
    <span aria-hidden className={cx('flex shrink-0 items-center justify-center overflow-hidden border border-line bg-sunken text-fg-3', className)}>
      {url && url !== broken ? (
        <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(url)} className="h-full w-full object-cover" />
      ) : (
        <Icon size={glyph} />
      )}
    </span>
  );
}

/* ------------------------------- Figures ------------------------------- */

// Without kerning where it is large: that slides the point under a 7, and 57.1K reads as 571K.
const VALUE_SIZE = {
  md: 'text-[18px] leading-tight',
  lg: 'text-[22px] leading-tight tracking-[-0.01em] [font-kerning:none]',
  hero: 'text-[40px] leading-none tracking-[-0.01em] [font-kerning:none] sm:text-[48px]',
};

/** One number with its name; goes inside a `<dl>`. */
export function Figure({ label, value, hint, size = 'md' }: { label: string; value: string; hint?: string; size?: keyof typeof VALUE_SIZE }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-fg-3">{label}</dt>
      <dd className={cx('mt-1 font-[560] text-fg tabular-nums', size === 'hero' && 'mt-2', VALUE_SIZE[size])}>{value}</dd>
      {hint && <dd className="mt-1 text-[11.5px] leading-snug text-fg-3 tabular-nums">{hint}</dd>}
    </div>
  );
}

/* ------------------------------- Messages ------------------------------ */

/** One plain message above the content: what is going on, and the button that fixes it. */
export function Notice({ title, body, action, tone = 'warn' }: { title: string; body?: ReactNode; action?: ReactNode; tone?: 'warn' | 'info' }) {
  const Icon = tone === 'warn' ? TriangleAlert : Info;
  return (
    <div role="status" className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-line-strong bg-raised px-4 py-3.5">
      <div className="flex min-w-[220px] flex-1 items-start gap-3">
        <Icon size={16} aria-hidden className="mt-0.5 shrink-0 text-fg" />
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-fg">{title}</p>
          {body && <p className="mt-0.5 text-[13px] leading-relaxed text-fg-3">{body}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

const PANEL = 'rounded-2xl border border-dashed border-line-strong';

/** A message in place of a list. */
export function EmptyPanel(props: { title: string; body?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className={PANEL}>
      <EmptyState compact {...props} />
    </div>
  );
}

/** The local-only build has no accounts, so there is nothing to connect to. */
export function NeedsAccount() {
  return (
    <EmptyPanel
      icon={<PlatformIcon platform="instagram" size={24} className="text-viz-1" />}
      title="Instagram numbers need an account"
      body={
        <>
          This copy of the app works on this device only and can’t reach Instagram. Sign in at{' '}
          <a href={LIVE_URL} className="font-medium text-fg underline underline-offset-2">
            {LIVE_URL.replace('https://', '')}
          </a>{' '}
          to see your posts and their numbers.
        </>
      }
    />
  );
}

export function openConnect() {
  useUI.getState().set({ connectInstagram: true });
}

const STEPS = [
  'Make a token at Meta: a code that lets this app read your numbers. The next screen shows every click.',
  'Paste it in, once.',
  'Your posts and their numbers arrive, and keep updating by themselves.',
];

/** Nothing was ever connected: what it does, how it goes, and one button. */
export function ConnectPrompt() {
  return (
    <div className={cx(PANEL, 'flex flex-col items-center px-6 py-12')}>
      <PlatformIcon platform="instagram" size={26} className="text-viz-1" />
      <h2 className="mt-5 text-center text-[17px] font-[560] tracking-[-0.01em] text-fg">See how each of your posts is doing</h2>
      <p className="mt-1.5 max-w-sm text-center text-[13px] leading-relaxed text-fg-3">
        Connect Instagram once, and every post shows up here with its views, likes, watch time and more.
      </p>
      <ol className="mt-6 flex w-full max-w-sm flex-col gap-3">
        {STEPS.map((step, i) => (
          <li key={step} className="flex items-start gap-3 text-[13.5px] leading-relaxed text-fg">
            <span aria-hidden className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-line-strong text-[11px] font-medium tabular-nums">
              {i + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
      <Button variant="primary" className="mt-7" onClick={openConnect}>
        Connect Instagram
      </Button>
    </div>
  );
}

/** The team's admin, by name, for sentences: "Abdullah", or "your team's admin". */
export function useAdminName(): string {
  return useTeam((s) => s.teammates.find((t) => t.isAdmin && !t.removed)?.name.trim()) || 'your team’s admin';
}

/** No Instagram account is connected: the admin can do something about it, everyone else waits for them. */
export function NotConnected() {
  const me = useMe();
  const admin = useAdminName();
  // The team list isn't in yet: say neither.
  if (!me) return <Bone className="h-[280px] rounded-2xl!" />;
  if (me.isAdmin) return <ConnectPrompt />;
  return (
    <EmptyPanel
      icon={<PlatformIcon platform="instagram" size={24} className="text-viz-1" />}
      title="No numbers yet"
      body={`The numbers show up here by themselves as soon as ${admin} connects Instagram.`}
    />
  );
}

/** A grey bar where text or a number will be. */
export function Bone({ className }: { className?: string }) {
  return <div className={cx('rounded bg-hover motion-safe:animate-pulse', className)} />;
}

/** The look of a secondary button, for links that leave the app. */
export const LINK_BUTTON =
  'inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-[10px] border border-line-strong bg-raised px-3.5 text-[13.5px] font-medium whitespace-nowrap text-fg transition-colors select-none hover:border-fg-4 hover:bg-hover';
