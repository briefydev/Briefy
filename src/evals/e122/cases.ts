// E122's cases (T39), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: the mirror walks the page as rendered —
// a field two open shadow roots down has a ref, a name and a path that crosses each boundary as `::shadow`; a
// button named through a slot is named by the words put in it; a closed root is the host's line alone; the
// page's words carry the roots'; a ref is the same on the next read — and the runner acts through the roots: a
// type and a click by ref, a click by words, a text expected inside a root, nothing refused as covered by its
// own host, a key on the field that has focus inside a root and not on its host. Then the driver: a goal fills
// and saves on one planner turn, and its kept flow runs again by words at no turn.
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';
import { climbed, goalRig, outOf, type Eyes, type Script } from '../browser-stand.js';
import { countsOf } from '../e98/cases.js';
import { createFlows } from '../../drive/flows.js';
import { openTab, type Driven } from '../../browser/execute.js';
import type { Step } from '../../browser/protocol.js';
import type { Chrome } from '../browser-fixture.js';
import type { Fixture } from '../app-fixture.js';

type Case = Checks & { readonly ok: boolean };
type Looked = Awaited<ReturnType<Driven['look']>>;
type Ran = Awaited<ReturnType<Driven['run']>>;

const GOAL = 'fill in the profile as Ada from Zürich and save it';
/** Where the two fields and the Save stand, as the mirror prints it: each host passed as `::shadow`. */
const FIELD_PATH = /^main>x-profile::shadow>x-field:nth-of-type\([12]\)::shadow>label>input$/u;
const SAVE_PATH = 'main>x-profile::shadow>x-button::shadow>button';
/** The words a slot was given name the heading; the slot's own fallback never shows. */
const HEADING = 'h2 "Your profile"';
const NAME = /textbox "Name" \[(e\d+)\]/u;
const CITY = /textbox "City" \[(e\d+)\]/u;
const SAVE = /button "Save" \[(e\d+)\]/u;
const VAULT = /group "Vault" \[(e\d+)\]/u;
/** The planner's turn: its closing check held on the screen it ended on, so no validator's (browser speed, 2026-10-05). */
const ONE_TURN = 1;
/** Save by ref, then by words, then Enter in a field. */
const SAVES = { byWords: 2, byKey: 3 } as const;
/** The words as a person reads them: the first lines of the page. */
const FIRST_LINES = 3;
/** A caller whose tab is new: where a navigate's answer is checked. */
const NEW_TAB = 'e122-new-tab';

const idle = (): { readonly step: 'wait'; readonly signal: 'idle' } => ({ step: 'wait', signal: 'idle' });
const wentWrong = (ran: Ran): string => (ran.ok ? ran.value.error : ran.error) || 'ok';
const linesOf = (look: Looked): string => (look.ok ? look.value.kept.lines.join('\n') : '');
const pathOf = (look: Looked, ref: string): string => (look.ok ? (look.value.kept.refs.find((r) => r.ref === ref)?.path ?? '') : '');
/** The `all` snapshot's text: the headings among the rows. */
const wholeOf = async (s: Eyes, tabId: number): Promise<string> => {
  const whole = await s.link().ask({ type: 'snapshot', tabId, filter: 'all' });
  return whole.ok && whole.value.of === 'snapshot' ? whole.value.text : '';
};

/** The profile filled and saved, by the three refs: the two fields, Save, the page settled, the word the root shows. */
const filledIn = (name: string, city: string, save: string): readonly Step[] => [{ step: 'type', ref: name, text: 'Ada' }, { step: 'type', ref: city, text: 'Zürich' }, { step: 'click', ref: save }, idle(), { step: 'expect', fact: 'text', value: 'Saved' }];
/** The planner by script: the same five steps, the refs read off the tree it was shown. */
const profileFlow: Script = (p) => ({ steps: filledIn(refIn(p, NAME), refIn(p, CITY), refIn(p, SAVE)) });

/** The mirror through the roots, then the runner: the tree lists the fields and the Save named, with their
 *  paths; the vault's button is nobody's; the words carry the roots'; the refs hold on a second read; a program
 *  by ref fills and saves, a step by words saves again, and a text inside a root is found. */
