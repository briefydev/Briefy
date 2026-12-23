// The helper program Codex runs its commands through, which lies beside it. Newer versions run nothing without it, and
// say only that it was not found where the sandbox hides it: Codex's own installer keeps both in a folder no jail reads.
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { attempt } from '../core/result.js';
import type { WorkerEvent } from './adapter.js';
import type { JailRules } from './jail.js';
import { real } from './jail-paths.js';

const HELPER = 'codex-code-mode-host';

/** The helper beside `program`'s own file, or null where there is none; a link is none, as it can lead anywhere. */
export const helperOf = (program: string): string | null => {
  const at = join(dirname(real(program)), HELPER), found = attempt(() => lstatSync(at));
  return found.ok && found.value.isFile() ? at : null;
};

/** Puts why, and what to do, on Codex's own error where it names a helper that is there and that `rules` close. */
export const helperExplained = (program: string, rules: Pick<JailRules, 'reads'>): ((e: WorkerEvent) => WorkerEvent) => {
  const helper = helperOf(program);
  if (helper === null || rules.reads(helper)) return (e) => e;
  return (e) => (e.type !== 'error' || e.fault !== undefined || !e.message.includes(helper) ? e : { ...e, fault: {
    what: 'Codex cannot reach its helper program',
    why: `Briefy’s sandbox does not read the folder Codex is installed in (${dirname(helper)}). Codex 0.177.1 runs no command without that helper.`,
    next: 'Install Codex outside the closed folders of your home, with Homebrew for example, and send it again',
    fix: { again: true },
  } });
};
