// The goal channel a vendor worker has (T5, T22, D2): `briefy browser do "<goal>"` and `briefy device do
// "<goal>"` (and `briefy outside "<command>"`, `outside.ts`) from inside the jail, where the daemon's socket is out of reach, so the ask is a file — the hooks' own pattern (`hooks.ts`): the CLI writes
// `browser-<id>.json` into the task's facts directory, whole and renamed into place, and waits beside it for
// `browser-<id>.answer.json`; the daemon watches the directory, answers on the paired Chrome with the worker's
// own goals — its task's scope, its own cards — and writes the answer the same way. The words in the answer are
// the words the SDK worker's tool gets: one line and the findings, never the steps (D12).
//
// **A card does not run the clock out** (task row 36, live in a Codex room): the ask waited a goal's budget from the
// moment it was written, and a card on the way — which browser, a sign-in — waits on you. The room's Codex was told
// "did not answer in time" while the daemon still worked, and asked again. So the daemon touches the ask while it
// works on it, and the CLI waits the budget past the daemon's last touch: as long as you take, never past a daemon gone.
//
// **Silence reads as stuck** (task row 36, live): Codex runs the command in the background, and after four minutes with
// no output it gave up on it and asked again — two goals on one browser, and the first one's answer left behind. So
// the CLI says once a minute that the daemon is still on it, while it is; a CLI that stops it anyway takes its ask
// back, and the daemon writes no answer to an ask nobody waits on.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { GOAL } from '../core/budgets.js';
import { onAbort } from '../core/abort.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { browserReplySchema, browserToolShape, type BrowserReply } from './browser-schema.js';
import type { BrowserAccess } from './browser-tool.js';
import { objectIn } from '../core/json.js';
import { watchNamed, writeWhole, type HookWatch } from './hooks.js';
import { foldersMade, jailWritten, type JailWritten } from './jail-written.js';

/** Where a worker's process learns its facts directory: set on every spawn that has one. */
export const FACTS_ENV = 'BRIEFY_FACTS';
/** The facts directory's name under a worker's private vendor home: jail-writable, never the worktree. */
export const FACTS_DIR = 'briefy';

/** What a room's CLI is told of the channel (task row 36), last in its instructions: untold, a room's Codex asked to
 *  open a site took the nearest skill it had — another app's browser, then a desktop driver to install — and stalled. */
export const ROOM_BROWSER_NOTE = 'You run in a Briefy room. For the web — open a site, read a page, check something behind a login — use Briefy\'s browser, which works in the user\'s own Chrome, already signed in: `briefy browser do "<goal>" [url]`, `briefy browser check "<claim>" [url]`, `briefy browser read <url>`. Each prints what it found. Never install a browser or a desktop driver for this.';

export const askSchema = z.object({ hands: z.enum(['browser', 'device', 'outside']).default('browser'), kind: z.enum(['do', 'check', 'read', 'act']), text: z.string(), url: z.string().optional(), replyTo: z.string().optional() });
export type BrowserAsk = z.infer<typeof askSchema>;

const PREFIX = 'browser-';
const REQUEST = '.json';
const ANSWER = '.answer.json';
const ID_BYTES = 6;
const POLL_MS = 50;
/** A goal's own budget, the planner's turn, and the road back — counted from the daemon's last touch of the ask. */
const ANSWER_WAIT_MS = GOAL.ms + GOAL.plannerMs + GOAL.judgeMs;
/** Said back for an ask the daemon cannot read. */
const UNREAD = 'briefy could not read the ask: `briefy browser do "<goal>" [url]`, `check "<claim>" [url]`, `read <url>` · `briefy device do "<goal>" [app]`, `check "<claim>" [app]`, `read [app]` · `briefy outside "<command>"`';
/** How often the daemon touches an ask it is still working on. */
const BEAT_MS = 5000;
/** How often the CLI says the daemon is still on it, and what it says. */
const SAY_EVERY_MS = 60_000;
export const STILL_ON_IT = 'briefy: still working on this in the browser — a card may be waiting on the user in Briefy. This command ends with the answer: keep waiting for it, and do not ask again.';
/** The same three lines for a command run outside the sandbox, which no browser or extension has a part in. */
const WORDS = {
  browser: { taken: 'the browser ask was taken back before the daemon answered', late: 'the daemon did not answer the browser ask in time — is it running, with the extension paired?', still: STILL_ON_IT },
  outside: { taken: 'the outside run was taken back before the daemon answered', late: 'the daemon did not answer the outside run in time — is it running?', still: 'briefy: still on this outside the sandbox — a card may be waiting on the user in Briefy, or the command is still running. This command ends with its output: keep waiting for it, and do not ask again.' },
} as const;
const wordsFor = (ask: BrowserAsk): (typeof WORDS)[keyof typeof WORDS] => (ask.hands === 'outside' ? WORDS.outside : WORDS.browser);

