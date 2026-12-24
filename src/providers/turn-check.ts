// **Done means checked.** The one lasting way a harness makes the same model's work better is an outside check fed back
// to it — real test results, not a rule asking it to re-check. So when a chat's turn is about to end, whatever model or
// CLI runs it, and in this turn it changed code in a folder that declares checks (`harness/checks.ts declaredChecks`:
// Briefy guesses none), Briefy runs the check itself, in the chat shell's read-only look jail (`harness/shell.ts
// lookFirst`), bounded by the shell's own time. What changed is read from git, never from the calls: the folder's files as
// a tree when the turn began against the tree now, so a change made by a shell line counts as an edit does. Passed: the
// turn ends, with the run drawn as one shell row and its fact. Failed: the model is told once, with the failing output, so
// it fixes it (`harness/turn.ts`). Failed the same way on the tree the turn began with: drawn, not sent back. A check
// whose own files the checkout changed runs with them as HEAD has them too, in a throwaway (`workers/check-files.ts`): a new file
// among them, which HEAD has none of, is not there.
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatMessage } from './types.js';
import type { EventBus, Stamped } from '../core/events.js';
import { onAbort } from '../core/abort.js';
import { isObject } from '../core/schema.js';
import { frontLook } from '../ui/doing-words.js';
import { sameRed } from '../harness/base-red.js';
import { covered, declaredChecks, takesTests, type DeclaredCheck } from '../harness/checks.js';
import { lookFirst, shellJail, type ShellRun } from '../harness/shell.js';
import { NO_JAIL_STARTED } from '../harness/shell-look.js';
import { isCode } from '../core/changes.js';
import { CHECKED_ID, receiptWatch, type Receipt } from '../harness/turn-checked.js';
import { git } from '../core/git-output.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { checkoutAt } from '../harness/throwaway.js';
import { treeNow } from '../harness/work-now.js';
import { ownChangedAt, pinnedCheck, untrackedIn, type Throwaway } from '../workers/check-files.js';
import { daemonGit } from '../workers/daemon-git.js';
import { real } from '../workers/jail.js';
import { TIMED_OUT } from '../workers/raw-tools.js';

/** The declared check a turn's end runs for these changed paths: of those whose `covers` meet them, one whose scoped form
 *  takes `{tests}` first, then one that names its `covers`, then the first — none where no declared check covers them. */
const checkFor = (checks: readonly DeclaredCheck[], paths: readonly string[]): DeclaredCheck | undefined => {
  const fit = checks.filter((c) => covered(c, paths));
  return fit.find(takesTests) ?? fit.find((c) => c.covers !== undefined) ?? fit[0];
};

/** A run's end: passed or not, what it printed, and what a pass says beside its count. Null where it could not say: no
 *  jail here, or the jail did not start. `stopped`: it met its time limit, so it says nothing of the code. */
export type Ran = { readonly ok: boolean; readonly output: string; readonly note?: string; readonly stopped?: true };
/** What a run is made on: the folder as it stands, or `tree`, its files as they were; `signal` ends it with its turn. */
type On = { readonly tree?: string; /** When the turn began: an ignored file changed since is the turn's. */ readonly since?: number; readonly signal?: AbortSignal | undefined };
/** `files`: the folder's files now, as a tree. */
export type Checking = { readonly run: (cwd: string, check: DeclaredCheck, on: On) => Promise<Ran | null>; readonly files: (cwd: string) => Promise<Result<string, string>> };

/** A look's run as the check's end: a red stands as it was printed. */
export const ranOf = (run: ShellRun): Ran | null => {
  if (!run.ok && run.output.startsWith(NO_JAIL_STARTED)) return null;
  if (!run.ok && run.output.trimEnd().endsWith(TIMED_OUT)) return { ok: false, output: run.output, stopped: true };
  return { ok: run.ok, output: run.output };
};

const filesNow: Checking['files'] = async (cwd) => {
  const tree = await treeNow(cwd, []);
  return tree.ok ? ok(tree.value.trim()) : tree;
};

/** A throwaway checkout of `cwd` at `head`, with every file of `tree` laid over it: `cwd` and its index are never written. */
const laidAt = async (cwd: string, head: string, tree: Result<string, string>): Promise<Result<Throwaway, string>> => {
  if (!tree.ok) return tree;
  const out = await checkoutAt(git, cwd, head);
  if (!out.ok) return out;
  const laid = await daemonGit(out.value.dir, ['restore', `--source=${tree.value}`, '--worktree', '--', '.']);
  if (laid.ok) return out;
  await out.value.drop();
  return err(laid.error.message);
};

