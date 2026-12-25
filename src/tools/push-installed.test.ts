// The tools projects install hooks with, on a git that runs no hook set in config: what is installed runs from Briefy's
// hooks folder as it does with plain git, and an installer started there leaves the folder as it is.
// `.github/workflows/push-hooks.yml` puts that git and the tools in `BRIEFY_HOOK_TOOLS`, folders for the front of the PATH.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { delimiter, dirname, join } from 'node:path';
import { describe, expect } from 'vitest';
import { z } from 'zod';
import { insideJail, onHost } from '../workers/jail-fixture.js';
import { tempDir } from '../workers/fixture.js';
import { saidIn } from './fixture.js';
import { pushAsks, type Push } from './push-ask.js';

const TOOLS = process.env['BRIEFY_HOOK_TOOLS'] ?? '';
type Env = Readonly<Record<string, string>>;
type Ended = { readonly ok: boolean; readonly said: string };

/** A machine of the case's own: a home with a git identity, and the older git and the tools first on the PATH. */
const machine = async (): Promise<Env> => {
  const home = await tempDir();
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = main\n');
  return { PATH: `${TOOLS}${delimiter}${process.env['PATH'] ?? ''}`, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
};
const run = (cwd: string, env: Env, program: string, ...args: readonly string[]): Promise<Ended> =>
  new Promise((done) => { execFile(program, [...args], { cwd, env }, (e, out, err) => { done({ ok: e === null, said: `${out}${err}` }); }); });
/** The same, where nothing after it means anything unless it went well. */
const must = async (cwd: string, env: Env, program: string, ...args: readonly string[]): Promise<void> => { const { ok, said } = await run(cwd, env, program, ...args); if (!ok) throw new Error(`${program} ${args.join(' ')}: ${said}`); };

/** A run in `folder` whose pushes ask, each let go. */
const chat = async (env: Env, folder: string) => {
  const asked: Push[] = [], pushes = await pushAsks((push) => { asked.push(push); return Promise.resolve(null); }, { env, folder });
  const hooks = new Map(pushes.pairs).get('core.hooksPath') ?? '';
  return { env: { ...env, ...pushes.env }, asked, hooks, close: pushes.close };
};
const filesIn = (dir: string): Readonly<Record<string, string>> => Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), 'utf8')]));

type Tool = { readonly files: Env; readonly install: readonly [string, ...string[]]; /** Whether it installs from the chat. */ readonly installs: boolean };
const RUN = 'sh said.sh';
const INSTALLED: Readonly<Record<string, Tool>> = {
  husky: { files: { '.husky/pre-commit': `${RUN} pre-commit\n`, '.husky/pre-push': `${RUN} pre-push\n` }, install: ['husky'], installs: true },
  lefthook: { files: { 'lefthook.yml': ['pre-commit', 'pre-push'].map((hook) => `${hook}:\n  commands:\n    said:\n      run: ${RUN} ${hook}\n`).join('') }, install: ['lefthook', 'install'], installs: false },
  'pre-commit': {
    files: { '.pre-commit-config.yaml': `repos:\n  - repo: local\n    hooks:\n${['pre-commit', 'pre-push'].map((hook) => `      - {id: ${hook}, name: ${hook}, entry: ${RUN} ${hook}, language: system, always_run: true, pass_filenames: false, stages: [${hook}]}\n`).join('')}` },
    install: ['pre-commit', 'install', '-t', 'pre-commit', '-t', 'pre-push'],
    installs: false,
  },
};

/** A project that has `tool`'s files, its hooks not installed yet: each says its name, and fails while `fail` is there. */
const project = async ({ files }: Tool) => {
  const env = await machine(), root = await tempDir(), work = join(root, 'work'), remote = join(root, 'remote.git'), log = join(root, 'log'), fail = join(root, 'fail');
  await must(root, env, 'git', 'init', '-q', '--bare', remote);
  await must(root, env, 'git', 'init', '-q', work);
  for (const [name, text] of Object.entries({ ...files, 'said.sh': `echo "$1" >> '${log}'\ntest ! -e '${fail}'\n` })) {
    mkdirSync(dirname(join(work, name)), { recursive: true });
    writeFileSync(join(work, name), text, { mode: 0o755 });
  }
  await must(work, env, 'git', 'add', '-A');
  await must(work, env, 'git', 'commit', '-q', '-m', 'one');
  await must(work, env, 'git', 'remote', 'add', 'origin', remote);
  return { env, work, remote, fail, ran: () => saidIn(log) };
};
const branches = async (at: { readonly env: Env; readonly remote: string }): Promise<string> => (await run(at.remote, at.env, 'git', 'branch', '--format=%(refname:short)')).said.trim();

/** A commit, a rebase and a push, then a commit its hook refuses: what ran, and what went. */
const worked = async (at: Awaited<ReturnType<typeof project>>, env: Env) => {
  const git = (...args: readonly string[]): Promise<Ended> => run(at.work, env, 'git', ...args);
  // Each commit stages a file: lefthook runs a pre-commit command only where one is staged.
  const committed = async (name: string): Promise<Ended> => { writeFileSync(join(at.work, name), ''); await must(at.work, env, 'git', 'add', name); return git('commit', '-q', '-m', name); };
  const went = [await committed('two'), await git('rebase', '-q', '--force-rebase', 'HEAD~1'), await git('push', '-q', 'origin', 'HEAD:main')].map(({ ok }) => ok);
  writeFileSync(at.fail, '');
  went.push((await committed('three')).ok);
  return { went, ran: at.ran(), remote: await branches(at) };
};

