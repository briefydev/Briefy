// Publish an observation of the gate's saved full run. This never executes a check or an isolation run.
// Usage: bun scripts/gate-verdict.mts <gate-state-directory> <full-tree-hash>
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { err, ok, tryCatch, type Result } from '../src/core/result.js';
import { EVIDENCE_CHARS } from '../src/harness/main-watch.js';
import { redLinesOf } from '../src/harness/red-alone.js';
import type { SlowVerdict } from '../src/harness/slow-checks.js';
import { clipWords } from '../src/ui/paint/lay.js';

type Body = Omit<SlowVerdict, 'path'>;
const QUIET = /^gate: waited \d+s for load [\d.]+ below half of \d+ cores$/mu;
const TIMEOUT = 'no rerun alone';
const TEST = /\.test\.[cm]?[jt]sx?$/u;
const EVAL = /^e\d+[a-z]*$/u;
/** One failure line at most this long: an error's message can run a page. */
const LINE_CHARS = 240;
const words = (text: string): string[] => text.trim().split(/\s+/u).filter(Boolean);
const readable = (path: string): Promise<Result<string, Error>> => tryCatch(() => readFile(path, 'utf8'));

/** The old red record alone is insufficient: a quiet timeout also leaves its failures on that record. Confirmed, the
 *  isolation runs' own output. */
const testsConfirmed = async (log: string, text: string, names: readonly string[]): Promise<Result<string, string>> => {
  if (names.length === 0) return ok('');
  if (!QUIET.test(text) || text.includes(TIMEOUT)) return err('Test isolation did not reach a quiet machine');
  const confirmed = words(/^gate: still red alone \(.+\.alone\): (.+)$/mu.exec(text)?.[1] ?? '');
  const [alone, still] = await Promise.all([readable(`${log}.alone`), readable(`${log}.still`)]);
  if (!alone.ok) return err(alone.error.message);
  if (!still.ok) return err(still.error.message);
  return names.every((name) => confirmed.includes(name) && words(still.value).includes(name))
    ? ok(alone.value) : err('Saved test failures do not match completed isolation');
};

/** Confirmed, each eval's own last words, as `evals.sh` says them again at its foot. */
const evalsConfirmed = async (log: string, text: string, names: readonly string[]): Promise<Result<readonly string[], string>> => {
  if (names.length === 0) return ok([]);
  if (!QUIET.test(text) || text.includes(TIMEOUT)) return err('Eval isolation did not reach a quiet machine');
  const failed = words(/^failed: (.+)$/mu.exec(text)?.[1] ?? '');
  if (!names.every((name) => failed.includes(name))) return err('Saved eval failures do not match the failed CI set');
  // evals_alone writes each log before returning the names still red; the saved record proves it finished.
  const logs = await Promise.all(names.map(async (name) => ({ name, read: await readable(`${log}.evals.${name}`) })));
  const problems = logs.flatMap(({ read }) => read.ok ? [] : [read.error.message]);
  if (problems.length > 0) return err(problems.join('; '));
  return ok(logs.flatMap(({ name, read }) => read.ok ? [`${name}: ${(read.value.trimEnd().split('\n').at(-1) ?? '').replace(/ · samples → .*/u, '')}`] : []));
};

/** Past every failure line it can leave out, the head itself is cut, and says so: a run red on forty evals names forty
 *  host logs. */
const capped = (text: string): string => {
  if (text.length <= EVIDENCE_CHARS) return text;
  const notice = `\n… clipped to fit the heal's brief at ${String(EVIDENCE_CHARS)} characters; only the host logs hold it whole`;
  return `${text.slice(0, EVIDENCE_CHARS - notice.length).trimEnd()}${notice}`;
};

/** The logs' own lines after `head` under `title`, fitted to what the heal's brief keeps (`main-watch.ts
 *  EVIDENCE_CHARS`, S263): the heal cannot read a host log, so what is left out is said, never silently dropped. A FAIL
 *  line keeps the error and place under it, or goes with them. */
const fitted = (head: string, title: string, said: readonly string[]): string => {
  if (said.length === 0) return capped(head);
  const lines = said.map((line) => clipWords(line, LINE_CHARS));
  const at = (n: number): string => {
    const cut = lines.slice(0, n).filter((line, i) => line !== said[i]).length;
    const clipped = [...(n < lines.length ? [`${String(lines.length - n)} more line(s) left out`] : []), ...(cut > 0 ? [`${String(cut)} cut short at …`] : [])];
    const notice = clipped.length === 0 ? [] : [`… clipped to fit the heal's brief: ${clipped.join(', ')}; only the host logs hold them whole`];
    return [head, title, ...lines.slice(0, n), ...notice].join('\n');
  };
  // From the top down: one line short of all of them carries a notice the whole set does not.
  let n = lines.length;
  while (n > 0 && (at(n).length > EVIDENCE_CHARS || lines[n]?.startsWith(' ') === true)) n -= 1;
  return capped(at(n));
};