/** The check's look in a throwaway of the repo `cwd` is in, its output naming `cwd`: a path in it is one the model can
 *  open, and two runs of one failure read the same. */
const lookIn = async (cwd: string, dir: string, command: string, signal: AbortSignal | undefined): Promise<Ran | null> => {
  const prefix = await daemonGit(cwd, ['rev-parse', '--show-prefix']);
  const at = join(dir, prefix.ok ? prefix.value.trim().replace(/\/$/u, '') : ''), ran = ranOf(await lookFirst(at, command, signal));
  return ran === null ? null : { ...ran, output: ran.output.replaceAll(real(at), cwd).replaceAll(at, cwd) };
};

/** What a check's own files are read and run on: those the turn changed (null where git could not say), the folder's files
 *  as a tree, and the run on them as they stand. */
type Pinned = { readonly paths: readonly string[] | null; readonly tree: () => Promise<Result<string, string>>; readonly left: () => Promise<Ran | null>; readonly signal: AbortSignal | undefined };
/** **The check with its own files as HEAD has them**, where the checkout changed one (`workers/check-files.ts`): run as
 *  the checkout stands, then in a throwaway of its files with those laid back as HEAD has them; the owner's checkout is
 *  never written. A pass says it ran so; a red is the check's own, said the same way. */
const pinnedLook = async (cwd: string, c: DeclaredCheck, o: Pinned): Promise<Ran | null> => {
  const met = { limit: false };
  const rowOf = (ran: Ran | null): { readonly name: string; readonly ok: boolean; readonly evidence: string; readonly said: boolean } => {
    met.limit = ran?.stopped === true;
    return { name: c.name, ok: ran?.ok === true, evidence: ran?.output ?? '', said: ran !== null };
  };
  const row = await pinnedCheck({ name: c.name, cwd, ref: 'HEAD', from: 'HEAD', paths: o.paths, cut: async (head) => laidAt(cwd, head, await o.tree()), asLeft: async () => rowOf(await o.left()) }, async (dir) => rowOf(await lookIn(cwd, dir, c.run, o.signal)));
  if ('said' in row && !row.said) return null;
  return row.ok ? { ok: true, output: row.evidence, note: row.evidence.split('\n', 1).join('') } : { ok: false, output: row.evidence, ...(met.limit ? { stopped: true } : {}) };
};

