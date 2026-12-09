// What a task's verification runs of each check, and how a check killed at its cap is said (2026-10-14: at load 64 to 85
// the whole-repo forms hit their caps and refused #188 and #190, whose own tests, lint and types passed in 15 s and
// 41 s). Tasks and merges with a validated baseline use the same scoped selection (`checks.ts scopedRun`).
// A check killed at its cap proved nothing either way: it timed out, it did not fail (`recourse.ts`).
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { attempt } from '../core/result.js';
import { covered, fitOf, scopedRun, scopedWith, takesTests, widerRun, type DeclaredCheck, type Form } from './checks.js';
import { withCase, withFiles } from './red-alone.js';
import { cutClean, noted, steadied, TEST_FILE, timeoutsAlone, type Alone } from './steady.js';
import type { Check, Verification } from './verify.js';
import { startupError } from './throw-probe.js';
import type { CheckExecution } from '../core/events.js';

/** **A check killed at its cap timed out; it did not fail** — unless it named a failure first: that is a red, and the
 *  files it never finished are unproved (`steady.ts cutClean`). Never prefixed `TIMED_OUT`, so every reader of those words is as strict. */
export type CheckStatus = 'passed' | 'failed' | 'timed out' | 'not checked';
export const statusOf = (c: Check): CheckStatus => {
  if (c.notChecked === true) return 'not checked';
  if (c.ok) return 'passed';
  return c.timedOut === true && cutClean(c) ? 'timed out' : 'failed';
};

const TIMED_OUT = 'timed out, not failed — ';
/** What a check that only ran past its time is said as, where its verdict is read: unknown, and who decides it. */
export const QUEUE_DECIDES = "timed out, not failed; the merge queue's full run decides it";
export const GOAL_TESTS_COVERED = 'nothing left uncovered — task test runs passed';
export const QUEUE_TESTS = 'the merge queue runs the whole test suite';
/** A timed-out check as the verdict says it: those words first. After the re-runs, whose own reading of a check stopped
 *  at its time (`steady.ts`) is the evidence `failedBy` wrote. */
/** Whether a verdict's red checks only ran past their time: none failed, so none vouches either way (front-door E5). */
export const timedOutOnly = (checks: readonly { readonly ok: boolean; readonly evidence: string }[]): boolean => {
  const red = checks.filter((c) => !c.ok);
  return red.length > 0 && red.every(ranPastItsTime);
};
/** One red check that only ran past its time, as the verdict said it: it failed nothing, and it passed nothing. */
export const ranPastItsTime = (c: { readonly ok: boolean; readonly evidence: string }): boolean => !c.ok && c.evidence.startsWith(TIMED_OUT);
export const saidTimedOut = (c: Check): Check => (statusOf(c) === 'timed out' && !c.evidence.startsWith(TIMED_OUT) ? { ...c, evidence: `${TIMED_OUT}${c.evidence}` } : c);

/** Refused by timeouts alone, each timed out on its full form, with a scoped check that passed: something failed to
 *  finish, nothing failed, and the work's own checks proved it — the verdict says so (`Verification.timedOut`). Per
 *  check: one whose own scoped pass timed out was proved by nothing, and a passing lint never stands for a test that
 *  timed out — that timeout refuses as any failure does, as it does where no scoped check passed. A cap kill that named a
 *  failure counts here too: no pick says what it left unrun, and its card names it (`recourse.ts timedOut`). */
const onlyTimedOut = (checks: readonly Check[]): { readonly timedOut?: true } => {
  const scopedPassed = checks.some((c) => c.scoped === true && c.ok && c.ungated !== true);
  const failing = checks.filter((c) => !c.ok);
  return scopedPassed && failing.length > 0 && failing.every((c) => c.timedOut === true && c.notChecked !== true && c.scoped !== true) ? { timedOut: true } : {};
};
/** **Late alone**: red only by running past its time, before it named a failing file — the owner's to run again or take
 *  (`recourse.ts`: "Timeouts alone are no failure to judge"), never a failure the judge may end a task on. */
