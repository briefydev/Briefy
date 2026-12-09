// File identity for facts asked of a CLI: replacing a binary or its config invalidates its answer.
import { realpathSync, statSync, type Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { attempt, tryCatch, type Result } from '../core/result.js';

export type StampedFile = { readonly at: string; readonly stamp: string };

/** The file where it really is, and what its stat says of it; null where either could not be read. */
const stamped = (at: Result<string, Error>, st: Result<Stats, Error> | null): StampedFile | null =>
  at.ok && st?.ok === true ? { at: at.value, stamp: `${String(st.value.ino)}:${String(st.value.size)}:${String(st.value.mtimeMs)}:${String(st.value.ctimeMs)}` } : null;

export const stampOf = (file: string): StampedFile | null => {
  const at = attempt(() => realpathSync(file));
  return stamped(at, at.ok ? attempt(() => statSync(at.value)) : null);
};

/** `stampOf`, read without holding the loop: what a stamp asked on every refresh of a pane reads (scale step 1). */
export const stampNow = async (file: string): Promise<StampedFile | null> => {
  const at = await tryCatch(() => realpath(file));
  return stamped(at, at.ok ? await tryCatch(() => stat(at.value)) : null);
};
