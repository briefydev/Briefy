// The browser as a worker sees it (tasks 2026-09-17 row 2): one tool, seven acts, every one answered in words the
// report can quote. The tool runs in the daemon (`browser.ts`) — the worker's process never touches a browser —
// and a task that holds no browser is told so in the words that fix it, never handed a page it cannot reach.
import { readFile } from 'node:fs/promises';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { objectIn } from '../core/json.js';
import type { Goals } from '../browser/goals.js';
import type { DeviceGoals } from '../device/goals.js';
import { changesTheSite, consequenceOf, type Consequence } from '../drive/simulate.js';
import { declaredOf, type Does } from '../drive/steps.js';
import { siteOf } from '../drive/scope.js';
import type { Outside } from './outside.js';
import { isLoopbackUrl } from '../core/hosts.js';
import type { PermissionRequest } from './adapter.js';
import type { BrowserSession } from './browser.js';
import type { WorkerDrive } from '../drive/worker.js';
import type { Image } from '../providers/types.js';
import type { HoldGoal, Holding } from './task-goals.js';
import { browserReplySchema, type BrowserInput, type BrowserReply } from './browser-schema.js';
import { observeWrites, writeOnce } from './browser-write.js';
import { actionClock, type ActionClock, type BrowserTiming } from './browser-action-clock.js';
import { GOAL } from '../core/budgets.js';

export { browserToolShape, type BrowserInput, type BrowserReply } from './browser-schema.js';

export const BROWSER_TOOL = 'browser';
/** The tool's name on the wire — the SDK's prefix on it — which is what the gate reads as a browser tool
 *  (`harness/modes.ts BROWSER_TOOL`), so a card this tool raises is judged as the act it is. */
export const BROWSER_TOOL_WIRE = `mcp__briefy__${BROWSER_TOOL}`;

export const BROWSER_TOOL_DESCRIPTION =
  'Use this task’s browser to open an allowed URL, click, type, or select an option by its exact visible label. Use the selectors under Page controls. Give every click its does: reads, changes or pays; Briefy asks the user before a click that changes or pays. Use then for known fields on one page and an optional final click. Keep readAfter on for the updated page, or request only the receipt with false. Check saved state after an uncertain submission. text reads the page, screenshot returns a PNG, console and network show its activity.';

/** Only worker handoffs carry structured content; legacy goal answers keep their original text. */
export const goalToolReply = (text: string, o: { readonly textOnly?: boolean } = {}): BrowserReply => {
  if (o.textOnly === true) return { content: [{ type: 'text', text }] };
  const parsed = browserReplySchema.safeParse(objectIn(text));
  return parsed.success && parsed.data.workerDrive === true ? parsed.data : { content: [{ type: 'text', text }] };
};

/** What a task with no browser is told: the two ways a page becomes reachable, and nothing to hunt for. */
export const NO_BROWSER = 'this task holds no browser: the machine has none installed (`briefy setup browser`), or the task was not filed with one — report what could not be checked; never start a browser yourself';

/** Where a task's browser comes from at the moment of a call — the task the worker is on now, not the one it was
 *  spawned warm for — or null when the task holds none. `goals` is the paired Chrome (T5, D2): `do`, `check`,
 *  `read` on the user's own browser, with the cards on this worker's own channels; null on a daemon with no goals. */
export type BrowserAccess = {
  readonly session: () => Promise<Result<BrowserSession, string> | null>;
  readonly goals: (signal?: AbortSignal, held?: Holding) => Goals | null;
  readonly device: (signal?: AbortSignal, held?: Holding) => DeviceGoals | null;
  readonly gate: (signal?: AbortSignal) => Gate | null;
  readonly worker?: () => WorkerDrive | null;
  /** Holds a goal in a session of its own, with no turn of the worker's. */
  readonly hold?: HoldGoal;
  /** What a goal of the task pressed that was cut off before its answer, said once; null for none. */
  readonly cutOff?: () => string | null;
  readonly pairedScreenshot?: () => Promise<Result<Image, string>>;
  readonly timing?: () => ((sample: BrowserTiming) => void) | undefined;
  /** One command run outside the sandbox in the task's folder, decided on the worker's own channels (`outside.ts`). */
  readonly outside?: Outside | undefined;
  /** Marks one call of these tools open from its start to its end, so nothing ends its worker under it (`holds.ts`). */
  readonly calling?: <T>(work: () => Promise<T>) => Promise<T>;
};