export const lateAlone = (c: Check): boolean => c.timedOut === true && (c.failing ?? []).length === 0;
/** **The verdict's timed-out mark beside the task's own checks** (`Verification.own`): one of theirs red never lets
 *  full-auto take the work over timeouts, so the work holds for the owner instead (the read of the third build). */
export const timedOutBeside = (checks: readonly Check[], own: readonly Check[]): { readonly timedOut?: true } => (own.every((c) => c.ok) ? onlyTimedOut(checks) : {});

/** **What a scoped form checks**: the paths the task changed since its base that are still on the disk — a deleted file
 *  is nothing to lint — or null where nothing is scoped: no base recorded, a diff git could not read, a full gate. */
export const scopeOf = async (o: { readonly cwd: string; readonly base: string; readonly full?: true | undefined }, changedIn: (cwd: string, range: string) => Promise<readonly string[] | null>): Promise<readonly string[] | null> => {
  if (o.full === true || o.base === '') return null;
  const changed = await changedIn(o.cwd, `${o.base}..HEAD`);
  return changed === null ? null : changed.filter(existsIn(o.cwd));
};

/** Whether a path is on the disk of the checkout at `cwd`. */
export const existsIn = (cwd: string) => (path: string): boolean => existsSync(join(cwd, path));

/** **Every path the task touched** since its base, as `touchedIn` reads it — a deleted one and both names of a renamed
 *  one among them, which `scopeOf` leaves out as nothing to hand a runner. Null where nothing is scoped (`scopeOf`).
 *  What `checks.ts covered` asks of a check's `covers`. */
export const touchedOf = (o: { readonly cwd: string; readonly base: string; readonly full?: true | undefined }, touchedIn: (cwd: string, range: string) => Promise<readonly string[] | null>): Promise<readonly string[] | null> =>
  o.full === true || o.base === '' ? Promise.resolve(null) : touchedIn(o.cwd, `${o.base}..HEAD`);

export const NOT_APPLICABLE = 'not applicable — ';
const UNCOVERED = 'the task changed no file this check covers';

/** A check not run, and vouching for nothing (`ungated`): the task changed nothing it covers, or no file its scoped
 *  form fits. */
const notApplicable = (c: DeclaredCheck, touched: readonly string[] | null): Check => {
  const of = c.of === undefined ? '' : `${c.of.join(' · ')} `;
  const none = takesTests(c) ? `no test of a changed ${of}file to run` : `no changed ${of}file to check`;
  const why = covered(c, touched) ? none : UNCOVERED;
  return { name: c.name, ok: true, ungated: true, evidence: `${NOT_APPLICABLE}${why}; the merge gate runs \`${c.run}\`` };
};

/** **A rule's check (M12) is not run where the task changed no file**: it declares no `covers`, so it covers every file
 *  (`checks.ts covered`), and like any check vouches for nothing unrun. No merge gate runs a rule. Null where it runs. */
export const ruleUncovered = (c: DeclaredCheck & { readonly rule: string }, touched: readonly string[] | null): Check | null =>
  covered(c, touched) ? null : { name: c.name, ok: true, ungated: true, evidence: `${NOT_APPLICABLE}${UNCOVERED}`, ...(c.rule === '' ? {} : { rule: c.rule }) };

/** Its scoped form's files, said after what the check printed — never before it: a flaky check's evidence begins with its own words (`steady.ts`). */
const scopedTo = (c: Check, files: readonly string[]): Check => (files.length === 0 ? c : { ...c, scoped: true, evidence: `${c.evidence}\n· scoped to ${String(files.length)} changed file${files.length === 1 ? '' : 's'}` });

/** The command a check runs here: its full form without a validated scope (`full`), else what `scopedRun` gives for `scope`,
 *  the tests it picks read off the checkout at `cwd`. */
