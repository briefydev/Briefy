// A push of a session with no sandbox, on a real git and a real remote: asked about once, in the CLI's prompt for the
// command that names it, or as git starts it where no command does.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { appendFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import { gitIn, rawSpawn, tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { portOf } from './mask-fixture.js';
import { bornOn } from './pool-room.js';
import { saying } from './room-terminal.js';
import type { PermissionRequest, RoomDoor, RoomPermit, RoomSpawn } from './adapter.js';
import { claudeCodeAdapter } from './claude-code.js';
import { describePermission, isUnjailed } from './describe.js';
import { workerEnv } from './env.js';
import type { Way } from './worker-git.js';
import { branchesIn, remotePair, went } from '../tools/fixture.js';
import { sessionsHeld } from '../tools/session-held.js';
import { openLaunch } from '../tools/session-launch.js';
import type { SessionReads } from './session-calls.js';

const PUSH = ['push', '-q', 'origin', 'HEAD:main'], COMMAND = 'git push -q origin HEAD:main';
type Said = Awaited<ReturnType<RoomPermit>>;
/** `recorded`: whether its CLI keeps a record of its prompt. `callsIn`: what it reads in each call. */
type Kept = { readonly recorded: boolean; readonly callsIn?: SessionReads['callsIn'] };
const readsFor = ({ recorded, callsIn }: Kept): SessionReads => {
  const own = claudeCodeAdapter.room?.reads;
  if (own === undefined) throw new Error('the CLI’s calls are not read');
  return recorded ? own : { callsIn: callsIn ?? own.callsIn };
};
/** A session in a repo with a remote: what its cards said, each answered as `answers` has it, and its log. */
const session = async (answers: readonly Said[] = [], { way = 'config', ...kept }: Kept & { readonly way?: Way } = { recorded: true }) => {
  const { work, remote } = await remotePair(), log = join(work, '..', 'session.jsonl'), cards: { readonly req: PermissionRequest; readonly here: boolean }[] = [], heard: string[] = [];
  await writeFile(log, '');
  const calls = openLaunch.session({ cwd: work, reads: readsFor(kept), told: ({ kind }) => { heard.push(kind); return undefined; }, permit: (req, _signal, how) => { cards.push({ req, here: how?.here === true }); return Promise.resolve(answers[cards.length - 1] ?? null); } });
  const { asks, card, push, permit, told } = calls;
  if (asks === undefined || card === undefined || push === undefined || permit === undefined) throw new Error('the session was given no calls');
  let allowedCall: string | null = null;
  const { env, done } = await sessionsHeld.pushes((told, signal) => push({ ...told, allowed: allowedCall }, signal), workerEnv(), { cwd: work, way });
  const record = (line: object): Promise<void> => appendFile(log, `${JSON.stringify(line)}\n`);
  const session = {
    work, remote, cards, done, told, heard,
    /** The CLI asks its hook about a command, which its log then has. */
    asks: async (id: string, command = COMMAND) => { const call = { tool: 'Bash', input: { command }, id, log, cwd: '' }, found = await asks(call), why = kept.recorded || found === null ? found : await card(call); await record({ type: 'assistant', message: { content: [{ type: 'tool_use', id }] } }); return why; },
    /** Its prompt for the command. Answered in the terminal, or no longer waited for, its card is taken down. */
    prompt: (where: 'card' | 'terminal') => permit(describePermission('Bash', { command: COMMAND }, work), where === 'card' ? new AbortController().signal : AbortSignal.abort(), { here: true }),
    /** The CLI says that the user allowed this call in its prompt. */
    allows: (id: string): void => { allowedCall = id; },
    /** What the CLI records once the command may run, and once it is over or was refused. */
    runs: (id: string) => record({ type: 'call-started', toolUseId: id }),
    ends: (id: string) => record({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }),
    pushes: (args: readonly string[] = PUSH) => went(work, args, env),
  };
  /** The three in turn, the prompt answered in the terminal. */
  const allowed = async (id: string): Promise<void> => { await session.asks(id); await session.prompt('terminal'); session.allows(id); await session.runs(id); };
  return { ...session, allowed };
};
type Session = Awaited<ReturnType<typeof session>>;
const run = async (answers: readonly Said[], test: (s: Session) => Promise<void>, o?: Parameters<typeof session>[1]): Promise<void> => { const s = await session(answers, o); try { await test(s); } finally { s.done(); } };