describe.skipIf(insideJail() || TOOLS === '')('hooks a project installed, on a git with none in config', () => {
  onHost.each(Object.entries(INSTALLED))('runs those of %s as plain git does, and asks once at the push', async (_name, tool) => {
    const [plain, asking] = [await project(tool), await project(tool)];
    for (const { work, env } of [plain, asking]) await must(work, env, ...tool.install);
    const { env, asked, hooks, close } = await chat(asking.env, asking.work);
    try {
      expect(hooks).not.toBe('');
      const said = await worked(asking, env);
      expect(said).toEqual(await worked(plain, plain.env));
      expect([said.went, said.remote, new Set(said.ran)]).toEqual([[true, true, true, false], 'main', new Set(['pre-commit', 'pre-push'])]);
      expect(asked).toHaveLength(1);
    } finally { await close(); }
  });

  onHost.each(Object.entries(INSTALLED))('runs those of %s in a linked worktree, where a task works, and asks once at its push', async (_name, tool) => {
    const at = await project(tool), linked = join(dirname(at.work), 'linked');
    await must(at.work, at.env, ...tool.install);
    await must(at.work, at.env, 'git', 'worktree', 'add', '-q', '-b', 'task', linked);
    const { env, asked, close } = await chat(at.env, linked);
    try {
      if (tool.installs) await must(linked, env, ...tool.install);
      const { went, ran, remote } = await worked({ ...at, work: linked }, env);
      expect([went, remote, new Set(ran), asked.length]).toEqual([[true, true, true, false], 'main', new Set(['pre-commit', 'pre-push']), 1]);
    } finally { await close(); }
  });

  onHost.each(Object.entries(INSTALLED))('leaves its hooks folder as it is where %s installs from there', async (_name, tool) => {
    const at = await project(tool), { env, asked, hooks, close } = await chat(at.env, at.work), before = filesIn(hooks);
    try {
      expect((await run(at.work, env, ...tool.install)).ok).toBe(tool.installs);
      expect(filesIn(hooks)).toEqual(before);
      expect((await run(at.work, env, 'git', 'push', '-q', 'origin', 'HEAD:main')).ok).toBe(true);
      expect([asked.length, at.ran()]).toEqual([1, tool.installs ? ['pre-push'] : []]);
    } finally { await close(); }
  });

  onHost('fails an npm install whose prepare script installs hooks, as the guide says, and leaves the folder as it is', async () => {
    const tool: Tool = { files: { ...INSTALLED['lefthook']?.files, 'package.json': '{ "name": "p", "version": "1.0.0", "scripts": { "prepare": "lefthook install" } }\n' }, install: ['npm', 'install', '--offline', '--no-audit', '--no-fund'], installs: false };
    const [plain, asking] = [await project(tool), await project(tool)];
    await must(plain.work, plain.env, ...tool.install);
    const { env, hooks, close } = await chat(asking.env, asking.work), before = filesIn(hooks);
    try {
      expect([(await run(asking.work, env, ...tool.install)).ok, filesIn(hooks)]).toEqual([false, before]);
    } finally { await close(); }
  });

  onHost('sends the large files of a repository cloned there, whose Git LFS found no hooks to install', async () => {
    const env = await machine(), root = await tempDir(), remote = join(root, 'remote.git'), seed = join(root, 'seed'), work = join(root, 'work'), large = 'a large file\n';
    const lfs = await lfsServer();
    try {
      await must(root, env, 'git', 'lfs', 'install', '--skip-repo');
      await must(root, env, 'git', 'init', '-q', '--bare', remote);
      await must(root, env, 'git', 'init', '-q', seed);
      writeFileSync(join(seed, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
      writeFileSync(join(seed, '.lfsconfig'), `[lfs]\n\turl = ${lfs.url}\n`);
      await must(seed, env, 'git', 'add', '-A');
      await must(seed, env, 'git', 'commit', '-q', '-m', 'one');
      await must(seed, env, 'git', 'push', '-q', remote, 'HEAD:main');
      const { env: on, asked, hooks, close } = await chat(env, root), before = filesIn(hooks);
      try {
        await must(root, on, 'git', 'clone', '-q', remote, work);
        writeFileSync(join(work, 'a.bin'), large);
        await must(work, on, 'git', 'add', '-A');
        await must(work, on, 'git', 'commit', '-q', '-m', 'two');
        await must(work, on, 'git', 'push', '-q', 'origin', 'HEAD:main');
        expect(lfs.held()).toEqual([[createHash('sha256').update(large).digest('hex'), large]]);
        expect([asked.length, filesIn(hooks), existsSync(join(work, '.git', 'hooks', 'pre-push'))]).toEqual([1, before, false]);
      } finally { await close(); }
    } finally { lfs.close(); }
  });
});

const BATCH = z.object({ objects: z.array(z.object({ oid: z.string(), size: z.number() })) });
/** A Git LFS server on this machine that keeps what is uploaded to it (its batch API, basic transfers). */
const lfsServer = async () => {
  const held = new Map<string, string>(), at = { url: '' };
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => { parts.push(part); });
    req.on('end', () => {
      const body = Buffer.concat(parts).toString('utf8'), path = req.url ?? '';
      if (req.method === 'PUT') { held.set(path.slice(1), body); res.end(); return; }
      res.setHeader('content-type', 'application/vnd.git-lfs+json');
      if (path !== '/objects/batch') { res.statusCode = 404; res.end('{"message":"not here"}'); return; }
      res.end(JSON.stringify({ transfer: 'basic', objects: BATCH.parse(JSON.parse(body)).objects.map((one) => ({ ...one, actions: { upload: { href: `${at.url}/${one.oid}` } } })) }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  at.url = `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`;
  return { url: at.url, held: () => [...held], close: () => { server.close(); } };
};
