// A team's rules are the lines of its committed `.briefy.json`: held at attach, and forgotten once the file no longer
// holds them, wherever the team keeps the file.
import type { EventBus } from '../core/events.js';
import { clausesOf, normalise, type Curator } from '../memory/curator.js';
import type { Memory, Store } from '../memory/store.js';
import { DECLARATION, declaredRule } from './checks.js';

/** One spelling for a line and a row's words, as the curator's own exact match reads them (`near.ts related`). */
const spelt = (text: string): string => normalise(text).toLowerCase();

/** The words the file stands behind: each line as the team wrote it, and each clause the curator keeps a line as. */
const stoodBehind = (listed: readonly string[]): ReadonlySet<string> => new Set(listed.flatMap((line) => [line, ...clausesOf(normalise(line)).map((c) => c.text)]).map(spelt));

type Attached = { readonly repo: string; readonly store: Pick<Store, 'byKind'>; readonly curator: Curator; readonly bus: EventBus };

/** This repo's rows from the team's file that the file no longer stands behind: neither a row's words nor the line it
 *  was typed as (its `why`, for a clause of a longer line) are in the list. Yours, another repo's and an import's are
 *  never among them; nor is any row where the list was not read, or the store could not be. */
const leftTheFile = (o: Attached, listed: readonly string[] | null): readonly Memory[] => {
  if (listed === null || o.repo === '') return [];
  const rows = o.store.byKind('rule', o.repo);
  const held = stoodBehind(listed);
  return (rows.ok ? rows.value : []).filter((m) => m.source === DECLARATION && m.repo === o.repo && !held.has(spelt(m.text)) && !held.has(spelt(m.why)));
};

/** What is said of a rule that went with its line: once, since the row is gone when it is said — and only what was
 *  read, the file checked out and the one on the branch this repo lands on. */
const leftSaid = (text: string, landsOn: string): string => `the team’s ${DECLARATION} no longer holds this rule, here or on ${landsOn}: “${text}” — it no longer applies`;

/** **The team's rules as its file holds them now, at attach** (P11): the rows whose line left the file are forgotten the
 *  one way anything is (`curator.forget`, so a task one of them parked stays as `/forget` would leave it), then every
 *  line it holds is proposed — a line still there finds its own row and keeps it, id and history. */
export const teamRulesAt = (o: Attached, declared: { readonly ask: readonly string[]; readonly listed: readonly string[] | null; readonly landsOn: string }): void => {
  for (const m of leftTheFile(o, declared.listed)) {
    if (o.curator.forget(m.id, { quiet: true }).ok) o.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: leftSaid(m.text, declared.landsOn) });
  }
  for (const line of declared.ask) o.curator.propose(declaredRule(line));
};