const isRequest = (name: string): boolean => name.startsWith(PREFIX) && name.endsWith(REQUEST) && !name.endsWith(ANSWER);

const actionRefused = (text: string): string => JSON.stringify({ content: [{ type: 'text', text }], isError: true });
/** Both CLI transports keep direct actions to a worker that holds a task. A waiting drive can still be released. */
export const workerActRefusal = (access: BrowserAccess, action: unknown, signal?: AbortSignal): string | null => {
  if (access.gate(signal) !== null) return null;
  if (typeof action === 'string' && ['answer', 'cancel', 'pending'].includes(action) && (access.worker?.() ?? null) !== null) return null;
  return 'browser act needs a task this worker holds; no browser action ran';
};

/** Direct acts use the same browser tool and permission gate as MCP, on the same task and relay. */
const answerAction = async (access: BrowserAccess | undefined, ask: BrowserAsk, signal?: AbortSignal): Promise<string> => {
  if (ask.hands !== 'browser') return actionRefused('device act is not available: this tool only controls the task’s browser; no device action ran');
  if (access === undefined) return actionRefused((await import('./goal-tools.js')).NO_GOALS);
  const input = z.object(browserToolShape).safeParse(objectIn(ask.text));
  const refusal = workerActRefusal(access, input.data?.action, signal);
  if (refusal !== null) return actionRefused(refusal);
  if (!input.success) return actionRefused('browser act needs a browser-tool JSON object with action open, click, type, select, text, screenshot, console, network, answer, cancel or pending; no action ran');
  const { runBrowserTool } = await import('./browser-tool.js');
  return JSON.stringify(await runBrowserTool(access, input.data, signal));
};

/** A command run outside the sandbox, in the same reply shape a direct act has (`outside.ts`). */
const answerOutside = async (access: BrowserAccess | undefined, ask: BrowserAsk, signal?: AbortSignal): Promise<string> =>
  JSON.stringify(await (await import('./outside.js')).runOutside(access?.outside, ask.text, signal));

/** One ask answered on the task's goals, in the tool's own words: `<hands>_<kind>`, the spec the worker's tool
 *  list holds. A device read's `text` is the app, a browser read's the URL. */
export const answerAsk = async (access: BrowserAccess | undefined, ask: BrowserAsk, signal?: AbortSignal): Promise<string> => {
  if (ask.hands === 'outside') return answerOutside(access, ask, signal);
  if (ask.kind === 'act') return answerAction(access, ask, signal);
  const { GOAL_SPECS, NO_GOALS, runGoalTool } = await import('./goal-tools.js');
  const spec = GOAL_SPECS.find((g) => g.name === `${ask.hands}_${ask.kind}`);
  if (access === undefined || spec === undefined) return NO_GOALS;
  const read = ask.kind === 'read';
  const reply = await runGoalTool(spec, access, ask.hands === 'device' ? { goal: ask.text, claim: ask.text, app: read ? ask.text : ask.url } : { goal: ask.text, claim: ask.text, url: read ? ask.text : ask.url }, signal);
  if (reply.workerDrive === true) return JSON.stringify(ask.replyTo === undefined ? reply : { replyTo: ask.replyTo, reply });
  return reply.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n');
};

/** The ask a worker left under `name`, or null: unreadable, not JSON, not the shape. */
const askIn = async (asks: JailWritten, name: string): Promise<BrowserAsk | null> => {
  const read = await asks.read(name);
  const json = read.ok ? attempt((): unknown => JSON.parse(read.value.bytes.toString('utf8'))) : read;
  const parsed = json.ok ? askSchema.safeParse(json.value) : null;
  return parsed?.success === true ? parsed.data : null;
};

/** The daemon's side: every `browser-<id>.json` that lands in `dir` is answered beside it, and touched while it is —
 *  all of it through `jailWritten`, as the folder is the worker's to write. */
export const watchAsks = (dir: string, answer: (ask: BrowserAsk, signal: AbortSignal) => Promise<string>, beatMs: number = BEAT_MS): HookWatch => {
  const active = new Map<string, { readonly controller: AbortController; readonly beat: ReturnType<typeof setInterval> }>();
  let closed = false;
  const cancel = (name: string): void => {
    const held = active.get(name);
    if (held === undefined) return;
    active.delete(name);
    clearInterval(held.beat);
    held.controller.abort('the browser ask was taken back before the daemon answered');
  };
  const asks = jailWritten(dir);
  foldersMade(dir);
  const watch = watchNamed(dir, () => asks.names(isRequest), async (name) => {
    if (closed) return;
    const controller = new AbortController();
    const beat = setInterval(() => {
      if (active.get(name)?.controller === controller) void asks.touch(name);
    }, beatMs);
    beat.unref();
    const held = { controller, beat };
    active.set(name, held);
    try {
      const parsed = await askIn(asks, name);
      const said = parsed !== null ? await answer({ ...parsed, replyTo: name }, controller.signal) : UNREAD;
      // Removal/close may retire this request while its old work unwinds, and the filename may be reused.
      if (active.get(name) !== held || controller.signal.aborted) return;
      // Taken back while that look was out is the same: nobody waits on it.
      if (!(await asks.has(name)) || active.get(name) !== held) return;
      // A normal reply releases only this wait, leaving a yielded drive alive for its next answer.
      active.delete(name);
      await asks.write(name.slice(0, -REQUEST.length) + ANSWER, said, name);
    } finally {
      clearInterval(beat);
      if (active.get(name) === held) active.delete(name);
    }
  }, cancel);
  return {
    close: () => {
      closed = true;
      watch.close();
      for (const name of active.keys()) cancel(name);
    },
  };
};

