// **Done means checked.** The one lasting way a harness makes the same model's work better is an outside check fed back
// to it — real test results, not a rule asking it to re-check. So when the chat's turn is about to end, and in this
// turn it changed code in a folder that declares checks (`harness/checks.ts declaredChecks`, the repo's own
// `.briefy.json`: Briefy guesses none), and that check's own command did not run after the last change, Briefy runs it
// itself, in the chat shell's read-only look jail (`harness/shell.ts lookFirst`), bounded by the shell's own time.
// Passed: the turn ends, with the run drawn as one shell row and its fact. Failed: the stop is blocked once, with the
// failing output, so the model fixes it; `stop_hook_active` keeps it to once. Failed the same way before the turn's first
// change too: drawn, not sent back. No declared check, or a change to docs, media or data alone: nothing runs. A check
// whose own files the checkout changed runs with them as HEAD has them, in a throwaway (`workers/check-files.ts`): a new
// file among them, which HEAD has none of, is not there.
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { HookCallback, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { isObject } from '../core/schema.js';
import { covered, declaredChecks, takesTests, type DeclaredCheck } from '../harness/checks.js';
import { lookFirst, shellJail, type ShellRun } from '../harness/shell.js';
import { NO_JAIL_STARTED } from '../harness/shell-look.js';
import { isCode } from '../core/changes.js';
import { CHECKED_ID } from '../harness/turn-checked.js';
import { RAW } from '../core/budgets.js';
import { git } from '../core/git-output.js';
import { err, type Result } from '../core/result.js';
import { checkoutAt } from '../harness/throwaway.js';
import { treeNow } from '../harness/work-now.js';
import { ownChangedAt, pinnedCheck, type Throwaway } from '../workers/check-files.js';
import { daemonGit } from '../workers/daemon-git.js';
import { TIMED_OUT } from '../workers/raw-tools.js';
import type { OwnDoor } from './types.js';

/** One thing the turn did that the decision reads: a file it changed (relative to the folder), or a shell line it waited
 *  for and whether it failed. */
export type Step = { readonly kind: 'edit'; readonly path: string } | { readonly kind: 'shell'; readonly command: string; readonly failed?: true };
/** A shell line that ran the check: its exact command, so its exit is the check's own. */
const ranIt = (s: Step, run: string): s is Extract<Step, { readonly kind: 'shell' }> => s.kind === 'shell' && s.command.trim() === run.trim();

/** The declared check a turn's end runs for these changed paths: of those whose `covers` meet them, one whose scoped form
 *  takes `{tests}` first, then one that names its `covers`, then the first — none where no declared check covers them. */
const checkFor = (checks: readonly DeclaredCheck[], paths: readonly string[]): DeclaredCheck | undefined => {
  const fit = checks.filter((c) => covered(c, paths));
  return fit.find(takesTests) ?? fit.find((c) => c.covers !== undefined) ?? fit[0];
};

/** **Whether the turn's end needs a check run**: the check, or null — no declared check covers the changed code, no
 *  code changed, or a shell line after the last code change already ran that check's exact command. */
const checkDue = (steps: readonly Step[], checks: readonly DeclaredCheck[]): DeclaredCheck | null => {
  const code = steps.flatMap((s, at) => (s.kind === 'edit' && isCode(s.path) ? [{ at, path: s.path }] : []));
  const last = code.at(-1);
  const check = last === undefined ? undefined : checkFor(checks, code.map((c) => c.path));
  if (last === undefined || check === undefined) return null;
  return steps.slice(last.at + 1).some((s) => ranIt(s, check.run)) ? null : check;
};

/** Whether the check's exact command failed before the turn's first code change: a red that was there before. */
const redBefore = (steps: readonly Step[], run: string): boolean => {
  const first = steps.findIndex((s) => s.kind === 'edit' && isCode(s.path));
  return steps.slice(0, Math.max(first, 0)).some((s) => ranIt(s, run) && s.failed === true);
};

/** A run's end: passed or not, what it printed, and what a pass says beside its count. Null where it could not say: no
 *  jail here, or the jail did not start. */
export type Ran = { readonly ok: boolean; readonly output: string; readonly note?: string };
export type Checking = { readonly known: (cwd: string) => Promise<readonly DeclaredCheck[]>; readonly run: (cwd: string, command: string, check?: DeclaredCheck) => Promise<Ran | null> };

const knownChecks = async (cwd: string): Promise<readonly DeclaredCheck[]> => (await declaredChecks(cwd, 'HEAD')).checks;

/** A look's run as the check's end: a red stands as it was printed. */
export const ranOf = (run: ShellRun): Ran | null => {
  // A run stopped at its time limit, or whose jail never started, says nothing about the code.
  if (!run.ok && (run.output.startsWith(NO_JAIL_STARTED) || run.output.trimEnd().endsWith(TIMED_OUT))) return null;
  return { ok: run.ok, output: run.output };
};

/** A throwaway checkout of `cwd` as it stands: `head`, with every file `git add -A` takes laid over it — `tree`, read
 *  without writing `cwd` or its index (`harness/work-now.ts treeNow`). */
const asItStands = async (cwd: string, head: string, tree: Result<string, string>): Promise<Result<Throwaway, string>> => {
  if (!tree.ok) return tree;
  const out = await checkoutAt(git, cwd, head);
  if (!out.ok) return out;
  const laid = await daemonGit(out.value.dir, ['restore', `--source=${tree.value.trim()}`, '--worktree', '--', '.']);
  if (laid.ok) return out;
  await out.value.drop();
  return err(laid.error.message);
};

/** **The check with its own files as HEAD has them**, where the checkout changed one (`workers/check-files.ts`): run as
 *  the checkout stands, then in a throwaway of it with those files laid back as HEAD has them; the owner's checkout is
 *  never written. A pass says it ran so; a red is the check's own, said the same way. */
const pinnedLook = async (cwd: string, command: string, c: DeclaredCheck, o: { readonly paths: readonly string[] | null; readonly tree: () => Promise<Result<string, string>> }): Promise<Ran | null> => {
  const prefix = await daemonGit(cwd, ['rev-parse', '--show-prefix']);
  const look = async (dir: string): Promise<{ readonly name: string; readonly ok: boolean; readonly evidence: string; readonly said: boolean }> => {
    const ran = ranOf(await lookFirst(dir, command));
    return { name: c.name, ok: ran?.ok === true, evidence: ran?.output ?? '', said: ran !== null };
  };
  const row = await pinnedCheck({ name: c.name, cwd, ref: 'HEAD', from: 'HEAD', paths: o.paths, cut: async (head) => asItStands(cwd, head, await o.tree()), asLeft: () => look(cwd) }, (dir) => look(join(dir, prefix.ok ? prefix.value : '')));
  if ('said' in row && !row.said) return null;
  return row.ok ? { ok: true, output: row.evidence, note: row.evidence.split('\n', 1).join('') } : { ok: false, output: row.evidence };
};

/** The folder, from the repo's top, every path a glob matches sits under: its words before the first wildcard, to their
 *  last `/`; a glob with none is its one path. */
const folderOf = (glob: string): string => {
  const fixed = glob.split(/[*?]/u, 1)[0] ?? '';
  return fixed === glob ? glob : fixed.slice(0, fixed.lastIndexOf('/') + 1);
};

/** The paths the checkout changed from HEAD, from the repo's top: what HEAD tracks, and the new files `git add -A` would
 *  take under the folders `globs` reach (`folderOf`), which the turn's end would otherwise lay into its throwaway; null
 *  where git could not say. */
const changedNow = async (cwd: string, globs: readonly string[]): Promise<readonly string[] | null> => {
  const [tracked, fresh] = await Promise.all([
    daemonGit(cwd, ['diff', '-z', '--name-only', '--no-renames', 'HEAD'], { raw: true }),
    daemonGit(cwd, ['ls-files', '-z', '--others', '--exclude-standard', '--full-name', '--', ...globs.map((g) => `:(top,literal)${folderOf(g)}`)], { raw: true }),
  ]);
  return tracked.ok && fresh.ok ? [...tracked.value.split('\0'), ...fresh.value.split('\0')].filter((p) => p !== '') : null;
};

const jailedRun = async (cwd: string, command: string, check?: DeclaredCheck): Promise<Ran | null> => {
  if (!(await shellJail(cwd)).ok) return null;
  if (check === undefined) return ranOf(await lookFirst(cwd, command));
  // The checkout as it stands, as one tree: read for its manifest where it changed, and laid into the throwaway.
  let built: Promise<Result<string, string>> | undefined;
  const tree = (): Promise<Result<string, string>> => (built ??= treeNow(cwd, []));
  const paths = await ownChangedAt(check, { cwd, from: 'HEAD', to: async () => { const now = await tree(); return now.ok ? now.value.trim() : null; } }, (globs) => changedNow(cwd, globs));
  return paths?.length === 0 ? ranOf(await lookFirst(cwd, command)) : pinnedLook(cwd, command, check, { paths, tree });
};

/** The turn's end as it runs for real: the repo's declared checks, run in the look jail. */
export const CHECKING: Checking = { known: knownChecks, run: jailedRun };

/** The last of a long output, from a line's start: what a failing run's reason carries. */
const TAIL_CHARS = 4000;
const tailOf = (output: string): string => {
  if (output.length <= TAIL_CHARS) return output.trim();
  const cut = output.slice(-TAIL_CHARS);
  return cut.slice(cut.indexOf('\n') + 1).trim();
};

/** The row's fact: `lint: passed (npm run lint)` — the check by its declared name and how it exited, never a count
 *  read out of what its runner printed. */
export const factOf = (check: Pick<DeclaredCheck, 'name' | 'run'>, ran: Ran): string => `${check.name}: ${ran.ok ? 'passed' : 'failed'} (${check.run})`;

/** What the model reads when the stop is blocked. */
const failedReason = (check: DeclaredCheck, output: string): string =>
  [`Briefy ran this project's declared check ${check.name} after your change, and it failed:`, `$ ${check.run}`, tailOf(output), 'Fix the cause, then finish.'].join('\n');

/** The run drawn as one of the chat's own shell rows, with its fact under it. */
const drawn = (own: OwnDoor, check: DeclaredCheck, ran: Ran): void => {
  const id = `${CHECKED_ID}${randomUUID()}`, command = check.run;
  own.seen(id, { kind: 'shell', command }, { name: 'shell', input: { command } });
  own.said(id, ran.ok ? [factOf(check, ran), ...(ran.note === undefined ? [] : [ran.note])].join('\n') : `${factOf(check, ran)}\n${tailOf(ran.output)}`, !ran.ok);
};

/** **The turn's check, where due**: run, drawn, and a failure's reason, at most once a turn (null: nothing to fix). */
const settled = async (own: OwnDoor, checking: Checking, turn: Turn, cwd: string): Promise<string | null> => {
  const steps = turn.steps;
  turn.steps = [];
  const checks = steps.some((s) => s.kind === 'edit' && isCode(s.path)) ? await checking.known(cwd) : [];
  const check = checkDue(steps, checks);
  const ran = check === null ? null : await checking.run(cwd, check.run, check);
  if (check === null || ran === null) return null;
  const before = !ran.ok && redBefore(steps, check.run);
  drawn(own, check, before ? { ...ran, output: `${ran.output}\n· it failed before this turn’s change too, so it is not sent back` } : ran);
  if (ran.ok || turn.sentBack || before) return null;
  turn.sentBack = true;
  return failedReason(check, ran.output);
};

/** The field each of the CLI's changing tools names its file by, and the shells a line runs in: Briefy's and the CLI's. */
const EDITED: Readonly<Record<string, string>> = { Edit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path' };
const SHELLS: ReadonlySet<string> = new Set(['mcp__briefy__shell', 'Bash']);

/** A call written in the stream, as the step it will be once its answer comes back. */
const stepOf = (name: string, input: unknown, cwd: string): Step | null => {
  const args = isObject(input) ? input : {};
  const command = args['command'];
  if (SHELLS.has(name)) return typeof command === 'string' && args['background'] !== true && args['run_in_background'] !== true ? { kind: 'shell', command } : null;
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

/** A call's answer: its step kept — an edit only where it went through, a shell line with whether it failed. */
const answeredIn = (turn: Turn, answer: { readonly tool_use_id: string; readonly is_error?: boolean | undefined }): void => {
  const s = turn.pending.get(answer.tool_use_id);
  turn.pending.delete(answer.tool_use_id);
  if (s?.kind === 'shell') turn.steps.push(answer.is_error === true ? { ...s, failed: true } : s);
  else if (s !== undefined && answer.is_error !== true) turn.steps.push(s);
};

/** The turn's steps off its own stream: a call when its answer comes back — an edit only where it went through, a
 *  shell line either way (a failing test run ran). A sub-agent's calls are its own. */
const heardIn = (turn: Turn, cwd: string, m: SDKMessage): void => {
  wroteIn(turn, cwd, m);
  if (m.type !== 'user' || m.parent_tool_use_id !== null || !Array.isArray(m.message.content)) return;
  for (const b of m.message.content) if (isObject(b) && b.type === 'tool_result') answeredIn(turn, b);
};

/** What the harness registers: `heard` beside its own stream reader, `stop` as its Stop hook. */
/** **How long the CLI waits on a hook that may run the tests**, in seconds: past the run's own limit, so the run stops
 *  first and says so, never the CLI's wait (the review of #592). */
const MS_A_SECOND = 1000;
const MARGIN_S = 60;
export const CHECKED_WAIT_S = Math.ceil(RAW.toolTimeoutMs / MS_A_SECOND) + MARGIN_S;

export type DoneChecked = { readonly heard: (m: SDKMessage) => void; readonly stop: HookCallback; readonly began: () => void };

export const doneChecked = (own: OwnDoor, cwd: string, checking: Checking = CHECKING): DoneChecked => {
  const turn: Turn = { pending: new Map(), steps: [], sentBack: false };
  return {
    heard: (m) => { heardIn(turn, cwd, m); },
    stop: async (input) => {
      if (input.hook_event_name !== 'Stop') return {};
      const reason = await settled(own, checking, turn, input.cwd);
      return reason === null || input.stop_hook_active ? {} : { decision: 'block', reason };
    },
    // A new turn: nothing changed yet, nothing sent back (`claude-own.ts Harness.began`).
    began: () => { turn.pending.clear(); turn.steps = []; turn.sentBack = false; },
  };
};
