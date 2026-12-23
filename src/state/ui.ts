import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Section } from '../lib/router';
import type { ID, Status } from '../lib/types';

export interface DocLocation {
  spaceId: ID;
  folderId: ID | null;
}

/** A document to create as soon as the (first) space exists. */
export interface PendingDoc {
  templateId: string;
  overrides?: { status?: Status; publishDate?: string };
}

export interface NewDocRequest {
  spaceId?: ID;
  folderId?: ID | null;
  status?: Status;
  publishDate?: string;
}

interface UIState {
  /** Mobile drawer. */
  sidebarOpen: boolean;
  /** Desktop: sidebar tucked away. */
  sidebarHidden: boolean;
  detailsOpen: boolean;
  focusMode: boolean;
  paletteOpen: boolean;
  settingsOpen: boolean;
  newDoc: NewDocRequest | null;
  spaceDialog: { editId?: ID; then?: PendingDoc } | null;
  moveItem: { kind: 'doc' | 'folder'; id: ID } | null;
  /** "Share" dialog for one of your spaces. */
  shareSpaceId: ID | null;
  /** "Connect Instagram" dialog (with the setup steps). */
  connectInstagram: boolean;
  /** "Link to a script" dialog: pick the document an Instagram post belongs to. */
  linkPostId: string | null;
  /** "Connect an existing post" dialog: the chosen post will follow `afterDocId`. */
  connectPost: { afterDocId: ID } | null;
  renamingId: ID | null;
  expanded: Record<ID, boolean>;
  lastLocation: DocLocation | null;
  libraryLayout: 'list' | 'grid';
  /** The sidebar section being shown: Personal or Content OS. */
  section: Section;
  /** The last page opened in each section, so switching sections goes back to it. */
  lastHash: Record<Section, string>;
  /** Asks the day view to focus "Add a task" or the journal (honoured for a moment after `at`). */
  dayFocus: { target: 'task' | 'journal'; at: number } | null;
  set: (patch: Partial<Omit<UIState, 'set' | 'setExpanded'>>) => void;
  setExpanded: (id: ID, value: boolean) => void;
}

export const useUI = create<UIState>()(
  persist(
    (set) => ({
      sidebarOpen: false,
      sidebarHidden: false,
      detailsOpen: true,
      focusMode: false,
      paletteOpen: false,
      settingsOpen: false,
      newDoc: null,
      spaceDialog: null,
      moveItem: null,
      shareSpaceId: null,
      connectInstagram: false,
      linkPostId: null,
      connectPost: null,
      renamingId: null,
      expanded: {},
      lastLocation: null,
      libraryLayout: 'list',
      section: 'personal',
      lastHash: { personal: '#', content: '#content' },
      dayFocus: null,
      set: (patch) => set(patch),
      setExpanded: (id, value) => set((s) => ({ expanded: { ...s.expanded, [id]: value } })),
    }),
    {
      name: 'infin8.ui',
      version: 1,
      partialize: (s) => ({
        sidebarHidden: s.sidebarHidden,
        detailsOpen: s.detailsOpen,
        expanded: s.expanded,
        lastLocation: s.lastLocation,
        libraryLayout: s.libraryLayout,
        lastHash: s.lastHash,
      }),
    },
  ),
);

/** Spaces default to expanded, folders to collapsed. */
export function isExpanded(expanded: Record<ID, boolean>, id: ID, fallback: boolean): boolean {
  return expanded[id] ?? fallback;
}