export const BROWSER_STOPPED = 'the worker browser call was cancelled';
const stopped = (signal?: AbortSignal): boolean => signal?.aborted === true;
const cancelledReply = (): BrowserReply => ({ content: [{ type: 'text', text: BROWSER_STOPPED }], isError: true });

/** What judges a press: the card as the gate answers it — null allowed, else the refusal's own words — and the line the
 *  user typed for the task. */
export type Gate = { readonly card: (req: PermissionRequest) => Promise<string | null>; readonly line: string };

const lines = (items: readonly { readonly text: string }[], what: string): string => (items.length === 0 ? `nothing on the ${what} yet` : items.map((l) => l.text).join('\n'));
const continues = (action: BrowserInput['action']): action is 'answer' | 'cancel' | 'pending' => action === 'answer' || action === 'cancel' || action === 'pending';

/** Each act, on the session: a table, so the tool's enum and what it does cannot drift apart. */
const ACTS: Readonly<Record<Exclude<BrowserInput['action'], 'answer' | 'cancel' | 'pending'>, (s: BrowserSession, i: BrowserInput) => Promise<Result<string, string>>>> = {
  open: (s, i) => s.open(i.url ?? ''),
  click: (s, i) => s.click(i.selector ?? ''),
  type: (s, i) => s.type(i.selector ?? '', i.text ?? ''),
  select: (s, i) => i.selector && i.text !== undefined ? s.select(i.selector, i.text) : Promise.resolve(err('select needs a selector and an exact option label in text')),
  text: (s) => s.text(),
  screenshot: (s) => s.screenshot(),
  console: (s) => Promise.resolve(ok(lines(s.console(), 'console'))),
  network: (s) => Promise.resolve(ok(lines(s.network(), 'network'))),
};

type Act = { readonly action: 'click'; readonly selector: string; readonly does: Does } | { readonly action: 'type' | 'select'; readonly selector: string; readonly text: string };
type ActionContext = { readonly clock: ActionClock; readonly signal: AbortSignal | undefined };
const withControls = async (s: BrowserSession, error: string): Promise<Result<never, string>> => {
  const controls = await s.controls();
  return err(controls.ok && controls.value ? `${error}\n${controls.value}` : error);
};
/** The control an act addresses, by its own words and its place in the page — '' on this machine, where nothing is
 *  read — and, for a click that changes the site as declared or by the payment fields it submits, what it does; else
 *  null. Typing and choosing do not: the press that sends them is judged, and the page reaches only the sites the task
 *  or the person's rules name (`browsers.ts allowFor`). */
type Press = { readonly line: string; readonly place: string; readonly where: string; readonly does: Consequence | null };
const pressOf = async (s: BrowserSession, act: Act): Promise<Result<Press, string>> => {
  const where = s.at();
  if (isLoopbackUrl(where)) return ok({ line: '', place: '', where, does: null });
  const control = await s.control(act.selector);
  if (!control.ok && typeof control.error !== 'string') {
    return withControls(s, `${act.action} failed: ${control.error.missing}`);
  }
  if (act.action !== 'click') return ok({ line: control.ok ? control.value.line : '', place: control.ok ? control.value.place : '', where, does: null });
  // A control that cannot be read is held as one that pays, as the session holds a press it cannot read for fields.
  const { line, pays, place } = control.ok ? control.value : { line: act.selector, pays: true, place: '' };
  const press = { does: act.does, where, pays };
  return ok({ line, place, where, does: changesTheSite(press) ? consequenceOf(press) : null });
};
/** **A press, judged where the page is**: the reading above, then a card that names the origin and what the press does.
 *  The card is the gate's, on the worker's own channels, so full-auto parks it with the origin named and
 *  the refusal is the gate's own words — never "cannot name where to". Ok carries the control's words. */
