// **A file the person said to commit, though it read as a secret, lands as they said** (`harness/salvage.ts`, the card
// that asks): the yes is kept here by the file's path and its git blob as it was when they were asked, in Briefy's
// home, where no worker's jail writes. What lands is then read past exactly those files (`landed-secrets.ts`), except
// for a key Briefy holds, which never lands. A file changed after the card has another blob, and is read as any other.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { log } from '../core/log.js';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import { daemonGit } from './daemon-git.js';

/** Read through `paths.home` when asked, so a test's own home is the one written. */
const fileOf = (): string => join(paths.home, 'secrets-said-yes.json');
const record = z.array(z.string());

/** One file as the person was shown it: its blob and its path, in one key. */
export const yesKey = (path: string, blob: string): string => `${blob} ${path}`;

const read = async (): Promise<readonly string[]> => {
  const text = await tryCatch(() => readFile(fileOf(), 'utf8'));
  const parsed = text.ok ? attempt(() => record.safeParse(JSON.parse(text.value))) : text;
  return parsed.ok && parsed.value.success ? parsed.value.data : [];
};

/** The files said yes to, by `yesKey`. */
export const saidYes = async (): Promise<ReadonlySet<string>> => new Set(await read());

/** One write at a time, so two cards answered together both keep their yes. */
let writing: Promise<void> = Promise.resolve();

/** Asks `ask` whether to commit `files` of the checkout `cwd`, each read as it is on disk first, as git would store it
 *  with no filter; on a yes, keeps them. Where they cannot be read, nothing is kept: the commit is then read for
 *  secrets where it would land, as any other. */
export const askedKept = async (cwd: string, files: readonly string[], ask: () => Promise<boolean>): Promise<boolean> => {
  const blobs = await daemonGit(cwd, ['hash-object', '--no-filters', '--', ...files]);
  const yes = await ask(), shown = blobs.ok ? blobs.value.split('\n') : [];
  if (!yes || shown.length !== files.length) return yes;
  writing = writing.then(async () => {
    await writeOwnerOnly(fileOf(), JSON.stringify([...new Set([...(await read()), ...files.map((f, i) => yesKey(f, shown[i] ?? ''))])]));
  }).catch((e: unknown) => { log(`a yes to commit ${files.join(', ')} could not be kept, so where it lands it is read for secrets as any file: ${String(e)}`); });
  await writing;
  return yes;
};