/** What isolation confirmed, and the failures it said, for `fitted`. */
type Proof = { readonly confirmed: string; readonly said: readonly string[] };
const redEvidence = async (log: string, check: string, evals: string, tail: string): Promise<Result<Proof, string>> => {
  const failures = words(tail.split(' (')[0] ?? '');
  const tests = failures.filter((name) => TEST.test(name));
  const redEvals = failures.filter((name) => EVAL.test(name));
  if (failures.length === 0 || tests.length + redEvals.length !== failures.length) return err('Full red lacks named, isolated test or eval failures');
  const [tested, evaluated] = await Promise.all([testsConfirmed(log, check, tests), evalsConfirmed(log, evals, redEvals)]);
  if (!tested.ok || !evaluated.ok) {
    const problems = [...(tested.ok ? [] : [tested.error]), ...(evaluated.ok ? [] : [evaluated.error])];
    return err(`Full red lacks completed isolation evidence: ${problems.join('; ')}`);
  }
  const logs = [...(tests.length > 0 ? [`${log}.alone`, `${log}.still`] : []), ...redEvals.map((name) => `${log}.evals.${name}`)];
  return ok({ confirmed: `Isolation confirmed: ${failures.join(' ')}\nIsolation logs: ${logs.join(', ')}`, said: [...redLinesOf(tested.value), ...evaluated.value] });
};

const savedRecord = async (state: string, tree: string): Promise<string | null> => {
  const full = await readable(join(state, 'full'));
  if (!full.ok) {
    if ('code' in full.error && full.error.code === 'ENOENT') return null;
    throw full.error;
  }
  return full.value.split('\n').find((line) => line.startsWith(`${tree} `)) ?? null;
};

/** A killed run is red without completed isolation or later eval logs. Its own log names unfinished files, not
 *  failing assertions: carry that evidence, fitted like any red's, without claiming those files failed alone. */
const signalVerdict = async (tree: string, record: string): Promise<Body | null> => {
  const killed = / red check killed by signal ([1-9]\d*) \((.+)\)$/u.exec(record);
  if (killed === null) return null;
  const path = killed[2] ?? '';
  const summary = `Saved full result: ${record}\nLogs: ${path}`;
  const pending = (why: string): Body => ({ name: 'full', tree, status: 'pending', evidence: `${why}\n${summary}` });
  const log = await readable(path);
  if (!log.ok) return pending(`Signal result log unavailable: ${log.error.message}`);
  const signal = `gate: check killed by signal ${killed[1] ?? ''}`;
  const title = 'gate: test files started but unfinished (as shown in log):';
  const at = log.value.lastIndexOf(`${signal}\n${title}`);
  const files = at < 0 ? '' : log.value.slice(at + signal.length + 1 + title.length).trim();
  if (files === '') return pending('Signal result log lacks unfinished-file evidence');
  return { name: 'full', tree, status: 'red', evidence: fitted(`${summary}\n${signal}`, title, files.split('\n')) };
};

const savedVerdict = async (state: string, tree: string): Promise<Body> => {
  const pending = (evidence: string): Body => ({ name: 'full', tree, status: 'pending', evidence });
  const record = await savedRecord(state, tree);
  if (record === null) return pending('No saved full result for this tree');
  const parsed = /^\S+ ([0-9a-f]{7,64}) \d{4}-\d\d-\d\d \d\d:\d\d (green|red)(?: (.*))?$/u.exec(record);
  if (parsed === null) return pending(`Unreadable saved full result: ${record}`);
  const signalled = parsed[2] === 'red' ? await signalVerdict(tree, record) : null;
  if (signalled !== null) return signalled;
  const log = join(state, 'logs', `full-${parsed[1]}.log`);
  const evidence = `Saved full result: ${record}\nLogs: ${log}, ${log}.evals`;
  const [check, evals] = await Promise.all([readable(log), readable(`${log}.evals`)]);
  if (!check.ok || !evals.ok) {
    const problems = [check, evals].flatMap((read) => read.ok ? [] : [read.error.message]);
    return pending(`Full result log unavailable: ${problems.join('; ')}\n${evidence}`);
  }
  if (parsed[2] === 'green') return { name: 'full', tree, status: 'green', evidence };
  const proof = await redEvidence(log, check.value, evals.value, parsed[3] ?? '');
  return proof.ok ? { name: 'full', tree, status: 'red', evidence: fitted(`${evidence}\n${proof.value.confirmed}`, 'Failures, as the isolation logs say them:', proof.value.said) }
    : pending(`${proof.error}\n${evidence}`);
};

/** One complete JSON file replaces its predecessor in the same directory; readers never see a partial verdict. */
export const exportGateVerdict = async (state: string, tree: string): Promise<Result<SlowVerdict, string>> => {
  if (tree.trim() !== tree || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(tree)) return err('gate verdict: expected a full Git tree hash');
  const written = await tryCatch(async () => {
    const body = await savedVerdict(state, tree);
    const dir = join(state, 'verdicts');
    const path = join(dir, `${tree}.json`);
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      await writeFile(temporary, `${JSON.stringify(body)}\n`, { flag: 'wx', mode: 0o600 });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
    return { ...body, path };
  });
  return written.ok ? ok(written.value) : err(`gate verdict: ${written.error.message}`);
};

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [, , state, tree] = process.argv;
  if (state === undefined || tree === undefined || process.argv.length !== 4) {
    console.error('usage: bun scripts/gate-verdict.mts <gate-state-directory> <full-tree-hash>');
    process.exitCode = 2;
  } else {
    const result = await exportGateVerdict(resolve(state), tree);
    if (result.ok) {
      console.log(`gate verdict: full ${result.value.tree} ${result.value.status} -> ${result.value.path}\n${result.value.evidence}`);
    } else {
      console.error(result.error);
      process.exitCode = 1;
    }
  }
}
