// The helper program Codex runs its commands through, which lies beside it. Newer versions run nothing without it, and
// say only that it was not found where the sandbox hides it: Codex's own installer keeps both in a folder no jail reads.
import { lstat, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { codexBinary } from '../providers/cli-bins.js';
import type { WorkerEvent } from './adapter.js';
import type { JailRules } from './jail.js';
import { givenWhile } from './place-answers.js';

const HELPER = 'codex-code-mode-host';

/** The helper beside `program`'s own file, or null where there is none; a link is none, as it can lead anywhere. Found, it
 *  is where the disk has it, asked off the daemon's thread. */
export const helperOf = async (program: string): Promise<string | null> => {
  const found = await tryCatch(async () => { const at = join(dirname(await realpath(program)), HELPER); return (await lstat(at)).isFile() ? at : null; });
  return found.ok ? found.value : null;
};

/** The helper of each Codex a worker may be started on, for its jail to read: that file alone, nothing beside it. */
export const codexHelpers = async (picks: readonly Parameters<typeof codexBinary>[0][]): Promise<readonly string[]> => {
  const found = await Promise.all(picks.map(async (pick) => { const bin = codexBinary(pick); return bin.ok ? await helperOf(bin.value) : null; }));
  return [...new Set(found.filter((helper) => helper !== null))];
};

/** Puts why, and what to do, on Codex's own error where it names a helper that is there and that `rules` close. */
export const helperExplained = (program: string, rules: Pick<JailRules, 'reads'>) => async (e: WorkerEvent): Promise<WorkerEvent> => {
  if (e.type !== 'error' || e.fault !== undefined) return e;
  const helper = await helperOf(program);
  return helper === null || givenWhile(new Map([[helper, helper]]), () => rules.reads(helper)) || !e.message.includes(helper) ? e : { ...e, fault: {
    what: 'Codex cannot reach its helper program',
    why: `Briefy’s sandbox does not read the folder Codex is installed in (${dirname(helper)}). Codex 0.177.1 runs no command without that helper.`,
    next: 'Install Codex outside the closed folders of your home, with Homebrew for example, and send it again',
    fix: { again: true },
  } };
};
