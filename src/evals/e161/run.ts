// E161 — every agent CLI a room opens starts inside the room's own jail (rooms rows 4, 5 and 19). The real binary, on
// its room's command line and seeded home, inside the jail the pool builds for a room — the network `proxied` through
// a live egress proxy of the daemon's kind — must draw a screen of its own and still be running a few seconds in, with
// no error line on it. No key is typed and no model is called: a CLI with no login shows its own login screen, and
// that counts as started; Goose, which quits with none, opens on a fake key, masked, as it opens in use. What it
// guards (2026-09-30): the services allowlist left the keychain's server out of the jail, and the second CLI quit at
// start — "account/read failed … workspace routing discovery failed" — in every room, while every other gate stayed
// green. On demand, in the vendor set: it needs the CLIs installed. The first CLI's room starts outside the jail since task
// row 106 — it reads your own login — with every command it runs inside it (`jail-prefix.ts`): opened as its door opens
// it, the same checks hold.
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import type { AdapterId, RoomCli, RoomDoor, Worker } from '../../workers/adapter.js';
import { err, ok, type Result } from '../../core/result.js';
import { createEgress, onList } from '../../workers/egress.js';
import { rawSpawn, screenText, tempRepo, until } from '../../workers/fixture.js';
import { roomDoors } from '../../workers/index.js';
import { detectedJail } from '../../workers/jail.js';
import { answersFor, vendorHomeFor } from '../../workers/vendor-home.js';
import { heldIn } from '../../workers/held-hooks.js';
import { blanksIn, sayIn } from '../../workers/pool-room.js';
import { gitWritableOf } from '../../workers/worktree.js';
import { sleep } from '../../core/time.js';
import { caseGroup, held, OK_COLUMN, runEval, type Checks } from '../kit.js';

/** How long a CLI must still be running, its screen drawn, before it is called started. */
const START_MS = 12_000;
/** How long a CLI may take to draw its first screen before it is called blank: one starting under load (2026-09-30). */
const DRAW_MS = 30_000;
const POLL_MS = 250;
const MS_PER_S = 1000;
const PROXY_MS = 2000;
/** A key as one given to a CLI's rooms: no vendor takes it, and no model is called with it here. */
const FAKE_KEY = 'e161-fake-sealed-key-0000000000000000';

/** The rooms that open on a fake key, masked as any key you gave: Goose quits at start with none (2026-10-03), where
 *  every other CLI shows its own sign-in. A fake is no use where a CLI checks its key as it starts — Droid quits on its
 *  vendor's 401 — so the rest open on none. */
const ON_A_KEY: ReadonlySet<AdapterId> = new Set(['goose']);
const QUOTED = 140;
const LAST_LINES = 3;
/** An error line as a CLI draws one at start: "Error: …", "› Error: …", "error: …". */
const ERROR_LINE = /^\s*(?:[›>]\s*)?error:.*$/imu;

/** The daemon's egress proxy, answering by its list alone: nobody is at a card during an eval. */
const egress = createEgress(({ host }) => Promise.resolve(onList(host)));

/** The CLI's room, opened as the pool opens one: its seeded home, its jail with its network through the proxy. */
const opened = async (id: AdapterId, door: RoomDoor, cli: RoomCli): Promise<Result<Worker, string>> => {
  const cwd = await tempRepo();
  const workerId = `e161-${id}`;
  const vendorHome = vendorHomeFor(workerId, id);
  const git = gitWritableOf(cwd);
  // Its hooks held where it reads them, and the checkout's files it reads as your say guarded, as the pool does (task
  // rows 119 and 124): a CLI that writes there would fail here.
  const hooks = heldIn(door, vendorHome);
  const jail = detectedJail({ worktree: cwd, writable: git.writable, guarded: [...git.guarded, ...hooks.guarded, ...sayIn(door.guarded, cwd)], blanks: blanksIn(door.guarded, cwd), pinned: hooks.pinned, vendor: vendorHome === null ? [] : [vendorHome], ...answersFor(vendorHome), net: 'proxied', home: homedir(), denied: [] });
  if (!jail.ok) return err(`a jail on this machine — ${jail.error}`);
  await until(() => egress.port() > 0, PROXY_MS);
  return ok(door.open({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), workerId, vendorHome, jail: jail.value, egress: egress.env(workerId) }, { session: randomUUID(), resume: false, cli, told: () => undefined, token: ON_A_KEY.has(id) ? FAKE_KEY : null }));
};

/** The last lines a CLI drew, as one line: what it said as it left. */
const lastWords = (text: string): string => text.split('\n').map((l) => l.trim()).filter((l) => l !== '').slice(-LAST_LINES).join(' / ').slice(0, QUOTED);

/** What its screen shows once it has had the time to start, the room then closed. */
const looked = async (worker: Worker, label: string): Promise<Checks & { readonly ok: boolean }> => {
  const began = Date.now();
  const read = async (): Promise<string> => (worker.screen === undefined ? '' : screenText(worker.screen));
  // Its first screen, however long a loaded machine makes it (a CLI's first start in a room may install its own parts),
  // then the rest of the start it is given.
  let text = await read();
  while (text.trim() === '' && Date.now() - began < DRAW_MS) {
    await sleep(POLL_MS);
    text = await read();
  }
  await sleep(Math.max(0, START_MS - (Date.now() - began)));
  text = await read();
  const error = ERROR_LINE.exec(text)?.[0].trim() ?? '';
  const running = worker.screen?.live() === true;
  await worker.close();
  return held([
    [`${label} is still running ${String(START_MS / MS_PER_S)} s into its room's jail${running ? '' : ` — it left: ${lastWords(text)}`}`, running],
    [`its screen says no error: ${error === '' ? 'none' : error.slice(0, QUOTED)}`, error === ''],
    ['it drew a screen of its own', text.trim() !== ''],
  ]);
};

/** One CLI, opened as its room opens it and looked at once it has had the time to start. */
const started = async (id: AdapterId, door: RoomDoor | undefined): Promise<Checks & { readonly ok: boolean }> => {
  const cli = await door?.ready();
  if (door === undefined || cli?.ok !== true) return held([[`${id}: a CLI a room can open on — ${cli?.ok === false ? cli.error : 'no door'}`, false]]);
  const worker = await opened(id, door, cli.value);
  return worker.ok ? looked(worker.value, `${id} ${cli.value.version}`) : held([[`${id}: ${worker.error}`, false]]);
};

/** The room CLIs by the ids their adapters carry. */
const DOORS: readonly (readonly [AdapterId, RoomDoor | undefined])[] = roomDoors().map((a) => [a.capability.id, a.room] as const);

const CASES = DOORS.map(([id, door], i) => [`e161-${String(i + 1)}`, () => started(id, door)] as const);

await runEval<Checks>({
  id: 'e161',
  casesPath: 'src/evals/sets/e161.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: "gate: every agent CLI a room opens, installed here, starts as its room starts it — inside the room's own jail, its network through the egress proxy, or, for the one that reads your own login, outside it with every command inside — draws its own screen and is still running with no error on it · no key typed, no model called",
  run: async () => [await caseGroup('e161', 'room-jail', CASES)],
});
