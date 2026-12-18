import Dexie, { type Table } from 'dexie';
import type { CustomPlatform, Doc, DocContent, DocText, Folder, Goal, ID, JournalEntry, NonNegotiable, Note, Space, Task } from './types';

/** A change waiting to be uploaded: the latest local change to one record. */
export interface OutboxEntry {
  /** `kind:id`, e.g. `doc:abc123`. */
  key: string;
  kind: 'space' | 'folder' | 'doc' | 'content' | 'platform' | 'nonneg' | 'task' | 'goal' | 'journal' | 'note';
  id: ID;
  /** When the change was made on this device (ms). */
  at: number;
  /** Why the last upload of this change failed, if it did. */
  error?: string;
}

export const DB_NAME = 'infin8-content-os';

export class ContentDB extends Dexie {
  declare spaces: Table<Space, ID>;
  declare folders: Table<Folder, ID>;
  declare docs: Table<Doc, ID>;
  declare contents: Table<DocContent, ID>;
  declare texts: Table<DocText, ID>;
  /** Small app-level records (e.g. the sync owner and cursor). */
  declare meta: Table<{ key: string; value: unknown }, string>;
  /** Social platforms the user added. */
  declare platforms: Table<CustomPlatform, ID>;
  /** Local changes not yet uploaded to the cloud copy (see src/sync). */
  declare outbox: Table<OutboxEntry, string>;
  /** Personal: daily non-negotiables, day tasks, goals, journal and notes. */
  declare nonnegs: Table<NonNegotiable, ID>;
  declare tasks: Table<Task, ID>;
  declare goals: Table<Goal, ID>;
  declare journal: Table<JournalEntry, string>;
  declare notes: Table<Note, ID>;

  constructor(name = DB_NAME) {
    super(name);
    this.version(1).stores({
      spaces: 'id',
      folders: 'id, spaceId, parentId',
      docs: 'id, spaceId, folderId, updatedAt',
      contents: 'id',
      texts: 'id',
    });
    this.version(2).stores({ meta: 'key' });
    this.version(3).stores({ platforms: 'id' });
    this.version(4).stores({ outbox: 'key' });
    this.version(5).stores({ nonnegs: 'id', tasks: 'id, date, goalId, nnId', goals: 'id', journal: 'id', notes: 'id, updatedAt' });
  }
}

/**
 * Erases every space, folder, document, platform and personal record ("Erase
 * everything" in Settings). The deletes go through the outbox like any other
 * write, so when signed in they reach the account too.
 */
export async function clearAllData(db: ContentDB): Promise<void> {
  const names = ['spaces', 'folders', 'docs', 'contents', 'texts', 'platforms', 'nonnegs', 'tasks', 'goals', 'journal', 'notes'] as const;
  const tables = names.map((n) => db.table(n));
  await db.transaction('rw', tables, async () => {
    await Promise.all(tables.map((t) => t.clear()));
  });
}