const pressJudged = async (s: BrowserSession, gate: Gate | null, act: Act, { clock, signal }: ActionContext): Promise<Result<string, string>> => {
  const target = await clock.time('pageMs', () => pressOf(s, act));
  if (stopped(signal)) return err(BROWSER_STOPPED);
  if (!target.ok) return target;
  const { line, place, where, does } = target.value;
  if (does === null) return ok(place);
  const origin = siteOf(where), step = `click ${line}`;
  if (gate === null) return err(`${step} at ${origin}: not done — this worker holds no task to ask for`);
  const what = `${step} at ${origin} — ${does.said}`;
  const refused = await clock.time('permissionMs', () => gate.card({ tool: BROWSER_TOOL_WIRE, input: act, what, blastRadius: does.reach(origin), reversible: false }));
  if (stopped(signal)) return err(BROWSER_STOPPED);
  return refused === null ? ok(place) : err(`${what}: not done — ${refused}`);
};
const judgedAct = (input: BrowserInput): Act | null => {
  if (input.action === 'click') return { action: 'click', selector: input.selector ?? '', does: declaredOf(input) };
  return input.action === 'type' || input.action === 'select' ? { action: input.action, selector: input.selector ?? '', text: input.text ?? '' } : null;
};

const actionReceipt = async (session: BrowserSession, receipt: string, input: Pick<BrowserInput, 'readAfter'>, signal?: AbortSignal): Promise<Result<string, string>> => {
  if (input.readAfter !== true) return ok(receipt);
  const page = stopped(signal) ? err(BROWSER_STOPPED) : await session.text();
  if (page.ok && !stopped(signal)) return ok(`${receipt}\n${page.value}`);
  return err(`${receipt}\nThe action completed. The page read failed (${page.ok ? BROWSER_STOPPED : page.error}). Retry only the text action.`);
};

const unsupportedTaskAction = (input: BrowserInput): string | null => {
  if (input.readAfter === true && (input.target === 'paired' || !['open', 'click', 'type', 'select'].includes(input.action))) return 'readAfter requires open, click, type or select on the task page';
  return input.target === 'paired' ? 'paired is a screenshot target only, through the worker browser tool' : null;
};

type PageAction = keyof typeof ACTS;
type PageInput = BrowserInput & { readonly action: PageAction };
const dispatch = async (page: BrowserSession, input: PageInput, signal?: AbortSignal): Promise<Result<string, string>> => {
  const done = await ACTS[input.action](page, input);
  if (!done.ok) {
    const error = `${input.action} failed: ${done.error}`;
    return judgedAct(input) !== null && !stopped(signal) ? withControls(page, error) : err(error);
  }
  const result = await actionReceipt(page, done.value, input, signal);
  if (result.ok && (input.action === 'text' || (input.action === 'open' && input.readAfter))) observeWrites(page);
  return result;
};

const onPage = async (page: BrowserSession, input: PageInput, gate: Gate | null, ctx: ActionContext): Promise<Result<string, string>> => {
  const act = judgedAct(input);
  const before = page.at();
  const judged = act === null ? ok('') : await pressJudged(page, gate, act, ctx);
  if (!judged.ok) return judged;
  if (stopped(ctx.signal)) return err(BROWSER_STOPPED);
  if (act !== null && page.at() !== before) return err('The page changed while checking the control. Read the current page before acting.');
  const run = () => dispatch(page, input, ctx.signal);
  // The same act is on the same element by its place in the page; a selector stands for it where that was not read.
  return ctx.clock.time('pageMs', () => act === null ? run() : writeOnce(page, { action: act.action, control: judged.value === '' ? act.selector : judged.value, value: act.action === 'click' ? '' : act.text }, run));
};

