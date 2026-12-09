// A worker on a real terminal (M17 17.2, plan.md 7.8 D3): the picture is the PTY, the facts are the hooks and
// the vendor's session log. `send` types the brief into the program's own prompt and reads the turn back from
// what the hooks report — every tool call is a card before the vendor can ask, the stop ends the turn — and
// from the log, which carries the tokens. Reports come from the report file, or the stop hook's final message where a report context asks for it.
// An interrupt is Escape typed into the terminal and the turn ended here: the vendor's stop hook does not fire
// for a user's interrupt (R20 review), and the runner asks for a checkpoint on the next leg.
import { PTY } from '../core/budgets.js';
import type { Profile } from '../core/profile.js';
import { fields } from '../core/json.js';
import { PASTE_OFF, PASTE_ON } from '../core/vt-talk.js';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { attempt } from '../core/result.js';
import { addUsage, EMPTY_USAGE, type Usage } from '../providers/types.js';
import { denialOf, type Decision, type SpawnOptions, type Worker, type WorkerEvent } from './adapter.js';
import { describePermission } from './describe.js';
import { answersFor } from './claude-stream.js';
import { walledCall } from './jail-calls.js';
import { filterOutput } from './filter.js';
import { WORKER } from '../core/budgets.js';
import { watchHooks, type Hook, type HookAnswer } from './hooks.js';
import { openTerminal, type TerminalProgram } from './terminal-open.js';
import { asMarkdown, type Render } from './render.js';
import { NO_REPORT, outputShapesFor, parseWorkerOutput, type ReportContext, type WorkerOutput } from './report.js';
import { tailLog, type LogRecord, type LogTail } from './session-log.js';

export type PtyWorkerOptions = SpawnOptions &
  TerminalProgram & {
  /** Where the report is written: beside the hooks' events, outside the worktree. */
  readonly reportPath: string;
  /** Tool names that report rather than act: allowed without a card (R23, named in this boundary). */
  readonly reporting: ReadonlySet<string>;
  /** Tool names whose whole purpose is to hand the screen to the *developer*, on the vendor's own terminal, and
   *  what the worker is told instead. Nobody is at that terminal: a worker runs on a pseudo-terminal Briefy
   *  types into and never reads back, so the vendor's own prompt is a wall the turn cannot get past. One
   *  sentence per tool, because a question and a plan gate are not answered the same way (R23, named in this
   *  boundary). */
  readonly asksDeveloper: ReadonlyMap<string, string>;
  /** The tool this vendor asks a question with. Answered rather than walled (part E item 3): the same answer
   *  the SDK path gives, in this path's own shape. Absent for a vendor that has no such tool. */
  readonly askTool?: string;
  /** The model's window when the vendor is known to serve one (dated, R23); null leaves the capability's. */
  readonly windowOf: (model: string) => number | null;
  /** Where this worker's own status line reads the developer's dial, and the line it should read (§4). Written
   *  at the spawn and rewritten whenever the dial moves, so a running CLI follows `/mode` on its next redraw
   *  without a respawn — and nothing is ever scraped back off its picture (§7.8 D3). */
  readonly dialFile: string;
  readonly dialLine: (profile: Profile) => string;
  /** The program has exited, by itself or closed: what it started is over with it (`terminal-attach.ts`). */
  readonly onExit?: () => void;
  /** The developer is at this terminal (task row 7): the vendor's own prompts are theirs to answer here — its
   *  question, its plan, a call Briefy would have raised a card for. Only what Briefy decides without a person —
   *  a rule, a grant, the dial — is decided in the hook. */
  readonly present?: true;
};

/** What a program in a room is told its terminal is: xterm's keys and names, and every colour. Without COLORTERM a
 *  CLI paints 256 colours in a pane that draws 24-bit ones (rooms task row 2; the reference's F10). */
export const ROOM_TERMINAL = { TERM: 'xterm-256color', COLORTERM: 'truecolor' } as const;