/** The check run on a tree the folder no longer holds. Null where it could not be cut. */
const treeLook = async (cwd: string, c: DeclaredCheck, tree: string, signal: AbortSignal | undefined): Promise<Ran | null> => {
  const head = await daemonGit(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const out = head.ok ? await laidAt(cwd, head.value.trim(), ok(tree)) : null;
  if (out?.ok !== true) return null;
  try {
    return await lookIn(cwd, out.value.dir, c.run, signal);
  } finally {
    await out.value.drop();
  }
};

/** The paths that differ between trees, or a tree and the checkout, as git names them; null where git could not say. */
const changedIn = async (cwd: string, args: readonly string[]): Promise<readonly string[] | null> => {
  const r = await daemonGit(cwd, ['diff', '-z', '--name-only', '--no-renames', ...args], { raw: true });
  return r.ok ? r.value.split('\0').filter((p) => p !== '') : null;
};

/** The files under a check's own globs git does not track that changed since `since`: the tree of the files leaves out
 *  an ignored one, such as an `.env`, and one from before the turn is the owner's own. Read by when the disk last changed
 *  it, which no program sets back. Null where git could not say. */
const leftSince = async (cwd: string, globs: readonly string[], since: number): Promise<readonly string[] | null> => {
  const [top, left] = await Promise.all([daemonGit(cwd, ['rev-parse', '--show-toplevel']), untrackedIn(cwd, undefined)(globs)]);
  if (!top.ok || left === null) return null;
  const changed = await Promise.all(left.map((path) => tryCatch(() => lstat(join(top.value, path)))));
  return left.filter((_, i) => { const at = changed[i]; return at?.ok === true && at.value.ctimeMs >= since; });
};

const jailedRun: Checking['run'] = async (cwd, check, { tree: past, since, signal }) => {
  if (!(await shellJail(cwd)).ok) return null;
  // One tree of the files, new ones too: read for what changed, and laid into the throwaway.
  let read: Promise<Result<string, string>> | undefined;
  const tree = (): Promise<Result<string, string>> => (read ??= past === undefined ? filesNow(cwd) : Promise.resolve(ok(past)));
  const to = async (): Promise<string | null> => { const now = await tree(); return now.ok ? now.value : null; };
  const paths = await ownChangedAt(check, { cwd, from: 'HEAD', to }, async (globs) => {
    const now = await to(), [made, wrote] = now === null ? [null, null] : await Promise.all([changedIn(cwd, ['HEAD', now]), since === undefined ? [] : leftSince(cwd, globs, since)]);
    return made === null || wrote === null ? null : [...new Set([...made, ...wrote])];
  });
  const left = async (): Promise<Ran | null> => (past === undefined ? ranOf(await lookFirst(cwd, check.run, signal)) : treeLook(cwd, check, past, signal));
  return paths?.length === 0 ? left() : pinnedLook(cwd, check, { paths, tree, left, signal });
};

/** The turn's end as it runs for real, in the look jail. */
export const CHECKING: Checking = { run: jailedRun, files: filesNow };

/** The last of a long output, from a line's start: what a failing run's reason carries. */
const TAIL_CHARS = 4000;
const tailOf = (output: string): string => {
  if (output.length <= TAIL_CHARS) return output.trim();
  const cut = output.slice(-TAIL_CHARS);
  return cut.slice(cut.indexOf('\n') + 1).trim();
};

/** The row's fact: `lint: passed (npm run lint)` — the check by its declared name and how it exited, never a count
 *  read out of what its runner printed. */
export const factOf = (check: Pick<DeclaredCheck, 'name' | 'run'>, ran: Ran): string =>
  `${check.name}: ${ran.ok ? 'passed' : ran.stopped === true ? 'stopped at its time limit, so this change is not checked' : 'failed'} (${check.run})`;

/** What the model reads when its turn goes on. */
const failedReason = (check: DeclaredCheck, output: string): string =>
  [`Briefy ran this project's declared check ${check.name} after your change, and it failed:`, `$ ${check.run}`, tailOf(output), 'Fix the cause, then finish.'].join('\n');

const commandOf = (input: unknown): string | null => (isObject(input) && typeof input['command'] === 'string' && input['background'] !== true ? input['command'].trim() : null);

/** `due`: what the model is told before its turn may end, or null where it ends. `off`: the turn is over. */
export type TurnCheck = { readonly due: (signal?: AbortSignal) => Promise<string | null>; readonly off: () => void };
type Watched = { readonly bus: EventBus; readonly turnId: string; readonly cwd: string; readonly checks: Promise<readonly DeclaredCheck[]> };

/** **The turn's check**, made as the turn begins. A failure goes back at most once a turn; a run after that is drawn
 *  alone. Any call but one known only to look may write: an agent, a tool of the person's own. A tree is taken while the
 *  model is still answering, so it counts only where no such call began before it was read: with none for the turn's start, the change is read against HEAD and a red is not known to be old. */
export const turnCheck = ({ bus, turnId, cwd, checks }: Watched, checking: Checking = CHECKING): TurnCheck => {
  const lines = new Map<string, string>(), ran = new Map<string, Promise<string | null>>();
  const since = Date.now();
  let writes = 0, sent = false;
  const taken = async (): Promise<string | null> => {
    const at = writes, tree = await tryCatch(() => checking.files(cwd));
    return tree.ok && tree.value.ok && writes === at ? tree.value.value : null;
  };
  const declared = checks.catch(() => []);
  const began = declared.then((all) => (all.length === 0 || writes > 0 ? null : taken()));
  const heard = (e: Stamped): void => {
    if (!('turnId' in e) || e.turnId !== turnId) return;
    if (e.type === 'tool.called' && !frontLook(e.name, e.input) && !e.callId.startsWith(CHECKED_ID)) {
      writes += 1;
      const command = e.name === 'shell' ? commandOf(e.input) : null;
      if (command !== null) lines.set(e.callId, command);
    } else if (e.type === 'tool.result') {
      // Only a line that is a check's whole command ran it: its exit is then the check's own.
      const command = lines.get(e.callId);
      lines.delete(e.callId);
      if (command !== undefined) ran.set(command, declared.then((all) => (all.some((c) => c.run.trim() === command) ? taken() : null)));
    }
  };
  const drawn = (check: DeclaredCheck, r: Ran, ms: number): void => {
    const callId = `${CHECKED_ID}${randomUUID()}`, said = [factOf(check, r), ...(r.ok || r.stopped === true ? [] : [tailOf(r.output)]), ...(r.note === undefined ? [] : [r.note])].join('\n');
    bus.emit({ type: 'tool.called', turnId, callId, name: 'shell', input: { command: check.run } });
    bus.emit({ type: 'tool.result', turnId, callId, name: 'shell', output: r.ok ? said : { error: said, ...(r.stopped === true ? { stopped: true } : {}) }, ms });
  };
  /** The check the turn's end owes for the code it changed, and the folder's tree it is owed on: none where that check
   *  already ran on this very tree. */
  const owed = async (): Promise<{ readonly check: DeclaredCheck; readonly tree: string } | null> => {
    const all = writes === 0 ? [] : await declared;
    const now = all.length === 0 ? err('') : await checking.files(cwd);
    if (!now.ok) return null;
    const tree = now.value, code = (await changedIn(cwd, ['--relative', (await began) ?? 'HEAD', tree]) ?? []).filter(isCode);
    const check = code.length === 0 ? undefined : checkFor(all, code);
    return check === undefined || (await ran.get(check.run.trim())) === tree ? null : { check, tree };
  };
  /** Whether the check was red the same way on the files the turn began with, read by running it there. */
  const redBefore = async (check: DeclaredCheck, now: Ran, signal: AbortSignal | undefined): Promise<boolean> => {
    const tree = await began, then = tree === null ? null : await checking.run(cwd, check, { tree, signal });
    const asCheck = (r: Ran): Parameters<typeof sameRed>[0] => ({ check: { ok: r.ok, evidence: r.output }, dir: cwd });
    return then !== null && then.stopped !== true && sameRed(asCheck(now), asCheck(then)) !== null;
  };
  /** The run drawn, and the reason the turn goes on with, or null where it ends. */
  const ended = (due: { readonly check: DeclaredCheck; readonly tree: string }, now: Ran, o: { readonly before: boolean; readonly ms: number }): string | null => {
    ran.set(due.check.run.trim(), Promise.resolve(due.tree));
    drawn(due.check, { ...now, ...(o.before ? { note: '· it failed before this turn’s change too, so it is not sent back' } : {}) }, o.ms);
    if (now.ok || now.stopped === true || sent || o.before) return null;
    sent = true;
    return failedReason(due.check, now.output);
  };
  const settled = async (signal: AbortSignal | undefined): Promise<string | null> => {
    const over = (): boolean => signal?.aborted === true;
    const due = await owed(), started = performance.now();
    const now = due === null || over() ? null : await checking.run(cwd, due.check, { since, signal });
    // A turn the person stopped while its check ran is over: nothing more is run for it, or said on it.
    if (due === null || now === null || over()) return null;
    const before = !now.ok && now.stopped !== true && !sent && (await redBefore(due.check, now, signal));
    return over() ? null : ended(due, now, { before, ms: performance.now() - started });
  };
  return {
    due: async (signal) => {
      let leave = (): void => undefined;
      const stopped = new Promise<null>((resolve) => { leave = onAbort(signal, () => { resolve(null); }); });
      // A check that could not be made says nothing, as one with no jail does: it never costs the turn its answer.
      const made = tryCatch(() => settled(signal)).then((r) => (r.ok ? r.value : null));
      return Promise.race([made, stopped]).finally(() => { leave(); });
    },
    off: bus.subscribe(heard),
  };
};

/** What a turn's end reads: the check it owes, and the receipt of what its code was checked by (`harness/turn-checked.ts`). */
export type TurnEnd = Pick<TurnCheck, 'off'> & { readonly take: () => Receipt; /** What the model is told before its turn may end: nothing where it ends. */ readonly due: (signal?: AbortSignal) => Promise<readonly ChatMessage[]> };
/** Both, on one reading of the folder's declared checks; a turn in no folder owes no check. */
export const turnEnd = ({ bus, turnId, cwd, filed }: { readonly bus: EventBus; readonly turnId: string; readonly cwd?: string; readonly filed?: () => boolean }): TurnEnd => {
  const checks = cwd === undefined ? undefined : declaredChecks(cwd, 'HEAD').then((d) => d.checks), receipt = receiptWatch({ bus, turnId, cwd, checks, filed });
  const check = cwd === undefined || checks === undefined ? null : turnCheck({ bus, turnId, cwd, checks });
  return { take: receipt.take, due: async (signal) => { const reason = await check?.due(signal); return typeof reason === 'string' ? [{ role: 'user', content: reason }] : []; }, off: () => { receipt.off(); check?.off(); } };
};
