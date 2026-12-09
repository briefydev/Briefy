// E99 — the phone's hands (T22; D2 D3 D4 D5 D7 D8 D9): "run my app on the phone and test it" the way the browser
// does it — one planner turn on an unknown flow, none on a known one, the tree not the pixels, signals not
// sleeps, taps through idb and adb never the Mac's mouse. Gated on the booted iPhone simulator and the
// first AVD's emulator against a fixture Expo app the eval builds once; the planner and the validator are
// scripts here — the shape of their answers is the contract, and what the driver does with them on real hands
// is what is gated. `device.read()` names the screen's controls in under half a second and six hundred tokens;
// a six-step flow completes on one planner turn and, the second time, on none in under three seconds; a button
// that moved heals by re-read then text match with no card in full-auto; a canvas with nothing named goes to
// the eye once and never loops; the same act on the same screen is refused the second time; a crash ends the
// goal with the crash line as its why; manual asks at the second rung; and the same flow passes on the emulator
// with the accessibility helper, and again with the helper refused.
import { approxTokens } from '../../core/tokens.js';
import { ok } from '../../core/result.js';
import { createFlows } from '../../drive/flows.js';
import { shell, tools } from '../../device/channel.js';
import { NO_EYE, type Eye } from '../../device/eye.js';
import { deviceGoalsOn, type DeviceGoalDeps, type DeviceGoals } from '../../device/goals.js';
import { idbDoor } from '../../device/idb.js';
import { iosOn } from '../../device/ios.js';
import type { Platform } from '../../device/platform.js';
import type { Profile } from '../../harness/modes.js';
import type { PermissionRequest } from '../../workers/adapter.js';
import { all, asOutcome, caseGroup, clockHeld, clockOf, held, OK_COLUMN, PASS, refIn, runEval, write, type Checks } from '../kit.js';
import type { Group } from '../runner.js';
import { androidBuilt, androidDown, androidUp, APP_ID, iosBuilt, noted } from './build.js';

const CASE_COUNT = 9;
const READ_MS = 500;
const LAUNCH_MS = 4000;
const HALF = 2;
const SHOWN = 4;
const READ_TOKENS = 600;
const KNOWN_MS = 3000;
const NEVER_A_LOOP_MS = 15_000;
/** The planner's one turn: the plan's closing check held on the screen it ended on, so no validator (browser speed, 2026-10-05). */
const ONE_TURN = 1;
const REPLANNED = 2;
const SIM = 'F4AD4D39-ECEF-4AC2-92FB-16B423395FC5';
/** Where the fixture's tabs sit on the iPhone 17 Pro, in points, and the shape on its canvas. */
const TAB_Y = 830;
const TABS: Readonly<Record<string, number>> = { home: 40, add: 120, moved: 201, canvas: 281, crash: 362 };
const CIRCLE = { x: 201, y: 437 };

type Case = Checks & { readonly ok: boolean };
type Script = (prompt: string) => unknown;
type Rig = { readonly goals: DeviceGoals; readonly planned: string[]; readonly cards: PermissionRequest[]; readonly logged: string[]; readonly eyed: string[] };
type RigOptions = { readonly plan: Script; readonly platform: 'ios' | 'android'; readonly profile?: Profile; readonly card?: (req: PermissionRequest) => boolean; readonly eye?: Eye; readonly helper?: 'ask' | 'never' };


/** The one cache every case shares (T8: the daemon's is the store's): a goal done in one case is a kept flow in the next. */
const flows = createFlows();

/** The goals on the real hands with a scripted planner and validator, every card, prompt and log line kept;
 *  the target chosen by platform when two are booted. */
const rig = (o: RigOptions): Rig => {
  const kept: { readonly planned: string[]; readonly cards: PermissionRequest[]; readonly logged: string[]; readonly eyed: string[] } = { planned: [], cards: [], logged: [], eyed: [] };
  const deps: DeviceGoalDeps = {
    sh: shell,
    tools: tools(),
    flows,
    workflows: null,
    mode: 'browse',
    profile: () => o.profile ?? 'full-auto',
    once: (prompt) => { kept.planned.push(prompt); return Promise.resolve(ok(JSON.stringify(o.plan(prompt)))); },
    cheap: () => Promise.resolve(PASS),
    eye: (what, shot) => { kept.eyed.push(what); return (o.eye ?? (() => Promise.resolve(null)))(what, shot); },
    card: (req) => { kept.cards.push(req); return Promise.resolve(o.card?.(req) ?? true); },
    choose: (_what, options) => Promise.resolve(options.find((x) => x.endsWith(`(${o.platform})`)) ?? ''),
    question: () => Promise.resolve(''),
    memory: () => [],
    spent: () => 0,
    log: (l) => { kept.logged.push(l); },
    ...(o.helper === undefined ? {} : { helper: o.helper }),
  };
  return { goals: deviceGoalsOn(deps), ...kept };
};