/** The worker's own look at its folder, from inside its jail. */
const listed = (dir: string, matches: (name: string) => boolean): readonly string[] => {
  const names = attempt(() => readdirSync(dir));
  return names.ok ? names.value.filter(matches) : [];
};

/** The answer beside an ask, taken: read and removed, or null while there is none. */
const answerOf = (stem: string): string | null => {
  const text = attempt(() => readFileSync(`${stem}${ANSWER}`, 'utf8'));
  if (!text.ok) return null;
  rmSync(`${stem}${ANSWER}`, { force: true });
  return text.value;
};

type AskOptions = { readonly waitMs?: number; readonly said?: (line: string) => void; readonly sayEveryMs?: number; readonly signal?: AbortSignal; readonly handoff?: (reply: BrowserReply) => Promise<Result<string, string>> };

/** Bind structured replies to the existing request filename; legacy page/goal text stays untouched. */
const received = (answer: string, request: string, handoff: AskOptions['handoff']): Promise<Result<string, string>> => {
  const handed = z.object({ replyTo: z.literal(request), reply: browserReplySchema }).safeParse(objectIn(answer));
  if (!handed.success) return Promise.resolve(ok(answer));
  return handoff?.(handed.data.reply) ?? Promise.resolve(err('this browser caller cannot receive a worker drive handoff; no further drive ran'));
};

/** Listen before publishing; the ordinary poll still covers a lost filesystem event. */
const answerWatch = (dir: string, stem: string, signal?: AbortSignal): HookWatch & { readonly wait: () => Promise<void> } => {
  let wake = (): void => undefined;
  const answer = basename(stem) + ANSWER;
  const watch = watchNamed(dir, () => listed(dir, (name) => name === answer), () => { wake(); return Promise.resolve(); });
  const wait = async (): Promise<void> => {
    const ready = Promise.withResolvers<undefined>();
    wake = () => { ready.resolve(undefined); };
    const timer = setTimeout(wake, POLL_MS);
    const detach = onAbort(signal, wake);
    try { await ready.promise; }
    finally { clearTimeout(timer); detach(); wake = (): void => undefined; }
  };
  return { wait, close: () => { watch.close(); } };
};

/** The worker's side: the ask written into `dir`, and the answer read back — or why not, in time; `said` hears that
 *  the daemon is still on it, and `signal` takes the ask back. */
export const askThroughDir = async (dir: string, ask: BrowserAsk, o: AskOptions = {}): Promise<Result<string, string>> => {
  const stopped = (): boolean => o.signal?.aborted === true;
  const words = wordsFor(ask);
  if (stopped()) return err(words.taken);
  const made = attempt(() => { mkdirSync(dir, { recursive: true }); });
  if (!made.ok) return err(`cannot write to ${dir}: ${made.error.message}`);
  const stem = join(dir, `${PREFIX}${randomBytes(ID_BYTES).toString('hex')}`);
  const watch = answerWatch(dir, stem, o.signal);
  let answer: string | null;
  try {
    writeWhole(`${stem}${REQUEST}`, JSON.stringify(ask));
    const [wait, every] = [o.waitMs ?? ANSWER_WAIT_MS, o.sayEveryMs ?? SAY_EVERY_MS];
    const touched = (): number => {
      const at = attempt(() => statSync(`${stem}${REQUEST}`).mtimeMs);
      return at.ok ? at.value : 0;
    };
    const start = Date.now();
    let saidAt = start;
    // Said only once the daemon has touched the ask: it is working on it, not merely written.
    const sayStill = (now: number): void => {
      if (now - saidAt < every || touched() <= start) return;
      saidAt = now;
      o.said?.(words.still);
    };
    // The answer is looked for before the clock: the daemon removes the ask the moment its answer is written.
    answer = answerOf(stem);
    while (answer === null) {
      if (stopped()) {
        rmSync(`${stem}${REQUEST}`, { force: true });
        return err(words.taken);
      }
      const now = Date.now();
      if (now >= Math.max(start, touched()) + wait) {
        rmSync(`${stem}${REQUEST}`, { force: true });
        return err(words.late);
      }
      sayStill(now);
      await watch.wait();
      answer = answerOf(stem);
    }
  } finally { watch.close(); }
  return received(answer, basename(stem) + REQUEST, o.handoff);
};