export const formOf = (c: DeclaredCheck, o: { readonly cwd: string; readonly scope: readonly string[] | null; readonly touched?: readonly string[] | null; readonly full?: true | undefined }): Form | null => {
  if (o.full === true) return { run: c.run, files: [] };
  const touched = o.touched ?? null;
  // A task that changed nothing the check covers — nothing at all, least of all — runs no such check.
  if (!covered(c, touched)) return null;
  const form = scopedRun(c, o.scope, existsIn(o.cwd));
  // A covered change no scoped form can take, a deleted file or a config, is the check's full form — only where the
  // caller said what was touched: the progress watch gives no `touched`, and its full form after every write is the
  // whole suite (`progress.ts measure`).
  const whole = form === null && o.touched !== undefined && c.covers !== undefined && c.scoped !== undefined && o.scope !== null && fitOf(c, o.scope).length === 0;
  return whole ? { run: c.run, files: [] } : form;
};

type Selection = { readonly picked: readonly string[]; readonly left: number; readonly leftOut?: readonly string[] };
const selectedJson = (text: string): unknown => {
  const line = text.split('\n').findLast((l) => l.startsWith('[') || l.startsWith('{'));
  if (line === undefined) return null;
  const parsed = attempt((): unknown => JSON.parse(line));
  return parsed.ok ? parsed.value : null;
};
const candidate = (value: unknown): { readonly picked: readonly unknown[]; readonly left: unknown; readonly leftOut?: unknown } | null => {
  if (Array.isArray(value)) return { picked: value, left: 0 };
  if (typeof value !== 'object' || value === null || !('picked' in value) || !('left' in value)) return null;
  return Array.isArray(value.picked) ? { picked: value.picked, left: value.left, ...('leftOut' in value ? { leftOut: value.leftOut } : {}) } : null;
};
const omittedPaths = (selected: NonNullable<ReturnType<typeof candidate>>, inside: (f: unknown) => f is string): readonly string[] | null | undefined => {
  if (selected.leftOut === undefined) return undefined;
  if (!Array.isArray(selected.leftOut) || !selected.leftOut.every(inside)) return null;
  const files = [...new Set<string>(selected.leftOut)];
  return files.length === selected.left && !files.some((file) => selected.picked.includes(file)) ? files : null;
};
/** The test files a `select` command printed and any reachable files its budget omitted. Older selectors return an
 *  array, meaning no known omission. Every path must still be inside this checkout. */
export const pickedBy = (said: Check, exists: (path: string) => boolean): Selection | null => {
  if (!said.ok || said.ungated === true) return null;
  const selected = candidate(selectedJson(said.evidence));
  if (selected === null || typeof selected.left !== 'number' || !Number.isSafeInteger(selected.left) || selected.left < 0) return null;
  const inside = (f: unknown): f is string => typeof f === 'string' && f !== '' && !isAbsolute(f) && !f.split('/').includes('..') && exists(f);
  if (!selected.picked.every(inside)) return null;
  const leftOut = omittedPaths(selected, inside);
  return leftOut === null ? null : { picked: [...new Set<string>(selected.picked)], left: selected.left, ...(leftOut === undefined ? {} : { leftOut }) };
};

/** **One selection of a test check's files**: `select` owns the complete set, including tests beside changed files,
 *  and its time budget. Adding `form`'s files afterward would bypass that budget (S242). Tasks and goals keep their
 *  budgeted selection before the merge queue's full run. */
type PlannedForm = Form & { readonly reason?: string; readonly error?: string; readonly notChecked?: true; readonly leftOut?: readonly string[] };
const selectsTests = (c: DeclaredCheck, fit: readonly string[]): c is DeclaredCheck & { readonly select: string; readonly scoped: string } =>
  c.select !== undefined && c.scoped !== undefined && takesTests(c) && fit.length > 0;
const omitted = (left: number): string =>
  `near budget omitted ${String(left)} reachable test file${left === 1 ? '' : 's'}; ${QUEUE_TESTS}`;
