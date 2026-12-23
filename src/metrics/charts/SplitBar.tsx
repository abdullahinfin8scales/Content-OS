import { useState, type ReactNode } from 'react';
import { cx } from '../../components/ui/Button';
import { WALL_TEXT } from './layout';

export interface SplitPart {
  key: string;
  name: string;
  value: number;
  valueLabel: string;
  /** Belongs to the part, not to its place: it stays when the order or the others change. */
  color: string;
}

/**
 * One whole in parts: a colour each with 2 px between them, and every part named
 * with its number next to its colour, in the same order.
 * Pointing at a part, or at its name, picks it out in both places.
 */
export function SplitBar({ parts, label, big }: { parts: SplitPart[]; label: string; big?: boolean }): ReactNode {
  const [on, setOn] = useState<string | null>(null);
  const pick = (key: string) => ({ onPointerEnter: () => setOn(key), onPointerLeave: () => setOn(null) });
  const faded = (key: string) => (on !== null && on !== key ? 'opacity-30' : '');
  return (
    <div role="group" aria-label={label} className={big ? WALL_TEXT : 'text-[13px]'}>
      <div aria-hidden className={cx('flex w-full', big ? 'h-[1.8em] gap-[0.12em]' : 'h-7 gap-0.5')}>
        {parts.map((p) =>
          p.value > 0 ? (
            // Never thinner than 4 px: a tiny part is still a part.
            <span key={p.key} {...pick(p.key)} className={cx('min-w-1 basis-0 transition-opacity duration-150 motion-reduce:transition-none', faded(p.key))} style={{ flexGrow: p.value }}>
              <span className="block h-full rounded" style={{ background: p.color }} />
            </span>
          ) : null,
        )}
      </div>
      <ul role="list" className="mt-[1em] flex flex-wrap gap-x-[1.6em] gap-y-[0.5em]">
        {parts.map((p) => (
          <li key={p.key} {...pick(p.key)} className={cx('flex items-center gap-[0.6em] text-fg transition-opacity duration-150 motion-reduce:transition-none', faded(p.key))}>
            <span aria-hidden className="size-[0.8em] shrink-0 rounded-[0.22em]" style={{ background: p.color }} />
            <span>{p.name}</span>
            <span className="font-medium tabular-nums">{p.valueLabel}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
