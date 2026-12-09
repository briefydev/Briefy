// E119's cases (T47), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: the choose rung — a stalled step whose
// element the words cannot find gets one small call on the cheap door with the goal, the step and the tree, and
// the ref it answers is pressed with no re-plan turn; an answer of none climbs on to the re-plan, and a stop
// names the rung; E98's moved button still heals by re-read and text match, and the choose call is never made.
import type { Fixture } from '../app-fixture.js';
import type { Chrome } from '../browser-fixture.js';
import { climbed, goalRig, outOf, type Eyes, type Script } from '../browser-stand.js';
import { countsOf, movedFlow } from '../e98/cases.js';
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';

/** The planner's turn and the choose call (the closing check held, so no validator's); the batch that saved, the two that could not find
 *  Save again — by its ref, then by its words — and the one that pressed Keep. */
const COUNTS = { turns: 2, programs: 4 } as const;
type Case = Checks & { readonly ok: boolean };
/** The planner's turn: what a goal that never needed the rung costs — the plan's closing check held on the screen it ended on, so no validator's turn (browser speed, 2026-10-05). */
const ONE_TURN = 1;
/** Start and Continue, pressed once each. */
const TWO_CLICKS = 2;
/** The none case: the plan's stall and the re-plan's — one choose call each; two planner turns. */
const TWICE = 2;
/** The lines of a choose prompt that say the goal and the step. */
const SAID = { from: 2, to: 4 } as const;
const CHOOSE = 'A step of a plan could not find its element';
const NOTE = /textbox "Note" \[(e\d+)\]/u;
const SAVE = /button "Save" \[(e\d+)\]/u;
const KEEP = /button "Keep" \[(e\d+)\]/u;
const IDLE = { step: 'wait', signal: 'idle' } as const;
const GOAL = 'write hi in the note, save it, then press the button again to keep it';

/** The planner by script: the note, Save, and Save once more by the same ref — the rename is not expected. */
const renamedFlow: Script = (p) => ({ steps: [{ step: 'type', ref: refIn(p, NOTE), text: 'hi' }, { step: 'click', ref: refIn(p, SAVE) }, IDLE, { step: 'click', ref: refIn(p, SAVE) }, IDLE, { step: 'expect', fact: 'text', value: 'Kept' }] });

/** The cheap door by script: the validator's word for the evidence, and for the choose call the ref of Keep on
 *  the tree it was shown — or what the case says instead. Every prompt kept, so a case can count the calls. */
const judge = (answer: (prompt: string) => string): { readonly judge: (prompt: string) => { readonly ok: true; readonly value: string }; readonly chooses: string[] } => {
  const chooses: string[] = [];
  return {
    chooses,
    judge: (prompt) => {
      if (!prompt.startsWith(CHOOSE)) return { ok: true, value: '{"pass": true, "reason": "the screen shows it"}' };
      chooses.push(prompt);
      return { ok: true, value: answer(prompt) };
    },
  };
};

/** The rung picks Keep: the second Save fails by its ref, then by its words, then the one small call answers the
 *  new button's ref and it is pressed — done on one planner turn, the pick on the log. */
const picked = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/renamed`;
  const j = judge((prompt) => refIn(prompt, KEEP));
  const r = goalRig(s, { plan: renamedFlow, judge: j.judge });
  const done = asOutcome(await r.goals.do(GOAL, url));
  const [counts, out] = await Promise.all([countsOf(chrome, f, '/renamed'), outOf(chrome, f, '/renamed')]);
  const c = climbed(r);
  const keep = j.chooses[0] === undefined ? '' : refIn(j.chooses[0], KEEP);
  return held([
    [`done on one planner turn, the choose call counted: ${done.line}`, all([done.done, r.planned.length === 1, done.cost.turns === COUNTS.turns, done.findings.every((x) => x.ok)])],
    [`asked once, with the goal, the step and the tree: ${j.chooses[0]?.split('\n').slice(SAID.from, SAID.to).join(' · ') ?? 'never asked'}`, all([j.chooses.length === 1, j.chooses[0]?.includes(`Goal: ${GOAL}`) === true, /Step: click e\d+ "Save"\n/u.test(j.chooses[0] ?? ''), KEEP.test(j.chooses[0] ?? '')])],
    [`the pick on the log, then pressed: ${r.logged.find((l) => l.includes(': choose ')) ?? 'nothing logged'} · "${out}"`, all([r.logged.includes(`browser: choose ${keep} "Keep"`), counts.saves === 1, counts.clicks === 1, out === 'Saved · Kept'])],
    [`by its ref, by its words, then the pick — ${String(c.programs)} programs, no direct URL, no card`, all([c.programs === COUNTS.programs, c.byWords, c.navigates === 1, r.cards.length === 0])],
  ]);
};

/** The rung says none: the ladder climbs on to the one re-plan, and when that plan stalls too the stop names the
 *  rung on its why line. */
const none = async (s: Eyes, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/renamed`;
  const j = judge(() => 'none');
  let turns = 0;
  const r = goalRig(s, { plan: (p) => { turns += 1; return turns === 1 ? renamedFlow(p) : { steps: [{ step: 'click', ref: 'e999' }, IDLE] }; }, judge: j.judge });
  const stopped = asOutcome(await r.goals.do(GOAL, url));
  return held([
    [`not done, the re-plan paid after none: ${stopped.line}`, all([!stopped.done, r.planned.length === TWICE])],
    [`the why line names the rung: ${stopped.why}`, all([stopped.why.includes('tried text match · choose · re-plan'), /in \d+ s$/u.test(stopped.why)])],
    [`asked ${String(j.chooses.length)} times, once per obstacle, never pressed a guess`, all([j.chooses.length === TWICE, !r.logged.some((l) => l.includes(': choose '))])],
  ]);
};

/** E98's moved button: re-read then text match mend it, and the choose call is never made. */
const moved = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const j = judge(() => 'none');
  const r = goalRig(s, { plan: movedFlow, judge: j.judge });
  const [done, clicks] = [asOutcome(await r.goals.do('press Start, then Continue', `${f.origin}/moved`)), (await countsOf(chrome, f, '/moved')).clicks];
  return held([
    [`never by choose (${String(j.chooses.length)} calls)`, j.chooses.length === 0],
    [`healed by re-read then text match on one planner turn: ${done.line}`, all([done.done, r.planned.length === 1, done.cost.turns === ONE_TURN, clicks === TWO_CLICKS])],
  ]);
};

/** The three cases, on the stand given. */
export const e119Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e119-picked', () => picked(s, chrome, f)],
  ['e119-none', () => none(s, f)],
  ['e119-moved', () => moved(s, chrome, f)],
];
