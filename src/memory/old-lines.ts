// **What earlier versions kept that no agent can act on, set right once** (task row 114, 2026-10-10). Two kinds of row:
//
//  · a setting said twice before a repeat was a write (`curator.ts restated`, `rules.ts sameSetting`). The owner's store
//    held "new rules apply to this project" and "… every project", and the eleven clicks on "this project" after the
//    second only counted it — so "every project" held, and every agent read both lines with a note between them. The
//    one you said last stays (its own day, or the last time a repeat of yours counted it); the others go.
//  · a line the learning loop kept off one of Briefy's own checks: "pass summary before reporting done", "pass the
//    tester’s tests before reporting done". It names a check no agent is told of, and what the check asks every
//    worker's contract now says (`workers/report.ts`). A check of the repo's own, or your rule, still teaches
//    (`harness/learned.ts`), and a line you wrote yourself is never touched here.
//
// Said once, in words, like the sign-ins sweep (`workers/login-sweep.ts`).
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventBus, Stamped } from '../core/events.js';
import { attempt } from '../core/result.js';
import { TESTS_KEPT } from '../core/words.js';
import { ownSource } from './curator.js';
import { sameSetting } from './rules.js';
import type { Memory, Store } from './store.js';

/** The mark that this home was set right, so it is done and said once. */
const MARK = 'old-lines-set-right';
/** How far back a repeat is read: a cap, not a window. */
const READ = 20_000;
/** The names Briefy's own checks have had, as the loop's old lines spelt them (`pass <name> before reporting done`). */
const BRIEFYS_CHECKS: ReadonlySet<string> = new Set(['brief', 'brief is work', 'committed', 'summary', 'checks', 'suite held', TESTS_KEPT, 'read the change', 'changed nothing', 'findings placed', 'assumptions']);
/** …and the two kinds named by what they ran: a spec's acceptance line, a check in the paired browser. */
const NAMED_BY_WHAT_RAN = /^(?:accept|browser):/u;
const OLD_LESSON = /^pass (.+) before reporting done$/u;

type Mendable = Pick<Store, 'byKind' | 'recent' | 'deleteMemory'>;

/** When you last said a row: its own day, or the last time a repeat of yours counted it — matched on its words too,
 *  since FTS5 hands a forgotten row's id to the next one written (task row 76). */
const lastSaid = (m: Memory, again: readonly Stamped[]): number =>
  again.reduce((at, e) => (e.type === 'memory.duplicate' && e.id === m.id && e.text === m.text && ownSource(e.source) && e.at > at ? e.at : at), m.at);

/** Your rows, one group per setting and place. */
const settingsSaid = (rows: readonly Memory[]): readonly (readonly Memory[])[] => {
  const groups: Memory[][] = [];
  for (const m of rows.filter((r) => ownSource(r.source))) {
    const group = groups.find((g) => g[0]?.repo === m.repo && sameSetting(g[0].text, m.text));
    if (group === undefined) groups.push([m]);
    else group.push(m);
  }
  return groups;
};

/** Each setting said more than once in one place: every row of it but the one you said last. */
const supersededSettings = (store: Mendable): readonly Memory[] => {
  const rules = store.byKind('rule');
  const said = store.recent(['memory.duplicate'], READ);
  const again = said.ok ? said.value : [];
  return settingsSaid(rules.ok ? rules.value : []).flatMap((g) => {
    const last = [...g].sort((a, b) => lastSaid(b, again) - lastSaid(a, again) || b.id - a.id)[0];
    return g.filter((m) => m !== last);
  });
};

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
export const setRightOnce = (o: { readonly home: string; readonly store: Mendable; readonly bus: EventBus }): string | null => {
  const mark = join(o.home, MARK);
  if (existsSync(mark)) return null;
  const settings = supersededSettings(o.store);
  const lessons = briefysLessons(o.store);
  for (const m of [...settings, ...lessons]) {
    if (o.store.deleteMemory(m.id).ok) o.bus.emit({ type: 'memory.forgotten', id: m.id, kind: m.kind, text: m.text, here: m.repo !== null, quiet: true });
  }
  attempt(() => {
    writeFileSync(mark, `${new Date().toISOString()}\n`);
  });
  const said = [
    settings.length === 0 ? '' : `kept the setting you said last, and dropped ${quoted(settings)}`,
    lessons.length === 0 ? '' : `removed ${quoted(lessons)}, kept off Briefy's own checks, which no agent could act on — every worker is now told what those checks ask`,
  ].filter((s) => s !== '');
  return said.length === 0 ? null : `Your memory, set right once: ${said.join('; ')}.`;
};
