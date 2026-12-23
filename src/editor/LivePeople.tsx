import { useEffect, useState } from 'react';
import { colorOf, initials } from '../live/people';
import type { LiveSession, Person } from '../live/session';
import { useAuth } from '../state/auth';
import { useTeam } from '../state/team';

/** Who else has this document open, kept up to date. */
export function usePeople(session: LiveSession): Person[] {
  const [people, setPeople] = useState<Person[]>(() => session.people());
  useEffect(() => {
    const update = () => setPeople(session.people());
    update();
    return session.on('people', update);
  }, [session]);
  return people;
}

const SHOWN = 4;

/** One round badge per person in the document, in the colour of their cursor. */
export function LivePeople({ people }: { people: Person[] }) {
  const team = useTeam((s) => s.teammates);
  const myId = useAuth((s) => s.user?.id);
  // Someone with the document open twice is shown once.
  const byPerson = new Map<string, Person>();
  for (const p of people) {
    const known = byPerson.get(p.uid);
    byPerson.set(p.uid, known ? { ...known, writing: known.writing || p.writing, role: known.role === 'edit' ? 'edit' : p.role } : p);
  }
  const list = [...byPerson.values()];
  if (!list.length) return null;
  const more = list.length - SHOWN;
  return (
    <div className="mr-1.5 flex items-center -space-x-1.5" role="list" aria-label="In this document">
      {list.slice(0, SHOWN).map((p) => {
        const name = p.uid === myId ? `${p.name} (you, on another device or tab)` : p.name;
        const label = `${name} · ${p.writing ? 'writing' : p.role === 'edit' ? 'here' : 'viewing'}`;
        return (
          <span
            key={p.uid}
            role="listitem"
            aria-label={label}
            data-tip={label}
            className="live-badge"
            data-writing={p.writing || undefined}
            style={{ backgroundColor: colorOf(p.uid, team) }}
          >
            {initials(p.name)}
          </span>
        );
      })}
      {more > 0 && (
        <span role="listitem" className="live-badge bg-canvas text-fg" data-tip={list.slice(SHOWN).map((p) => p.name).join(', ')}>
          +{more}
        </span>
      )}
    </div>
  );
}
