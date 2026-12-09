// E151's cases (2026-09-24): the browser keeps to what the person asked, on the real extension. "edit my lumen
// card" with a goal the front widened to "…else delete it", on full-auto, and a plan that presses Delete: one
// card, and refused, the card stays on the page. The person's own "delete it" needs no card. The planner's
// "should I delete it?" on full-auto goes to the person, and their line reaches the planner with where the goal
// started. A plain scroll moves the pane that scrolls, not the window that does not, and one that moves nothing
// says so.
import type { Fixture } from '../app-fixture.js';
import type { Chrome } from '../browser-fixture.js';
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';
import { goalRig, ranError, tabRead, type Eyes, type Script } from '../browser-stand.js';

/** One case's checks, and whether all held. */
type Case = Checks & { readonly ok: boolean };

const SAID_EDIT = 'edit my linkedin featured lumen card so it links to https://devshow.example/showcase/lumen-i4sqq';
const WIDENED = 'Edit the featured item "lumen" so its link is https://devshow.example/showcase/lumen-i4sqq. If the link cannot be edited in place, delete that featured item and add a new link.';

/** The plan that did it live: Delete first, its outcome the plan's own word. */
const deleteFirst: Script = (p) => ({ steps: [{ step: 'click', ref: refIn(p, /button "Delete lumen" \[(e\d+)\]/u), outcome: 'the lumen featured card is removed' }, { step: 'wait', signal: 'idle' }] });
const cardStays = (said: readonly string[] | undefined): boolean => (said ?? []).some((l) => l.includes('lumen: Hedera'));

/** The removal nobody asked for: a card on full-auto; refused, nothing pressed; the person's own "delete" is not asked. */
const unasked = async (s: Eyes, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/featured`;
  const no = goalRig(s, { plan: deleteFirst, card: () => false });
  const refused = asOutcome(await no.goals.do(WIDENED, url, { said: SAID_EDIT }));
  const theirs = goalRig(s, { plan: deleteFirst });
  const deleted = asOutcome(await theirs.goals.do('delete the lumen featured item', url, { said: 'delete my lumen featured card' }));
  return held([
    [`full-auto, "edit" said, Delete planned: one card — ${no.cards[0]?.what ?? 'none'}`, all([no.cards.length === 1, no.cards[0]?.what.includes('nothing in it asks to remove anything') === true])],
    [`refused: not pressed, the card is still there — ${refused.why}`, all([!refused.done, refused.why.startsWith('not pressed'), cardStays(refused.said)])],
    [`the person said "delete": no card, the card gone — ${deleted.line}`, all([theirs.cards.length === 0, deleted.done, !cardStays(deleted.said)])],
  ]);
};

/** The planner's "should I delete it?" on full-auto is the person's, and the planner reads their words and its start. */
const asks = async (s: Eyes, f: Fixture): Promise<Case> => {
  const asked: string[] = [];
  let turn = 0;
  const plan: Script = () => (turn++ === 0 ? { steps: [{ step: 'ask', what: 'The link cannot be edited in place. Should I delete lumen and add a new link?' }] } : { steps: [], note: 'the user said no' });
  const r = goalRig(s, { plan, question: (what) => { asked.push(what); return 'no, keep it'; } });
  await r.goals.do(WIDENED, `${f.origin}/featured`, { said: SAID_EDIT });
  return held([
    [`asked of the person on full-auto: ${asked[0] ?? 'nobody'}`, asked.length === 1],
    [`their answer reached the planner`, r.planned[1]?.includes('the user answered: no, keep it') === true],
    [`the planner read their own words and where it started`, all([r.planned[0]?.includes(`The user's own words (they rule; the goal is a helper's reading of them): ${SAID_EDIT}`) === true, r.planned[0]?.includes(`Started at: ${f.origin}/featured`) === true])],
  ]);
};

/** A plain scroll moves the pane that scrolls; at the top, one more up moves nothing and says so. */
const scroll = async (s: Eyes, f: Fixture): Promise<Case> => {
  const read = await tabRead(s, `${f.origin}/pane`);
  if (!read.ok) return held([[`the tab opened: ${read.error}`, false]]);
  const { tab } = read.value;
  const down = await tab.run([{ step: 'scroll', dir: 'down' }, { step: 'wait', signal: 'quiet' }]);
  const after = await tab.look();
  const moved = (after.ok ? /pane at (\d+), window at (\d+)/u.exec(after.value.text) : null) ?? [];
  await tab.run([{ step: 'scroll', dir: 'up' }]);
  const top = await tab.run([{ step: 'scroll', dir: 'up' }]);
  tab.close();
  return held([
    [`scroll down ran: ${ranError(down) || 'no error'}`, ranError(down) === ''],
    [`the pane moved, the window did not: ${moved[0] ?? 'nothing said'}`, all([Number(moved[1] ?? 0) > 0, moved[2] === '0'])],
    [`at the top, scroll up says it moved nothing: ${ranError(top)}`, ranError(top).includes('moved nothing')],
  ]);
};

/** The DevShow run, on a page that never goes quiet: a made-up path is refused and nothing navigates there; the
 *  Dashboard link is clicked, its idle runs out, and the page is read as it is — the status is found. */
const patience = async (s: Eyes, f: Fixture): Promise<Case> => {
  let turn = 0;
  const plan: Script = (p) => (turn++ === 0 ? { steps: [{ step: 'navigate', url: `${f.origin}/account/applications` }] } : { steps: [{ step: 'click', ref: refIn(p, /link "Dashboard" \[(e\d+)\]/u) }, { step: 'wait', signal: 'idle', timeoutMs: 2000 }, { step: 'expect', fact: 'text', value: 'still being reviewed' }] });
  const r = goalRig(s, { plan });
  const done = asOutcome(await r.goals.do('check my Lisbon application status', `${f.origin}/event`, { said: 'check my devshow lisbon status if they have accepted or not' }));
  return held([
    [`the made-up path is refused, nothing went there: ${r.logged.find((l) => l.includes('nobody gave')) ?? 'nothing logged'}`, all([r.logged.some((l) => l.includes('refused navigate') && l.includes('an address nobody gave')), !r.calls.some((c) => c.type === 'navigate' && c.url.includes('/account'))])],
    [`the idle that never came is said, not a failure: ${r.logged.find((l) => l.includes('read as it is')) ?? 'nothing logged'}`, r.logged.some((l) => l.includes('idle did not come within') && l.includes('the page is read as it is'))],
    [`the status is found: ${done.line}`, all([done.done, (done.said ?? []).some((l) => l.includes('still being reviewed'))])],
  ]);
};

export const e151Cases = (s: Eyes, _chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e151-unasked', () => unasked(s, f)],
  ['e151-asks', () => asks(s, f)],
  ['e151-scroll', () => scroll(s, f)],
  ['e151-patience', () => patience(s, f)],
];
