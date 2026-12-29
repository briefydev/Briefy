// The page's scripts for a Chrome of the daemon's own (T11): the very functions the extension puts into a tab —
// the mirror, the runner, the facts script (`extension/content-*.ts`) — taken from the extension's build and
// run in the page the way `chrome.scripting.executeScript({ func })` runs them: the function's text, called
// with its arguments. So a snapshot on either backend is the same refs with the same paths, a flow kept on one
// replays on the other, and nothing above the backend knows which Chrome it is on (the spec's one rule). The
// two of them that speak to the extension's worker do so through `chrome.runtime`; here that is a shim of a
// dozen lines put into the same isolated world first: a listener list, `sendMessage` as a binding the daemon
// hears (`Runtime.bindingCalled`), and `__briefyAsk` to hand a listener a message and wait for its answer.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { paths } from '../core/paths.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { built } from '../core/build-info.js';
import { compiled } from '../core/runtime.js';
import type { Numbers } from './protocol.js';

/** Where the extension's builds are — Chrome's in `dist`, Firefox's beside it: `extension/` from here, the same
 *  place in a checkout and in the built daemon. The compiled binary's modules are on no disk (`core/runtime.ts`),
 *  and from one of them that is `/extension/`, a folder no machine has: a binary install never registered the host,
 *  so the extension could never pair (security pass, 2026-09-25). The binary carries both builds instead, and
 *  writes them under the home (`unpackExtension`) — the folder a person loads it from. */
const EXTENSION = compiled ? pathToFileURL(join(paths.home, 'extension/')) : new URL('../../extension/', import.meta.url);
/** Where the extension's build is: the folder a person loads, and where the page scripts come from. */
export const DIST = new URL('dist/', EXTENSION);

/** The binary's two builds written under the home, before anything reads them (`daemon.ts`, at boot). A file that
 *  is there already as carried is left alone, so a browser that loaded the folder sees a change only when a new binary
 *  brought one. How many files were written — none off the binary, where the checkout's build is read as it is. */
export const unpackExtension = (): Result<number, string> => {
  const carried = built.extension;
  if (carried === null) return ok(0);
  let wrote = 0;
  const done = attempt(() => {
    for (const [path, base64] of Object.entries(z.record(z.string(), z.string()).parse(JSON.parse(carried)))) {
      const file = fileURLToPath(new URL(path, EXTENSION));
      const bytes = Buffer.from(base64, 'base64');
      if (existsSync(file) && readFileSync(file).equals(bytes)) continue;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
      wrote += 1;
    }
  });
  return done.ok ? ok(wrote) : err(`browser: the extension this binary carries could not be written under ${fileURLToPath(EXTENSION)} — ${done.error.message}`);
};
/** The binding the shim posts on; the daemon adds it to the isolated world by name. */
export const POST = '__briefyPost';
/** The isolated world the mirror and the runner live in, named so a binding and a script can find it. */
export const WORLD = 'briefy';

const FILES = { tree: ['content-tree.js', 'installTree'], frame: ['content-frame.js', 'installFrame'], look: ['content-look.js', 'installLook'], guards: ['content-guards.js', 'installGuards'], payment: ['content-payment.js', 'installPayment'], plain: ['content-plain.js', 'installPlain'], mirror: ['content-mirror.js', 'installMirror'], words: ['content-words.js', 'installWords'], settle: ['content-settle.js', 'installSettle'], typing: ['content-typing.js', 'installTyping'], runner: ['content-runner.js', 'installRunner'], code: ['content-code.js', 'installCode'], facts: ['content-facts.js', 'installFacts'] } as const;

/** `chrome.runtime` for a page with no extension: what the mirror and the runner call, and no more. */
const SHIM = `(() => {
  const listeners = [];
  globalThis.chrome = { runtime: {
    onMessage: { addListener: (l) => { listeners.push(l); } },
    sendMessage: (m) => { ${POST}(JSON.stringify(m)); return Promise.resolve(); },
  } };
  globalThis.__briefyAsk = (m) => new Promise((resolve) => {
    let taken = false;
    const answer = (a) => { taken = true; resolve(a); };
    for (const l of listeners) {
      if (l(m, {}, answer) === true || taken) return;
    }
    resolve(null);
  });
})();`;

/** One exported function of the extension's build — the function itself, to call here or to put into a page —
 *  as the unknown it is until a caller narrows it. */
