// **Done means checked.** The one lasting way a harness makes the same model's work better is an outside check fed back
// to it — real test results, not a rule asking it to re-check. So when the chat's turn is about to end, and in this
// turn it changed code in a folder that declares checks (`harness/checks.ts declaredChecks`, the repo's own
// `.briefy.json`: Briefy guesses none), and that check's own command did not run after the last change, Briefy runs it
// itself, in the chat shell's read-only look jail (`harness/shell.ts lookFirst`), bounded by the shell's own time.
// Passed: the turn ends, with the run drawn as one shell row and its fact. Failed: the stop is blocked once, with the
// failing output, so the model fixes it; `stop_hook_active` keeps it to once. No declared check, or a change to docs,
// media or data alone: nothing runs.
import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import type { HookCallback, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { isObject } from '../core/schema.js';
import { covered, declaredChecks, takesTests, type DeclaredCheck } from '../harness/checks.js';
import { lookFirst, shellJail } from '../harness/shell.js';
import { CHECKED_ID, isCode } from '../harness/turn-checked.js';
import { RAW } from '../core/budgets.js';
import { TIMED_OUT } from '../workers/raw-tools.js';
import type { OwnDoor } from './types.js';

/** One thing the turn did that the decision reads: a file it changed (relative to the folder), or a shell line. */
export type Step = { readonly kind: 'edit'; readonly path: string } | { readonly kind: 'shell'; readonly command: string };

/** The declared check a turn's end runs for these changed paths: of those whose `covers` meet them, one whose scoped form
 *  takes `{tests}` first, then one that names its `covers`, then the first — none where no declared check covers them. */
const checkFor = (checks: readonly DeclaredCheck[], paths: readonly string[]): DeclaredCheck | undefined => {
  const fit = checks.filter((c) => covered(c, paths));
  return fit.find(takesTests) ?? fit.find((c) => c.covers !== undefined) ?? fit[0];
};

/** **Whether the turn's end needs a check run**: its command, or null — no declared check covers the changed code, no
 *  code changed, or a shell line after the last code change already held that check's command. */
export const testsDue = (steps: readonly Step[], checks: readonly DeclaredCheck[]): string | null => {
  const code = steps.flatMap((s, at) => (s.kind === 'edit' && isCode(s.path) ? [{ at, path: s.path }] : []));
  const last = code.at(-1);
  const check = last === undefined ? undefined : checkFor(checks, code.map((c) => c.path));
  if (last === undefined || check === undefined) return null;
  const tested = steps.slice(last.at + 1).some((s) => s.kind === 'shell' && s.command.includes(check.run));
  return tested ? null : check.run;
};

/** A run's end: passed or not, and what it printed. Null where it could not say — no jail here, or the jail turned
 *  something away, which is the jail's word on the run and not the code's. */
export type Ran = { readonly ok: boolean; readonly output: string };
export type Checking = { readonly known: (cwd: string) => Promise<readonly DeclaredCheck[]>; readonly run: (cwd: string, command: string) => Promise<Ran | null> };

const knownChecks = async (cwd: string): Promise<readonly DeclaredCheck[]> => (await declaredChecks(cwd, 'HEAD')).checks;

const jailedRun = async (cwd: string, command: string): Promise<Ran | null> => {
  if (!(await shellJail(cwd, 'look')).ok) return null;
  const look = await lookFirst(cwd, command, 'look');
  const run = look?.run ?? null;
  // A run stopped at its time limit, like one the jail refused, says nothing about the code (the review of #592).
  if (run === null || (!run.ok && (look?.needs !== null || run.output.trimEnd().endsWith(TIMED_OUT)))) return null;
  return { ok: run.ok, output: run.output };
};

const CHECKING: Checking = { known: knownChecks, run: jailedRun };

/** The last of a long output, from a line's start: what a failing run's reason carries. */
const TAIL_CHARS = 4000;
const tailOf = (output: string): string => {
  if (output.length <= TAIL_CHARS) return output.trim();
  const cut = output.slice(-TAIL_CHARS);
  return cut.slice(cut.indexOf('\n') + 1).trim();
};

const PASSED = /(?<!\d)(\d+) passed/gu;
/** The row's fact: `tests: 12 passed (npm test)`, the count where the runner printed one. */
export const factOf = (command: string, ran: Ran): string => {
  const count = [...ran.output.matchAll(PASSED)].at(-1)?.[1];
  const said = ran.ok ? (count === undefined ? 'passed' : `${count} passed`) : 'failed';
  return `tests: ${said} (${command})`;
};

/** What the model reads when the stop is blocked. */
const failedReason = (command: string, output: string): string =>
  [`Briefy ran this project's tests after your change, and they failed:`, `$ ${command}`, tailOf(output), 'Fix the cause, then finish.'].join('\n');

/** The run drawn as one of the chat's own shell rows, with its fact under it. */
const drawn = (own: OwnDoor, command: string, ran: Ran): void => {
  const id = `${CHECKED_ID}${randomUUID()}`;
  own.seen(id, { kind: 'shell', command }, { name: 'shell', input: { command } });
  own.said(id, ran.ok ? factOf(command, ran) : `${factOf(command, ran)}\n${tailOf(ran.output)}`, !ran.ok);
};

/** **The turn's tests, where due**: run, drawn, and a failure's reason, at most once a turn (null: nothing to fix). */
const settled = async (own: OwnDoor, checking: Checking, turn: Turn, cwd: string): Promise<string | null> => {
  const steps = turn.steps;
  turn.steps = [];
  const checks = steps.some((s) => s.kind === 'edit' && isCode(s.path)) ? await checking.known(cwd) : [];
  const command = testsDue(steps, checks);
  const ran = command === null ? null : await checking.run(cwd, command);
  if (command === null || ran === null) return null;
  drawn(own, command, ran);
  if (ran.ok || turn.sentBack) return null;
  turn.sentBack = true;
  return failedReason(command, ran.output);
};

/** The field each of the CLI's changing tools names its file by, and Briefy's own shell as the CLI names it. */
const EDITED: Readonly<Record<string, string>> = { Edit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path' };
const SHELL = 'mcp__briefy__shell';

/** A call written in the stream, as the step it will be once its answer comes back. */
const stepOf = (name: string, input: unknown, cwd: string): Step | null => {
  const args = isObject(input) ? input : {};
  const command = args['command'];
  if (name === SHELL) return typeof command === 'string' ? { kind: 'shell', command } : null;
  const field = EDITED[name];
  const path = field === undefined ? undefined : args[field];
  if (typeof path !== 'string') return null;
  const rel = relative(cwd, resolve(cwd, path));
  return rel.startsWith('..') || isAbsolute(rel) ? null : { kind: 'edit', path: rel };
};

type Turn = { readonly pending: Map<string, Step>; steps: Step[]; /** A failure went back to the model this turn. */ sentBack: boolean };

/** The calls an answer of the session's own writes, kept until each one's answer comes back. */
const wroteIn = (turn: Turn, cwd: string, m: SDKMessage): void => {
  if (m.type !== 'assistant' || m.parent_tool_use_id !== null) return;
  for (const b of m.message.content) {
    const s = b.type === 'tool_use' ? stepOf(b.name, b.input, cwd) : null;
    if (s !== null && b.type === 'tool_use') turn.pending.set(b.id, s);
  }
};

/** A call's answer: its step kept — an edit only where it went through. */
const answeredIn = (turn: Turn, answer: { readonly tool_use_id: string; readonly is_error?: boolean | undefined }): void => {
  const s = turn.pending.get(answer.tool_use_id);
  turn.pending.delete(answer.tool_use_id);
  if (s !== undefined && (s.kind === 'shell' || answer.is_error !== true)) turn.steps.push(s);
};

/** The turn's steps off its own stream: a call when its answer comes back — an edit only where it went through, a
 *  shell line either way (a failing test run ran). A sub-agent's calls are its own. */
const heardIn = (turn: Turn, cwd: string, m: SDKMessage): void => {
  wroteIn(turn, cwd, m);
  if (m.type !== 'user' || m.parent_tool_use_id !== null || !Array.isArray(m.message.content)) return;
  for (const b of m.message.content) if (isObject(b) && b.type === 'tool_result') answeredIn(turn, b);
};

/** What the harness registers: `heard` beside its own stream reader, `stop` as its Stop hook. */
/** `beforeEnd`: the same settling, for a turn the harness ends itself (`record-end.ts`): the CLI runs no Stop hook
 *  after a hook ended its turn (measured on CLI 2.1.335, 2026-12-03). */
/** **How long the CLI waits on a hook that may run the tests**, in seconds: past the run's own limit, so the run stops
 *  first and says so, never the CLI's wait (the review of #592). */
const MS_A_SECOND = 1000;
const MARGIN_S = 60;
export const CHECKED_WAIT_S = Math.ceil(RAW.toolTimeoutMs / MS_A_SECOND) + MARGIN_S;

export type DoneChecked = { readonly heard: (m: SDKMessage) => void; readonly stop: HookCallback; readonly beforeEnd: () => Promise<string | null>; readonly began: () => void };

export const doneChecked = (own: OwnDoor, cwd: string, checking: Checking = CHECKING): DoneChecked => {
  const turn: Turn = { pending: new Map(), steps: [], sentBack: false };
  return {
    heard: (m) => { heardIn(turn, cwd, m); },
    stop: async (input) => {
      if (input.hook_event_name !== 'Stop') return {};
      const reason = await settled(own, checking, turn, input.cwd);
      return reason === null || input.stop_hook_active ? {} : { decision: 'block', reason };
    },
    beforeEnd: () => settled(own, checking, turn, cwd),
    // A new turn: nothing changed yet, nothing sent back (`claude-own.ts Harness.began`).
    began: () => { turn.pending.clear(); turn.steps = []; turn.sentBack = false; },
  };
};
