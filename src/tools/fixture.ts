// Test-only: a ToolContext every tool test needs (R7: one place for the boilerplate).
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBus, type Stamped } from '../core/events.js';
import { noTasks } from '../harness/fixture.js';
import { createCurator } from '../memory/curator.js';
import { openStore } from '../memory/store.js';
import { ok } from '../core/result.js';
import { gitIn, tempDir } from '../workers/fixture.js';
import type { ToolContext } from './types.js';

export const toolCtx = (cwd: string = process.cwd(), existing?: Pick<ToolContext, 'store' | 'bus' | 'curator'>): ToolContext => {
  const opened = existing === undefined ? openStore(':memory:') : { ok: true as const, value: existing.store };
  if (!opened.ok) throw opened.error;
  const store = opened.value;
  const bus = existing?.bus ?? createBus();
  return { cwd, repo: cwd, bus, store, curator: existing?.curator ?? createCurator(store, bus), tasks: noTasks, turnId: 't1', turnKind: 'chat', ask: (_text, options) => Promise.resolve(options[0] ?? 'yes'), file: (line) => Promise.resolve(`→ implement #1: ${line}`), command: (line) => Promise.resolve(ok(`ran ${line}`)) };
};

/** A tool context on a fresh folder of its own, and every event its bus says, kept in order (task row 99). */
export const watchedCtx = (name: string): { readonly dir: string; readonly ctx: ToolContext; readonly events: Stamped[] } => {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  const ctx = toolCtx(dir);
  const events: Stamped[] = [];
  ctx.bus.subscribe((e) => events.push(e));
  return { dir, ctx, events };
};

/** A work repo with one commit and a bare remote beside it, named `origin`: a push's two ends. */
export const remotePair = async (): Promise<{ readonly work: string; readonly remote: string }> => {
  const dir = realpathSync(await tempDir()), work = join(dir, 'work'), remote = join(dir, 'remote.git');
  gitIn(dir, ['init', '-q', '--bare', remote]);
  gitIn(dir, ['init', '-q', work]);
  gitIn(work, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one']);
  gitIn(work, ['remote', 'add', 'origin', remote]);
  return { work, remote };
};
/** The lines written to `log`, none where nothing was. */
export const saidIn = (log: string): readonly string[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l !== '') : []);
/** The branches a repo holds, one a line. */
export const branchesIn = (repo: string): string => gitIn(repo, ['branch', '--format=%(refname:short)']);
/** Whether git, run with `env` added, ended well. */
export const went = (cwd: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<boolean> =>
  new Promise((done) => { execFile('git', [...args], { cwd, env: { ...process.env, ...env } }, (e) => { done(e === null); }); });
