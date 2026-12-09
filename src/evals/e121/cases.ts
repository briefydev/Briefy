// E121's cases (T38), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: a page's frames read as one tree — each
// frame's rows under its iframe's line, indented, refs carrying their frame (`f3.e1`), boxes moved to the page's,
// an unreachable frame `(closed)` — and its words; refs stable across two looks; a program run in the frames its
// refs name, one call of the hands; a check of the page's text found in a frame the step did not name; and the
// driver's goal: typed into the card frame, read off the status frame, done on one planner turn, and next run
// on the kept flow — its steps by their words, found frame by frame — with no planner turn at all.
import { createFlows } from '../../drive/flows.js';
import { siteOf } from '../../drive/scope.js';
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';
import { attachFrame, attachTab, climbed, goalRig, outOf, ranError, withTab, type Eyes, type Script } from '../browser-stand.js';
import { evaluate, type Chrome } from '../browser-fixture.js';
import type { Fixture } from '../app-fixture.js';

type Case = Checks & { readonly ok: boolean };

/** The planner's turn: the plan's closing checks held on the screen it ended on, so no validator's turn (browser speed, 2026-10-05). */
const ONE_TURN = 1;
const CARD = /textbox "Card" \[((?:f\d+\.)?e\d+)\]/u;
const PAY = /button "Pay" \[((?:f\d+\.)?e\d+)\]/u;
const TRACK = /button "Track" \[((?:f\d+\.)?e\d+)\]/u;
const NUMBER = '4242 4242 4242 4242';
const GOAL = `pay with card ${NUMBER} and check the order shipped`;
/** The iframe's line, its two rows. */
const NEXT = 1;
const AFTER = 2;
/** The five steps of the program across frames. */
const FIVE = 5;
const IDLE = { step: 'wait', signal: 'idle' } as const;
const asCount = (v: unknown): number => (typeof v === 'number' ? v : -1);
/** What the card frame counted, read through its parent — the same origin lets the page in — and what the
 *  status frame counted, read on the frame's own target: a frame in another process is one of its own. */
const paidIn = async (chrome: Chrome, f: Fixture): Promise<number> => {
  const page = await attachTab(chrome, `${f.origin}/framed`);
  return asCount(page === null ? null : await evaluate(chrome, page, 'document.querySelector(\'iframe[title="Payment"]\').contentWindow.counts.saves'));
};
const trackedIn = async (chrome: Chrome): Promise<number> => {
  const frame = await attachFrame(chrome, 'http://fixture.example:');
  return asCount(frame === null ? null : await evaluate(chrome, frame, 'window.counts.clicks'));
};
const frameOf = (ref: string): string => /^f\d+/u.exec(ref)?.[0] ?? 'top';

/** The tree and the words of a framed page, as data: the frames' rows under their iframes, the dead one closed,
 *  refs stable across two looks, the words of every frame on the page. */
const noTab = (why: string): Case => held([[why, false]]);
const read = (s: Eyes, f: Fixture): Promise<Case> => withTab(s, `${f.origin}/framed`, async (tab, lines) => {
  const again = await tab.look();
  const { second, text, refs } = again.ok ? { second: again.value.kept.lines.join('\n'), text: again.value.text, refs: again.value.kept.refs } : { second: '', text: '', refs: [] };
  const card = refIn(lines, CARD);
  const pay = refIn(lines, PAY);
  const track = refIn(lines, TRACK);
  const rows = lines.split('\n');
  const at = (re: RegExp): number => rows.findIndex((l) => re.test(l));
  const payment = at(/^iframe "Payment" \[e\d+\]$/u);
  const status = at(/^iframe "Status" \[e\d+\]$/u);
  const cardBox = refs.find((r) => r.ref === card)?.box;
  const frameBox = refs.find((r) => r.role === 'iframe' && r.name === 'Payment')?.box;
  const within = cardBox !== undefined && frameBox !== undefined && cardBox.y >= frameBox.y && cardBox.x >= frameBox.x && cardBox.y + cardBox.h <= frameBox.y + frameBox.h;
  tab.close();
  return held([
    [`the card form's rows are under the Payment iframe, indented, in its frame: ${card}, ${pay}`, all([payment >= 0, rows[payment + NEXT] === `  textbox "Card" [${card}]`, rows[payment + AFTER] === `  button "Pay" [${pay}]`, frameOf(card) !== 'top', frameOf(card) === frameOf(pay)])],
    [`the status frame, cross-site, is read the same, in a frame of its own: ${track}`, all([status >= 0, rows[status + NEXT] === `  button "Track" [${track}]`, frameOf(track) !== 'top', frameOf(track) !== frameOf(card)])],
    [`the dead frame is (closed): ${rows.find((l) => l.startsWith('iframe "Dead"')) ?? 'no line'}`, rows.some((l) => /^iframe "Dead" \[e\d+\] \(closed\)$/u.test(l))],
    [`refs stable across two looks (${card} twice)`, all([second !== '', refIn(second, CARD) === card, refIn(second, PAY) === pay, refIn(second, TRACK) === track])],
    [`a frame's box is on the page: card at ${JSON.stringify(cardBox)} inside the frame at ${JSON.stringify(frameBox)}`, within],
    [`the words of every frame: ${text.split('\n').join(' / ')}`, all([text.includes('[iframe "Payment"]'), text.includes('Card'), text.includes('[iframe "Status"]'), text.includes('Status: shipped'), !text.includes('Dead"]')])],
  ]);
}, noTab);

