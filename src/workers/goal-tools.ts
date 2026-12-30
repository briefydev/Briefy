// The six goal tools a worker holds (T5, T22, D2 "callers see goals, not clicks"): `browser_do`, `browser_check`,
// `browser_read` on the user's own paired Chrome, and `device_do`, `device_check`, `device_read` on the phone
// simulator booted on this machine — the same specs for the raw worker's tool list and for the SDK worker's
// in-process server, so the two never drift (R7). Each answers in words the report can quote: the one line,
// the findings, the screen's words where it ended, and never the steps (D12). A goal is a write for the gate — the driver raises its own cards on
// this worker's channels where D7 says — and a read is a read.
import { z } from 'zod';
import type { Page } from '../browser/read.js';
import type { Result } from '../core/result.js';
import type { ScreenRead } from '../device/read.js';
import type { Outcome } from '../drive/drive.js';
import type { PermissionRequest } from './adapter.js';
import { BROWSER_STOPPED, goalToolReply, type BrowserAccess, type BrowserReply } from './browser-tool.js';
import type { Holding } from './task-goals.js';

const goalShape = { goal: z.string().describe('what to reach on ONE site, in one line — two sites are two goals'), url: z.string().optional().describe('where to start; else the first site the goal names, else the page your last goal ended on'), reads: z.boolean().optional().describe('true where the goal only finds something out, so nothing on the site is changed'), show: z.boolean().optional().describe('true when the brief asks to show the user in their browser: the goal runs in front of them') };
const claimShape = { claim: z.string().describe('what should be true of the page, in one line'), url: z.string().optional().describe('where to look; else the first site the claim names') };
const readShape = { url: z.string().describe('the page to read (http or https)'), from_line: z.number().int().positive().optional().describe('the line to read from; a part says the next') };
const app = z.string().optional().describe('the app, by bundle id or package; else the one in front');
const deviceGoalShape = { goal: z.string().describe('what to reach in the app, in one line'), app };
const deviceClaimShape = { claim: z.string().describe('what should be true of the screen, in one line'), app };
const deviceReadShape = { app };

export type GoalInput = { readonly goal?: string | undefined; readonly claim?: string | undefined; readonly url?: string | undefined; readonly app?: string | undefined; readonly show?: boolean | undefined; readonly reads?: boolean | undefined; readonly fromLine?: number | undefined };

/** What a worker with no paired Chrome is told: the way to get one, and nothing to hunt for. */
export const NO_GOALS = 'no paired Chrome on this daemon: `briefy browser pair` pairs the extension in the user’s own Chrome — report what could not be checked; never start a browser yourself';
/** …and one whose task holds no phone: the daemon drives the simulator for tasks that may, or nobody does. */
const NO_DEVICE = 'this task holds no phone: the daemon drives the booted simulator or emulator for tasks that may — report what could not be checked; never drive the simulator yourself';

/** The line, where it ended, the pictures it took, the findings, and the screen's words there — what the worker answers from. */
const said = (o: Outcome): string => [o.line, ...(o.at === undefined ? [] : [`ended at ${o.at}`]), ...(o.pictures ?? []).map((path) => `picture: ${path}`), ...(o.note === undefined ? [] : [`note: ${o.note}`]), ...o.findings.map((f) => `- ${f.ok ? 'ok' : 'not ok'}: ${f.check}${f.why === undefined ? '' : ` — ${f.why}`}`), ...(o.said === undefined || o.said.length === 0 ? [] : ['the screen said:', ...o.said])].join('\n');
/** A page whole, or one part of it headed by where it stands and where the rest starts. */
const pageSaid = (p: Page): string => {
  const whole = p.from === 1 && p.next === undefined;
  const where = `[lines ${String(p.from)}-${String(p.from + p.lines.length - 1)} of ${String(p.total)}${p.next === undefined ? '' : `; more from from_line ${String(p.next)}`}]`;
  const links = (p.links ?? []).map((l) => `line ${String(l.line)}: ${l.text} → ${l.url}`);
  return [p.title, ...(whole ? [] : [where]), ...p.lines, ...(links.length === 0 ? [] : ['links:', ...links]), ...(p.unlinked === undefined ? [] : [`links: ${p.unlinked}`])].join('\n');
};
const screenSaid = (s: ScreenRead): string => [`${s.app}${s.view === '' ? '' : ` · ${s.view}`}`, ...s.lines].join('\n');

