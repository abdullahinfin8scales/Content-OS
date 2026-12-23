import { useMemo } from 'react';
import { Segmented } from '../charts/Segmented';
import { SplitBar } from '../charts/SplitBar';
import { percentLabel } from '../numbers';
import type { AudienceKind, AudienceSlice, IgAudience } from '../types';
import { Bars, Plain, Section } from './parts';
import { AUDIENCE_ORDER } from './prefs';

const NAMES: Record<AudienceKind, string> = { age: 'Age', gender: 'Gender', country: 'Countries', city: 'Cities' };
const GENDERS: Record<string, string> = { F: 'Women', M: 'Men', U: 'Not said' };
const GENDER_COLOR: Record<string, string> = { F: 'var(--viz-1)', M: 'var(--viz-2)', U: 'var(--viz-3)' };

/** Rows shown of a long list: the rest is a tail of tiny shares. */
const ROWS = 6;

let regions: Intl.DisplayNames | null = null;
/** "PK" -> "Pakistan"; the code itself when it isn't one. */
function country(code: string): string {
  try {
    regions ??= new Intl.DisplayNames(['en'], { type: 'region' });
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
}

function nameOf(kind: AudienceKind, key: string): string {
  if (kind === 'age') return key.replace('-', '–');
  if (kind === 'gender') return GENDERS[key] ?? key;
  return kind === 'country' ? country(key) : key;
}

/** Ages go from young to old, everything else from most to least. */
const inOrder = (kind: AudienceKind, slices: AudienceSlice[]) => (kind === 'age' ? [...slices].sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true })) : slices);

/** Who follows the account, one side of it at a time. */
export function Audience({ audience, followers, title, kind, onKind }: { audience: IgAudience | null; followers: number | null; title: string; kind: AudienceKind; onKind: (k: AudienceKind) => void }) {
  const known = AUDIENCE_ORDER.filter((k) => audience?.[k]?.length);
  // The chosen side may be missing for this account.
  const shown = known.includes(kind) ? kind : known[0];
  const rows = useMemo(() => {
    if (!shown) return [];
    const list = inOrder(shown, audience?.[shown] ?? []);
    return (shown === 'age' ? list : list.slice(0, ROWS)).map((s) => ({ key: s.key, name: nameOf(shown, s.key), value: s.share, valueLabel: percentLabel(s.share) }));
  }, [audience, shown]);

  if (!shown) {
    return (
      <Section id="dash-audience" title={title}>
        <Plain>
          {followers !== null && followers < 100
            ? 'Instagram tells who follows an account once it has 100 followers.'
            : 'Ages, countries and cities show up here with the next update.'}
        </Plain>
      </Section>
    );
  }
  return (
    <Section
      id="dash-audience"
      title={title}
      about={shown === 'gender' && !rows.some((r) => r.key === 'U') ? 'Of the followers whose gender Instagram knows' : shown !== 'age' && (audience?.[shown]?.length ?? 0) > ROWS ? `The ${ROWS} largest, share of followers` : 'Share of followers'}
      action={known.length > 1 && <Segmented size="sm" label="Show followers by" value={shown} options={known.map((k) => ({ value: k, label: NAMES[k] }))} onChange={onKind} />}
    >
      {shown === 'gender' ? <SplitBar label="Followers by gender" parts={rows.map((r) => ({ ...r, color: GENDER_COLOR[r.key] ?? 'var(--viz-4)' }))} /> : <Bars label={`Followers by ${NAMES[shown].toLowerCase()}`} rows={rows} color="var(--viz-2)" />}
    </Section>
  );
}
