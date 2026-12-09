// E149's stand (row 1): a finished task on a repo whose `origin` reads as github.com, with a `gh` that answers
// like GitHub, and the daemon's own PR road over it — what every case reads, the video's included.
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

/** Where the greeting lives: a page, a program's output — Node's, or a Go program built first (row 7) — or
 *  neither: a library. */
type Kind = 'page' | 'terminal' | 'go' | 'none';
const goSaying = (said: string): string => `package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println(${JSON.stringify(said)})\n}\n`;
const GREETING: Readonly<Record<Kind, { readonly path: string; readonly of: (said: string) => string }>> = {
  page: { path: 'index.html', of: (said) => `<h1>${said}</h1>\n` },
  terminal: { path: 'greet.js', of: (said) => `console.log(${JSON.stringify(said)});\n` },
  go: { path: 'main.go', of: goSaying },
  none: { path: 'src/greet.js', of: () => 'export const greet = () => "hi";\n' },
};

/** What a brief makes the worker write: the greeting for the task, the fix for PR #12 with what it learnt — on a
 *  repo with an app, a fix to what it shows. */
const writes = (input: string, lessons: readonly string[], kind: Kind): { readonly path: string; readonly text: string; readonly summary: string; readonly lessons: readonly string[] } => {
  const at = GREETING[kind];
  if (!input.includes('Fix PR #12')) return { path: at.path, text: at.of('Hello, Ada'), summary: LINE, lessons: [] };
  return kind === 'none' ? { path: 'src/fix.js', text: 'const fixed = true;\n', summary: 'fix what GitHub found', lessons } : { path: at.path, text: at.of('Hello, Ada!'), summary: 'end the greeting with a bang', lessons };
};

const worker = (briefs: string[], lessons: readonly string[], kind: Kind): WorkerAdapter =>
  legAdapter(async function* leg(o, on): AsyncGenerator<WorkerEvent> {
    const w = writes(on.input, lessons, kind);
    briefs.push(on.input);
    writeFileSync(join(o.cwd, w.path), w.text);
    commitAll(o.cwd, w.summary);
    yield await Promise.resolve<WorkerEvent>({ type: 'output', output: { kind: 'report', summary: w.summary, changes: [{ path: w.path, kind: 'added', note: '' }], decisions: [], open_questions: [], lessons: [...w.lessons], confidence: 0.9, done_when: [], findings: [] } });
  });

export type Drove = { readonly b: Booted; readonly id: string; readonly repo: string; readonly bare: string; readonly hub: ReturnType<typeof standGh>; readonly road: PrRoad; readonly briefs: readonly string[]; readonly said: readonly string[] };

/** A finished task on a repo whose `origin` is "GitHub", and the PR road over it. */
/** A repo with an app to film (step 10): a page, the server that serves it, and the declaration naming it. */
const APP_FILES: Readonly<Record<string, string>> = {
  'index.html': '<h1>Hello</h1>\n',
  'serve.js': "require('http').createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(require('fs').readFileSync('index.html')); }).listen(process.env.PORT, () => console.log('listening on http://127.0.0.1:' + process.env.PORT));\n",
  '.briefy.json': '{"checks": [], "app": {"run": "node serve.js"}}\n',
};
/** A repo whose app is a program (row 5): it prints the greeting, and the declaration says how it runs. */
const PROGRAM_FILES: Readonly<Record<string, string>> = {
  'greet.js': 'console.log("Hello");\n',
  '.briefy.json': '{"checks": [], "app": {"terminal": "node greet.js"}}\n',
};
/** A Go module with a main package (row 7): found from its files, nothing declared. */
const GO_FILES: Readonly<Record<string, string>> = { 'go.mod': 'module example.com/greet\n\ngo 1.19\n', 'main.go': goSaying('Hello') };
const FILES: Readonly<Record<Kind, Readonly<Record<string, string>>>> = { page: APP_FILES, terminal: PROGRAM_FILES, go: GO_FILES, none: { 'src/app.js': 'export const app = 1;\n' } };

export type DroveOptions = { readonly rule?: string; readonly lessons?: readonly string[]; /** The change is to the page, in a repo with an app. */ readonly ui?: boolean; /** The change is to what a program prints, in a repo whose app runs in a terminal: a Node one, or Go. */ readonly program?: 'node' | 'go'; /** Before the publish: what a case puts on the daemon first. */ readonly before?: (b: Booted, repo: string) => void };

export const drove = async (o: DroveOptions = {}): Promise<Drove> => {
  const kind: Kind = o.program === 'go' ? 'go' : o.program === 'node' ? 'terminal' : o.ui === true ? 'page' : 'none';
  const repo = await fixtureRepo(FILES[kind], 'an app');
  const bare = mkdtempSync(join(tmpdir(), 'e149-origin-'));
  git(bare, ['init', '-q', '--bare', '-b', 'main']);
  git(repo, ['remote', 'add', 'origin', ORIGIN]);
  git(repo, ['config', `url.${bare}.insteadOf`, ORIGIN]);
  git(repo, ['push', '-q', 'origin', 'main']);
  const hub = standGh(mkdtempSync(join(tmpdir(), 'e149-gh-')));
  const briefs: string[] = [];
  const { b, id } = await ranOne(worker(briefs, o.lessons ?? [], kind), repo, LINE);
  const said = prLines(b.bus);
  if (o.rule !== undefined) b.store.insertMemory({ kind: 'rule', text: o.rule, source: 'e149' });
  // The daemon's own road, on the dial the owner set: full-auto, confirmed.
  await unattended(b);
  o.before?.(b, repo);
  await b.prs.merge(id);
  return { b, id, repo, bare, hub, road: b.prs, briefs, said };
};

export const prOf = (d: Drove): PrRow | null => {
  const row = d.b.store.prOf(d.id);
  return row.ok ? row.value : null;
};

/** Until `done` holds, or `WAIT_MS` passes: a read that files nothing sends no event to wait on. */
export const until = async (done: () => boolean): Promise<void> => {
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
