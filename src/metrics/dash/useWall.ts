import { useCallback, useEffect, useRef, useState } from 'react';

/** Writing somewhere: a letter belongs to the text then. Sliders are inputs too, but take no letters. */
function isTyping(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return false;
  return el.isContentEditable || (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !(el instanceof HTMLInputElement && el.type === 'range'));
}

/** A dialog or menu is open: keys are for it. */
const covered = () => !!document.querySelector('[aria-modal="true"]:not([data-wall]), [role="menu"]');

/**
 * The full-screen view: on and off by button or the F key, and off with Escape.
 * The browser's own full screen is used where it is allowed; elsewhere (iPhone) the
 * view covers the page instead. `button` gets the focus back afterwards.
 */
export function useWall(allowed: boolean) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const wanted = useRef(false);
  /** The browser is in full screen because of this view. */
  const full = useRef(false);
  /** The browser is on its way in or out. */
  const moving = useRef(false);

  // Going in and out takes the browser a moment, and somebody can change their mind in it. So one
  // step at a time, until it is where it was last wanted.
  const settle = useCallback(() => {
    if (moving.current) return;
    const want = wanted.current;
    full.current = want && !!document.fullscreenElement;
    if (want === !!document.fullscreenElement) return;
    const step = want ? document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }) : document.exitFullscreen();
    if (!step) return;
    moving.current = true;
    const done = (worked: boolean) => {
      moving.current = false;
      // Not allowed: the view still covers the page, and asking again wouldn't help.
      if (worked || wanted.current !== want) settle();
    };
    step.then(
      () => done(true),
      () => done(false),
    );
  }, []);

  const leave = useCallback(() => {
    if (!wanted.current) return;
    wanted.current = false;
    setOpen(false);
    settle();
    // After the page behind it can be reached again.
    requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
  }, [settle]);

  const enter = useCallback(() => {
    if (wanted.current) return;
    wanted.current = true;
    setOpen(true);
    // Here and not after drawing: browsers only allow it right after a click or a key.
    settle();
  }, [settle]);

  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || covered()) return;
      if (e.key === 'Escape' && wanted.current) {
        e.preventDefault();
        leave();
      } else if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !isTyping(e.target)) {
        e.preventDefault();
        if (wanted.current) leave();
        else enter();
      }
    };
    // In real full screen the browser keeps Escape to itself, and tells about it this way.
    const onChange = () => !document.fullscreenElement && full.current && leave();
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onChange);
    };
  }, [allowed, enter, leave]);

  // Opening a post from it, or losing the numbers, ends it too.
  useEffect(() => {
    if (!allowed) leave();
  }, [allowed, leave]);
  useEffect(
    () => () => {
      if (!wanted.current) return;
      wanted.current = false;
      settle();
    },
    [settle],
  );

  return { open, enter, leave, button };
}