const budgeted = (c: DeclaredCheck & { readonly scoped: string }, selection: Selection, goalTests?: true): PlannedForm | null => {
  if (selection.picked.length === 0) return selection.left === 0 && goalTests !== true ? null : { run: '', files: [], leftOut: selection.leftOut ?? [], error: `${selection.left > 0 ? `${omitted(selection.left)}; ` : ''}no test files fit the near budget` };
  const form = { ...scopedWith(c.scoped, selection.picked), leftOut: selection.leftOut ?? [] };
  return selection.left > 0 ? { ...form, reason: omitted(selection.left) } : form;
};
const selectionError = (command: string, said: Check): string => {
  const exit = said.exit === undefined ? 'unavailable' : said.exit === null ? 'unavailable (no exit code)' : String(said.exit);
  const first = said.firstError ?? said.evidence.split('\n').find((line) => line.trim() !== '') ?? 'unavailable (no output)';
  return `select \`${command}\`; exit: ${exit}; first error line: ${first}`;
};
const selectedForm = async (c: DeclaredCheck, form: Form | null, o: Planning): Promise<PlannedForm | null> => {
  const fit = o.scope === null ? [] : fitOf(c, o.scope);
  if (!selectsTests(c, fit)) return form;
  const command = scopedWith(c.select, fit).run;
  const said = await o.select(command);
  const selection = pickedBy(said, existsIn(o.cwd));
  // Briefy's own selection failing is no red of the project's: the declared check runs in its full form instead.
  if (selection === null) return { run: c.run, files: [], reason: `test selection failed, so the full declared check ran; ${selectionError(command, said)}` };
  return budgeted(c, selection, o.goalTests);
};

type Planning = Parameters<typeof formOf>[1] & { readonly select: (line: string) => Promise<Check>; readonly goalTests?: true };

/** **What a check runs for this task**: a declared `select` owns the files and budget. */
export const planned = async (c: DeclaredCheck, o: Planning): Promise<PlannedForm | null> => {
  const form = formOf(c, o);
  return o.full === true || !covered(c, o.touched ?? null) ? form : selectedForm(c, form, o);
};

/** A check's second pass for this task: none at the merge gate, and none where a `select` made the one selection. */
export const widerFor = (c: DeclaredCheck, scope: readonly string[] | null, full?: true): ReturnType<typeof widerRun> => (full === true || (c.select !== undefined && takesTests(c)) ? null : widerRun(c, scope));

/** **The test files the work itself wrote**, as the check's scoped form runs them and nothing else — or, for a check
 *  that declares none, its own command with them named, as a red file runs alone (`red-alone.ts withFiles`): what the
 *  mutants and the race's cross-runs run (`mutants.ts`, `race-cross.ts`), never the near set again. Null where the work wrote
 *  none — its ordinary run stands without that extra proof. */
export const ownForm = (c: DeclaredCheck, written: readonly string[] | null, exists: (path: string) => boolean): Form | null => {
  const files = fitOf(c, written ?? []).filter((path) => TEST_FILE.test(path) && exists(path));
  if (files.length === 0) return null;
  return c.scoped === undefined ? { run: withFiles(c.run, files), files } : scopedWith(c.scoped, files);
};

/** Less than this left of a check's time, and its wider pass is not started: it could only be killed. */
const NO_TIME_MS = 1000;
const WARNING = 'warning: ';
/** A first pass that held, its wider pass said after it — a warning where the wider pass could not finish, whose
 *  evidence begins `warning: `, as every warning's does (`verifierPrompt` cuts it). */
const heldWith = (first: Check, note: string): Check => ({ ...first, evidence: `${first.evidence}\n· related: ${note}` });
const heldWarned = (first: Check, why: string): Check => ({ ...first, ok: true, warning: true, evidence: `${WARNING}${why}; the first pass held:\n${first.evidence}` });
/** **A check, or its wider pass, killed at its cap**, as the verdict said it (`ranPastItsTime`, `heldWarned`) — never a
 *  case's own `Test timed out in 20000ms` that a steady re-run quotes in a passing check's warning (#2406, #2412, #2500
 *  on 2026-10-28: each landed green, and each was counted as a test check timed out). */
export const cutAtCap = (c: { readonly ok: boolean; readonly evidence: string; readonly timedOut?: boolean | undefined }): boolean => (!c.ok && c.timedOut === true) || ranPastItsTime(c) || c.evidence.startsWith(`${WARNING}${TIMED_OUT}`);

/** `touched`: every path the task touched (`touchedOf`). `run`'s `keep`: the per-file times the run prints are
 *  kept for the check's `select` to cost files by (`test-near.ts keepDurations`). */
