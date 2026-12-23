import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from '../../components/ui/Button';

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * A small row of choices with one of them on (the period, what to rank by).
 * A radio group: Tab lands on the chosen one, the arrow keys, Home and End move
 * and choose. Too narrow for one row, it takes two; nothing is ever cut off.
 */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  size = 'md',
}: {
  value: T;
  /** `title`: the choice in full, when the label is short ("30D"). */
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  /** What is being chosen, for screen readers. */
  label: string;
  size?: 'sm' | 'md';
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const at = options.findIndex((o) => o.value === value);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!options.length || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = STEP[e.key];
    let next: number;
    if (step) next = (Math.max(at, 0) + step + options.length) % options.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = options.length - 1;
    else return;
    e.preventDefault();
    box.current?.querySelectorAll<HTMLElement>('[role=radio]')[next]?.focus();
    if (next !== at) onChange(options[next].value);
  };

  return (
    <div
      ref={box}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="inline-flex h-fit w-fit max-w-full flex-wrap gap-0.5 rounded-[10px] border border-line bg-sunken p-0.5"
    >
      {options.map((o, i) => {
        const on = i === at;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={o.title}
            data-tip={o.title}
            tabIndex={on || (at < 0 && i === 0) ? 0 : -1}
            onClick={() => !on && onChange(o.value)}
            className={cx(
              'rounded-lg font-medium whitespace-nowrap tabular-nums transition-colors select-none',
              size === 'sm' ? 'h-6 px-2.5 text-[12px] pointer-coarse:h-8' : 'h-7 px-3 text-[12.5px] pointer-coarse:h-9',
              on ? 'bg-active text-fg ring-1 ring-line-strong ring-inset' : 'text-fg-3 hover:text-fg',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
