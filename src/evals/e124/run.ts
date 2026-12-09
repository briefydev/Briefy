// E124 — the person's browser through its debug door (T44): with no extension anywhere, the same step programs
// run in the browser the person is signed in to, adopted by the port file its "Allow remote debugging for this
// browser instance" toggle writes — never launched, never closed — and nothing above the backend changes. Gated
// on the throwaway Chrome launched as `browser-fixture.ts` launches it, its profile handed to the door as a
// foreign one, with E97's four cases and E98's eight run *unchanged* on it — the page as data, `do(goal)`, every
// click a real press over the session (`page-scripts.ts real`) — then what the door adds: a goal's line says it
// ran in your browser over its door and the sidebar's row names the browser; a port file a closed browser left
// behind is no door; the door let go leaves the browser standing with the person's tabs untouched; and the toggle
// is read as the browser keeps it. The "Allow" window itself cannot be scripted: by hand on the owner's Brave.
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDoor } from '../../browser/backend-chrome.js';
import { IN_DOOR } from '../../browser/backend.js';
import { adoptDoor, doorOf, isRecord } from '../../browser/cdp.js';
import { toggleOn } from '../../browser/chrome-find.js';
import { browserLink } from '../../clients/browser.js';
import { browserEntry } from '../../ui/screens/browser-row.js';
import type { Chrome } from '../browser-fixture.js';
import { goalRig } from '../browser-stand.js';
import { BROWSER, onDoor, tickToggle, type DoorStand } from '../door-stand.js';
import { all, held, OK_COLUMN, runEval, type Checks } from '../kit.js';
import { serveAll, sharedCases, type Fixtures } from '../e104/pages.js';

const CASE_COUNT = 15;
/** A port nothing listens on: the file a closed browser leaves names one like it. */
const DEAD_PORT = 1;
const ALLOW_MS = 2000;
/** The door adopted at the stand's start and once more after it was let go. */
const ADOPTIONS = 2;

type Case = Checks & { readonly ok: boolean };

/** Where a goal ran, said on its line and in the sidebar: the person's browser, by name, over its door. */
const whereSaid = async (s: DoorStand, f: Fixtures): Promise<Case> => {
  const r = goalRig(s, { plan: () => ({ steps: [{ step: 'expect', fact: 'text', value: 'signed in now' }] }) });
  const done = await r.goals.do('check the page says you are signed in', `${f.mine.origin}/login`);
  const line = done.ok ? done.value.line : done.error;
  const state = browserLink()?.status() ?? { state: 'not paired' as const, tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 };
  const row = browserEntry(state);
  const adopted = s.logged.find((l) => l.includes('debug door')) ?? 'nothing logged';
  return held([
    [`the goal's line says where: ${line}`, done.ok && line.endsWith(` · ${IN_DOOR}`)],
    [`the link says not paired, the door names the browser: ${state.door} · ${String(state.doorTabs)} tabs`, all([state.state === 'not paired', state.door === BROWSER, state.doorTabs > 0])],
    [`the sidebar's row: ${row.branch}`, all([row.branch === `your ${BROWSER} (door) · ${String(state.doorTabs)} tab${state.doorTabs === 1 ? '' : 's'}`, row.state === 'idle'])],
    [`the door was adopted, never launched: ${adopted}`, all([adopted.includes(`your ${BROWSER} adopted through its debug door`), !s.logged.some((l) => l.includes('own Chrome up'))])],
  ]);
};

/** A profile whose browser closed: the toggle on, the port file naming a port nothing answers on — refused as no
 *  door, with the line; and a profile with no toggle is no door either, whatever its file says. */
const stale = async (s: DoorStand): Promise<Case> => {
  const dead = await mkdtemp(join(tmpdir(), 'briefy-door-dead-'));
  await tickToggle(dead);
  await writeFile(join(dead, 'DevToolsActivePort'), `${String(DEAD_PORT)}\n/devtools/browser/gone\n`);
  const noDoor = await openDoor([{ browser: 'a closed browser', profile: dead }]);
  const refused = await adoptDoor(dead, ALLOW_MS);
  const untoggled = await mkdtemp(join(tmpdir(), 'briefy-door-off-'));
  await writeFile(join(untoggled, 'DevToolsActivePort'), `${String(doorOf(s.profile)?.port ?? DEAD_PORT)}\n/devtools/browser/x\n`);
  const offDoor = await openDoor([{ browser: 'a browser with the box unticked', profile: untoggled }]);
  return held([
    [`a stale port file is no door`, noDoor === null],
    [`and adopting it says why: ${refused.ok ? 'adopted' : refused.error}`, !refused.ok && refused.error === `nothing answers on port ${String(DEAD_PORT)} — the file is from a browser that closed`],
    [`the box unticked is no door, though the port answers: ${String(toggleOn(untoggled))}`, all([offDoor === null, !toggleOn(untoggled), toggleOn(s.profile)])],
    [`the live profile is the door: ${doorOf(s.profile)?.url ?? 'none'}`, (await openDoor([{ browser: BROWSER, profile: s.profile }]))?.profile === s.profile],
  ]);
};

/** The door let go: Briefy's tabs shut, the browser standing with the person's own tab untouched — and adopted
 *  again on the next call, the "Allow" a person would see again. */
const letGo = async (s: DoorStand, chrome: Chrome, f: Fixtures): Promise<Case> => {
  const theirs = await chrome.cdp.call('Target.createTarget', { url: `${f.e97.origin}/app` });
  const theirId = typeof theirs['targetId'] === 'string' ? theirs['targetId'] : '';
  const before = s.door.tabs();
  await s.door.stop();
  const letGo = s.door.tabs();
  const targets = await chrome.cdp.call('Target.getTargets');
  const pages = (Array.isArray(targets['targetInfos']) ? targets['targetInfos'].filter(isRecord) : []).filter((t) => t['type'] === 'page');
  const again = await s.link().ask({ type: 'navigate', url: `${f.e97.origin}/app` });
  const adoptions = s.logged.filter((l) => l.includes('adopted through its debug door')).length;
  await chrome.cdp.call('Target.closeTarget', { targetId: theirId });
  return held([
    [`Briefy had ${String(before)} tab(s); let go, it has ${String(letGo)} and the browser stands`, all([before > 0, letGo === 0, pages.length > 0])],
    [`the person's own tab is untouched: ${String(pages.some((t) => t['targetId'] === theirId))}`, pages.some((t) => t['targetId'] === theirId)],
    [`the next call adopts the door again (${String(adoptions)} adoptions): ${again.ok ? again.value.of : again.error}`, all([again.ok && again.value.of === 'navigate', adoptions === ADOPTIONS])],
    [`the profile is still the browser's own, never a launch of ours: ${String(existsSync(join(s.profile, 'DevToolsActivePort')))}`, existsSync(join(s.profile, 'DevToolsActivePort'))],
  ]);
};

await runEval<Checks>({
  id: 'e124',
  casesPath: 'src/evals/sets/e124.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: every E97 and E98 case passes on the person\'s browser through its debug door with the extension absent · the line and the sidebar say where · a stale port file and an unticked box are no door · let go, the browser stands with its own tabs and is adopted again',
  run: () =>
    onDoor('e124', serveAll, (s, chrome, f) => [
      ...sharedCases(s, chrome, f),
      ['e124-where', () => whereSaid(s, f)],
      ['e124-stale', () => stale(s)],
      ['e124-let-go', () => letGo(s, chrome, f)],
    ]),
});