type Passes = { readonly run: (line: string, ms?: number, keep?: true) => Promise<Check>; readonly touched?: readonly string[] | null; readonly wider: ReturnType<typeof widerRun>; readonly ms: number; /** The goal's final test selection runs once on its remaining files. */ readonly once?: true };
const reachedOnTimeout = (c: Check | null, files: readonly string[]): Check | null =>
  c?.timedOut === true && files.length > 0 ? { ...c, evidence: `${c.evidence}\n· reached test files: ${files.join(', ')}` } : c;
/** A selection that failed: red, its words for the caller, and `unrun` — it ran no test, so no failing file to probe. */
const unselected = (c: DeclaredCheck, error: string, notChecked?: true): Check => ({ name: c.name, ok: false, unrun: true, evidence: error, ...(notChecked === true ? { notChecked } : {}) });
const onceRun = async (c: DeclaredCheck, form: PlannedForm | null, o: Passes, go: { readonly run: Passes['run']; readonly alone: Alone }): Promise<Check> => {
  if (form?.error !== undefined) return unselected(c, form.error, form.notChecked);
  const first = form === null ? null : scopedTo(saidTimedOut(await timeoutsAlone({ first: await go.run(form.run), again: () => go.run(form.run), alone: go.alone })), form.files);
  return toldWhy(reachedOnTimeout(first, form?.files ?? []), form?.reason) ?? notApplicable(c, o.touched ?? null);
};
const steadyCheck = async (c: DeclaredCheck, form: PlannedForm | null, o: Passes, go: { readonly run: Passes['run']; readonly alone: Alone; readonly left: () => number }): Promise<Check> => {
  const first = form === null ? null : scopedTo(saidTimedOut(await steadied({ first: await go.run(form.run), again: () => go.run(form.run), alone: go.alone })), form.files);
  const told = toldWhy(first, form?.reason);
  if (told !== null && !told.ok) return told;
  if (o.wider === null) return told ?? notApplicable(c, o.touched ?? null);
  return widerPass(told, o.wider, { ...o, run: go.run, alone: go.alone }, go.left);
};

/** A check's own passes, steadied: a red run once more, a green one as it stands (`steady.ts`). */
const steadyRun = async (line: string, o: Pick<Passes, 'run'> & { readonly alone: Alone }, ms?: number): Promise<Check> => {
  const once = await o.run(line, ms);
  return once.ok ? once : steadied({ first: once, again: () => o.run(line, ms), alone: o.alone });
};
const toldWhy = (check: Check | null, reason?: string): Check | null =>
  check === null || reason === undefined ? check : { ...check, evidence: `${check.evidence}\n· ${reason}` };

/** What a cut run named as failing before it was cut, in words; '' for none. */
const namedBeforeCut = ({ failing = [] }: Check): string => (failing.length === 0 ? '' : `; it named ${failing.join(', ')} as failing, and not all of it ran`);
/** The wider pass `r` said with `first`, the scoped pass — null where it had nothing to run — and `held`, that pass
 *  where it vouches for something. */
const saidWith = (r: Check, first: Check | null, held: Check | null, files: readonly string[]): Check => {
  if (r.ungated === true) return first === null ? r : heldWith(first, 'ran nothing');
  if (held === null) return scopedTo(saidTimedOut(r), files);
  if (r.ok) return heldWith(r.warning === true ? { ...held, warning: true, evidence: `${r.evidence}\n· first pass:\n${held.evidence}` } : held, `passed on ${String(files.length)} changed file${files.length === 1 ? '' : 's'}`);
  return r.timedOut === true ? heldWarned(held, `timed out, not failed — the related pass ran past the rest of the check’s time${namedBeforeCut(r)}`) : scopedTo(r, files);
};

/** The wider pass after `first`, in the time `left` of the check. */
const widerPass = async (first: Check | null, wider: NonNullable<Passes['wider']>, o: Passes & { readonly alone: Alone }, left: () => number): Promise<Check> => {
  // A first pass that ran nothing vouches for nothing: the wider pass is all there is.
  const held = first !== null && first.ungated !== true ? first : null;
  if (held !== null && left() < NO_TIME_MS) return heldWarned(held, 'the related pass had no time left to run');
  return saidWith(await steadyRun(wider.run, o, Math.max(NO_TIME_MS, left())), first, held, wider.files);
};

