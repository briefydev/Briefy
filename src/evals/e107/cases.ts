// E107's cases (T6; D4 D5 D18), on whichever backend the stand puts under them: the extension in a throwaway
// Chrome, or the daemon's own Chrome with no extension at all (T11). Each takes the eyes, the eye on the
// browser itself, and the fixture.
//
// What is gated, row by row: a page where no name tells anything apart is driven by four goals that describe
// what a person sees — and not one picture is taken; three buttons with no accessible name are named by the
// app's own code, and not one picture is taken; a button that refuses a script's press is pressed for real and
// the attach is gone when the goal is; a nameless icon costs exactly one look, of at most 400 image tokens,
// started before the planner answers and never paid a second time — in this process or from the store; and
// with a local eye on, that look leaves no machine at all.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { EYE } from '../../core/budgets.js';
import { DEFAULT_CONFIG, type Config } from '../../core/config.js';
import { err } from '../../core/result.js';
import { sleep } from '../../core/time.js';
import { localEyeOn } from '../../browser/eye-local.js';
import { eyeDir, installEye } from '../../browser/eye-install.js';
import { eyeSaid } from '../../browser/eye-said.js';
import type { Asked } from '../../browser/protocol.js';
import { openStore } from '../../memory/store.js';
import type { Backend } from '../../browser/backend.js';
import { attachWorker, goalRig, outOf, type Eyes } from '../browser-stand.js';
import { evaluate, type Chrome } from '../browser-fixture.js';
import type { Fixture } from '../app-fixture.js';
import { all, asOutcome, held, type Checks } from '../kit.js';

type Case = Checks & { readonly ok: boolean };

/** How long the scripted eye takes to answer, so "the planner ran while the look was in flight" is a fact
 *  about the order of two events and not about how fast a machine happens to be. */
const LOOK_MS = 300;
const TOKEN_PX = 28;
const MAX_IMAGE_TOKENS = 400;
const ONE = 1;
/** The press itself, and the one that lets the attach go when the goal is over. */
const TWO = 2;
/** What a server that answered says. */
const OK_STATUS = 200;

/** The ref of the one line that says all of these words — the planner's own way of reading a tree where every
 *  name is a duplicate: the colour, the kind, the place and the neighbour are the only things that differ. */
const REF = /\[(e\d+)\]/u;
const byWords = (prompt: string, words: readonly string[]): string => {
  const lines = prompt.split('\n').filter((l) => REF.test(l) && words.every((w) => l.toLowerCase().includes(w)));
  return lines.length === 1 ? (REF.exec(lines[0] ?? '')?.[1] ?? 'e0') : 'e0';
};

/** One goal on the fixture, pressed by what a person sees of the element. The eye is on and scripted: if the
 *  tree needed a picture to find any of this, the count would say so. */
const pressedBy = async (s: Eyes, url: string, words: readonly string[]): Promise<{ readonly looked: number; readonly ref: string }> => {
  let ref = '';
  const r = goalRig(s, {
    look: () => 'never asked',
    plan: (p) => {
      ref = byWords(p, words);
      return { steps: [{ step: 'click', ref }, { step: 'wait', signal: 'idle' }] };
    },
  });
  await r.goals.do(`press ${words.join(' ')}`, url);
  return { looked: r.looked.length, ref };
};

/** Row 1 · the describing tree. Four goals on a page whose names tell nothing apart: the blue Save of two
 *  Saves, the gear of two gears by where it stands, the toggle of two toggles by the words beside it, the red
 *  Delete of two Deletes. Every one found with no picture taken. */