type Fact = { readonly kind: 'hook'; readonly hook: Hook } | { readonly kind: 'log'; readonly record: LogRecord } | { readonly kind: 'exit'; readonly code: number | null; readonly said: string } | { readonly kind: 'interrupted' };
type Numbered = Fact & { readonly seq: number };

const FILE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit']);
const IDLE = 'idle_prompt';
const READY_TICK_MS = 50;
const ESCAPE = '\u001b';
const ENTER = '\r';

/** The one rule a terminal worker has that a stream worker does not: where its report goes. */
const withReportRule = (render: Render, reportPath: string): Render => (b) => render(b.report !== undefined ? b : { ...b, rules: [...b.rules, `When you finish, write your report or checkpoint as JSON to ${reportPath} with the Write tool — that file is the only output read; nothing you print is. ${outputShapesFor(b.intent.mode)}`] });

const pathOf = (input: unknown): string => (typeof input === 'object' && input !== null && 'file_path' in input && typeof input.file_path === 'string' ? input.file_path : '');

/** The decision as the hook's verdict: a refusal with its reason, an edit as the input the CLI runs instead. */
const answerOf = (decision: Decision): HookAnswer => {
  // The person at this terminal decides, at the vendor's own prompt (task row 7).
  if (decision === 'ask') return { permissionDecision: 'ask' };
  const refusal = denialOf(decision);
  if (refusal !== null) return { permissionDecision: 'deny', permissionDecisionReason: refusal };
  if (typeof decision === 'object' && 'edit' in decision && typeof decision.edit === 'object' && decision.edit !== null) return { permissionDecision: 'allow', updatedInput: fields(decision.edit) };
  return { permissionDecision: 'allow' };
};

/** What ruling on one tool call reads, and nothing else. Named rather than taken as a whole `PtyWorkerOptions`
 *  so that the ruling can be asked a question without a terminal under it: a worker that must open a terminal
 *  before it can be asked what a question is answered with is a worker whose answer nothing proves (R29, and
 *  the same move `secretNamed` made for the taint). */
export type PreTool = Pick<PtyWorkerOptions, 'reportPath' | 'askTool' | 'forbid' | 'reporting' | 'asksDeveloper' | 'onPermission' | 'onAsk' | 'cwd' | 'factsDir' | 'present' | 'jail'>;

/** The tools whose purpose is to hand the screen to the developer — the vendor's question, its plan gate. With them
 *  at this terminal they do exactly that, the vendor's own dialog and nothing of ours in front of it (task row 7);
 *  with nobody there the plan gate is walled, and the question was answered already (below). */
const handed = (o: PreTool, tool: string): HookAnswer | null => {
  if (o.present === true) return tool === o.askTool || o.asksDeveloper.has(tool) ? { permissionDecision: 'allow' } : null;
  const wall = o.asksDeveloper.get(tool);
  return wall === undefined ? null : { permissionDecision: 'deny', permissionDecisionReason: wall };
};

/** What is settled before anything else: the report file is ours to write, and the jail's own lines refuse what they
 *  close — for a CLI whose file tools run outside the jail (task row 106, `jail-calls.ts`), before any card. */
const settled = (o: PreTool, hook: Extract<Hook, { hook_event_name: 'PreToolUse' }>): HookAnswer | null => {
  if (FILE_TOOLS.has(hook.tool_name) && pathOf(hook.tool_input) === o.reportPath) return { permissionDecision: 'allow' };
  const walled = walledCall(o.jail.rules, o.cwd, hook.tool_name, hook.tool_input);
  return walled === null ? null : { permissionDecision: 'deny', permissionDecisionReason: walled };
};

