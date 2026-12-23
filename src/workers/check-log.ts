// A failed check's evidence is its last words, and the lines that name what failed. A long log loses most of its errors
// that way, so the whole of it is kept where the worker that fixes it can read it.
import { join } from 'node:path';
import { failureLines } from '../core/check-words.js';
import { tryCatch } from '../core/result.js';
import { knownSaidHidden } from '../core/secrets.js';
import { secretsKnown } from '../providers/keys.js';
import { withoutAnsi } from './filter.js';
import { jailWritten } from './jail-written.js';
import { scratchOf } from './scratch.js';

/** The failure lines a send-back names itself; past it, how many more the log holds. */
const NAMED = 60;

/** One file per check, so a check that fails again says the same place. The worker writes that folder, so it is written
 *  as every such folder is; one never made, a checkout with no worker, keeps nothing. */
const kept = async (checkout: string, name: string, text: string): Promise<string | null> => {
  const made = await tryCatch(async () => {
    const { dir } = scratchOf(checkout), file = `check-${name.replace(/[^\w-]/gu, '_')}.log`, written = await jailWritten(dir).write(file, text);
    return written.ok ? join(dir, file) : null;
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
