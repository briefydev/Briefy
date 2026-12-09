// **A session an earlier worker left, taken up again** (5a, 2026-10-29). A task's worker CLI keeps its session in the
// worker's private home (`vendor-home.ts`), and the worker that takes the task up after a stop — the next `/resume`, or
// the daemon after an update — is another worker with another home: worker ids are counted afresh by every daemon, so
// it is seldom the one that wrote it, and spawning on that id again would let two live workers share a home. Its
// transcript is copied into the new worker's own home instead, under the folder the earlier CLI filed it in, and the
// CLI is started on it there. The earlier home is read and never written. Each adapter says where its CLI files a
// session (`SessionLayout`); one with no layout starts fresh.
//
// The session's own folder beside its transcript goes with it — its tool results, which the CLI keeps under its own
// projects folder by session (a transcript names each by its path) — and **only what that CLI wrote there**: a link an
// agent planted in the earlier home is neither followed nor copied, and the copy lands on a folder made anew, so a link
// left in the new home takes nothing it writes elsewhere.
//
// **Off the daemon's loop** (design §4.1): the copy is awaited by the adapter before its CLI starts, never made inside the
// spawn. A copy that finds no transcript leaves the CLI to refuse the session, and the runner goes on fresh on the same
// CLI (`harness/reopen.ts orFresh`).
import { copyFile, cp, lstat, readdir, rm } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tryCatch } from '../core/result.js';
import type { KeptSession, SpawnOptions } from './adapter.js';
import { putAwayAsync, realFoldersAsync } from './jail-paths.js';

/** A checkout folder with named transcripts, or nested rollout folders whose filenames end in the session id. */
export type SessionLayout = { readonly folder: string; readonly file: (session: string) => string; readonly nested?: true };

/** A file or a folder the CLI wrote — never a link, nor anything else an agent could leave in its place. */
const written = async (path: string): Promise<boolean> => {
  const kind = await tryCatch(() => lstat(path));
  return kind.ok && (kind.value.isFile() || kind.value.isDirectory());
};

/** Find only real folders/files, never following links planted in the earlier home. */
type Filing = { readonly file: string; readonly nested: boolean };
const transcriptIn = async (from: string, name: Dirent, at: Filing): Promise<string> => {
  if (at.nested && name.isFile()) return name.name.endsWith(at.file) ? name.name : '';
  if (!name.isDirectory()) return '';
  const found = at.nested ? await filedIn(join(from, name.name), at) : await written(join(from, name.name, at.file)) ? at.file : '';
  return found === '' ? '' : join(name.name, found);
};
const filedIn = async (from: string, at: Filing): Promise<string> => {
  const kind = await tryCatch(() => lstat(from));
  if (!kind.ok || !kind.value.isDirectory()) return '';
  const names = await readdir(from, { withFileTypes: true });
  for (const name of names) {
    const found = await transcriptIn(from, name, at);
    if (found !== '') return found;
  }
  return '';
};

/** The transcript and the session's own folder, from the earlier home's `from` into this home's `to`: every folder down
 *  made the way a home's are (`realFolders`), a link where the transcript goes put away, the session's folder replaced
 *  whole, and nothing in it but files and folders. */
const carry = async (kept: KeptSession, at: { readonly home: string; readonly from: string; readonly to: string; readonly file: string; readonly nested: boolean }): Promise<void> => {
  const found = await filedIn(at.from, at);
  if (found === '') return;
  const folder = dirname(found), file = basename(found);
  const [was, into] = [join(at.from, folder), join(at.to, folder)];
  await realFoldersAsync(at.home, into);
  await putAwayAsync(join(into, file), { file: true });
  await copyFile(join(was, file), join(into, file));
  if (at.nested) return;
  await rm(join(into, kept.session), { recursive: true, force: true });
  if (await written(join(was, kept.session))) await cp(join(was, kept.session), join(into, kept.session), { recursive: true, filter: written });
};

/** A spawn on the kept session (`SpawnOptions.kept`), and the copy of its transcript into this worker's home its CLI is to
 *  wait for — or the spawn as it was, fresh, where the checkout is another. `carried` never fails: what it could not
 *  copy, the CLI does not find. */
export const takenUp = (o: SpawnOptions, layout: SessionLayout): { readonly o: SpawnOptions; readonly carried: Promise<void> | null } => {
  const kept = o.kept;
  if (kept === undefined || o.resume !== undefined || o.vendorHome === null || kept.cwd !== o.cwd) return { o, carried: null };
  const at = { home: o.vendorHome, from: join(kept.home, layout.folder), to: join(o.vendorHome, layout.folder), file: layout.file(kept.session), nested: layout.nested === true };
  return { o: { ...o, resume: kept.session }, carried: at.from === at.to ? null : tryCatch(() => carry(kept, at)).then(() => undefined) };
};