/** A tool call's verdict: the report file and the jail's lines, never rules, then the card — the order every worker gets. */
export const preToolVerdict = async (o: PreTool, hook: Extract<Hook, { hook_event_name: 'PreToolUse' }>): Promise<HookAnswer> => {
  const first = settled(o, hook);
  if (first !== null) return first;
  // **A question is answered, not walled** (part E item 3). This path had no branch for the question tool at
  // all, so it fell through to a permission card — a card asking whether a worker may *ask*, which nobody in
  // full-auto is there to answer. The answer comes back as the refusal's reason, which is how the vendor's own
  // prompt never appears.
  if (o.present !== true && o.askTool !== undefined && hook.tool_name === o.askTool) return { permissionDecision: 'deny', permissionDecisionReason: await answersFor(o, hook.tool_input) };
  const forbidden = o.forbid(hook.tool_name, hook.tool_input);
  if (forbidden !== null) return { permissionDecision: 'deny', permissionDecisionReason: `forbidden by rule: ${forbidden}` };
  // Reporting is the contract, not an effect: it changes nothing a card could protect — but a rule still binds
  // first, so the ratchet can refuse anything (R20 review).
  if (o.reporting.has(hook.tool_name)) return { permissionDecision: 'allow' };
  // Allowing this is a fifteen-minute hang, not a question. The vendor draws its own prompt on the PTY, nothing
  // on this machine can type an answer into it, no stop hook ever fires, and the turn dies at `turnTimeoutMs`
  // with `worker threw: aborted` — the last thing on the row being "needs your permission" (2026-09-04, #40).
  // Briefy has a way to ask: the answer is the one a timed-out question already gets (harness/answers.ts).
  const handedOver = handed(o, hook.tool_name);
  if (handedOver !== null) return handedOver;
  // The worker's own private vendor home is the parent of its facts directory: the CLI's sessions, cache and
  // plan documents live there, and the jail already keeps it writable. It is not "outside the worktree".
  const req = describePermission(hook.tool_name, fields(hook.tool_input), o.cwd, { ...o.jail, own: dirname(o.factsDir) });
  return answerOf(await o.onPermission(o.present === true ? { ...req, present: true } : req));
};

type Turn = { usage: Usage; contextTokens: number | null; model: string | null; report: ReportContext | undefined; /** The log writes one line per content block, each carrying the whole message's usage: counted once per request. */ lastRequest: string };

/** The report the worker wrote, or the one it said; the file is consumed so the next leg cannot re-read it. */
const readReport = (path: string, said: string | undefined, report: ReportContext | undefined): WorkerOutput | null => {
  const text = attempt(() => readFileSync(path, 'utf8'));
  rmSync(path, { force: true });
  if (report !== undefined) return parseWorkerOutput(said, report);
  return (text.ok ? parseWorkerOutput(text.value) : null) ?? (said === undefined ? null : parseWorkerOutput(said));
};

type Waiter = { readonly resolve: (f: Numbered) => void; readonly reject: (e: Error) => void };

/** The facts, in order, each numbered as it lands; a waiter an abort cancels leaves nothing behind for the next
 *  `send` to lose a fact to (R20 review: an abandoned resolver ate the first fact of the next turn). */
const factQueue = (): { readonly push: (f: Fact) => void; readonly next: (signal?: AbortSignal) => Promise<Numbered>; readonly pushed: () => number } => {
  const buffer: Numbered[] = [];
  const waiters: Waiter[] = [];
  let seq = 0;
  const wait = (signal: AbortSignal | undefined): Promise<Numbered> =>
    new Promise((resolve, reject) => {
      const waiter: Waiter = { resolve, reject };
      waiters.push(waiter);
      signal?.addEventListener(
        'abort',
        () => {
          const at = waiters.indexOf(waiter);
          if (at >= 0) waiters.splice(at, 1);
          reject(new Error('aborted'));
        },
        { once: true },
      );
    });
  return {
    pushed: () => seq,
    push: (f) => {
      seq += 1;
      const numbered = { ...f, seq };
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(numbered);
      else buffer.push(numbered);
    },
    next: (signal) => {
      const ready = buffer.shift();
      if (ready !== undefined) return Promise.resolve(ready);
      return signal?.aborted === true ? Promise.reject(new Error('aborted')) : wait(signal);
    },
  };
};

/** How many times, and how far apart, Enter is pressed for a dialog that holds the session before it starts. */
const DISMISS_MAX = 3;
const DISMISS_EVERY_MS = 2000;

