// **What earlier versions kept that no agent can act on, set right once**: a line the learning loop kept off one of
// Briefy's own checks — "pass summary before reporting done". It names a check no agent is told of, and what the check
// asks every worker's contract now says (`workers/report.ts`). A check of the repo's own still teaches
// (`harness/learned.ts`), and a line you wrote yourself is never touched here.
//
// Said once, in words, like the sign-ins sweep (`workers/login-sweep.ts`).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { writeWhole } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import type { Memory, Store } from './store.js';

/** The mark that this home was set right, so it is done and said once. */
const MARK = 'old-lines-set-right';
/** The names Briefy's own checks have had, as the loop's old lines spelt them (`pass <name> before reporting done`). */
const BRIEFYS_CHECKS: ReadonlySet<string> = new Set(['brief', 'brief is work', 'committed', 'summary', 'checks', 'suite held', 'tests cut', 'the tester’s tests', 'read the change', 'changed nothing', 'findings placed', 'assumptions']);
/** …and the two kinds named by what they ran: a spec's acceptance line, a check in the paired browser. */
const NAMED_BY_WHAT_RAN = /^(?:accept|browser):/u;
const OLD_LESSON = /^pass (.+) before reporting done$/u;

type Mendable = Pick<Store, 'byKind' | 'deleteMemory'>;

/** The lines the loop kept off one of Briefy's own checks. */
const briefysLessons = (store: Mendable): readonly Memory[] => {
  const kept = store.byKind('feedback');
  return (kept.ok ? kept.value : []).filter((m) => {
    const name = m.source.startsWith('loop:rejection:') ? OLD_LESSON.exec(m.text)?.[1] : undefined;
    return name !== undefined && (BRIEFYS_CHECKS.has(name) || NAMED_BY_WHAT_RAN.test(name));
  });
};

const quoted = (rows: readonly Memory[]): string => rows.map((m) => `“${m.text}”`).join(', ');

/** **Once per home, at boot**: the rows above removed, and the words that say so — or null where there were none, or
 *  where this home was set right before. */
export const setRightOnce = async (o: { readonly home: string; readonly store: Mendable; readonly bus: EventBus }): Promise<string | null> => {
  const mark = join(o.home, MARK);
  if (existsSync(mark)) return null;
  const lessons = briefysLessons(o.store);
  for (const m of lessons) {
    if (o.store.deleteMemory(m.id).ok) o.bus.emit({ type: 'memory.forgotten', id: m.id, kind: m.kind, text: m.text, here: m.repo !== null, quiet: true });
  }
  await tryCatch(() => writeWhole(mark, `${new Date().toISOString()}\n`));
  return lessons.length === 0 ? null : `Your memory, set right once: removed ${quoted(lessons)}, kept off Briefy's own checks, which no agent could act on — every worker is now told what those checks ask.`;
};