/** One browser act, retaining failure separately so image delivery cannot mistake an error for a filename. */
const performAction = async (access: BrowserAccess, input: BrowserInput, ctx: ActionContext): Promise<Result<string, string>> => {
  const unsupported = unsupportedTaskAction(input);
  if (unsupported !== null) return err(unsupported);
  if (continues(input.action)) return err('drive continuations use the worker browser tool');
  const session = await access.session();
  if (stopped(ctx.signal)) return err(BROWSER_STOPPED);
  if (session === null) return err(NO_BROWSER);
  if (!session.ok) return session;
  const gate = judgedAct(input) === null ? null : access.gate(ctx.signal);
  return onPage(session.value, { ...input, action: input.action }, gate, ctx);
};

const measured = async <T>(access: BrowserAccess, signal: AbortSignal | undefined, run: (ctx: ActionContext) => Promise<T>): Promise<T> => {
  const clock = actionClock(access.timing?.());
  try { return await run({ clock, signal }); }
  finally { clock.finish(); }
};
const browserAction = (access: BrowserAccess, input: BrowserInput, signal?: AbortSignal): Promise<Result<string, string>> =>
  measured(access, signal, (ctx) => performAction(access, input, ctx));

/** The legacy caller's words, byte for byte, including failures. */
export const runBrowserAction = async (access: BrowserAccess, input: BrowserInput, signal?: AbortSignal): Promise<string> => {
  if (stopped(signal)) return BROWSER_STOPPED;
  if (input.then !== undefined) {
    const reply = await fieldsReply(access, input, signal);
    return reply.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n');
  }
  const done = await browserAction(access, input, signal);
  return done.ok ? done.value : done.error;
};

const screenshotReply = async (path: string): Promise<BrowserReply> => {
  const image = await tryCatch(async () => {
    const bytes = await readFile(path);
    if (bytes.length === 0) throw new Error('the screenshot is empty');
    return bytes;
  });
  return image.ok
    ? { content: [{ type: 'text', text: path }, { type: 'image', data: image.value.toString('base64'), mimeType: 'image/png' }] }
    : { content: [{ type: 'text', text: `screenshot could not be delivered to this worker: ${image.error.message}` }], isError: true };
};

const continueDrive = async (access: BrowserAccess, input: BrowserInput, signal?: AbortSignal): Promise<BrowserReply> => {
  const worker = access.worker?.() ?? null;
  if (worker === null) return { content: [{ type: 'text', text: 'this worker has no active drive handoff' }], isError: true };
  if (input.action === 'answer') return worker.answer(input.decision ?? '', input.text ?? '', signal);
  if (input.action === 'pending') return worker.pending();
  worker.close('the worker cancelled this drive');
  return { content: [{ type: 'text', text: 'drive cancelled' }] };
};

const pairedImage = async (access: BrowserAccess, input: BrowserInput): Promise<Result<Image, string>> => {
  if (input.action !== 'screenshot') return err('paired is a screenshot target only');
  const gate = access.gate();
  if (gate === null) return err('this worker holds no task with a paired browser');
  return await access.pairedScreenshot?.() ?? err('this worker cannot capture its paired-browser page');
};

const pairedScreenshot = async (access: BrowserAccess, input: BrowserInput): Promise<BrowserReply> => {
  const shot = await pairedImage(access, input);
  return shot.ok
    ? { content: [{ type: 'text', text: 'Current paired-browser page for this task' }, { type: 'image', data: shot.value.data, mimeType: shot.value.mediaType }] }
    : { content: [{ type: 'text', text: shot.error }], isError: true };
};

