// What a session's program is answered once its task goes on in the sandbox: each call the holder makes for it has a row
// here, so a call added there does not compile without one.
import { describe, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import { createBus } from '../core/events.js';
import { MOVED_CALL } from '../core/words.js';
import type { RoomNews, RoomSpawn, SpawnOptions } from './adapter.js';
import { looked, rawSpawn } from './fixture.js';
import { HEAD_REFUSAL, keepingHead } from './head-guard.js';
import { hearKeeperOn, registerKeeper, type Callback } from './keeper-callbacks.js';
import { PROTOCOL } from './keeper-place.js';

const ID = 'room-7';
const PUSH = { at: '/repo', remote: 'origin', url: 'https://host.test/a.git', refs: ['refs/heads/a 1 refs/heads/a 0'], whole: true, exact: 'its digest', allowed: null };
const READ = { tool: 'Read', input: { file_path: 'a.txt' }, what: 'Read a.txt', blastRadius: 'the worktree', reversible: true };
type Row = { readonly value: object; /** What it is answered while the session runs open. */ readonly before: unknown; readonly after: unknown };
const refused = { ok: false, error: MOVED_CALL };
const ROWS: Readonly<Record<Callback, Row>> = {
  judge: { value: { tool: 'Bash', input: { command: 'ls' } }, before: ok(null), after: refused },
  judgeOnCard: { value: { tool: 'Bash', input: { command: 'cat .env' }, call: { id: 'c-1', log: '', cwd: '' } }, before: ok(null), after: refused },
  egress: { value: { host: 'host.test' }, before: ok(true), after: ok(false) },
  browser: { value: { ask: { kind: 'check', text: 'the page loads' } }, before: expect.objectContaining({ ok: true }), after: refused },
  permission: { value: { req: READ }, before: ok('allow'), after: ok(null) },
  push: { value: { push: PUSH }, before: ok(null), after: ok(MOVED_CALL) },
  // Its next prompt is given nothing Briefy knows, and is not taken as one asked of the task.
  news: { value: { news: { kind: 'asked', prompt: 'go on' } }, before: ok('it lands on main'), after: ok(null) },
  // Says what happened, and is given nothing back.
  event: { value: { event: { type: 'worker.screen', workerId: ID, seq: 1, at: 1 } }, before: ok('heard'), after: ok('heard') },
};
const methods = Object.keys(ROWS).filter((method): method is Callback => method in ROWS);

type Session = { readonly ask: (method: Callback) => Promise<Result<unknown, string>>; readonly leaves: AbortController; readonly told: RoomNews[]; readonly permitted: unknown[]; readonly asked: unknown[]; readonly unregister: () => void };
const session = ({ forbid = () => null, ...o }: Partial<Pick<RoomSpawn, 'permit' | 'push' | 'told' | 'asks' | 'card'> & Pick<SpawnOptions, 'forbid'>> = {}): Session => {
  const leaves = new AbortController(), told: RoomNews[] = [], permitted: unknown[] = [], asked: unknown[] = [];
  const room: RoomSpawn = {
    session: 's', resume: false, cli: { file: '', version: '', note: '' }, token: null, told: (news) => { told.push(news); return news.kind === 'asked' ? Promise.resolve('it lands on main') : undefined; },
    permit: (_req, _signal, how) => { permitted.push(how); return Promise.resolve('allow'); }, push: () => Promise.resolve(null), card: () => Promise.resolve(null), open: { environment: undefined }, leaves: leaves.signal, ...o,
  };
  const { unregister } = registerKeeper({ ...rawSpawn({ cwd: '/repo', onPermission: () => Promise.resolve('deny') }), workerId: ID, bus: createBus(), forbid, allowHost: (at) => { asked.push(at); return Promise.resolve(true); } }, room, () => Promise.resolve(true));
  return { leaves, told, permitted, asked, unregister, ask: (method) => hearKeeperOn(PROTOCOL)(method, { workerId: ID, ...ROWS[method].value }) };
};

describe('a site a held session asks for', () => {
  it('reaches the daemon as it was asked, a raw connection to a port as one', async () => {
    const s = session(), sent = [{ host: 'db.test', port: 5432, tunnel: true }, { host: 'site.test', port: 8080 }];
    try { for (const at of sent) await hearKeeperOn(PROTOCOL)('egress', { workerId: ID, ...at }); } finally { s.unregister(); }
    expect(s.asked).toEqual(sent.map((at) => ({ ...at, workerId: ID })));
  });
});

describe('a call of an open session', () => {
  it.each(methods)('%s is answered until its task goes on in the sandbox, and does nothing for it from then on', async (method) => {
    const s = session();
    try {
      expect(await s.ask(method)).toEqual(ROWS[method].before);
      const told = s.told.length;
      s.leaves.abort();
      expect(await s.ask(method)).toEqual(ROWS[method].after);
      expect(s.told).toHaveLength(told);
    } finally { s.unregister(); }
  });

  it('that waits for an answer as its task moves is given none, and its prompt is taken down', async () => {
    const waited: (AbortSignal | undefined)[] = [], late = Promise.withResolvers<'allow'>(), pushed = Promise.withResolvers<null>(), context = Promise.withResolvers<string>();
    const s = session({ permit: (_req, signal) => { waited.push(signal); return late.promise; }, push: (_push, signal) => { waited.push(signal); return pushed.promise; }, told: () => context.promise });
    try {
      const calls = [s.ask('permission'), s.ask('push'), s.ask('news')];
      await looked();
      s.leaves.abort();
      expect(waited.map((signal) => signal?.aborted)).toEqual([true, true]);
      late.resolve('allow');
      pushed.resolve(null);
      context.resolve('it lands on main');
      expect(await Promise.all(calls)).toEqual([ok(null), ok(MOVED_CALL), ok(null)]);
    } finally { s.unregister(); }
  });

  it('is asked about by what Briefy makes of it, where it comes with its id and its log', async () => {
    const asked: unknown[] = [], s = session({ asks: (call) => { asked.push(call); return Promise.resolve('it publishes'); } });
    const said = { workerId: ID, tool: 'Bash', input: { command: 'git push' } }, call = { id: 'c-1', log: '/a/log', cwd: '', unasked: true };
    try {
      expect([await hearKeeperOn(PROTOCOL)('judge', { ...said, call }), await hearKeeperOn(PROTOCOL)('judge', said)]).toEqual([ok('it publishes'), ok(null)]);
      expect(asked).toEqual([{ tool: said.tool, input: said.input, ...call }]);
    } finally { s.unregister(); }
  });

  it('may move its HEAD, which a session in the sandbox may not', async () => {
    const s = session({ asks: () => Promise.resolve(null), forbid: keepingHead('/repo', () => null) }), call = { id: 'c-1', log: '', cwd: '' };
    try {
      for (const command of ['git switch -c mine', 'git checkout -b mine']) {
        const said = { workerId: ID, tool: 'Bash', input: { command } };
        expect(await Promise.all([{ ...said, call }, said].map((value) => hearKeeperOn(PROTOCOL)('judge', value)))).toEqual([ok(null), ok(HEAD_REFUSAL)]);
      }
    } finally { s.unregister(); }
  });

  it('is left to its holder to read where nothing here reads its calls', async () => {
    const s = session(), said = { workerId: ID, tool: 'Bash', input: { command: 'git push' } };
    try {
      expect([(await hearKeeperOn(PROTOCOL)('judge', { ...said, call: { id: 'c-1', log: '/a/log', cwd: '' } })).ok, await hearKeeperOn(PROTOCOL)('judge', said)]).toEqual([false, ok(null)]);
    } finally { s.unregister(); }
  });

  it('has its permission prompt answered at this machine alone', async () => {
    const s = session();
    try {
      await s.ask('permission');
      expect(s.permitted).toEqual([{ here: true }]);
    } finally { s.unregister(); }
  });

  it('still says that its program ended, and nothing else of it, such as another conversation it went on to', async () => {
    const s = session();
    try {
      s.leaves.abort();
      for (const news of [{ kind: 'session', id: 'another' }, { kind: 'reading', state: 'idle', line: '' }, { kind: 'exit', code: 143, said: '' }]) expect(await hearKeeperOn(PROTOCOL)('news', { workerId: ID, news })).toEqual(ok(null));
      expect(s.told).toEqual([{ kind: 'exit', code: 143, said: '' }]);
    } finally { s.unregister(); }
  });
});
