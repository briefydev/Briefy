// A failed check's evidence is its last words, and the lines that name what failed. A long log loses most of its errors
// that way, so the whole of it is kept where the worker that fixes it can read it.
import { lstat, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { failureLines } from '../core/check-words.js';
import { tryCatch } from '../core/result.js';
import { knownSaidHidden } from '../core/secrets.js';
import { secretsKnown } from '../providers/keys.js';
import { withoutAnsi } from './filter.js';
import { scratchOf } from './scratch.js';

/** The failure lines a send-back names itself; past it, how many more the log holds. */
const NAMED = 60;
const OWNER_ONLY = 0o600;

/** One file per check, so a check that fails again says the same place. Taken off first and made new: a link the worker
 *  left under that name is never written through. */
const kept = async (checkout: string, name: string, text: string): Promise<string | null> => {
  const made = await tryCatch(async () => {
    const { dir } = scratchOf(checkout), file = join(dir, `check-${name.replace(/[^\w-]/gu, '_')}.log`);
    if (!(await lstat(dir)).isDirectory()) return null;
    await rm(file, { force: true });
    await writeFile(file, text, { flag: 'wx', mode: OWNER_ONLY });
    return file;
  });
  return made.ok ? made.value : null;
};

/** What a worker is told past a failed check's `evidence`: the other lines that say what failed, how much of the log it
 *  was shown, and the file in its own temporary folder that holds all of it. Nothing where the evidence is the whole
 *  output. Kept apart from the evidence, which is compared between rounds and shown to people. */
export const checkLog = async (checkout: string, name: string, output: string, evidence: string): Promise<{ readonly log?: string }> => {
  const text = knownSaidHidden(withoutAnsi(output).trim(), secretsKnown());
  if (evidence.includes(text)) return {};
  const more = failureLines(text, Number.POSITIVE_INFINITY).filter((line) => !evidence.includes(line)), left = more.length - NAMED;
  const file = await kept(checkout, name, text);
  const where = file === null ? 'the rest could not be kept' : `the whole log is in ${file}`;
  return { log: [
    ...(more.length === 0 ? [] : ['Other lines that say what failed:', ...more.slice(0, NAMED), ...(left > 0 ? [`… and ${String(left)} more`] : [])]),
    `(cut from ${String(text.length)} characters; ${where})`,
  ].join('\n') };
};