/** The planner by script: the card typed, Pay pressed, then the frame's word and the status frame's. */
const framedFlow: Script = (p) => ({ steps: [{ step: 'type', ref: refIn(p, CARD), text: NUMBER }, { step: 'click', ref: refIn(p, PAY) }, IDLE, { step: 'expect', fact: 'text', value: 'Paid' }, { step: 'expect', fact: 'text', value: 'shipped' }] });

/** A program across frames, one call of the hands: typed and pressed in the card frame, a check of the page's
 *  text found in the status frame, a step by its words found in the frame that has it. */
const runner = (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => withTab(s, `${f.origin}/framed`, async (tab, lines) => {
  const [card, pay] = [refIn(lines, CARD), refIn(lines, PAY)];
  const across = await tab.run([{ step: 'type', ref: card, text: NUMBER }, { step: 'click', ref: pay }, IDLE, { step: 'expect', fact: 'text', value: `Paid ${NUMBER}` }, { step: 'expect', fact: 'text', value: 'shipped' }]);
  const paid = await paidIn(chrome, f);
  const byWords = await tab.run([{ step: 'click', role: 'button', name: 'Track' }, IDLE, { step: 'click', role: 'button', name: 'Done' }, IDLE]);
  const tracked = await trackedIn(chrome);
  const done = await outOf(chrome, f, '/framed');
  tab.close();
  return held([
    [`typed and paid in the card frame, the status read in its own: ${ranError(across) || 'ok'} · ${String(paid)} paid`, all([paid === 1, ranError(across) === '', across.ok && across.value.done === FIVE])],
    [`a step by its words finds its frame: ${ranError(byWords) || 'ok'} · Track ${String(tracked)}, Done "${done}"`, all([tracked === 1, done === 'Done', ranError(byWords) === ''])],
  ]);
}, noTab);

/** The goal: types into the first frame and reads the second, done on one planner turn; the kept flow replays
 *  next run — its steps by their words, found frame by frame — with no planner turn at all. */
const goal = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const flows = createFlows();
  const url = `${f.origin}/framed`;
  const r = goalRig(s, { plan: framedFlow, flows });
  const done = asOutcome(await r.goals.do(GOAL, url));
  const paid = await paidIn(chrome, f);
  const c = climbed(r);
  const kept = goalRig(s, { plan: framedFlow, flows });
  const replayed = asOutcome(await kept.goals.do(GOAL, url));
  const paidAgain = await paidIn(chrome, f);
  const byWords = kept.calls.flatMap((x) => (x.type === 'run' ? x.steps : [])).every((x) => !('ref' in x) || x.ref === undefined);
  const flow = flows.get({ hands: 'browser', origin: siteOf(url), goal: GOAL });
  const framedPath = flow?.prints[0]?.path ?? '';
  return held([
    [`paid once, done on one planner turn: ${done.line}`, all([paid === 1, done.done, done.findings.every((x) => x.ok), done.cost.turns === ONE_TURN, r.planned.length === 1])],
    [`no rung climbed (${String(c.programs)} programs, ${String(r.cards.length)} cards)`, all([r.cards.length === 0, c.navigates === 1, !c.byWords])],
    [`the kept flow replays next run, its steps by their words found frame by frame: ${replayed.line}`, all([replayed.done, kept.planned.length === 0, byWords, paidAgain === 1, replayed.findings.every((x) => x.ok)])],
    [`the flow's print carries the frame in its path: ${framedPath}`, all([flow !== null, /^f\d+>/u.test(framedPath)])],
  ]);
};

/** The three cases, on the stand given. */
export const e121Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e121-read', () => read(s, f)],
  ['e121-runner', () => runner(s, chrome, f)],
  ['e121-goal', () => goal(s, chrome, f)],
];