const asText = (r: Result<Outcome, string>): string => (r.ok ? said(r.value) : r.error);

/** Held in a session of its own, or yielding to this worker's next turn; a worker that holds no task runs the goal
 *  synchronously. The answer goes back enveloped either way, so no text of a page is read as one. */
const workerGoal = async (access: BrowserAccess, run: (signal?: AbortSignal, held?: Holding) => Promise<string>, signal?: AbortSignal): Promise<string> => {
  if (signal?.aborted === true) return BROWSER_STOPPED;
  if (access.gate(signal) === null) return run(signal);
  const held = await access.hold?.((by) => run(by.signal, by), signal) ?? null;
  if (held !== null) return JSON.stringify({ workerDrive: true, content: [{ type: 'text', text: held }] } satisfies BrowserReply);
  const worker = access.worker?.() ?? null;
  if (worker === null) return 'cannot drive in this worker session: its tool continuation is unavailable; no drive ran';
  return worker.run(() => run(worker.signal()), signal);
};

export type GoalSpec = {
  readonly name: string;
  readonly description: string;
  readonly shape: z.ZodRawShape;
  /** The card this call raises, or null for a read. */
  readonly permission: (input: GoalInput) => PermissionRequest | null;
  readonly run: (access: BrowserAccess, input: GoalInput, signal?: AbortSignal) => Promise<string>;
};

/** Only a worker-owned do/check yields structured replies. Page text is never a tool envelope. */
export const runGoalTool = async (spec: GoalSpec, access: BrowserAccess, input: GoalInput, signal?: AbortSignal): Promise<BrowserReply> => {
  if (signal?.aborted === true) return { content: [{ type: 'text', text: BROWSER_STOPPED }], isError: true };
  // The worker looks before it presses again: this call drives nothing, and the next one runs as it is asked.
  const cut = spec.name.endsWith('_do') ? access.cutOff?.() ?? null : null;
  if (cut !== null) return goalToolReply(cut, { textOnly: true });
  const worker = access.gate() !== null && (spec.name.endsWith('_do') || spec.name.endsWith('_check'));
  const run = (): Promise<string> => spec.run(access, input, signal);
  return goalToolReply(await (access.calling === undefined ? run() : access.calling(run)), { textOnly: !worker });
};

const REACH = 'the page in your own Chrome';
const PHONE = 'the app on your phone simulator';

/** One card for a goal: the gate reads a write on a site here, and D7's own cards come from the driver. */
const card = (tool: string, verb: string, input: GoalInput, reach: string = REACH): PermissionRequest => ({ tool, input, what: `${tool.split('_')[0] ?? ''} ${verb}: ${input.goal ?? input.claim ?? ''}`, blastRadius: reach, reversible: false });

const doGoal = (access: BrowserAccess, input: GoalInput, signal?: AbortSignal): Promise<string> => workerGoal(access, async (driveSignal, held) => {
  const goals = access.goals(driveSignal, held);
  return goals === null ? NO_GOALS : asText(await goals.do(input.goal ?? '', input.url, { show: input.show === true, ...(input.reads === true ? { reads: true as const } : {}) }));
}, signal);
const checkClaim = (access: BrowserAccess, input: GoalInput, signal?: AbortSignal): Promise<string> => workerGoal(access, async (driveSignal, held) => {
  const goals = access.goals(driveSignal, held);
  return goals === null ? NO_GOALS : asText(await goals.check(input.claim ?? '', input.url));
}, signal);
const readPage = async (access: BrowserAccess, input: GoalInput, signal?: AbortSignal): Promise<string> => {
  if (signal?.aborted === true) return BROWSER_STOPPED;
  const goals = access.goals(signal);
  if (goals === null) return NO_GOALS;
  const page = await goals.read(input.url ?? '', input.fromLine);
  return page.ok ? pageSaid(page.value) : page.error;
};