/** A worker that holds no task: the act's words alone, no page read after it and no image. */
const untaskedReply = async (access: BrowserAccess, input: BrowserInput, signal?: AbortSignal): Promise<BrowserReply> => {
  const text = await runBrowserAction(access, input, signal);
  return text === BROWSER_STOPPED && stopped(signal) ? cancelledReply() : { content: [{ type: 'text', text }] };
};

const taskReply = async (access: BrowserAccess, input: BrowserInput, signal?: AbortSignal): Promise<BrowserReply> => {
  const done = await browserAction(access, input, signal);
  const reply: BrowserReply = { content: [{ type: 'text', text: done.ok ? done.value : done.error }] };
  if (!done.ok) return { ...reply, isError: true };
  return input.action === 'screenshot' ? screenshotReply(done.value) : reply;
};

const failed = (text: string): BrowserReply => ({ isError: true, content: [{ type: 'text', text }] });
const pinPage = (access: BrowserAccess, page: BrowserSession): BrowserAccess => ({
  ...access, session: async () => {
    const current = await access.session();
    return current?.ok && current.value !== page ? err('The task browser changed. Read the page before continuing.') : current;
  },
});
const stopReason = (page: BrowserSession, address: string, signal?: AbortSignal): string | null => {
  if (stopped(signal)) return BROWSER_STOPPED;
  return page.at() === address ? null : 'The page changed.';
};
const fillFields = async (bound: BrowserAccess, page: BrowserSession, steps: readonly BrowserInput[], ctx: ActionContext): Promise<BrowserReply> => {
  let address = page.at();
  for (const [index, step] of steps.entries()) {
    const reason = stopReason(page, address, ctx.signal);
    if (reason !== null) return failed(`${String(index)} steps completed. ${reason} Inspect the page before continuing.`);
    const last = index === steps.length - 1;
    const result = await performAction(bound, { ...step, readAfter: last && steps[0]?.readAfter !== false }, ctx);
    if (!result.ok) return failed(`${String(index)} earlier steps completed. Step ${String(index + 1)}: ${result.error}. Inspect the page before continuing.`);
    if (last) return { content: [{ type: 'text', text: `${String(steps.length)} steps completed.\n${result.value}` }] };
    if (index === 0 && step.action === 'open') address = page.at();
  }
  return failed('The browser received no steps.');
};
const fieldsReply = async (access: BrowserAccess, input: BrowserInput, signal?: AbortSignal): Promise<BrowserReply> => {
  const steps = [input, ...(input.then ?? [])];
  if (input.target === 'paired' || !['open', 'type', 'select'].includes(input.action) || steps.length > GOAL.steps || steps.slice(0, -1).some((s) => s.action === 'click')) return failed('Use then on open, type or select on the task page, with an optional final click.');
  return measured(access, signal, async (ctx) => {
    const held = await access.session();
    if (!held?.ok) return failed(held?.error ?? NO_BROWSER);
    return fillFields(pinPage(access, held.value), held.value, steps, ctx);
  });
};

/** The worker reads its own screenshot: inline over MCP, or saved inside its facts directory by the relay client.
 *  A worker that holds no task gets the text-only reply and no image read. No eye model is involved. */
export const runBrowserTool = (access: BrowserAccess, input: BrowserInput, signal?: AbortSignal): Promise<BrowserReply> =>
  access.calling === undefined ? browserReply(access, input, signal) : access.calling(() => browserReply(access, input, signal));

const browserReply = async (access: BrowserAccess, input: BrowserInput, signal?: AbortSignal): Promise<BrowserReply> => {
  if (stopped(signal)) return cancelledReply();
  if (input.then !== undefined) return fieldsReply(access, input, signal);
  if (input.readAfter === true) return taskReply(access, input, signal);
  if (input.target === 'paired') return pairedScreenshot(access, input);
  if (continues(input.action)) return continueDrive(access, input, signal);
  if (access.gate(signal) === null) return untaskedReply(access, input, signal);
  return taskReply(access, { ...input, readAfter: input.readAfter ?? ['open', 'click', 'type', 'select'].includes(input.action) }, signal);
};
