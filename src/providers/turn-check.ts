// **Done means checked.** The one lasting way a harness makes the same model's work better is an outside check fed back
// to it — real test results, not a rule asking it to re-check. So when a chat's turn is about to end, whatever model or
// CLI runs it, and in this turn it changed code in a folder that declares checks (`harness/checks.ts declaredChecks`:
// Briefy guesses none), Briefy runs the check itself, in the chat shell's read-only look jail (`harness/shell.ts
// lookFirst`), bounded by the shell's own time. A red there may be the jail's doing, such as a script that removes and
// rebuilds its output folder, so it is run again in a throwaway of the same files, which it may write, and that run
// decides, unless the throwaway lacks ignored files the folder has and the files from before the turn fail in one too. What changed is read from git, never from the calls: the folder's files as
// a tree when the turn began against the tree now, so a change made by a shell line counts as an edit does. Passed: the
// turn ends, with the run drawn as one shell row and its fact. Failed: the model is told once, with the failing output, so
// it fixes it (`harness/turn.ts`). Failed the same way on the tree the turn began with: drawn, not sent back. A check
// whose own files the checkout changed runs with them as HEAD has them too, in a throwaway (`workers/check-files.ts`): a new file
// among them, which HEAD has none of, is not there.
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatMessage, Launch } from './types.js';
import type { EventBus, Stamped } from '../core/events.js';
import { onAbort } from '../core/abort.js';
import { isObject } from '../core/schema.js';
import { frontLook } from '../ui/doing-words.js';
import { redSince, type RedRun } from '../core/red-since.js'; import { outputKey } from '../core/check-words.js';
import { checkJail } from '../workers/shared-checks.js';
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
import { inPlugin } from '../workers/own-files.js';
import { TIMED_OUT } from '../workers/raw-tools.js';

/** The one declared check a turn's end runs, of those that cover its change: one whose scoped form
 *  takes `{tests}` first, then one that names its `covers`, then the first. */
const checkFor = (fit: readonly DeclaredCheck[]): DeclaredCheck | undefined => fit.find(takesTests) ?? fit.find((c) => c.covers !== undefined) ?? fit[0];

/** A run's end: passed or not, what it printed, and what a pass says beside its count. Null where it could not say: no
 *  jail here, or the jail did not start. `stopped`: it met its time limit, so it says nothing of the code. `unrun`: why it
 *  could not be run where it may write what it needs, so its red says nothing of the code either. `lacks`: the ignored
 *  files of the folder its copy had not, by name alone, where the check did not pass in such a copy before the change either. */
export type Ran = { readonly ok: boolean; readonly output: string; readonly note?: string; readonly stopped?: true; readonly unrun?: string; readonly lacks?: readonly string[] };
/** Whether a run ended without a word on the code: neither passed nor failed. */
const silent = (r: Ran): boolean => r.stopped === true || r.unrun !== undefined || r.lacks !== undefined;
/** What a run is made on: the folder as it stands, or `tree`, its files as they were. */
type On = Run & { readonly tree?: string; /** The files as the turn began with them, as a tree; HEAD's where it is not known. */ readonly began?: string; /** When the turn began: an ignored file changed since is the turn's. */ readonly since?: number };
/** `signal` ends a run with its turn. `cache`: where the turn's own lines kept their downloads, so the check reads them
 *  there: a sandboxed line's tool home, named by a temp folder (`scratch.ts scratchEnv`); absent, your own. */
type Run = { readonly signal?: AbortSignal | undefined; readonly cache?: string | undefined };
const cacheOf = ({ cache }: Run): { readonly cache?: string } => (cache === undefined ? {} : { cache });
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

/** The check run in a throwaway of the repo `cwd` is in, which it may write, its output naming `cwd`: a path in it is one
 *  the model can open, and two runs of one failure read the same. */
const lookIn = async (cwd: string, dir: string, command: string, o: Run): Promise<Ran | null> => {
  const prefix = await daemonGit(cwd, ['rev-parse', '--show-prefix']);
  const at = join(dir, prefix.ok ? prefix.value.trim().replace(/\/$/u, '') : ''), ran = ranOf(await lookFirst(at, command, o.signal, checkJail(dir, cacheOf(o))));
  return ran === null ? null : { ...ran, output: ran.output.replaceAll(real(at), cwd).replaceAll(at, cwd) };
};

