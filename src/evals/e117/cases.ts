// E117's cases (T46), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: the runner's guard — an act on a ref
// whose element means something else now (its label, the words of its row) fires nothing and the step fails
// naming the field that moved, `e7 changed since it was read: name "Save" → "Save changes"`; a step by its
// words is not guarded; a fresh snapshot is what a guard is read against — and the driver's way past it: the
// page is read again on the runner's word alone, the step is tried once more, and the goal is done on one
// planner turn with no text match, no direct URL and no card.
import type { Driven } from '../../browser/execute.js';
import { countsOf } from '../e98/cases.js';
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';
import { climbed, goalRig, outOf, tabRead, type Eyes, type Script } from '../browser-stand.js';
import type { Chrome } from '../browser-fixture.js';
import type { Fixture } from '../app-fixture.js';

type Case = Checks & { readonly ok: boolean };

/** The planner's turn (its closing check held, so no validator's); the batch that stopped at Save and the one that pressed it; the
 *  first look and the one after each batch. */
const COUNTS = { turns: 1, programs: 2, looks: 3 } as const;
const CHANGED = ' changed since it was read: ';
/** A Delete by the row it is in: the line's look names the nearest text (T6). */
const deleteNear = (name: string): RegExp => new RegExp(`button "Delete" \\[(e\\d+)\\][^\\n]*near "${name}"`, 'u');
const SAVE = /button "Save" \[(e\d+)\]/u;
const RELABELLED = /button "Save changes" \[(e\d+)\]/u;
const IDLE = { step: 'wait', signal: 'idle' } as const;

const errorOf = (ran: Awaited<ReturnType<Driven['run']>>): string => (ran.ok ? ran.value.error : ran.error);

/** The runner's guard, program by program: the second Delete of a batch stops on the words of its row, the Save
 *  on its label, neither pressed; a step by its words is not guarded; after a fresh snapshot the Save goes. */
const runner = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/relabel`;
  const read = await tabRead(s, url);
  if (!read.ok) return held([[`no tab on ${url}: ${read.error}`, false]]);
  const { tab, lines } = read.value;
  const [alice, bob, save] = [refIn(lines, deleteNear('Alice')), refIn(lines, deleteNear('Bob')), refIn(lines, SAVE)];
  const rows = await tab.run([{ step: 'click', ref: alice }, { step: 'click', ref: bob }, IDLE]);
  const afterRows = await outOf(chrome, f, '/relabel');
  const label = await tab.run([{ step: 'click', ref: save }, IDLE]);
  const untouched = await countsOf(chrome, f, '/relabel');
  const byWords = await tab.run([{ step: 'click', role: 'button', name: 'Delete' }, IDLE]);
  const afterWords = await outOf(chrome, f, '/relabel');
  const again = await tab.look();
  const fresh = await tab.run([{ step: 'click', ref: save }, IDLE]);
  const counts = await countsOf(chrome, f, '/relabel');
  tab.close();
  const relabelled = again.ok ? refIn(again.value.kept.lines.join('\n'), RELABELLED) : '';
  return held([
    [`the row's words moved: ${errorOf(rows)} · deleted "${afterRows}"`, all([rows.ok && rows.value.done === 1 && rows.value.error === `step 2 click: ${bob}${CHANGED}around "Bob Delete" → "Carol Delete"`, afterRows === 'Alice'])],
    [`the label moved: ${errorOf(label)} · ${String(untouched.saves)} saves`, all([label.ok && label.value.done === 0 && label.value.error === `step 1 click: ${save}${CHANGED}name "Save" → "Save changes"`, untouched.saves === 0])],
    [`a step by its words is not guarded: deleted "${afterWords}"`, all([byWords.ok && byWords.value.error === '', afterWords === 'Alice, Bob'])],
    [`read again, the same Save goes: ${errorOf(fresh) || 'ok'} · ${String(counts.saves)} save · the tree says ${relabelled}`, all([fresh.ok && fresh.value.error === '', counts.saves === 1, relabelled === save])],
  ]);
};

/** The planner by script: Alice's Delete, then Save, with no wait between — the relabel is not expected. */
const relabelFlow: Script = (p) => ({ steps: [{ step: 'click', ref: refIn(p, deleteNear('Alice')) }, { step: 'click', ref: refIn(p, SAVE) }, IDLE, { step: 'expect', fact: 'text', value: 'Saved' }] });

/** The driver past a changed element: the batch stops at Save with the exact line, the page is read again, the
 *  same step goes, and the goal is done on one planner turn — nothing patched to its words, nothing navigated,
 *  no card in full-auto. */
const goal = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/relabel`;
  const r = goalRig(s, { plan: relabelFlow });
  const done = asOutcome(await r.goals.do('delete Alice, then save', url));
  const [counts, out] = await Promise.all([countsOf(chrome, f, '/relabel'), outOf(chrome, f, '/relabel')]);
  const c = climbed(r);
  const looks = r.calls.filter((x) => x.type === 'snapshot').length;
  return held([
    [`done on one planner turn: ${done.line}`, all([done.done, r.planned.length === 1, done.cost.turns === COUNTS.turns, done.findings.every((x) => x.ok)])],
    [`the batch stopped at Save, then Save went: ${String(c.programs)} programs, ${String(looks)} looks`, all([c.programs === COUNTS.programs, looks === COUNTS.looks])],
    [`Alice deleted once, saved once: "${out}"`, all([counts.clicks === 1, counts.saves === 1, out === 'Alice · Saved'])],
    [`no text match, no direct URL, no card (${String(r.cards.length)} cards)`, all([!c.byWords, c.navigates === 1, r.cards.length === 0])],
  ]);
};

/** The two cases, on the stand given. */
export const e117Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e117-runner', () => runner(s, chrome, f)],
  ['e117-goal', () => goal(s, chrome, f)],
];
