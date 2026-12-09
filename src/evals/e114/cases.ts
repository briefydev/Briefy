// E114's cases (T45), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: E98's six-act flow no longer pays the
// floor it paid before — two idle waits of `IDLE_MS` and the save's fetch — and its clock is on the line; a
// combobox's options, arriving after the typing, are there for the next step with no wait written; `idle` is
// the frame rule and `quiet` the old one, told apart on a page that renders in pieces; and a page is read as
// settled a frame after it has loaded and its requests are answered, never a half second of silence later.
import type { Backend } from '../../browser/backend.js';
import { IDLE_MS } from '../../browser/protocol.js';
import { readPage } from '../../browser/read.js';
import type { Fixture } from '../app-fixture.js';
import type { Chrome } from '../browser-fixture.js';
import { goalRig, outOf, type Eyes, type Script } from '../browser-stand.js';
import { countsOf } from '../e98/cases.js';
import { E98_APP } from '../e98/pages.js';
import { all, asOutcome, held, refIn, write, type Checks } from '../kit.js';
import { listFlow } from '../list-app.js';
import { PIECE_TWO_MS, SLOW_MS, VENDOR_MS } from './pages.js';

type Case = Checks & { readonly ok: boolean };

const TWO = 2;
/** What the six-act flow paid in the page before T45, at the least: its two `idle` waits and the save's fetch. */
const OLD_FLOOR_MS = TWO * IDLE_MS + E98_APP.apis['/api/save'].ms;

/** The eyes with a stopwatch on every `run` call: what the page's own part of a goal cost. */
const timed = (s: Eyes): Eyes & { readonly inPage: () => number } => {
  let inPage = 0;
  const link: Backend = {
    ask: async (c, o) => {
      const began = Date.now();
      const a = await s.link().ask(c, o);
      if (c.type === 'run') inPage += Date.now() - began;
      return a;
    },
    onFact: (l) => s.link().onFact(l),
  };
  return { link: () => link, inPage: () => inPage };
};

/** E98's six-act flow, timed: done on one planner turn as before, and the page's part of it under the old floor. */
const clock = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const t = timed(s);
  const r = goalRig(t, { plan: listFlow });
  const began = Date.now();
  const done = asOutcome(await r.goals.do('add "Buy milk" to the list, then set the theme to Dark in settings and save', `${f.origin}/list`));
  const took = Date.now() - began;
  const counts = await countsOf(chrome, f, '/list');
  write(`  clock: the six-act flow took ${String(took)} ms, ${String(t.inPage())} ms of it in the page (the floor before T45: ${String(OLD_FLOOR_MS)} ms)`);
  return held([
    [`done on one planner turn: ${done.line}`, all([done.done, r.planned.length === 1, done.findings.every((x) => x.ok)])],
    [`the six acts ran: ${String(counts.adds)} added, ${String(counts.saves)} saved`, all([counts.adds === 1, counts.saves === 1])],
    [`the goal took ${String(took)} ms, ${String(t.inPage())} ms of it in the page — under the ${String(OLD_FLOOR_MS)} ms its two idle waits and its save paid before`, t.inPage() < OLD_FLOOR_MS],
  ]);
};

const suggestFlow: Script = (p) => ({ steps: [{ step: 'type', ref: refIn(p, /combobox "Item" \[(e\d+)\]/u), text: 'Mi' }, { step: 'click', name: 'Milk', role: 'option' }, { step: 'expect', fact: 'text', value: 'Chose: Milk' }] });

/** A combobox whose options arrive after the typing: the next step clicks one, and no wait was written. */
const suggest = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const r = goalRig(s, { plan: suggestFlow });
  const done = asOutcome(await r.goals.do('pick Milk from the item suggestions', `${f.origin}/suggest`));
  const out = await outOf(chrome, f, '/suggest');
  const waits = r.calls.filter((c) => c.type === 'run').flatMap((c) => c.steps).filter((x) => x.step === 'wait');
  return held([
    [`done on one planner turn: ${done.line}`, all([done.done, r.planned.length === 1, done.findings.every((x) => x.ok), done.cost.turns === 1])],
    [`the option was there for the click with no wait step sent (${String(waits.length)}): ${out}`, all([out === 'Chose: Milk', waits.length === 0])],
  ]);
};

const piecesFlow = (signal: 'idle' | 'quiet'): Script => (p) => ({ steps: [{ step: 'click', ref: refIn(p, /button "Load" \[(e\d+)\]/u) }, { step: 'wait', signal }, { step: 'expect', fact: 'text', value: 'two' }] });

/** A page that renders in pieces on timers: `idle` is back before the second piece, `quiet` after it. */
const pieces = async (s: Eyes, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/pieces`;
  const fast = goalRig(s, { plan: piecesFlow('idle') });
  const early = asOutcome(await fast.goals.do('load the pieces', url));
  const slow = goalRig(s, { plan: piecesFlow('quiet') });
  const late = asOutcome(await slow.goals.do('load both pieces', url));
  const missed = early.findings.find((x) => !x.ok);
  return held([
    [`idle is the frame rule — back before the second piece at ${String(PIECE_TWO_MS)} ms, so its check failed: ${missed?.why ?? 'it held'}`, missed?.check.includes('two') === true],
    [`quiet is the old rule — ${String(IDLE_MS)} ms of nothing, after the second piece: ${late.line}`, all([late.done, late.findings.every((x) => x.ok)])],
  ]);
};

/** What a read of `/slow` paid before T45, at the least: its script, its request, and `IDLE_MS` of silence after. */
const SLOW_FLOOR_MS = VENDOR_MS + SLOW_MS + IDLE_MS;

/** A page read as settled once it has loaded and its request is answered — with the words that request brought,
 *  and no half second of silence after. */
const slow = async (s: Eyes, f: Fixture): Promise<Case> => {
  const began = Date.now();
  const read = await readPage(s.link(), `${f.origin}/slow`);
  const took = Date.now() - began;
  const lines = read.ok && 'lines' in read.value ? read.value.lines : [];
  write(`  clock: /slow read as ${read.ok && read.value.settled ? 'settled' : 'not settled'} in ${String(took)} ms (the floor before T45: ${String(SLOW_FLOOR_MS)} ms)`);
  return held([[`read as settled in ${String(took)} ms with the fetched words, under the ${String(SLOW_FLOOR_MS)} ms the request and the silence after it cost before: ${lines.join(' / ')}`, all([read.ok && read.value.settled, took < SLOW_FLOOR_MS, lines.includes('Loaded: 1')])]]);
};

/** The four cases, on the stand given. */
export const e114Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e114-clock', () => clock(s, chrome, f)],
  ['e114-suggest', () => suggest(s, chrome, f)],
  ['e114-pieces', () => pieces(s, f)],
  ['e114-slow', () => slow(s, f)],
];