/** The ignored files and folders of the checkout `cwd` is in that the copy at `dir` has not, by the names git gives them: a
 *  folder ignored whole is one name, and one the check made again there is not missing. Never read, never copied: a
 *  secret stays where you keep it. `but`: those left out on purpose. None where git could not say. */
const lackedAt = async (cwd: string, dir: string, but: readonly string[] = []): Promise<readonly string[]> => {
  const top = await daemonGit(cwd, ['rev-parse', '--show-toplevel']);
  const said = top.ok ? await daemonGit(top.value.trim(), ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--no-empty-directory'], { raw: true }) : top;
  const names = said.ok ? said.value.split('\0').filter((name) => name !== '' && !inPlugin(name) && !but.includes(name)) : [];
  const there = await Promise.all(names.map((name) => tryCatch(() => lstat(join(dir, name)))));
  return names.filter((_, i) => there[i]?.ok !== true);
};

type InCopy = { readonly ran: Ran; /** What the copy had not of the folder's ignored files, where the run is red. */ readonly lacks: readonly string[] };
/** The check run in a throwaway holding `tree`, or why it could not be. */
const treeLook = async (cwd: string, c: DeclaredCheck, tree: Result<string, string>, o: Run): Promise<Result<InCopy, string>> => {
  const head = await daemonGit(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const out = head.ok ? await laidAt(cwd, head.value.trim(), tree) : err(head.error.message);
  if (!out.ok) return out;
  try {
    const ran = await lookIn(cwd, out.value.dir, c.run, o);
    return ran === null ? err('its sandbox did not start') : ok({ ran, lacks: ran.ok ? [] : await lackedAt(cwd, out.value.dir) });
  } finally {
    await out.value.drop();
  }
};

/** **Whether a copy's red may be for want of ignored files**: `lacks`, unless the check passes on `before`, the files from
 *  before the change, in a copy that lacks them too. It needs none of them then, and the red is the change's. */
const inDoubt = async (cwd: string, c: DeclaredCheck, lacks: readonly string[], o: Run & { readonly before: string }): Promise<Pick<Ran, 'lacks'>> => {
  const then = lacks.length === 0 ? null : await treeLook(cwd, c, ok(o.before), o);
  return then === null || (then.ok && then.value.ran.ok) ? {} : { lacks };
};
const HEAD_FILES = 'HEAD^{tree}';

/** What a check's own files are read and run on: those the turn changed (null where git could not say), the folder's files
 *  as a tree, and the run on them as they stand. */
type Pinned = Run & { readonly paths: readonly string[] | null; readonly tree: () => Promise<Result<string, string>>; readonly left: () => Promise<Ran | null> };
/** A run with a check's own files as HEAD has them, its red read beside what its copy lacks (`inDoubt`). */
const pinnedRed = async (cwd: string, c: DeclaredCheck, ran: Ran | null, o: Pinned & { readonly dir: string }): Promise<Ran | null> => {
  if (ran === null || ran.ok || silent(ran)) return ran;
  return { ...ran, ...(await inDoubt(cwd, c, await lackedAt(cwd, o.dir, o.paths ?? []), { ...o, before: HEAD_FILES })) };
};
/** **The check with its own files as HEAD has them**, where the checkout changed one (`workers/check-files.ts`): run as
 *  the checkout stands, then in a throwaway of its files with those laid back as HEAD has them; the user's checkout is
 *  never written. A pass says it ran so; a red is the check's own, said the same way. */
const pinnedLook = async (cwd: string, c: DeclaredCheck, o: Pinned): Promise<Ran | null> => {
  const rowOf = (ran: Ran | null): { readonly name: string; readonly ok: boolean; readonly evidence: string; readonly ran: Ran | null; readonly unrun?: true; readonly timedOut?: true } => ({ name: c.name, ok: ran?.ok === true, evidence: ran?.output ?? '', ran, ...(ran === null || ran.unrun !== undefined ? { unrun: true as const } : {}), ...(ran?.stopped === true ? { timedOut: true as const } : {}) });
  const row = await pinnedCheck({ check: c, cwd, ref: 'HEAD', from: 'HEAD', paths: o.paths, cut: async (head) => laidAt(cwd, head, await o.tree()), asLeft: async () => rowOf(await o.left()) }, async (dir) => rowOf(await pinnedRed(cwd, c, await lookIn(cwd, dir, c.run, o), { ...o, dir })));
  if (!('ran' in row)) return { ok: false, output: '', unrun: row.evidence };
  if (row.ran === null) return null;
  return row.ok ? { ok: true, output: row.evidence, note: row.evidence.split('\n', 1).join('') } : { ...row.ran, ok: false, output: row.evidence };
};

/** The last of a long output, from a line's start: what a failing run's reason carries. */
const TAIL_CHARS = 4000;
/** The part of it each of two runs has, so neither pushes the other out. */
const EACH_CHARS = 1900;
const tailOf = (output: string, chars = TAIL_CHARS): string => {
  if (output.length <= chars) return output.trim();
  const cut = output.slice(-chars);
  return cut.slice(cut.indexOf('\n') + 1).trim();
};

const HERE = 'in your folder, where Briefy lets a check write only ignored build folders';
/** A red in the folder and one in a copy of it that are not the same red, each run's output said. */
const twoReds = (here: Ran, there: Ran): Ran => ({
  ok: false, output: [`The end of what it printed ${HERE}:`, tailOf(here.output, EACH_CHARS), 'The end of what it printed in a copy of your files, where it may write:', tailOf(there.output, EACH_CHARS)].join('\n'),
});
/** **The check on the folder as it stands**, and a red once more where the script may write whatever it does: the folder's
 *  jail refuses writes a project's own script may need, and no word it prints proves that. A pass there is the
 *  answer; red both ways is a red, each run's output said where they differ. But where they differ and the copy lacks
 *  ignored files the check may need (`inDoubt`), the check could not be made here. */
const standing = async (cwd: string, c: DeclaredCheck, tree: () => Promise<Result<string, string>>, o: Run & { readonly before: string }): Promise<Ran | null> => {
  const here = ranOf(await lookFirst(cwd, c.run, o.signal, await shellJail(cwd, o.cache)));
  if (here === null || here.ok || silent(here) || o.signal?.aborted === true) return here;
  const copy = await treeLook(cwd, c, await tree(), o);
  if (!copy.ok) return { ...here, unrun: `it failed ${HERE}, and it could not be run in a copy of your files: ${copy.error}` };
  const there = copy.value.ran;
  if (there.ok) return { ...there, note: `· it passed in a copy of your files; it did not ${HERE}` };
  if (silent(there) || asBefore(here, there, cwd)) return there;
  return { ...twoReds(here, there), ...(await inDoubt(cwd, c, copy.value.lacks, o)) };
};

/** A run as `redSince` reads it: both outputs are held in one form here, so each is keyed as it is held. */
const heldAs = (r: Ran, cwd: string): RedRun => ({ ok: r.ok, evidence: r.output, digest: outputKey(r.output, [cwd]) });
const asBefore = (now: Ran, then: Ran, cwd: string): boolean => redSince(heldAs(now, cwd), heldAs(then, cwd))?.kind === 'before';

/** The paths that differ between trees, or a tree and the checkout, as git names them; null where git could not say. */
const changedIn = async (cwd: string, args: readonly string[]): Promise<readonly string[] | null> => {
  const r = await daemonGit(cwd, ['diff', '-z', '--name-only', '--no-renames', ...args], { raw: true });
  return r.ok ? r.value.split('\0').filter((p) => p !== '') : null;
};

/** The files under a check's own globs git does not track that changed since `since`: the tree of the files leaves out
 *  an ignored one, such as an `.env`, and one from before the turn is the user's own. Read by when the disk last
 *  changed it, which no program sets back. Null where git could not say. */
const leftSince = async (cwd: string, globs: readonly string[], since: number): Promise<readonly string[] | null> => {
  const [top, left] = await Promise.all([daemonGit(cwd, ['rev-parse', '--show-toplevel']), untrackedIn(cwd, undefined)(globs)]);
  if (!top.ok || left === null) return null;
  const changed = await Promise.all(left.map((path) => tryCatch(() => lstat(join(top.value, path)))));
  return left.filter((_, i) => { const at = changed[i]; return at?.ok === true && at.value.ctimeMs >= since; });
};

const jailedRun: Checking['run'] = async (cwd, check, { tree: past, began = HEAD_FILES, since, ...run }) => {
  if (!(await shellJail(cwd)).ok) return null;
  // One tree of the files, new ones too: read for what changed, and laid into the throwaway.
  let read: Promise<Result<string, string>> | undefined;
  const tree = (): Promise<Result<string, string>> => (read ??= past === undefined ? filesNow(cwd) : Promise.resolve(ok(past)));
  const to = async (): Promise<string | null> => { const now = await tree(); return now.ok ? now.value : null; };
  const paths = await ownChangedAt(check, { cwd, from: 'HEAD', to }, async (globs) => {
    const now = await to(), [made, wrote] = now === null ? [null, null] : await Promise.all([changedIn(cwd, ['HEAD', now]), since === undefined ? [] : leftSince(cwd, globs, since)]);
    return made === null || wrote === null ? null : [...new Set([...made, ...wrote])];
  });
  const left = async (): Promise<Ran | null> => {
    if (past === undefined) return standing(cwd, check, tree, { ...run, before: began });
    const ran = await treeLook(cwd, check, ok(past), run);
    return ran.ok ? ran.value.ran : null;
  };
  return paths?.length === 0 ? left() : pinnedLook(cwd, check, { ...run, paths, tree, left });
};

/** The turn's end as it runs for real, jailed. */
export const CHECKING: Checking = { run: jailedRun, files: filesNow };

/** The row's fact: `lint: passed (npm run lint)` — the check by its declared name and how it exited, never a count
 *  read out of what its runner printed. */
export const factOf = (check: Pick<DeclaredCheck, 'name' | 'run'>, ran: Ran): string => `${check.name}: ${endOf(ran)} (${check.run})`;
const endOf = (ran: Ran): string => {
  if (ran.ok) return 'passed';
  if (ran.stopped === true) return 'stopped at its time limit, so this change is not checked';
  if (ran.lacks !== undefined) return 'could not be checked here, so this change is not checked';
  return ran.unrun === undefined ? 'failed' : 'could not run, so this change is not checked';
};
/** The most missing names a row lists; the rest are counted, with the command that lists them. */
const NAMED = 10;
/** Why a run says nothing of the code, on a line of its own. */
const whyOf = ({ unrun, lacks = [] }: Ran): readonly string[] => {
  if (unrun !== undefined) return [unrun];
  const more = lacks.length > NAMED ? `, and ${String(lacks.length - NAMED)} more (git status --ignored lists them)` : '';
  return lacks.length === 0 ? [] : [`it was run in a copy of your files, which does not have the ignored files in your folder: ${lacks.slice(0, NAMED).join(', ')}${more}. It did not pass in such a copy before this change either, so its failure there does not show that the change is wrong`];
};

/** What the model reads when its turn goes on. A red in doubt (`lacks`) is told as one, for it to judge. */
const failedReason = (check: DeclaredCheck, r: Ran): string => {
  const [head, end] = r.lacks === undefined ? ['and it failed:', ['Fix the cause, then finish.']] : ['and could not tell whether the change passes:', [...whyOf(r), 'Those missing files may be the cause, or your change may be. Judge by the output: fix what is yours, then finish.']];
  return [`Briefy ran this project's declared check ${check.name} after your change, ${head}`, `$ ${check.run}`, tailOf(r.output), ...end].join('\n');
};

const commandOf = (input: unknown): string | null => (isObject(input) && typeof input['command'] === 'string' && input['background'] !== true ? input['command'].trim() : null);

/** `due`: what the model is told before its turn may end, or null where it ends. `off`: the turn is over. */
export type TurnCheck = { readonly due: (signal?: AbortSignal) => Promise<string | null>; /** Every declared check that covers the code the turn changed, by name, as last read at its end. */ readonly fitting: () => readonly string[]; readonly off: () => void };
type Watched = { readonly bus: EventBus; readonly turnId: string; readonly cwd: string; readonly checks: Promise<readonly DeclaredCheck[]>; /** How the chat's CLI ran the turn's lines (`providers/two-sessions.ts`). */ readonly launch?: Launch | undefined };

/** **The turn's check**, made as the turn begins. A failure goes back at most once a turn; a run after that is drawn
 *  alone. Any call but one known only to look may write: an agent, a tool of the person's own. A tree is taken while the
 *  model is still answering, so it counts only where no such call began before it was read: with none for the turn's start, the change is read against HEAD and a red is not known to be old. */
export const turnCheck = ({ bus, turnId, cwd, checks, launch }: Watched, checking: Checking = CHECKING): TurnCheck => {
  // Where the turn's lines kept their downloads: Briefy's tool home in the sandbox, your own as you or where none was said.
  const cache = launch === 'sandbox' ? tmpdir() : undefined;
  const lines = new Map<string, string>(), ran = new Map<string, Promise<string | null>>();
  const since = Date.now();
  let writes = 0, sent = false, fit: readonly DeclaredCheck[] = [];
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
    const callId = `${CHECKED_ID}${randomUUID()}`, said = [factOf(check, r), ...whyOf(r), ...(r.ok || r.stopped === true || r.output === '' ? [] : [tailOf(r.output)]), ...(r.note === undefined ? [] : [r.note])].join('\n');
    bus.emit({ type: 'tool.called', turnId, callId, name: 'shell', input: { command: check.run } });
    bus.emit({ type: 'tool.result', turnId, callId, name: 'shell', output: r.ok ? said : { error: said, ...(silent(r) ? { stopped: true } : {}) }, ms });
  };
  /** The check the turn's end owes for the code it changed, and the folder's tree it is owed on: none where that check
   *  already ran on this very tree. */
  const owed = async (): Promise<{ readonly check: DeclaredCheck; readonly tree: string } | null> => {
    const all = writes === 0 ? [] : await declared;
    const now = all.length === 0 ? err('') : await checking.files(cwd);
    if (!now.ok) return null;
    const tree = now.value, code = (await changedIn(cwd, ['--relative', (await began) ?? 'HEAD', tree]) ?? []).filter(isCode);
    fit = code.length === 0 ? [] : all.filter((c) => covered(c, code));
    const check = checkFor(fit);
    return check === undefined || (await ran.get(check.run.trim())) === tree ? null : { check, tree };
  };
  /** Whether the check was red the same way on the files the turn began with, read by running it there. */
  const redBefore = async (check: DeclaredCheck, now: Ran, signal: AbortSignal | undefined): Promise<boolean> => {
    const tree = await began, then = tree === null ? null : await checking.run(cwd, check, { tree, signal, cache });
    return then !== null && !silent(then) && asBefore(now, then, cwd);
  };
  /** The run drawn, and the reason the turn goes on with, or null where it ends. */
  const ended = (due: { readonly check: DeclaredCheck; readonly tree: string }, now: Ran, o: { readonly before: boolean; readonly ms: number }): string | null => {
    ran.set(due.check.run.trim(), Promise.resolve(due.tree));
    drawn(due.check, { ...now, ...(o.before ? { note: '· it failed before this turn’s change too, so it is not sent back' } : {}) }, o.ms);
    if (now.ok || (silent(now) && now.lacks === undefined) || sent || o.before) return null;
    sent = true;
    return failedReason(due.check, now);
  };
  /** The check run on the folder as the turn leaves it. */
  const checked = async (check: DeclaredCheck, signal: AbortSignal | undefined): Promise<Ran | null> => {
    const tree = await began;
    return checking.run(cwd, check, { since, signal, cache, ...(tree === null ? {} : { began: tree }) });
  };
  const settled = async (signal: AbortSignal | undefined): Promise<string | null> => {
    const over = (): boolean => signal?.aborted === true;
    const due = await owed(), started = performance.now();
    const now = due === null || over() ? null : await checked(due.check, signal);
    // A turn the person stopped while its check ran is over: nothing more is run for it, or said on it.
    if (due === null || now === null || over()) return null;
    const before = !now.ok && !silent(now) && !sent && (await redBefore(due.check, now, signal));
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
    fitting: () => fit.map((c) => c.name),
    off: bus.subscribe(heard),
  };
};

/** What a turn's end reads: the check it owes, and the receipt of what its code was checked by (`harness/turn-checked.ts`). */
export type TurnEnd = Pick<TurnCheck, 'off'> & { readonly take: () => Receipt; /** What the model is told before its turn may end: nothing where it ends. */ readonly due: (signal?: AbortSignal) => Promise<readonly ChatMessage[]> };
/** Both, on one reading of the folder's declared checks; a turn in no folder owes no check. */
export const turnEnd = ({ bus, turnId, cwd, filed, launch }: { readonly bus: EventBus; readonly turnId: string; readonly cwd?: string; readonly filed?: () => boolean; readonly launch?: Launch }): TurnEnd => {
  const checks = cwd === undefined ? undefined : declaredChecks(cwd, 'HEAD').then((d) => d.checks), receipt = receiptWatch({ bus, turnId, cwd, checks, filed });
  const check = cwd === undefined || checks === undefined ? null : turnCheck({ bus, turnId, cwd, checks, launch });
  const take = (): Receipt => { const r = receipt.take(); return { ...r, unchecked: (check?.fitting() ?? []).filter((name) => !r.ran.some((c) => c.name === name)) }; };
  return { take, due: async (signal) => { const reason = await check?.due(signal); return typeof reason === 'string' ? [{ role: 'user', content: reason }] : []; }, off: () => { receipt.off(); check?.off(); } };
};