const extensionExport = async (file: string, name: string): Promise<Result<unknown, string>> => {
  const path = fileURLToPath(new URL(file, DIST));
  if (!existsSync(path)) return err(`the extension is not built (${path} is missing) — \`npm run build:extension\``);
  const mod = await tryCatch((): Promise<unknown> => import(new URL(file, DIST).href));
  if (!mod.ok) return err(`${file}: ${mod.error.message}`);
  const fn: unknown = typeof mod.value === 'object' && mod.value !== null && name in mod.value ? Reflect.get(mod.value, name) : undefined;
  return typeof fn === 'function' ? ok(fn) : err(`${file} exports no ${name}`);
};

/** One exported function of the extension's build, as its text — the way `executeScript({ func })` carries it. */
const functionText = async (file: string, name: string): Promise<Result<string, string>> => {
  const fn = await extensionExport(file, name);
  return fn.ok ? ok(String(fn.value)) : fn;
};

/** A body as words, as the extension reads a replayed answer (`extension/replay.ts wordsOf`, T8): the same
 *  function, called here on what the daemon's own Chrome fetched. */
export const bodyWords = async (): Promise<Result<(type: string, body: string) => string, string>> => {
  const fn = await extensionExport('replay.js', 'wordsOf');
  if (!fn.ok) return fn;
  const raw = fn.value;
  if (typeof raw !== 'function') return err('replay.js: wordsOf is not a function');
  return ok((type, body) => {
    const words: unknown = Reflect.apply(raw, null, [type, body]);
    return typeof words === 'string' ? words : '';
  });
};

/** The two scripts a document gets: the isolated world's — the shim, the tree script (T39), the frame script (T38), the look (T6), the
 *  payment script, the plain rows, the mirror, the words script (T46), the settle script (T45), the typing script (T41), the runner — and the page's
 *  own world's, the code names' half (T6) and the facts script. The wire's numbers are the arguments, as
 *  `welcome` carries them to the extension. */
export type Scripts = { readonly world: string; readonly main: string };

/** The look script alone, as a page's init script (T6 row 2): what names a control the page left nameless — a
 *  test id, an icon class — for the worker's headless page, which has no mirror and reads one control at a time
 *  (`workers/browser.ts control`). */
export const lookScript = async (): Promise<Result<string, string>> => {
  const look = await functionText(...FILES.look);
  return look.ok ? ok(`(${look.value})();`) : look;
};

/** The scripts in the order they install: the tree (T39) and the frame (T38) before anything reads them. */
const ORDER = ['tree', 'frame', 'look', 'guards', 'payment', 'plain', 'mirror', 'words', 'settle', 'typing', 'runner', 'code', 'facts'] as const;
type Key = (typeof ORDER)[number];

/** Every script's text, read at once, by its key — or the first that could not be read. */
const scriptTexts = async (): Promise<Result<(k: Key) => string, string>> => {
  const got = await Promise.all(ORDER.map((k) => functionText(FILES[k][0], FILES[k][1])));
  const texts = new Map<Key, string>();
  for (const [i, t] of got.entries()) {
    if (!t.ok) return t;
    texts.set(ORDER[i] ?? 'tree', t.value);
  }
  return ok((k) => texts.get(k) ?? '');
};

/** `real` (T44, T6 row 3): a runner that clicks nothing by script and asks for every press to be made for real —
 *  the person's own browser through its door, where every click is the browser's own; the own Chrome's runner
 *  clicks by script and asks for a real press only where the page ignored one. */
export const pageScripts = async (n: Numbers, o: { readonly real: boolean } = { real: false }): Promise<Result<Scripts, string>> => {
  const read = await scriptTexts();
  if (!read.ok) return read;
  const t = read.value;
  const settleArgs = JSON.stringify({ idleMs: n.idleMs, frames: n.settleFrames, ms: n.settleMs, optionsMs: n.optionsMs, answerMs: n.answerMs });
  return ok({
    world: `${SHIM}\n(${t('tree')})();\n(${t('frame')})();\n(${t('look')})();\n(${t('guards')})();\n(${t('payment')})(${JSON.stringify(n.paymentField)}, ${JSON.stringify(n.noPay)});\n(${t('plain')})();\n(${t('mirror')})(${String(n.snapshotRefs)}, ${String(n.snapshotChars)});\n(${t('words')})();\n(${t('settle')})(${settleArgs});\n(${t('typing')})();\n(${t('runner')})(${String(n.waitMs)}, { ms: ${String(n.trustMs)}, real: ${String(o.real)} });`,
    main: `(${t('code')})();\n(${t('facts')})(${String(n.idleMs)}, ${String(n.settleMs)});`,
  });
};
