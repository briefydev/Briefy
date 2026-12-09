// What E124 stands on (T44; R7): the person's browser through its debug door, with no extension anywhere. The
// throwaway Chrome is launched as `browser-fixture.ts` launches it, with a debugging port beside its pipe — the
// person's browser writes that port's file once its toggle is ticked; the stand's writes it because it is asked —
// its profile made with the toggle ticked in `Local State` before the browser opens on it, as the person's is —
// and that profile is handed to the door as a *foreign* one: adopted by its `DevToolsActivePort`, never launched,
// never closed; the link started on a config nobody paired, so its state is `not paired`; the picker over the
// door, as the daemon starts it, with nothing kept — the door is taken because it is open. The eyes every E97 and
// E98 case takes are the picker's, so what those cases gated on the extension and on the own Chrome they gate here
// on the door. The eye on the browser is a second client of the door's wire, as `own-stand.ts` has it.
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDoorChrome, openDoor, type OwnChrome } from '../browser/backend-chrome.js';
import { doorStep, LOAD_WAIT_MS, startBackends } from '../browser/backend.js';
import { waitingNow } from '../browser/read.js';
import { browserLink, startBrowserLink } from '../clients/browser.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { createBus } from '../core/events.js';
import { launchChrome, type Chrome } from './browser-fixture.js';
import type { Cases } from './browser-stand.js';
import { caseGroup, write, type Checks } from './kit.js';
import { eyeOn, standLog, type WireStand } from './own-stand.js';
import type { Group } from './runner.js';

const EXTENSION = 'extension/dist';
/** The browser's name on the stand, as `chrome-find.ts liveProfiles` would name the person's. */
export const BROWSER = 'throwaway Chrome';
/** The door the stand's browser opens: a port the kernel picks, named in its `DevToolsActivePort`. */
const DOOR_PORT = '--remote-debugging-port=0';

/** The stand on the door: `profile` is the foreign one the door adopted. */
export type DoorStand = WireStand & { readonly door: OwnChrome };

/** The toggle ticked, as the browser keeps it: what `chrome-find.ts toggleOn` reads. */
export const tickToggle = (profile: string): Promise<void> => writeFile(join(profile, 'Local State'), JSON.stringify({ devtools: { remote_debugging: { 'user-enabled': true } } }));

/** The extension built — its build is where the page's scripts come from — the throwaway Chrome up on a profile
 *  with the toggle ticked, and the door adopted through that profile's port file with the picker over it. */
const doorUp = async (): Promise<{ readonly chrome: Chrome; readonly s: DoorStand }> => {
  execFileSync(process.execPath, ['scripts/extension.mjs'], { stdio: 'ignore' });
  let profile = '';
  const launched = await launchChrome(EXTENSION, write, { prepare: async (dir) => { profile = dir; await tickToggle(dir); }, args: [DOOR_PORT] });
  if (!launched.ok) throw new Error(launched.error);
  const { logged, log } = standLog();
  const cfg = (): typeof DEFAULT_CONFIG => DEFAULT_CONFIG;
  const profiles = (): readonly { readonly browser: string; readonly profile: string }[] => [{ browser: BROWSER, profile }];
  const door = createDoorChrome({ profiles, log, allowMs: LOAD_WAIT_MS, changed: () => { browserLink()?.refresh(); } });
  await startBrowserLink({ config: cfg, save: () => Promise.resolve(), bus: createBus(), log, door: () => door.browser(), doorTabs: door.tabs, waiting: waitingNow });
  const backends = startBackends({ extension: browserLink, own: null, door: { chrome: door, open: async () => (await openDoor(profiles())) !== null, step: () => doorStep(BROWSER) }, config: cfg, save: () => Promise.resolve() });
  const eyes = backends.for({ choose: null, profile: () => 'full-auto' });
  const up = await door.up();
  if (!up.ok) throw new Error(up.error);
  write(`  browser: ${launched.value.binary} through its debug door · profile ${profile} · no extension`);
  // The launcher's client is the eye: its `close` kills the throwaway Chrome, which is the stand's last act.
  return { chrome: launched.value, s: { link: () => eyes, door, profile, eye: () => eyeOn(door, launched.value.binary), logged } };
};

/** An eval on the door (E124): the fixture served, the cases run in order, then everything closed — the door let
 *  go first (its tabs shut, the browser left standing, as with a person's), then the throwaway Chrome. */
export const onDoor = async <F extends { readonly close: () => Promise<void> }>(evalId: string, serve: () => Promise<F>, cases: Cases<DoorStand, F>): Promise<Group<Checks>[]> => {
  const { chrome, s } = await doorUp();
  const f = await serve();
  const group = await caseGroup(evalId, 'door', cases(s, chrome, f));
  await s.door.stop();
  await browserLink()?.stop();
  await chrome.close();
  await f.close();
  return [group];
};
