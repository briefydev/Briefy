// **A rule for the team** (task row 93; the owner, 2026-10-07: "think from different developers using briefy as per their
// needs"): a line said "for the team" goes where the team reads it — this repo's `.briefy.json`, committed on its own
// (`checks.ts addDeclaredRule`) — and holds here at once, the way the next boot would keep it (`checks.ts declaredRule`).
// Every other memory line is kept as it always was (`memory/keep.ts`). The file takes what the judge holds and the
// preferences (`checks.ts teamTakes`); a line it would drop is said back, never written.
//
// **And a line the team took out of the file takes its rule with it** (the owner, 2026-11-25: "A rule deleted from the
// team's .briefy.json stops applying the next time the folder attaches"). The attach only ever added: a deleted line
// kept refusing, asking and parking for good, the settings dialog still sent you to the file to change it, and no
// `/forget` was offered for it. Now the attach that reads the file forgets, through the curator, this repo's rows from
// it that the file no longer stands behind, and says each once. **Only a file that was read takes anything away**
// (`checks.ts declaredSelf`, `listed`): where git failed or the file does not parse, every row stays. **And the file is
// the team's wherever the team holds it** (`checks.ts teamHolds`): a row goes only when its line is gone from the file
// checked out, from the branch this repo lands on and from the folder's own — never because an older branch is out.
import type { EventBus } from '../core/events.js';
import { unsureKindRest } from '../core/router.js';
import { whereSaid } from '../core/words.js';
import { clausesOf, normalise, type Curator } from '../memory/curator.js';
import { askedKind, keep, memoryLine } from '../memory/keep.js';
import type { Memory, Store } from '../memory/store.js';
import { addDeclaredRule, DECLARATION, declaredRule, teamTakes } from './checks.js';

const SHORT_SHA = 8;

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

/** A memory line said in the conversation, kept — and, said for the team, written where the team reads it too. */
export const keptFor = async (o: { readonly repo: string; readonly curator: Curator }, turnId: string, input: string): Promise<string> => {
  const said = whereSaid(memoryLine(input));
  // A line unsure of its kind is asked about first, for the team too (S47/S67/S108): `keep` asks and keeps nothing.
  // A line that asks to be kept as a fact (the "As a fact" chip, `ui/offer.ts`) is a fact, and no team rule.
  if (said.where !== 'team' || unsureKindRest(input) !== null || askedKind(whereSaid(input).line) === 'fact') return keep(o.curator, { text: input, source: `turn:${turnId}` });
  if (o.repo === '') return `not kept: a rule for the team lives in a repo's ${DECLARATION}, and this folder is not a git repo`;
  if (!teamTakes(said.line)) return `not kept: ${DECLARATION} holds a "never …", an "ask me before …" or a setting like "always squash merges" — it would drop this line`;
  const written = await addDeclaredRule(o.repo, said.line);
  if (!written.ok) return `not kept: ${written.error}`;
  const kept = o.curator.propose(declaredRule(said.line));
  if (!kept.ok) return `not kept: ${kept.error}`;
  const where = written.value === '' ? `already in ${DECLARATION}` : `written to ${DECLARATION} and committed (${written.value.slice(0, SHORT_SHA)}) — everyone who pulls it holds to it`;
  return `${kept.value.ack} · for your team: ${where}`;
};