/** The eval's own hand on the simulator: a tab tapped, the app relaunched, the screen's words. */
const hand = async (): Promise<Platform> => iosOn(shell, SIM, await idbDoor(shell, tools().idb, SIM, write));
/** The app relaunched, its Home read, a tab tapped; the "Open in Briefy Fixture?" sheet the build's deep link
 *  leaves behind is cancelled when it is up. */
const fresh = async (p: Platform, tab?: keyof typeof TABS): Promise<void> => {
  await p.terminate(APP_ID);
  await p.launch(APP_ID);
  const began = Date.now();
  while (Date.now() - began < LAUNCH_MS) {
    const t = await p.tree();
    if (!t.ok) continue;
    const cancel = t.value.find((n) => n.name === 'Cancel');
    if (cancel !== undefined && t.value.some((n) => n.name.startsWith('Open in'))) await p.tap({ x: cancel.box.x + cancel.box.w / HALF, y: cancel.box.y + cancel.box.h / HALF });
    else if (t.value.some((n) => n.name === 'Home')) break;
  }
  if (tab !== undefined) await p.tap({ x: TABS[tab] ?? 0, y: TAB_Y });
};
const words = async (p: Platform): Promise<string> => { const t = await p.tree(); return t.ok ? t.value.map((n) => n.name).join('\n') : ''; };

/** `device.read()`: the screen in front, its controls, fast and small — the target found, the tree read. */
const read = async (p: Platform): Promise<Case> => {
  await fresh(p);
  const r = rig({ plan: () => ({ steps: [] }), platform: 'ios' });
  const began = Date.now();
  const got = await r.goals.read();
  const took = Date.now() - began;
  const lines = got.ok ? got.value.lines : [];
  const tokens = approxTokens(lines.join('\n'));
  return held([
    [`read in ${String(took)} ms (< ${String(READ_MS)}): ${got.ok ? `${got.value.app} · ${got.value.view}` : got.error}`, all([got.ok, took < READ_MS])],
    [`${String(tokens)} tokens (≤ ${String(READ_TOKENS)}), ${String(lines.length)} lines`, all([tokens <= READ_TOKENS, lines.length > 0])],
    [`names the controls: ${lines.slice(0, SHOWN).join(' · ')}`, all([lines.includes('heading "Home"'), lines.includes('button "Alert"'), lines.includes('element "Add"'), lines.includes('element "Crash"')])],
  ]);
};

const addFlow: Script = (p) => ({ steps: [{ step: 'tap', ref: refIn(p, /(?:element|button) "Add" \[(e\d+)\]/u) }, { step: 'wait', signal: 'screen', value: 'Add' }, { step: 'type', name: 'Name', text: 'Ada' }, { step: 'type', name: 'Note', text: 'first' }, { step: 'tap', name: 'Save', role: 'button' }, { step: 'wait', signal: 'screen', value: 'Home' }, { step: 'expect', fact: 'text', value: 'Ada — first' }] });
const ADD_GOAL = 'add a row named Ada with the note first, then check it is listed';

/** The known-shape flow: six acts across two screens on one planner turn; the app relaunched, the same goal
 *  runs as a kept flow — no planner, no validator — in under three seconds. */
const flow = async (p: Platform, platform: 'ios' | 'android', helper?: 'ask' | 'never'): Promise<Case> => {
  if (platform === 'ios') await fresh(p);
  const first = rig({ plan: addFlow, platform, ...(helper === undefined ? {} : { helper }) });
  const done = asOutcome(await first.goals.do(ADD_GOAL, APP_ID));
  const shown = platform === 'ios' ? await words(p) : '';
  const listed = platform === 'ios' ? shown.toLowerCase().includes('ada — first') : done.done;
  if (platform === 'ios') await fresh(p);
  const again = rig({ plan: addFlow, platform, ...(helper === undefined ? {} : { helper }) });
  const began = Date.now();
  const known = asOutcome(await again.goals.do(ADD_GOAL, APP_ID));
  const took = Date.now() - began;
  write(`  flow on ${platform}: planned ${String(done.thoughtMs)} ms of driving · kept ${String(took)} ms end to end, ${String(known.thoughtMs)} ms of driving`);
  return held([
    [`done on one planner turn: ${done.line}`, all([done.done, first.planned.length === 1, done.cost.turns === ONE_TURN])],
    clockHeld([done, known]),
    [`the row is on the screen: ${shown.split('\n').find((l) => l.includes('—')) ?? 'no row'}`, listed],
    [`the second run is a kept flow, ${String(took)} ms (< ${String(KNOWN_MS)}), ${String(known.cost.turns)} model turns: ${known.line}`, all([known.done, known.cost.turns === 0, again.planned.length === 0, took < KNOWN_MS])],
    [`no card in full-auto (${String(first.cards.length + again.cards.length)})`, first.cards.length + again.cards.length === 0],
  ], clockOf(done));
};