const tree = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/shadow`;
  const opened = await openTab(s.link(), url);
  if (!opened.ok) return held([[`no tab on ${url}: ${opened.error}`, false]]);
  const tab = opened.value;
  const first = await tab.look();
  const lines = linesOf(first);
  const words = first.ok ? first.value.text : '';
  const [name, city, save, vault] = [refIn(lines, NAME), refIn(lines, CITY), refIn(lines, SAVE), refIn(lines, VAULT)];
  const wholeText = await wholeOf(s, tab.tabId);
  const again = linesOf(await tab.look());
  const filled = await tab.run(filledIn(name, city, save));
  const out = await outOf(chrome, f, '/shadow');
  const byWords = await tab.run([{ step: 'click', role: 'button', name: 'Save' }, idle()]);
  const wordsSaved = await countsOf(chrome, f, '/shadow');
  // Read again first: the City field holds a value now, and a ref whose guard moved is never typed into (T46).
  await tab.look();
  const byKey = await tab.run([{ step: 'type', ref: city, text: 'Bern' }, { step: 'key', text: 'Enter' }, idle()]);
  const [keySaved, outAgain] = await Promise.all([countsOf(chrome, f, '/shadow'), outOf(chrome, f, '/shadow')]);
  tab.close();
  return held([
    [`the fields and the Save are listed, named, two roots down: ${name} ${pathOf(first, name)} · ${city} ${pathOf(first, city)} · ${save} ${pathOf(first, save)}`, all([name !== 'e0', city !== 'e0', save !== 'e0', FIELD_PATH.test(pathOf(first, name)), FIELD_PATH.test(pathOf(first, city)), pathOf(first, save) === SAVE_PATH])],
    [`the slot's words name the heading, the closed root is the host's line alone: ${HEADING} · ${vault}`, all([wholeText.includes(HEADING), !wholeText.includes('Untitled'), vault !== 'e0', !wholeText.includes('Open vault')])],
    [`the page's words carry the roots': ${JSON.stringify(words.split('\n').slice(0, FIRST_LINES))}`, all([words.includes('Your profile'), words.includes('Name'), words.includes('Save'), !words.includes('Open vault')])],
    [`the same refs on the second read`, all([refIn(again, NAME) === name, refIn(again, CITY) === city, refIn(again, SAVE) === save])],
    [`typed and saved by ref, the text found inside the root: ${wentWrong(filled)} · "${out}"`, all([filled.ok && filled.value.error === '', out === 'Ada · Zürich'])],
    [`saved again by words: ${wentWrong(byWords)} · ${String(wordsSaved.saves)} saves`, all([byWords.ok && byWords.value.error === '', wordsSaved.saves === SAVES.byWords])],
    [`Enter reaches the field two roots down, not its host: ${wentWrong(byKey)} · ${String(keySaved.saves)} saves · "${outAgain}"`, all([byKey.ok && byKey.value.error === '', keySaved.saves === SAVES.byKey, outAgain === 'Ada · Bern'])],
  ]);
};

/** The driver: done on one planner turn with nothing healed, on the page it was given; kept, the same goal runs
 *  again by its words at no turn, its prints crossing the roots. */
const driven = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/shadow`;
  // A new tab's navigate says where it goes: the extension's had said the tab's `about:blank` before it went (E149).
  // Another page of the app's, so the `#out` read below is the goal's tab's, the one tab on /shadow.
  const elsewhere = `${f.origin}/list`;
  const went = await s.link().ask({ type: 'navigate', url: elsewhere, caller: NEW_TAB });
  const said = went.ok && went.value.of === 'navigate' ? went.value.url : 'no navigate';
  const flows = createFlows();
  const r = goalRig(s, { flows, plan: profileFlow });
  const done = asOutcome(await r.goals.do(GOAL, url));
  const out = await outOf(chrome, f, '/shadow');
  const first = await countsOf(chrome, f, '/shadow');
  const c = climbed(r);
  const again = goalRig(s, { flows, plan: profileFlow });
  const known = asOutcome(await again.goals.do(GOAL, url));
  const [second, outAgain] = await Promise.all([countsOf(chrome, f, '/shadow'), outOf(chrome, f, '/shadow')]);
  const kept = flows.get({ hands: 'browser', origin: f.origin, goal: GOAL });
  const byWords = kept?.steps.filter((x) => 'name' in x && x.name !== undefined).map((x) => ('name' in x ? x.name : '')) ?? [];
  const prints = kept?.prints.map((p) => p?.path ?? '') ?? [];
  return held([
    [`done on one planner turn, nothing healed: ${done.line}`, all([done.done, r.planned.length === 1, done.cost.turns === ONE_TURN, done.findings.every((x) => x.ok), c.programs === 1, !c.byWords, r.cards.length === 0])],
    [`filled and saved once: "${out}"`, all([first.saves === 1, out === 'Ada · Zürich'])],
    [`a new tab's navigate says where it went, the goal the page it ended on: ${said} · ${done.at ?? 'no address'}`, all([said === elsewhere, done.at === url])],
    [`kept by words, the prints across the roots: ${JSON.stringify(byWords)} · ${JSON.stringify(prints)}`, all([byWords.join('·') === 'Name·City·Save', prints.filter((p) => p !== '').every((p) => p.includes('::shadow')), prints.filter((p) => p !== '').length === byWords.length])],
    [`the second run pays no turn and saves on its fresh page: ${known.line} · "${outAgain}"`, all([known.done, known.cost.turns === 0, again.planned.length === 0, climbed(again).byWords, second.saves === 1, outAgain === 'Ada · Zürich'])],
  ]);
};

/** The two cases, on the stand given. */
export const e122Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e122-tree', () => tree(s, chrome, f)],
  ['e122-goal', () => driven(s, chrome, f)],
];