const describing = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/look`;
  const goals = [
    { words: ['blue', 'save'], says: 'saved' },
    { words: ['gear', 'top-right'], says: 'settings' },
    { words: ['toggle', 'auto-renew'], says: 'auto-renew changed' },
    { words: ['red', 'delete'], says: 'deleted' },
  ];
  const lines: (readonly [string, boolean])[] = [];
  for (const g of goals) {
    const got = await pressedBy(s, url, g.words);
    const said = await outOf(chrome, f, '/look');
    lines.push([`"${g.words.join(' ')}" → ${said === '' ? 'nothing' : said} · ${String(got.looked)} looks`, all([said === g.says, got.looked === 0, got.ref !== 'e0'])]);
  }
  return held(lines);
};

/** Row 2 · code names. Three buttons the page gives no name at all: one named by its React component, one by
 *  its test id, one by its icon set's class — all three on the line the planner reads, marked as the hints
 *  they are, and no picture taken for any of them. */
const codeNames = async (s: Eyes, f: Fixture): Promise<Case> => {
  const r = goalRig(s, { look: () => 'never asked', plan: () => ({ steps: [{ step: 'expect', fact: 'text', value: 'Report' }] }) });
  await r.goals.check('the icons are named', `${f.origin}/icons`);
  const tree = r.planned[0] ?? '';
  return held([
    [`the React component names the first: ${tree.includes('"export invoice" (code name)') ? 'export invoice' : 'no'}`, tree.includes('"export invoice" (code name)')],
    [`the test id names the second: ${tree.includes('"delete account" (code name)') ? 'delete account' : 'no'}`, tree.includes('"delete account" (code name)')],
    [`the icon class names the third: ${tree.includes('"trash" (code name)') ? 'trash' : 'no'}`, tree.includes('"trash" (code name)')],
    [`and not one picture was taken: ${String(r.looked.length)} looks`, r.looked.length === 0],
  ]);
};

/** Whether this extension is still attached to any tab with the debugger — the yellow bar, asked of the API
 *  that raises it. On the own-Chrome stand there is no extension and nothing to ask. The goal drops its attach
 *  on the way out; a tab of Briefy's woken for the goal keeps it for the burst after (`extension/awake.ts`, 15 s,
 *  one bar per chat turn rather than one per call), so this waits the burst out for the bar to go. */
const DETACH_MS = 20_000;
const DETACH_POLL_MS = 100;
const stillAttached = async (chrome: Chrome, tabId: number): Promise<boolean | null> => {
  const worker = await attachWorker(chrome);
  if (worker === null) return null;
  // Asked of the extension itself: a command sent down its own attach, which throws when it has none. Reading
  // `getTargets().attached` would say yes for any debugger on that tab — this eval's own CDP session included.
  const mine = `(async () => { try { await chrome.debugger.sendCommand({ tabId: ${String(tabId)} }, 'Runtime.evaluate', { expression: '1' }); return true; } catch { return false; } })()`;
  const until = Date.now() + DETACH_MS;
  for (;;) {
    const got = await evaluate(chrome, worker, mine);
    if (got !== true || Date.now() > until) return got === true;
    await sleep(DETACH_POLL_MS);
  }
};

/** Row 3 · a real press on demand. The fixture counts only a press it believes; the goal's script click is
 *  ignored, the browser's own press lands, and the attach that made it is gone when the goal is. */
const realPress = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/trusted`;
  const r = goalRig(s, { plan: (p) => ({ steps: [{ step: 'click', ref: byWords(p, ['send']) }, { step: 'wait', signal: 'text', value: 'Sent' }] }) });
  const done = asOutcome(await r.goals.do('send the transfer', url));
  const said = await outOf(chrome, f, '/trusted');
  const pressed = r.calls.filter((c: Asked) => c.type === 'press');
  const attached = await stillAttached(chrome, pressed[0]?.tabId ?? -1);
  return held([
    [`the press the page believed landed: ${said === '' ? 'nothing' : said}`, said === 'Sent'],
    [`and the goal is done: ${done.line}`, done.done],
    [`the browser itself was asked to press, then told to let go: ${String(pressed.length)} press calls`, all([pressed.length === TWO, pressed[0]?.box !== undefined, pressed[1]?.box === undefined])],
    [attached === null ? 'no extension on this stand: the daemon presses through the session it already holds, and attaches nothing' : `the bar is gone after the goal: ${attached ? 'still attached' : 'detached'}`, attached !== true],
  ]);
};

/** Row 4 · the look, rare · early · once. One nameless icon: one look, small, started before the planner
 *  answered — and never paid again, in this process or the next one on the same store. */
