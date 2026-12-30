// The three calls a caller makes on the phone (T22, D2 "callers see goals, not clicks"): `do(goal)`,
// `check(claim)`, `read()` — the front's tool, a raw worker's tool, a vendor worker's `briefy device do`, and a
// run task's "test it on the phone" all come here, with what they hold: the two model doors, the profile, the
// store's memory, and who answers a card. The target is the one booted simulator or emulator (a card when
// there are two, or none); the app is the one named, else the one in front. Goals take their turn on the one
// device, the way reads and goals take turns on the one reader tab. The driver is the browser's (`drive/`):
// the same rungs, budgets, stoppers and cards, on other hands.
import { oneAtATime } from '../core/serialize.js';
import { err, ok, type Result } from '../core/result.js';
import { keptPicture } from '../browser/pixels.js';
import { actedOn } from '../drive/acted.js';
import { driveGoal, type Ask, type DriveDeps, type Outcome } from '../drive/drive.js';
import { talkGoal, type Conversing } from '../drive/goal.js';
import type { Took } from '../drive/took.js';
import { endedSaid } from '../drive/unfinished.js';
import type { WorkerDrive } from '../drive/worker.js';
import { androidOn, clearCrashes } from './android.js';
import { pickTarget, rememberScreen, shell, targets, tools, type Shell, type Tools } from './channel.js';
import { noEye, type Eye } from './eye.js';
import { openApp } from './hands.js';
import { treeSource, type HelperDeps } from './helper.js';
import { idbDoor } from './idb.js';
import { iosOn } from './ios.js';
import type { Platform } from './platform.js';
import type { Device } from './protocol.js';
import { readScreen, type ScreenRead } from './read.js';
import { DEVICE_GOAL, DEVICE_WORDS } from './words.js';

export type DeviceGoals = {
  readonly do: (goal: string, app?: string) => Promise<Result<Outcome, string>>;
  readonly check: (claim: string, app?: string) => Promise<Result<Outcome, string>>;
  readonly read: (app?: string) => Promise<Result<ScreenRead, string>>;
};

/** What a goal on the phone runs with: the driver's deps, the mode of the task the goal serves (its scope, D6),
 *  a question with choices for the target, and the seams a test or an eval scripts — the shell, the tools, the
 *  eye (T6's when it lands), the helper's fetch. */
export type DeviceGoalDeps = Omit<DriveDeps, 'open' | 'words' | 'replay' | 'sites'> & {
  readonly mode: string;
  /** Where the pictures this caller's goals take are kept: a folder it can read and no other caller can. */
  readonly pictures?: string | undefined;
  readonly choose: (what: string, options: readonly string[]) => Promise<string>;
  /** The caller's stop: no step of the goal starts after it. */
  readonly signal?: AbortSignal;
  /** Hears the goal's presses in words before each run that makes them, and '' once the goal is done (`drive/acted.ts`). */
  readonly pressed?: (said: string) => void;
  /** Opens the conversation a goal is held in; absent, the goal is planned as before. */
  readonly converse?: WorkerDrive['converse'];
  /** Has such a conversation check its answer before it is given. */
  readonly checksAnswer?: true;
  /** What earlier goals of the same request did on the phone. */
  readonly earlier?: () => readonly Took[];
  readonly sh?: Shell;
  readonly tools?: Tools;
  readonly eye?: Eye;
  readonly fetchApk?: HelperDeps['fetchApk'];
  /** `never`: the Android tree by `uiautomator dump`, the helper neither asked for nor used — what a refusal
   *  leads to, and what an eval holds the dump path to. */
  readonly helper?: 'ask' | 'never';
};

const LANE = 'device';
type Attached = { readonly device: Device; readonly platform: Platform };

/** The emulators whose helper card was refused: not asked again while this daemon runs. */
const refused = new Set<string>();

export const deviceGoalsOn = (d: DeviceGoalDeps): DeviceGoals => {
  const sh = d.sh ?? shell;
  const t = d.tools ?? tools();
  const eye = d.eye ?? noEye;
  /** The one booted target, with its platform's hands. */
  const attach = async (): Promise<Result<Attached, string>> => {
    const picked = await pickTarget(await targets(sh, t), d.choose);
    if (!picked.ok) return picked;
    const device = picked.value;
    if (device.platform === 'ios') {
      const door = await idbDoor(sh, t.idb, device.udid, d.log);
      const screen = device.screen.w === 0 ? await door.screen() : ok(device.screen);
      if (screen.ok) rememberScreen(device.udid, screen.value);
      return ok({ device: { ...device, screen: screen.ok ? screen.value : device.screen }, platform: iosOn(sh, device.udid, door) });
    }
    const source = d.helper === 'never' ? { kind: 'dump' as const } : await treeSource({ sh, adb: t.adb, serial: device.udid, card: async (what) => (await d.card({ tool: LANE, input: { serial: device.udid }, what, blastRadius: 'the emulator: one APK installed, its accessibility service switched on', reversible: true })) === 'allowed', ...(d.fetchApk === undefined ? {} : { fetchApk: d.fetchApk }) }, refused);
    d.log(`device: ${device.name} — the tree comes from ${source.kind === 'helper' ? 'the accessibility helper' : 'uiautomator dump'}`);
    await clearCrashes(sh, device.udid, t.adb);
    return ok({ device, platform: androidOn(sh, device.udid, t.adb, source) });
  };
  /** The app a goal starts in: the one named, else the one in front. */
  const appOf = (a: Attached, app: string | undefined): Promise<Result<string, string>> => (app === undefined || app === '' ? a.platform.front() : Promise.resolve(ok(app)));
  const { converse } = d;
  const held = async (deps: Omit<DriveDeps, 'open' | 'replay' | 'sites'> & Pick<Conversing, 'open'>, ask: Ask): Promise<Result<Outcome, string>> => {
    if (converse === undefined) return driveGoal({ ...deps, replay: null, sites: null }, ask);
    const ended = await talkGoal({ ...deps, converse: () => converse(DEVICE_GOAL), image: keptPicture }, ask);
    return ended.ok ? ok(endedSaid(ended.value)) : ended;
  };
  const drive = (kind: 'do' | 'check', goal: string, app: string | undefined): Promise<Result<Outcome, string>> =>
    oneAtATime(LANE, async () => {
      const a = await attach();
      if (!a.ok) return a;
      const start = await appOf(a.value, app);
      if (!start.ok) return start;
      const { device, platform } = a.value;
      const acted = actedOn(d.pressed);
      const deps = { ...d, acted, open: (id: string) => openApp({ device, platform, app: id, eye, pictures: d.pictures, signal: d.signal, log: d.log }), words: DEVICE_WORDS };
      const ask = { goal, start: start.value, kind, mode: d.mode, earlier: d.earlier?.() ?? [] };
      const ended = await held(deps, ask);
      // The answer of a stopped call reaches nobody, so its presses stay to be told.
      if (ended.ok && ended.value.done && d.signal?.aborted !== true) acted.over();
      return ended;
    });
  return {
    do: (goal, app) => drive('do', goal, app),
    check: (claim, app) => drive('check', claim, app),
    read: (app) =>
      oneAtATime(LANE, async () => {
        const a = await attach();
        if (!a.ok) return a;
        if (app !== undefined && app !== '') {
          const launched = await a.value.platform.launch(app);
          if (!launched.ok) return err(`device: ${app} did not launch — ${launched.error}`);
        }
        return readScreen(a.value.platform);
      }),
  };
};
