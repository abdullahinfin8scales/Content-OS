import type { ID } from '../lib/types';
import type { DocVersion, VersionReason, VersionText } from '../lib/versions';
import { supabase, toSyncError } from '../sync/supabase';

/**
 * Older versions of a document, straight from the database (migration 0007):
 * they never sit on the device. Only the document's owner and the space's
 * editors get any. Each call throws a `SyncError` with a message to show.
 */

interface Row {
  id: number;
  title: string;
  edited_at: string;
  editor_id: string | null;
  kept_by: string | null;
  why: VersionReason;
}

/** A document's versions, newest first, without their text. */
export async function listVersions(ownerId: string, docId: ID): Promise<DocVersion[]> {
  const { data, error, status } = await supabase().rpc('doc_versions_list', { p_owner: ownerId, p_doc: docId });
  if (error) throw toSyncError(status, error);
  return ((data ?? []) as Row[]).map((r) => ({ id: r.id, title: r.title, editedAt: Date.parse(r.edited_at), editorId: r.editor_id, keptBy: r.kept_by, why: r.why }));
}

/** One version with its text and pictures. Null when it is no longer kept. */
export async function getVersion(id: number): Promise<VersionText | null> {
  const { data, error, status } = await supabase().rpc('doc_version_get', { p_id: id });
  if (error) throw toSyncError(status, error);
  return (data as VersionText | null) ?? null;
}

/** Keeps the document as the cloud has it now, right before an older version is put back. */
export async function keepVersion(ownerId: string, docId: ID): Promise<void> {
  const { error, status } = await supabase().rpc('doc_version_keep', { p_owner: ownerId, p_doc: docId });
  if (error) throw toSyncError(status, error);
}