/** **One check, as a task's verification runs it**: its scoped form, run until steady where the work touched it
 *  (`steady.ts`), a timeout said as one, and the files it was scoped to; then, where that held or had nothing to run,
 *  its `wider` form for what is left of the check's time `ms` (2026-10-14: #195 broke parking.test.ts, which only
 *  `vitest related` follows the imports to). A wider pass that fails refuses; one cut at the cap after a first pass that
 *  held is a warning, timed out and not failed, never a refusal; one that ran nothing adds nothing. A test file red in
 *  some of either pass's runs runs alone by the check's own command before it goes back to the worker (S176). */
const stableScopedCheck = async (c: DeclaredCheck, form: PlannedForm | null, o: Passes): Promise<Check> => {
  let used = 0;
  // A test check that selects its files keeps what each took in the jail, for the next selection to cost it by (S261):
  // never from a run of one case, whose file time is that case's alone.
  const keeps = c.select !== undefined && takesTests(c);
  const counted: Passes['run'] = async (line, ms, keep) => {
    const ran = await o.run(line, ms, keep);
    used += ran.ranMs ?? 0;
    return ran;
  };
  const run: Passes['run'] = (line, ms) => counted(line, ms, keeps ? true : undefined);
  const alone: Alone = (file, name) => {
    // A scoped form is the direct runner; a full form may select nearby tests again (this repo's test:near).
    const line = c.scoped === undefined ? withFiles(c.run, [file]) : scopedWith(c.scoped, [file]).run;
    return name !== undefined && /\b(?:vitest|jest)(?:\/|\.|\s)/u.test(line) ? counted(withCase(line, name)) : run(line);
  };
  if (o.once === true) return onceRun(c, form, o, { run, alone });
  if (form?.error !== undefined) return unselected(c, form.error, form.notChecked);
  return steadyCheck(c, form, o, { run, alone, left: () => o.ms - used });
};

/** The selected files ride on the check to its `task.verified` (`verified-check.ts`). */
export const scopedCheck = async (c: DeclaredCheck, form: PlannedForm | null, o: Passes): Promise<Check> => {
  const execution: CheckExecution = { ran: [], setupFailed: [], leftOut: [...form?.leftOut ?? []] };
  const run: Passes['run'] = async (...args) => {
    const result = await o.run(...args);
    execution.ran.push(...result.execution?.ran ?? []);
    execution.setupFailed.push(...result.execution?.setupFailed ?? []);
    if (takesTests(c) && !result.ok && execution.ran.length === 0 && startupError(result.evidence) !== null && form !== null) execution.setupFailed.push(...form.files);
    return result;
  };
  const ran = await stableScopedCheck(c, form, { ...o, run });
  const files = c.select !== undefined && takesTests(c) && form !== null && form.error === undefined ? form.files : [];
  return { ...ran, ...(files.length === 0 ? {} : { picked: ran.picked ?? files }), execution: {
    ran: [...new Set(execution.ran)], setupFailed: [...new Set(execution.setupFailed)], leftOut: execution.leftOut,
  } };
};

/** A red of the goal's test subset, which Briefy picked: a note on the goal's line, never its red (owner, 2026-12-05). */
export const SUBSET_NOTE = 'the goal’s test subset Briefy picked went red; the merge’s full run decides';
/** A red of a test check that ran the goal's subset (`scoped`) is a note: the merge's full run decides. One that ran the
 *  declared full form — the scope unread, or the selection failed — stays red. */
const subsetRed = (c: Check): boolean => c.tests === true && c.scoped === true && !c.ok;
export const subsetNoted = (v: Verification): { readonly ran: readonly Check[]; readonly note: string } => {
  if (!v.checks.some(subsetRed)) return { ran: v.checks, note: '' };
  return { ran: v.checks.map((c) => (subsetRed(c) ? noted(c, SUBSET_NOTE) : c)), note: `note: ${SUBSET_NOTE}` };
};