const theLook = async (s: Eyes, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/nameless`;
  const store = openStore(':memory:');
  if (!store.ok) return held([['a store for the looks', false]]);
  let captureAt = 0;
  let plannedAt = 0;
  let answeredAt = 0;
  const timed: Eyes = {
    link: () => {
      const link: Backend = s.link();
      return {
        onFact: link.onFact,
        ask: (c, o) => {
          if (c.type === 'capture' && captureAt === 0) captureAt = Date.now();
          return link.ask(c, o);
        },
      };
    },
  };
  const first = goalRig(timed, {
    looks: store.value,
    look: async () => {
      await sleep(LOOK_MS);
      answeredAt = Date.now();
      return 'export';
    },
    plan: (p) => {
      plannedAt = Date.now();
      return { steps: [{ step: 'click', ref: byWords(p, ['button']) }, { step: 'wait', signal: 'idle' }] };
    },
  });
  await first.goals.do('export the report', url);
  const clip = first.calls.flatMap((c: Asked) => (c.type === 'capture' ? (c.clips ?? []) : []))[0] ?? { w: 0, h: 0 };
  const tokens = Math.ceil(clip.w / TOKEN_PX) * Math.ceil(clip.h / TOKEN_PX);

  const second = goalRig(s, { looks: store.value, look: () => 'export', plan: (p) => ({ steps: [{ step: 'click', ref: byWords(p, ['export']) }, { step: 'wait', signal: 'idle' }] }) });
  await second.goals.do('export the report again', url);
  const kept = store.value.looksOf(new URL(url).origin);
  return held([
    [`the first goal looked once: ${String(first.looked.length)}`, first.looked.length === ONE],
    [`at a crop of ${String(clip.w)}×${String(clip.h)} — ${String(tokens)} image tokens`, all([tokens > 0, tokens <= MAX_IMAGE_TOKENS, clip.w <= EYE.cropPx, clip.h <= EYE.cropPx])],
    [`started before the planner answered: capture ${String(captureAt - plannedAt)} ms against the plan, the look landed ${String(answeredAt - plannedAt)} ms after it`, all([captureAt > 0, plannedAt > 0, captureAt <= plannedAt, answeredAt > plannedAt])],
    [`the second goal looked none: ${String(second.looked.length)}`, second.looked.length === 0],
    [`and the name is kept for every later visit: ${kept.ok ? kept.value.map((k) => `${k.name} · ${k.source}`).join(' · ') : kept.error.message}`, kept.ok && kept.value.length === ONE && kept.value[0]?.name === 'export'],
  ]);
};

/** A llama-server by script: the two doors the local eye knocks on, and nothing else. */
const stubEye = async (): Promise<{ readonly port: number; readonly close: () => Promise<void> }> => {
  const server: Server = createServer((req, res) => {
    if ((req.url ?? '').startsWith('/health')) {
      res.writeHead(OK_STATUS).end('{}');
      return;
    }
    res.writeHead(OK_STATUS, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'export' } }] }));
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const bound = server.address();
      resolve(typeof bound === 'object' && bound !== null ? bound.port : 0);
    });
  });
  return { port, close: () => new Promise((done) => { server.close(() => { done(); }); }) };
};

/** Row 5 · the local eye, opt-in. With one on, the look is answered on this machine and no picture goes to a
 *  cloud; with it off, the same goal pays one cloud look. And the door itself: nothing is downloaded without
 *  the card, nothing is kept that does not match its checksum, and `/eye off` leaves nothing behind. */
const localEye = async (s: Eyes, f: Fixture): Promise<Case> => {
  const url = `${f.origin}/nameless`;
  const stub = await stubEye();
  const store = openStore(':memory:');
  const onStore = openStore(':memory:');
  if (!store.ok || !onStore.ok) return held([['a store for the looks', false]]);
  const plan = (p: string): unknown => ({ steps: [{ step: 'click', ref: byWords(p, ['button']) }, { step: 'wait', signal: 'idle' }] });
  const local = localEyeOn({ on: () => true, log: () => undefined, port: stub.port });
  const on = goalRig(s, { looks: onStore.value, look: () => 'cloud', local, plan });
  await on.goals.do('export the report', url);
  const off = goalRig(s, { looks: store.value, look: () => 'cloud', plan });
  await off.goals.do('export the report', url);
  await stub.close();

  let cfg: Config = { ...DEFAULT_CONFIG, eye: { local: true } };
  const deps = { config: () => cfg, save: (patch: Partial<Config>) => { cfg = { ...cfg, ...patch }; return Promise.resolve(); }, ask: () => Promise.resolve('no') };
  mkdirSync(join(eyeDir(), 'llama'), { recursive: true });
  writeFileSync(join(eyeDir(), 'model.gguf'), 'not a model');
  const said = await eyeSaid(['off'], deps);
  const gone = !existsSync(eyeDir());
  const refused = await eyeSaid(['on'], deps);
  const bad = await installEye(() => Promise.resolve(err('nobody asked for this')));
  rmSync(eyeDir(), { recursive: true, force: true });
  const kept = onStore.value.looksOf(new URL(url).origin);
  return held([
    [`with the eye on, nothing went to a cloud: ${String(on.looked.length)} cloud looks`, on.looked.length === 0],
    [`and the name came from this machine: ${kept.ok ? kept.value.map((k) => `${k.name} · ${k.source}`).join(' · ') : kept.error.message}`, kept.ok && kept.value[0]?.name === 'export' && kept.value[0].source === 'local'],
    [`with it off, the same goal pays one cloud look: ${String(off.looked.length)}`, off.looked.length === ONE],
    [`/eye off leaves nothing under the home: ${said}`, all([gone, !cfg.eye.local])],
    [`and nothing is downloaded without the card: ${refused}`, all([refused.includes('nothing was downloaded'), !existsSync(join(eyeDir(), 'model.gguf'))])],
    [`a file that does not match its checksum is not kept: ${bad.ok ? 'it was' : bad.error.split('—')[0] ?? ''}`, !bad.ok],
  ]);
};

export const e107Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e107-describing-tree', () => describing(s, chrome, f)],
  ['e107-code-names', () => codeNames(s, f)],
  ['e107-real-press', () => realPress(s, chrome, f)],
  ['e107-the-look', () => theLook(s, f)],
  ['e107-local-eye', () => localEye(s, f)],
];