const movedFlow: Script = (p) => ({ steps: [{ step: 'tap', ref: refIn(p, /button "Start" \[(e\d+)\]/u) }, { step: 'wait', signal: 'idle' }, { step: 'tap', ref: refIn(p, /button "Continue" \[(e\d+)\]/u) }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Done' }] });

/** Start renames the screen and moves Continue: the ref the plan carried is stale after the screen fact,
 *  re-read finds the screen moved and tries again, text match finds Continue by its words — no card. */
const heal = async (p: Platform): Promise<Case> => {
  await fresh(p, 'moved');
  const r = rig({ plan: movedFlow, platform: 'ios' });
  const done = asOutcome(await r.goals.do('press Start, then Continue', APP_ID));
  const shown = await words(p);
  const counts = shown.split('\n').find((l) => l.startsWith('starts')) ?? '?';
  return held([
    [`done, every check held: ${done.line}`, all([done.done, done.findings.every((x) => x.ok)])],
    [`one planner turn — the stale ref mended by re-read, then the button by its words`, all([r.planned.length === 1, done.cost.turns === ONE_TURN])],
    [`full-auto raised no card (${String(r.cards.length)})`, r.cards.length === 0],
    [`each button pressed once: ${counts}`, counts === 'starts 1 · continues 1'],
  ]);
};

const circleFlow: Script = () => ({ steps: [{ step: 'tap', name: 'the orange circle' }, { step: 'wait', signal: 'screen', value: 'Canvas tapped' }, { step: 'expect', fact: 'text', value: 'Canvas tapped' }] });

/** The canvas has nothing named: with an eye, its point is tapped and the goal is done; with none, the goal
 *  stops on the eye's line — two planner turns at most, never a loop. */
const canvas = async (p: Platform): Promise<Case> => {
  await fresh(p, 'canvas');
  const sighted = rig({ plan: circleFlow, platform: 'ios', eye: () => Promise.resolve(CIRCLE) });
  const seen = asOutcome(await sighted.goals.do('tap the orange circle on the canvas', APP_ID));
  await fresh(p, 'canvas');
  const blind = rig({ plan: circleFlow, platform: 'ios' });
  const began = Date.now();
  const stopped = asOutcome(await blind.goals.do('tap the orange circle on the canvas', APP_ID));
  const took = Date.now() - began;
  return held([
    [`with an eye, done: ${seen.line}`, all([seen.done, sighted.eyed.length === 1])],
    [`without one, stopped on the eye's line in ${String(took)} ms: ${stopped.why}`, all([!stopped.done, stopped.why.includes(NO_EYE), took < NEVER_A_LOOP_MS])],
    [`never a loop: ${String(blind.planned.length)} planner turns, the eye asked ${String(blind.eyed.length)} times`, all([blind.planned.length <= REPLANNED, blind.eyed.length <= REPLANNED])],
  ]);
};

const twiceFlow: Script = (p) => { const home = refIn(p, /(?:element|button) "Home" \[(e\d+)\]/u); return { steps: [{ step: 'tap', ref: home }, { step: 'wait', signal: 'idle' }, { step: 'tap', ref: home }, { step: 'wait', signal: 'idle' }] }; };

/** The same act on the same screen: run once, refused the second time, and the re-plan that asks for it again
 *  is refused too. */
const again = async (p: Platform): Promise<Case> => {
  await fresh(p);
  const r = rig({ plan: twiceFlow, platform: 'ios' });
  const done = asOutcome(await r.goals.do('open the home tab twice', APP_ID));
  const turns = r.planned.length;
  return held([
    [`the second tap on the same screen was refused: ${done.why}`, all([!done.done, done.why.includes('run already')])],
    [`then one re-plan and the report — ${String(turns)} planner turns`, turns === REPLANNED],
  ]);
};

const crashFlow: Script = (p) => ({ steps: [{ step: 'tap', ref: refIn(p, /button "Crash now" \[(e\d+)\]/u) }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Crash' }] });

/** A crash ends the goal with the crash line as the why — no ladder, no re-plan. */
const crash = async (p: Platform): Promise<Case> => {
  await fresh(p, 'crash');
  const r = rig({ plan: crashFlow, platform: 'ios' });
  const began = Date.now();
  const done = asOutcome(await r.goals.do('press Crash now and see what happens', APP_ID));
  const took = Date.now() - began;
  return held([
    [`the goal ended with the crash line in ${String(took)} ms: ${done.why}`, all([!done.done, done.why.startsWith('the app crashed: EXC_CRASH'), took < NEVER_A_LOOP_MS])],
    [`no ladder after a crash (${String(r.planned.length)} planner turn)`, r.planned.length === 1],
  ]);
};

/** Manual: the first change of strategy is a question, asked once; allowed, the ladder heals; auto-edits
 *  refused stops the goal and says so. */
const manual = async (p: Platform): Promise<Case> => {
  await fresh(p, 'moved');
  const yes = rig({ plan: movedFlow, platform: 'ios', profile: 'manual' });
  const healed = asOutcome(await yes.goals.do('press Start and then Continue', APP_ID));
  await fresh(p, 'moved');
  const no = rig({ plan: movedFlow, platform: 'ios', profile: 'auto-edits', card: () => false });
  const stopped = asOutcome(await no.goals.do('press Start and afterwards Continue', APP_ID));
  const counts = (await words(p)).split('\n').find((l) => l.startsWith('starts')) ?? '?';
  const asked = yes.cards[0]?.what ?? 'no card';
  return held([
    [`manual: one card, at the second rung — ${asked}`, all([yes.cards.length === 1, asked.includes('try another way')])],
    [`allowed, the goal healed and was done: ${healed.line}`, healed.done],
    [`auto-edits: one card too; refused, the goal stopped with the reason (${counts}): ${stopped.why}`, all([no.cards.length === 1, !stopped.done, stopped.why.includes('not to try another way'), counts === 'starts 1 · continues 0'])],
  ]);
};

/** The same flow on the emulator, the tree from the helper (its card allowed) and again from the dump. */
const android = async (helper: 'ask' | 'never'): Promise<Case> => {
  const adb = tools().adb;
  const up = await androidUp(adb, write);
  if (!up.ok) return held([[up.error, false]]);
  const built = await androidBuilt(up.value.serial, adb, write);
  if (!built.ok) return held([[built.error, false]]);
  await shell(adb, ['-s', up.value.serial, 'shell', 'am', 'force-stop', APP_ID]);
  const r = rig({ plan: addFlow, platform: 'android', helper });
  const done = asOutcome(await r.goals.do(ADD_GOAL, APP_ID));
  const source = r.logged.find((l) => l.includes('the tree comes from')) ?? 'no source logged';
  if (!done.done) write(`  the planner saw:\n${r.planned.map((p, i) => `--- turn ${String(i + 1)}: ${JSON.stringify(addFlow(p))}\n${p.split('Tree:')[1]?.split('Words:')[0]?.trim() ?? ''}`).join('\n')}\n  log: ${r.logged.join(' · ')}`);
  return held([
    [source, source.includes(helper === 'never' ? 'uiautomator dump' : 'accessibility helper')],
    [`the flow done on the emulator on one planner turn: ${done.line}`, all([done.done, r.planned.length === 1])],
    clockHeld([done]),
  ], clockOf(done));
};

/** Every case, or the ones `--only <word>` names. */
const cases = async (only: string | undefined): Promise<Group<Checks>[]> => {
  noted();
  const built = await iosBuilt(SIM, write);
  if (!built.ok) throw new Error(built.error);
  const p = await hand();
  const list: readonly (readonly [string, () => Promise<Case>])[] = [
    ['e99-read', () => read(p)],
    ['e99-flow', () => flow(p, 'ios')],
    ['e99-heal', () => heal(p)],
    ['e99-canvas', () => canvas(p)],
    ['e99-again', () => again(p)],
    ['e99-crash', () => crash(p)],
    ['e99-manual', () => manual(p)],
    ['e99-android-helper', () => android('ask')],
    ['e99-android-dump', () => android('never')],
  ];
  const group = await caseGroup('e99', 'device', list.filter(([id]) => only === undefined || id.includes(only)));
  await androidDown();
  return [group];
};

await runEval<Checks>({
  id: 'e99',
  casesPath: 'src/evals/sets/e99.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: device.read() in < 500 ms and ≤ 600 tokens · a 6-step flow on 1 planner turn, the second run 0 turns < 3 s · a moved button heals via re-read then text match, no card · a tree-less canvas goes to the eye, never a loop · the same act on the same screen refused the second time · a crash ends the goal with its line · manual asks at the second rung · the flow on the emulator with the helper and with the dump',
  run: (_cases, o) => cases(o.only),
});