const deviceDo = (access: BrowserAccess, input: GoalInput, signal?: AbortSignal): Promise<string> => workerGoal(access, async (driveSignal, held) => {
  const goals = access.device(driveSignal, held);
  return goals === null ? NO_DEVICE : asText(await goals.do(input.goal ?? '', input.app));
}, signal);
const deviceCheck = (access: BrowserAccess, input: GoalInput, signal?: AbortSignal): Promise<string> => workerGoal(access, async (driveSignal, held) => {
  const goals = access.device(driveSignal, held);
  return goals === null ? NO_DEVICE : asText(await goals.check(input.claim ?? '', input.app));
}, signal);
const deviceRead = async (access: BrowserAccess, input: GoalInput, signal?: AbortSignal): Promise<string> => {
  if (signal?.aborted === true) return BROWSER_STOPPED;
  const goals = access.device(signal);
  if (goals === null) return NO_DEVICE;
  const screen = await goals.read(input.app);
  return screen.ok ? screenSaid(screen.value) : screen.error;
};

export const GOAL_SPECS: readonly GoalSpec[] = [
  {
    name: 'browser_do',
    description: 'Reach a goal on a site in the user’s own Chrome, signed in as they are — “log in and open billing”, “add a todo and mark it done”. Answers one line, findings, the screen’s words where it ended, and the file of each picture it took when the goal asks for one, never the steps. Use it to run a flow in the app or on a site the brief names; never drive a browser of your own.',
    shape: goalShape,
    permission: (input) => card('browser_do', 'do', input),
    run: doGoal,
  },
  {
    name: 'browser_check',
    description: 'Check a claim about a page in the user’s own Chrome — “the pricing page lists three plans”, “the form refuses an empty email”. Answers holds or does not hold, with why. A failed check is a finding for your report, not a failure.',
    shape: claimShape,
    permission: (input) => card('browser_check', 'check', input),
    run: checkClaim,
  },
  {
    name: 'browser_read',
    description: 'Read a page in the user’s own Chrome as text: its words without the page’s own nav, header, footer and sidebars, tables among them, a part at a time — each part says its lines and where the next starts (from_line), and lists the address of every link in them. Docs, dashboards, issues — anything the user could open in a tab.',
    shape: readShape,
    permission: () => null,
    run: readPage,
  },
  {
    name: 'device_do',
    description: 'Reach a goal in an app on the phone simulator or emulator booted on this machine — “add a row named Ada and save”, “open settings and turn on dark mode”. Answers one line, findings, the screen’s words where it ended, and the file of each picture it took when the goal asks for one, never the taps. Use it to run a flow in the app the brief builds for the phone; never drive the simulator yourself.',
    shape: deviceGoalShape,
    permission: (input) => card('device_do', 'do', input, PHONE),
    run: deviceDo,
  },
  {
    name: 'device_check',
    description: 'Check a claim about a screen on the phone simulator — “the home screen lists three rows”, “saving with an empty name is refused”. Answers holds or does not hold, with why. A failed check is a finding for your report, not a failure.',
    shape: deviceClaimShape,
    permission: (input) => card('device_check', 'check', input, PHONE),
    run: deviceCheck,
  },
  {
    name: 'device_read',
    description: 'Read the screen in front on the phone simulator as its controls, one line each: role, name, what a field holds. The app in front, or the one named.',
    shape: deviceReadShape,
    permission: () => null,
    run: deviceRead,
  },
];

/** The input as one of the three takes it: the strings it names, and nothing else. */
export const goalInputOf = (raw: unknown): GoalInput => {
  const o: Record<string, unknown> = typeof raw === 'object' && raw !== null ? Object.fromEntries(Object.entries(raw)) : {};
  const str = (k: string): string | undefined => (typeof o[k] === 'string' ? o[k] : undefined);
  return { goal: str('goal'), claim: str('claim'), url: str('url'), app: str('app'), show: o['show'] === true, ...(o['reads'] === true ? { reads: true } : {}), ...(typeof o['from_line'] === 'number' ? { fromLine: o['from_line'] } : {}) };
};
