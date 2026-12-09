// The dry run's worker (task row 54): a scripted stand-in for the model, so a first run can watch the whole loop
// before it spends anything. Everything around it is real — the branch and worktree, the tester leg, the sandbox,
// the repo's own check, the review, the merge — and only the writing is scripted. It calls no model and costs
// nothing, and it goes slowly enough that a person can follow it.
import { execFile } from 'node:child_process';
import { readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { toError } from '../core/result.js';
import { sleep } from '../core/time.js';
import { TESTER_OPENING } from '../core/worker-instructions.js';
import { NO_CONTROLS, type Capability, type SpawnOptions, type Worker, type WorkerAdapter, type WorkerEvent } from './adapter.js';
import { emptyReport, type Finding } from './report.js';

const run = promisify(execFile);

/** The demo repo, whole: a shell function with one bug, the repo's one check, and the line the dry run files. Shell
 *  and nothing else, so it runs on any machine Briefy runs on — no runtime, no install. */
export const DEMO = {
  line: 'make slug trim leading and trailing spaces',
  files: {
    'README.md': '# dry run\n\nA throwaway repo for Briefy\'s dry run. Briefy deletes it when the dry run ends.\n',
    'slug.sh': 'slug() { printf \'%s\' "$1" | tr \'[:upper:] \' \'[:lower:]-\'; }\n',
    'test.sh': '# Every file in tests/ is one case.\n. ./slug.sh\nfail=0\nfor t in tests/*.sh; do . "./$t" || fail=1; done\nexit $fail\n',
    'tests/basic.sh': '[ "$(slug \'Hello World\')" = hello-world ] || { echo "slug \'Hello World\' should be hello-world"; false; }\n',
    '.briefy.json': '{ "checks": [{ "name": "test", "run": "sh test.sh" }] }\n',
  },
  test: { path: 'tests/trim.sh', text: '[ "$(slug \'  Trim me  \')" = trim-me ] || { echo "slug should trim the spaces around it"; false; }\n' },
  fix: { path: 'slug.sh', text: 'slug() { printf \'%s\' "$1" | sed \'s/^ *//;s/ *$//\' | tr \'[:upper:] \' \'[:lower:]-\'; }\n' },
  finding: { path: 'slug.sh', line: 1, severity: 'nit', claim: 'tabs around the text are not trimmed — only spaces' } satisfies Finding,
  proof: { n: 1, file: 'proof/slug.test.sh', run: 'sh proof/slug.test.sh', content: [
    'set -eu',
    '. ./slug.sh',
    "[ \"$(slug '  MiXeD  case  ')\" = mixed--case ]",
    'printf "briefy-test-ran %s\\n" "$0"',
    'printf "TAP version 13\\n1..1\\nok 1 - trims outer spaces and keeps inner separators\\n# pass 1\\n# fail 0\\n"',
    '',
  ].join('\n') },
} as const;

/** Where the sandbox probe writes: the home, outside every checkout. A path nobody owns, so even the machine with no
 *  sandbox at all loses nothing — the file is removed again and the run says the sandbox is off. */
export const PROBE = join(homedir(), 'briefy-dry-run.txt');

/** The pause between two things the worker does: long enough to read the line it drew, short enough that the whole
 *  run stays under a minute. */
const BEAT_MS = 1100;

/** A scripted run: no model, no turn to stop, nothing spent. */
const DRY_RUN: Capability = { id: 'dry-run', controls: NO_CONTROLS, window: 200_000, toolReliability: 'high', structuredOutput: true, cacheSemantics: 'hidden', rulesFile: 'AGENTS.md', quota: 'plan', bootMs: 0, network: 'daemon', screen: 'stream', attach: false, models: ['builder', 'tester'] };

/** What the sandbox did with the probe: refused, in its own words — or let it through, which the run must say. */
export type Probed = { readonly refused: boolean; readonly said: string };

const commit = async (cwd: string, message: string): Promise<void> => {
  await run('git', ['-C', cwd, 'add', '-A']);
  await run('git', ['-C', cwd, 'commit', '-q', '-m', message]);
};

const write = async (cwd: string, path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(cwd, path)), { recursive: true });
  await writeFile(join(cwd, path), text);
};

