// E127 — `briefy say` (T26): one line to the front from a shell, over the daemon socket, as another coding agent's
// skill says it. On a real daemon with scripted workers and a fixture repo: a line files a task and the reply
// names it; `--wait --json` blocks until the task ends and comes back as {task, branch, sha, status: "done"}; a
// card raised on the way — the worker asking leave for a push — comes back as its options with exit 1; and
// `briefy say` with no daemon up starts one, as `briefy` does, answering a slash command with no model at all.
// `skills-check` runs in `npm run check`; this is the wire.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ok } from '../../core/result.js';
import { sayLine } from '../../clients/say.js';
import { connect } from '../../ui/client.js';
import { standListening } from '../daemon-fixture.js';
import { askingToPush } from '../e90/stand.js';
import { adapterOf, caseGroup, held, NO_AUTH, OK_COLUMN, reportEvent, runEval, type Checks, type WorkerAdapter, type WorkerEvent } from '../kit.js';
import { fixtureRepo, tempDir } from '../../workers/fixture.js';

const CASE_COUNT = 4;
const ROOT = join(import.meta.dirname, '..', '..', '..');
const SHA_LENGTH = 7;
const USAGE = 2;
const START_WITHIN_MS = 30_000;

type Case = Checks & { readonly ok: boolean };

/** A git repo of the eval's own, with one commit on main — the fixture's, as every task eval makes one. */
const repoAt = (): Promise<string> => fixtureRepo({ 'hello.mjs': 'export const hello = () => "hi";\n' }, 'init');

/** A worker that reports at once — or, on a brief that says push, asks leave for the push first: E90's card. */
const worker = (): WorkerAdapter =>
  adapterOf((o) =>
    async function* send(input: string): AsyncGenerator<WorkerEvent> {
      if (input.includes('push')) yield* askingToPush(o);
      yield reportEvent('did what the line said');
    });

/** A supervisor rung with nothing to ask: no pre-start card. */
const quiet = { name: 'cheapest', ask: () => Promise.resolve(ok('{}')) };

/** The machine shape `say --json` prints, as the skill reads it. */
const saidShape = z.object({ text: z.string(), task: z.string().nullable(), status: z.string(), branch: z.string(), sha: z.string(), options: z.array(z.string()).optional(), question: z.string().optional() });
type SaidJson = z.infer<typeof saidShape>;
const NONE: SaidJson = { text: '', task: null, status: '', branch: '', sha: '' };
type Said = { readonly code: number; readonly line: string; readonly json: SaidJson };
/** `briefy say` as the verb runs it, on the stand's socket, in the repo. */
const say = async (socket: string, cwd: string, line: string, o: { readonly wait?: boolean } = {}): Promise<Said> => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await sayLine({ line, wait: o.wait ?? false, json: true }, { connect: () => connect(socket), cwd, out: (l) => out.push(l), fail: (l) => err.push(l) });
  const parsed = saidShape.safeParse(out[0] === undefined ? null : JSON.parse(out[0]));
  return { code, line: out[0] ?? err.join(' '), json: parsed.success ? parsed.data : NONE };
};

const onTheWire = async (): Promise<readonly (readonly [string, () => Promise<Case>])[]> => {
  const repo = await repoAt();
  const { stood, socket } = await standListening(repo, { workers: 'cold', adapters: [worker()], supervisor: [quiet], auth: NO_AUTH }, 'b127-');
  const close = async (): Promise<void> => {
    await socket.close();
    await stood.close();
  };
  return [
    ['e127-files', async () => {
      const s = await say(socket.path, repo, 'delegate: add a hello function to hello.mjs');
      return held([
        [`a line files a task and the reply names it: ${s.line}`, s.code === 0 && s.json.status === 'answered' && s.json.task !== null && s.json.task !== ''],
        [`the reply is the front's own words: ${s.json.text}`, s.json.text !== ''],
      ]);
    }],
    ['e127-waited', async () => {
      const s = await say(socket.path, repo, 'delegate: add a goodbye function to hello.mjs', { wait: true });
      const tip = s.json.branch === '' ? '' : spawnSync('git', ['-C', repo, 'rev-parse', '--short', s.json.branch], { encoding: 'utf8' }).stdout.trim();
      return held([
        [`--wait --json comes back done with the branch and its sha: ${s.line}`, s.code === 0 && s.json.status === 'done' && s.json.branch !== '' && s.json.sha.length >= SHA_LENGTH],
        [`the sha is the branch's tip in the repo: ${tip}`, tip !== '' && tip === s.json.sha],
      ]);
    }],
    ['e127-card', async () => {
      const s = await say(socket.path, repo, 'delegate: push the branch to origin', { wait: true });
      return held([
        [`a card on the way exits 1 as its options: ${s.line}`, s.code === 1 && s.json.status === 'asked' && (s.json.options?.length ?? 0) > 0],
        [`the card's words name the push: ${s.json.question ?? ''}`, (s.json.question ?? '').includes('git push')],
      ]);
    }],
    ['e127-usage', async () => {
      const { parseSay } = await import('../../clients/say.js');
      const empty = parseSay(['--json']);
      const stray = parseSay(['hello', '--now']);
      await close();
      return held([
        [`an empty line is usage (exit ${String(USAGE)}): ${empty.ok ? 'parsed' : empty.error.split('\n')[0] ?? ''}`, !empty.ok],
        [`a flag it has not got is usage: ${stray.ok ? 'parsed' : stray.error.split('\n').at(-1) ?? ''}`, !stray.ok && stray.error.includes('--now')],
      ]);
    }],
  ];
};

/** `briefy say` with no daemon up: the launcher as a person's shell starts it, a home of its own — a slash command
 *  answered with no model, the daemon started on the way and stopped after. */
const noDaemon = async (): Promise<Case> => {
  const home = join(await tempDir(), 'home');
  const repo = await repoAt();
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, BRIEFY_HOME: home };
  const launcher = join(ROOT, 'bin', 'briefy.js');
  const said = spawnSync('node', [launcher, 'say', '/status', '--json'], { cwd: repo, env, encoding: 'utf8', timeout: START_WITHIN_MS });
  // stdout is the answer alone: the boot line went to stderr.
  const parsed = saidShape.safeParse(said.stdout.trim() === '' ? null : JSON.parse(said.stdout.trim()));
  const text = parsed.success ? parsed.data.text : '';
  const stopped = spawnSync('node', [launcher, 'stop'], { cwd: repo, env, encoding: 'utf8', timeout: START_WITHIN_MS });
  return held([
    [`with no daemon, say starts one and answers /status: ${text.split('\n')[0] ?? ''}`, said.status === 0 && parsed.success && parsed.data.status === 'answered' && text.includes('front')],
    [`and the daemon is stopped after: ${stopped.stdout.trim()}`, stopped.status === 0],
  ]);
};

await runEval<Checks>({
  id: 'e127',
  casesPath: 'src/evals/sets/e127.jsonl',
  defaultLimit: CASE_COUNT + 1,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a line files a task and the reply names it · --wait --json comes back {task, branch, sha, status: "done"} with the branch\'s tip · a card on the way exits 1 as its options · an empty line and a stray flag are usage · with no daemon, say starts one',
  run: async () => [await caseGroup('e127', 'say', [...(await onTheWire()), ['e127-no-daemon', noDaemon]])],
});