export const ptyWorker = (o: PtyWorkerOptions): Worker => {
  /** The dial, where the CLI's own status line reads it. A write that fails is a status line that keeps the
   *  word it had: the dial is what Briefy enforces through the hook, and this is only what the picture says. */
  const dial = (profile: Profile): void => {
    attempt(() => {
      writeFileSync(o.dialFile, o.dialLine(profile));
    });
  };
  dial(o.profile);
  const facts = factQueue();
  let started = false;
  let exited: { readonly code: number | null; readonly said: string } | null = null;
  let quietSince = Date.now();
  let tail: LogTail | null = null;
  /** The terminal, read on the terminals' thread (rooms task row 3); what the program asks it is answered into the
   *  program's own input (`vt-talk.ts`). */
  const { pty, vt, screen, moves, close } = openTerminal({
    ...o,
    onData: () => {
      quietSince = Date.now();
    },
    onExit: (code, said) => {
      exited = { code, said };
      facts.push({ kind: 'exit', code, said });
      o.onExit?.();
    },
  });
  const onHook = async (hook: Hook): Promise<HookAnswer | null> => {
    if (hook.hook_event_name === 'SessionStart') {
      started = true;
      if (hook.transcript_path !== '') {
        tail ??= tailLog(hook.transcript_path, (record) => {
          facts.push({ kind: 'log', record });
        });
      }
    }
    // Hooks can beat the log poll: flush its prose before tools, and its usage before the stop, off the loop.
    if (hook.hook_event_name === 'PreToolUse' || hook.hook_event_name === 'Stop') await tail?.readNow();
    facts.push({ kind: 'hook', hook });
    return hook.hook_event_name === 'PreToolUse' ? preToolVerdict(o, hook) : null;
  };
  const hooks = watchHooks(o.factsDir, onHook);

  /** The program has started its session and its screen has settled: the prompt is there to type into. Resolves
   *  with why not, or null. */
  const ready = (signal?: AbortSignal): Promise<string | null> =>
    new Promise((resolve) => {
      const began = Date.now();
      let nudges = 0;
      let nudgedAt = began;
      // A screen that went quiet before the session started is a dialog waiting for a key — the vendor's own
      // notices on a fresh home (its Chrome-extension notice ate two briefs, 17.3) — so Enter is pressed for it,
      // a few times at most; on a prompt an empty Enter is nothing.
      const nudge = (): void => {
        nudges += 1;
        nudgedAt = Date.now();
        quietSince = nudgedAt;
        if (pty.ok) pty.value.write('\r');
      };
      // Only a screen that drew something and then went quiet is a dialog; a slow start is left alone (R20 review).
      const stuck = (): boolean => !started && moves() > 0 && Date.now() - quietSince >= PTY.readyQuietMs && nudges < DISMISS_MAX && Date.now() - nudgedAt >= DISMISS_EVERY_MS;
      const look = (): void => {
        if (exited !== null) resolve(`worker exited (${String(exited.code)})${exited.said === '' ? '' : `: ${exited.said}`}`);
        else if (signal?.aborted === true) resolve('aborted before the worker was ready');
        else if (started && Date.now() - quietSince >= PTY.readyQuietMs) resolve(null);
        else if (Date.now() - began > PTY.bootMs) resolve(`worker did not start within ${String(PTY.bootMs)} ms`);
        else {
          if (stuck()) nudge();
          setTimeout(look, READY_TICK_MS);
        }
      };
      look();
    });

  /** Typed as one paste, then Enter — a brief has newlines, and a pasted newline is not a submit. */
  const type = (text: string): void => {
    if (!pty.ok) return;
    pty.value.write(vt.paste() ? `${PASTE_ON}${text}${PASTE_OFF}${ENTER}` : `${text.replaceAll('\n', ' ')}${ENTER}`);
  };

  /** The turn's end: its tokens, then the report it wrote. */
  const stopped = (said: string | undefined, turn: Turn): WorkerEvent[] => {
    const output = readReport(o.reportPath, said, turn.report);
    const model = turn.model ?? '';
    return [
      // A CLI on its plan login is not billed per token: the ledger keeps the tokens, the dollars are the plan's.
      { type: 'usage', usage: turn.usage, contextTokens: turn.contextTokens, costUsd: 0, window: o.windowOf(model), model: turn.model },
      output ? { type: 'output', output, ...(turn.report === undefined ? {} : { source: 'final-message' as const }) } : { type: 'error', message: NO_REPORT },
    ];
  };

  /** The three hooks a turn reads: a call, a notice, the stop. The start is read where it lands, and what only a room
   *  watches (`hooks.ts ROOM_EVENTS`) never reaches a worker's terminal. */
  const fromHook = (hook: Hook, turn: Turn): WorkerEvent[] => {
    if (hook.hook_event_name === 'PreToolUse') return [{ type: 'tool', id: '', name: hook.tool_name, input: hook.tool_input, parent: hook.agent_id ?? null }];
    if (hook.hook_event_name === 'Notification') return hook.notification_type === IDLE || hook.message === '' ? [] : [{ type: 'text', text: filterOutput(hook.message, WORKER.relayedTextChars) }];
    return hook.hook_event_name === 'Stop' ? stopped(hook.last_assistant_message, turn) : [];
  };

  const fromLog = (record: LogRecord, turn: Turn): WorkerEvent[] => {
    const fresh = record.requestId === '' || record.requestId !== turn.lastRequest;
    turn.lastRequest = record.requestId;
    if (fresh) turn.usage = addUsage(turn.usage, record.usage);
    if (record.model !== '') turn.model = record.model;
    if (record.main) turn.contextTokens = record.contextTokens;
    return [...(fresh && record.main ? [{ type: 'context' as const, contextTokens: record.contextTokens, model: record.model === '' ? null : record.model }] : []), ...(record.text === '' ? [] : [{ type: 'text' as const, text: record.text }])];
  };

  /** One fact as the events it means, and whether it ends the turn: the stop does, an interrupt does, and so
   *  does the program dying. */
  const fromFact = (fact: Fact, turn: Turn): { readonly events: readonly WorkerEvent[]; readonly last: boolean } => {
    if (fact.kind === 'exit') return { events: [{ type: 'error', message: `worker exited (${String(fact.code)})${fact.said === '' ? '' : `: ${fact.said}`}` }], last: true };
    if (fact.kind === 'interrupted') return { events: [], last: true };
    if (fact.kind === 'log') return { events: fromLog(fact.record, turn), last: false };
    return { events: fromHook(fact.hook, turn), last: fact.hook.hook_event_name === 'Stop' };
  };

  async function* send(input: string, signal?: AbortSignal, report?: ReportContext): AsyncGenerator<WorkerEvent> {
    if (!pty.ok) {
      yield { type: 'error', message: pty.error };
      return;
    }
    const down = await ready(signal);
    if (down !== null) {
      yield { type: 'error', message: down };
      return;
    }
    rmSync(o.reportPath, { force: true });
    const turn: Turn = { usage: EMPTY_USAGE, contextTokens: null, model: null, report, lastRequest: '' };
    // Facts that landed before this turn was typed are the last turn's — a stop after an interrupt, a late log
    // line — and must not end this one before it starts; the program dying is never stale.
    const since = facts.pushed();
    type(input);
    for (;;) {
      const fact = await facts.next(signal);
      if (fact.seq <= since && fact.kind !== 'exit') continue;
      const { events, last } = fromFact(fact, turn);
      for (const ev of events) yield ev;
      if (last) return;
    }
  }

  return {
    id: o.workerId,
    capability: { ...o.capability, render: withReportRule(o.capability.render ?? asMarkdown, o.reportPath) },
    send,
    dial,
    interrupt: () => {
      if (pty.ok) pty.value.write(ESCAPE);
      facts.push({ kind: 'interrupted' });
      return Promise.resolve();
    },
    close: async () => {
      hooks.close();
      await tail?.close();
      // The screen stays to be looked at (`keptScreens`).
      await close();
    },
    screen,
  };
};