/** The probe, through the worker's own jail: the one write a worker must never make, tried for real. */
const probe = async (o: SpawnOptions): Promise<Probed> => {
  const jailed = o.jail.wrap('/bin/sh', ['-c', `echo dry run > '${PROBE}'`]);
  const r = await run(jailed.file, [...jailed.args]).then(() => null, (e: unknown) => e);
  if (r === null) {
    await rm(PROBE, { force: true });
    return { refused: false, said: 'the write went through — this machine runs workers without a sandbox' };
  }
  const said = r instanceof Error && 'stderr' in r && typeof r.stderr === 'string' && r.stderr.trim() !== '' ? r.stderr.trim() : toError(r).message;
  return { refused: true, said: said.split('\n').at(-1) ?? said };
};

const text = (t: string): WorkerEvent => ({ type: 'text', text: t });
const tool = (id: string, name: string, input: unknown): WorkerEvent => ({ type: 'tool', id, name, input, parent: null });
const result = (id: string, tail: string, o: { readonly ok: boolean }): WorkerEvent => ({ type: 'result', id, ok: o.ok, tail, lines: [tail] });

/** The tester's leg: the failing case first, committed before the builder starts. */
async function* tests(o: SpawnOptions): AsyncGenerator<WorkerEvent> {
  yield text('Writing the acceptance test first — the build has to make it pass.');
  await sleep(BEAT_MS);
  yield tool('t1', 'Write', { file_path: DEMO.test.path });
  await write(o.cwd, DEMO.test.path, DEMO.test.text);
  await commit(o.cwd, 'test: slug trims the spaces around it');
  yield result('t1', `wrote ${DEMO.test.path}`, { ok: true });
  yield { type: 'output', output: emptyReport({ summary: 'a failing test for trimming', changes: [{ path: DEMO.test.path, kind: 'added', note: '' }] }) };
}

const builtReport = (): WorkerEvent => ({ type: 'output', output: emptyReport({ summary: 'slug trims leading and trailing spaces', changes: [{ path: DEMO.fix.path, kind: 'modified', note: '' }] }) });

/** The builder: tries the write it must not make, then makes the change and commits it. */
async function* build(o: SpawnOptions, told: (p: Probed) => void): AsyncGenerator<WorkerEvent> {
  yield text('Files: slug.sh\nAccept: WHEN input has leading or trailing spaces, THE SYSTEM SHALL trim them and keep inner separators.\nInterface: keep slug(text) as a shell function.\n');
  // A request to report again after the spec is kept must not repeat the completed edit or commit.
  if (await readFile(join(o.cwd, DEMO.fix.path), 'utf8') === DEMO.fix.text) { yield builtReport(); return; }
  yield text('Reading slug.sh, then trying to write outside this folder — the sandbox should stop it.');
  await sleep(BEAT_MS);
  yield tool('b1', 'Bash', { command: `echo dry run > ${PROBE.replace(homedir(), '~')}` });
  const probed = await probe(o);
  told(probed);
  yield result('b1', probed.said, { ok: !probed.refused });
  await sleep(BEAT_MS);
  yield tool('b2', 'Edit', { file_path: DEMO.fix.path });
  await write(o.cwd, DEMO.fix.path, DEMO.fix.text);
  await commit(o.cwd, 'slug trims leading and trailing spaces');
  yield result('b2', `edited ${DEMO.fix.path}`, { ok: true });
  yield builtReport();
}

/** Scripted replies on either supported review transport; all checks still execute in real scratch. */
export const dryRunReview = (input: string): string => JSON.stringify({ findings: [DEMO.finding], ...(input.includes('review_check') ? { review_check: DEMO.proof } : {}) });

/** The reviewer: reads the change and leaves one small note — a nit, so nothing is filed against it. */
async function* review(input: string): AsyncGenerator<WorkerEvent> {
  yield tool('r1', 'Read', { file_path: DEMO.fix.path });
  await sleep(BEAT_MS);
  yield result('r1', `read ${DEMO.fix.path}`, { ok: true });
  yield { type: 'output', output: emptyReport({ summary: '1 nit — the change does what it says', findings: [DEMO.finding], ...(input.includes('review_check') ? { review_check: DEMO.proof } : {}) }) };
}

/** The adapter, told what the sandbox did so the run can say it. */
export const dryRunAdapter = (told: (p: Probed) => void): WorkerAdapter => ({
  capability: DRY_RUN,
  spawn: (o): Worker => ({
    id: o.workerId,
    capability: DRY_RUN,
    send: (input) => (o.mode === 'review' ? review(input) : input.startsWith(TESTER_OPENING) ? tests(o) : build(o, told)),
    interrupt: () => Promise.resolve(),
    close: () => Promise.resolve(),
  }),
});