describe('a push of a session with no sandbox', () => {
  it('that no command names is asked about at this machine as git starts it, and goes on a yes alone', () => run(['deny', null, 'allow'], async (s) => {
    expect([await s.pushes(), await s.pushes(), branchesIn(s.remote), await s.pushes(), branchesIn(s.remote)]).toEqual([false, false, '', true, 'main']);
    expect(s.cards.map(({ here }) => here)).toEqual([true, true, true]);
    expect(s.cards[0]?.req.what).toContain(`git sends HEAD to refs/heads/main to origin (${s.remote})`);
  }));

  it('is asked about from the hooks folder too, where its git runs no hook set in config', () => run(['deny', 'allow'], async (s) => {
    expect([await s.pushes(), branchesIn(s.remote), await s.pushes(), branchesIn(s.remote), s.cards.length]).toEqual([false, '', true, 'main', 2]);
  }, { recorded: true, way: 'folder' }));

  it.each([['on its card', 'card', 'allow'], ['in the terminal', 'terminal', null]] as const)('is asked about once where the command that names it is allowed %s, with its address', (_what, where, said) => run([said], async (s) => {
    expect(await s.asks('c-1')).toBe(`it publishes, to ${s.remote}`);
    await s.prompt(where);
    if (where === 'terminal') s.allows('c-1');
    await s.runs('c-1');
    expect([await s.pushes(), s.cards.length, branchesIn(s.remote)]).toEqual([true, 1, 'main']);
  }));

  it('is asked about for itself while the prompt for the command that names it has no answer, though the wait for one ran out', () => run([null, 'deny', null], async (s) => {
    await s.asks('c-1');
    await s.prompt('terminal');
    expect(await Promise.all([s.pushes(), s.pushes()])).toEqual([false, false]);
    expect([s.cards.length, branchesIn(s.remote)]).toEqual([3, '']);
    // The prompt is still up, and is answered now.
    s.allows('c-1');
    await s.runs('c-1');
    expect([await s.pushes(), s.cards.length, branchesIn(s.remote)]).toEqual([true, 3, 'main']);
  }));

  it('asks again where the command was refused in the terminal, or is over', () => run([null, 'deny', null, 'deny'], async (s) => {
    await s.asks('c-1');
    await s.prompt('terminal');
    await s.ends('c-1');
    expect(await s.pushes()).toBe(false);
    await s.allowed('c-2');
    await s.ends('c-2');
    expect([await s.pushes(), s.cards.length, branchesIn(s.remote)]).toEqual([false, 4, '']);
  }));

  it('is asked about for itself where the CLI let the command that names it run with no prompt', () => run(['deny'], async (s) => {
    for (const step of [s.asks, s.runs]) await step('c-1');
    expect([await s.pushes(), s.cards.length, branchesIn(s.remote)]).toEqual([false, 1, '']);
  }));

  onHost('is left to its own question where the remote does not say in time what the command would replace', () => run([], async (s) => {
    const silent = createServer(() => undefined);
    try {
      const port = await portOf(silent);
      for (const args of [['tag', 'v1'], ['remote', 'set-url', 'origin', `http://127.0.0.1:${String(port)}/a.git`]]) execFileSync('git', args, { cwd: s.work });
      expect(await s.asks('c-1', 'git push origin +refs/tags/v1')).toBe('it publishes');
    } finally { silent.closeAllConnections(); silent.close(); }
  }));

  it('is asked about for itself where the CLI does not say the user allowed the command, whatever it says later', () => run([null, 'deny'], async (s) => {
    for (const step of [s.asks, () => s.prompt('terminal'), s.runs]) await step('c-1');
    const unsaid = await s.pushes();
    s.allows('c-1');
    expect([unsaid, await s.pushes(), s.cards.length, branchesIn(s.remote)]).toEqual([false, false, 3, '']);
  }));

  it('is asked about for itself where what the user allowed is another call', () => run([null, 'deny'], async (s) => {
    await s.allowed('c-1');
    s.allows('c-0');
    expect([await s.pushes(), s.cards.length, branchesIn(s.remote)]).toEqual([false, 2, '']);
  }));

  it('asks again where one push went on that yes, another command began, or it goes elsewhere', () => run([null, 'deny', null, 'deny', 'deny'], async (s) => {
    await s.allowed('c-1');
    expect(await s.pushes()).toBe(true);
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'more'], { cwd: s.work, env: { ...workerEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    expect(await s.pushes()).toBe(false);
    await s.allowed('c-2');
    expect(await s.pushes(['push', '-q', 'origin', 'HEAD:other'])).toBe(false);
    await s.asks('c-3', 'ls');
    expect(await s.pushes()).toBe(false);
    expect([s.cards.length, branchesIn(s.remote)]).toEqual([5, 'main']);
  }));

  it('carries what tells it from one to an address shown the same, on its own question and on the command’s', () => run([null, null, null], async (s) => {
    await s.asks('c-1');
    await s.prompt('terminal');
    await s.pushes();
    await s.pushes(['push', '-q', s.remote, 'HEAD:main']);
    const exact = s.cards.map(({ req }) => req.exact);
    expect(exact.every((digest) => typeof digest === 'string' && !digest.includes(s.remote))).toBe(true);
    expect([exact[1] === exact[2], exact[0] === exact[1]]).toEqual([true, false]);
  }));
});

describe('a push of what a closed session left running', () => {
  const push = { at: '/repo', remote: 'origin', url: 'https://host.test/a.git', refs: ['refs/heads/a 1 refs/heads/a 0'], whole: true, exact: 'its digest' };
  it.each([['goes on a yes', 'allow', null], ['is refused on a no', 'deny', expect.stringMatching(/^not pushed: /u)], ['is refused with the reason where nobody answered', { refused: 'nobody was there' }, 'not pushed: nobody was there']] as const)('is the user’s to answer whatever the dial, and %s', async (_what, said, told) => {
    const asked: PermissionRequest[] = [];
    expect(await openLaunch.left((req) => { asked.push(req); return Promise.resolve(said); })(push)).toEqual(told);
    expect(asked.map((req) => [isUnjailed(req), req.exact, req.what.includes('https://host.test/a.git')])).toEqual([[true, 'its digest', true]]);
  });
});

describe('the git a session’s commands start', () => {
  /** As a program in a terminal has it. Without a level above it, a bash whose input is a socket reads `~/.bashrc` in place of `BASH_ENV`. */
  const SHELLS = { SHELL: '/bin/bash', SHLVL: '1' };
  onHost('is the one their shell finds, whose startup may put another first', async () => {
    const dir = await tempDir(), startup = join(dir, 'startup'), git = join(dir, 'git');
    await writeFile(git, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeFile(startup, `PATH=${dir}:$PATH\n`);
    const asked = async (more: object): Promise<string> => { const way = await sessionsHeld.way({ ...workerEnv(), ...SHELLS, ...more }, { cwd: dir, shell: '$SHELL' }); return way.ok ? way.value : way.error; };
    expect(await asked({ BASH_ENV: startup })).toContain(`${git} did not run a hook set in config`);
    expect(await asked({})).not.toContain(git);
  });

  onHost('is asked in one way in all of them, the hooks folder where one finds a git that runs no hook set in config', async () => {
    const dir = await tempDir(), startup = join(dir, 'startup');
    await writeFile(join(dir, 'git'), `#!/bin/sh\n[ "$3" != hook ] || { echo "error: cannot find a hook named pre-push" >&2; exit 1; }\nPATH=${JSON.stringify(process.env['PATH'] ?? '')}\nexec git "$@"\n`, { mode: 0o755 });
    await writeFile(startup, `PATH=${dir}:$PATH\n`);
    expect(await sessionsHeld.way({ ...workerEnv(), ...SHELLS, BASH_ENV: startup }, { cwd: dir, shell: undefined })).toEqual(ok('folder'));
  });
});

describe('what the pool hands a session', () => {
  it('has Briefy’s say on its calls and pushes only where it is asked for with no sandbox and its CLI’s calls are read', () => {
    const got: RoomSpawn[] = [], { reads } = claudeCodeAdapter.room ?? {};
    const born = (o: { readonly reads?: typeof reads; readonly open?: RoomSpawn['open'] }): void => {
      const door: RoomDoor = { ready: () => Promise.resolve(err('not asked')), ...(o.reads === undefined ? {} : { reads: o.reads }), open: (_o, r) => { got.push(r); return { id: 'room-1', capability: claudeCodeAdapter.capability, send: () => saying(''), interrupt: () => Promise.resolve(), close: () => Promise.resolve() }; } };
      bornOn(claudeCodeAdapter, rawSpawn({ cwd: '/', onPermission: () => Promise.resolve('deny') }), { door, spawn: { session: 's', resume: false, cli: { file: '', version: '', note: '' }, token: null, told: () => undefined } }, { memory: null, session: o.open === undefined ? {} : { open: o.open }, open: openLaunch });
    };
    const open = { environment: undefined };
    for (const o of [{ reads, open }, { reads }, { open }]) born(o);
    expect(got.map(({ asks, push }) => [typeof asks, typeof push])).toEqual([['function', 'function'], ['undefined', 'undefined'], ['undefined', 'undefined']]);
  });
});

describe('a call of a session with no sandbox', () => {
  it('is asked about for a secret, and not for ordinary work or a tool that only looks', () => run([], async (s) => {
    await writeFile(join(s.work, '.env'), 'SERVICE_KEY=held\n');
    expect([await s.asks('c-1', 'cat .env'), await s.asks('c-2', 'npm test')]).toEqual(['it reads a secret', null]);
    expect(s.cards).toEqual([]);
  }));

  it('is the CLI’s own to decide where Briefy cannot read its command whole, and the push it makes asks all the same', () => run(['deny'], async (s) => {
    expect([await s.asks('c-1', 'echo "open'), await s.asks('c-2', 'sudo ls'), s.cards.length]).toEqual([null, null, 0]);
    expect([await s.pushes(), s.cards.length]).toEqual([false, 1]);
  }));

  const CARDS = { recorded: false } as const;
  it('waits for a card at this machine where its CLI keeps no record of its prompt, and does not run without a yes', () => run(['allow', 'deny', null], async (s) => {
    await writeFile(join(s.work, '.env'), 'SERVICE_KEY=held\n');
    const asked = [await s.asks('c-1', 'cat .env'), await s.asks('c-2', 'cat .env'), await s.asks('c-3', 'cat .env'), await s.asks('c-4', 'npm test')];
    expect(asked).toEqual([null, { refused: 'denied by user' }, { refused: 'not run: the question about it was not answered. Try it again to be asked again.' }, null]);
    expect(s.cards.map(({ here, req }) => [here, req.lasts, req.what.endsWith(': it reads a secret')])).toEqual([[true, undefined, true], [true, undefined, true], [true, undefined, true]]);
  }, CARDS));

  it('shows on one card each thing its call does that is asked about', () => run(['allow'], async (s) => {
    expect(await s.asks('c-1')).toBeNull();
    const [card, ...more] = s.cards;
    expect([more, card?.req.what.includes('.env'), card?.req.what.includes('it throws away stashed work')]).toEqual([[], true, true]);
  }, { recorded: false, callsIn: () => [{ kind: 'read', path: '.env' }, { kind: 'read', path: 'notes.txt' }, { kind: 'shell', command: 'git stash clear' }] }));

  it('lets the one push its command names go on that yes, until the next command or the end of the turn', () => run(['allow', 'deny', 'allow', 'deny', 'allow', 'deny'], async (s) => {
    expect([await s.asks('c-1'), await s.pushes(), branchesIn(s.remote)]).toEqual([null, true, 'main']);
    expect(await s.pushes(['push', '-q', 'origin', 'HEAD:other'])).toBe(false);
    // Git asks about no push that has nothing to send.
    gitIn(s.work, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'two']);
    await s.asks('c-2');
    await s.asks('c-3', 'ls');
    expect(await s.pushes()).toBe(false);
    await s.asks('c-4');
    await s.told({ kind: 'ended', how: 'done' });
    expect(await s.pushes()).toBe(false);
    expect([s.cards.length, s.heard]).toEqual([6, ['ended']]);
  }, CARDS));
});
