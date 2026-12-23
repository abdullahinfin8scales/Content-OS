import type { ReactNode } from 'react';
import { cx } from '../../components/ui/Button';
import { barShare, WALL_TEXT } from './layout';

export interface BarRow {
  key: string;
  name: string;
  value: number;
  valueLabel: string;
  hint?: string;
  lead?: ReactNode;
  href?: string;
}

/**
 * Ranked bars lying on their side: a name, one number, and under them a bar that
 * starts at the same edge in every row. Rows with an address are links.
 */
export function BarList({
  rows,
  label,
  max,
  color = 'var(--viz-1)',
  big,
}: {
  rows: BarRow[];
  /** What is ranked, for screen readers. */
  label: string;
  /** What a full bar stands for; the largest value when left out. */
  max?: number;
  /** One for all rows: they are told apart by their names, and the length says how much. */
  color?: string;
  big?: boolean;
}): ReactNode {
  const top = max ?? Math.max(0, ...rows.map((r) => r.value));
  // The same room around every row, a link or not, so all bars start at the same edge.
  const box = cx('flex items-center rounded-[10px]', big ? 'gap-[1em] px-[0.5em] py-[0.5em]' : 'gap-3 px-2 py-2');
  return (
    // Long names must not make the page wider than the screen.
    <ul role="list" aria-label={label} className={cx('flex w-full flex-col [contain:inline-size]', big ? WALL_TEXT : 'text-[13px]')}>
      {rows.map((row) => {
        const body = (
          <>
            {row.lead}
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-[1em] leading-[1.4]">
                <span title={row.name} className={cx('min-w-0 flex-1 text-fg', row.href ? 'truncate' : 'line-clamp-2 break-words')}>
                  {row.name}
                </span>
                <span className="shrink-0 font-medium text-fg tabular-nums">{row.valueLabel}</span>
              </span>
              <span aria-hidden className={cx('mt-[0.5em] flex', big ? 'h-[0.7em]' : 'h-2')}>
                <span className={cx('rounded-r-[4px] transition-[width] duration-300 ease-out motion-reduce:transition-none', big && 'rounded-r-[0.25em]')} style={{ width: `${barShare(row.value, top)}%`, background: color }} />
              </span>
              {row.hint && <span className={cx('mt-[0.45em] block truncate text-fg-3 tabular-nums', big ? 'text-[0.8em]' : 'text-[12px]')}>{row.hint}</span>}
            </span>
          </>
        );
        return (
          <li key={row.key}>
            {row.href ? (
              <a href={row.href} className={cx(box, 'transition-colors hover:bg-hover focus-visible:outline-offset-0')}>
                {body}
              </a>
            ) : (
              <div className={box}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
