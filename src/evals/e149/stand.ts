// E149's stand (row 1): a finished task on a repo whose `origin` reads as github.com, with a `gh` that answers
// like GitHub, and the daemon's own PR road over it — what every case reads.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Booted } from '../../harness/booted.js';
import { sleep } from '../../core/time.js';
import type { PrRoad } from '../../harness/pr-auto.js';
import { unattended } from '../scripted.js';
import type { PrRow } from '../../memory/store.js';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import { commitAll, fixtureRepo, gitSync } from '../../workers/fixture.js';
import { prLines } from '../../harness/task-fixture.js';
import { legAdapter, ranOne } from '../kit.js';
import { standGh, type Hub } from './gh.js';

const LINE = 'add a greeting to the app';
const ORIGIN = 'https://github.com/briefy-eval/app.git';
const WAIT_MS = 20_000;
const POLL_MS = 50;
/** How much of a sha a reply names. */
export const SHORT_SHA = 8;

export const git = gitSync;

/** What a brief makes the worker write: the greeting for the task, the fix for PR #12 with what it learnt. */
const writes = (input: string, lessons: readonly string[]): { readonly path: string; readonly text: string; readonly summary: string; readonly lessons: readonly string[] } =>
  input.includes('Fix PR #12')
    ? { path: 'src/fix.js', text: 'const fixed = true;\n', summary: 'fix what GitHub found', lessons }
    : { path: 'src/greet.js', text: 'export const greet = () => "hi";\n', summary: LINE, lessons: [] };

const worker = (briefs: string[], lessons: readonly string[]): WorkerAdapter =>
  legAdapter(async function* leg(o, on): AsyncGenerator<WorkerEvent> {
    const w = writes(on.input, lessons);
    briefs.push(on.input);
    writeFileSync(join(o.cwd, w.path), w.text);
    commitAll(o.cwd, w.summary);
    yield await Promise.resolve<WorkerEvent>({ type: 'output', output: { kind: 'report', summary: w.summary, changes: [{ path: w.path, kind: 'added', note: '' }], decisions: [], open_questions: [], lessons: [...w.lessons], confidence: 0.9, done_when: [], findings: [] } });
  });

export type Drove = { readonly b: Booted; readonly id: string; readonly repo: string; readonly bare: string; readonly hub: ReturnType<typeof standGh>; readonly road: PrRoad; readonly briefs: readonly string[]; readonly said: readonly string[] };

/** A finished task on a repo whose `origin` is "GitHub", and the PR road over it. */
type DroveOptions = { readonly rule?: string; readonly lessons?: readonly string[] };
export const drove = async (o: DroveOptions = {}): Promise<Drove> => {
  const repo = await fixtureRepo({ 'src/app.js': 'export const app = 1;\n' }, 'an app');
  const bare = mkdtempSync(join(tmpdir(), 'e149-origin-'));
  git(bare, ['init', '-q', '--bare', '-b', 'main']);
  git(repo, ['remote', 'add', 'origin', ORIGIN]);
  git(repo, ['config', `url.${bare}.insteadOf`, ORIGIN]);
  git(repo, ['push', '-q', 'origin', 'main']);
  const hub = standGh(mkdtempSync(join(tmpdir(), 'e149-gh-')));
  const briefs: string[] = [];
  const { b, id } = await ranOne(worker(briefs, o.lessons ?? []), repo, LINE);
  const said = prLines(b.bus);
  if (o.rule !== undefined) b.store.insertMemory({ kind: 'rule', text: o.rule, source: 'e149' });
  // The daemon's own road, on the dial the owner set: full-auto, confirmed.
  await unattended(b);
  await b.prs.merge(id);
  return { b, id, repo, bare, hub, road: b.prs, briefs, said };
};

export const prOf = (d: Drove): PrRow | null => {
  const row = d.b.store.prOf(d.id);
  return row.ok ? row.value : null;
};

/** Until `done` holds, or `WAIT_MS` passes: a read that files nothing sends no event to wait on. */
const until = async (done: () => boolean): Promise<void> => {
  for (const end = Date.now() + WAIT_MS; !done() && Date.now() < end; ) await sleep(POLL_MS);
};

/** One read of the PR, and the fix it filed run to its end — pushed, answered and learnt from. */
export const read = async (d: Drove, github: Partial<Hub>): Promise<void> => {
  d.hub.set(github);
  const saidBefore = d.said.length;
  await d.road.tick();
  const filed = d.said.slice(saidBefore).some((l) => l.includes('fixing it in #'));
  await until(() => prOf(d)?.fixing === '' && (!filed || d.said.some((l) => l.includes('pushed fix'))));
};


export const originHead = (d: Drove): string => git(d.bare, ['rev-parse', `refs/heads/${prOf(d)?.branch ?? ''}`]);
