/**
 * Open note editors save on a short delay. Anything that reads or changes the
 * tree while a note is being edited saves it first: `EditorSession.flush` does
 * it for every open note, `flushNote` for one.
 */
const flushers = new Map<string, () => void>();

/** Register the open editor of note `id`; returns the unregister function. */
export function registerNoteFlush(id: string, flush: () => void): () => void {
  flushers.set(id, flush);
  return () => {
    if (flushers.get(id) === flush) flushers.delete(id);
  };
}

/** Save note `id` now if an editor has it open. */
export function flushNote(id: string): void {
  flushers.get(id)?.();
}

/** Save every note an editor has open. */
export function flushOpenNotes(): void {
  for (const flush of flushers.values()) flush();
}
