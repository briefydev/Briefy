// A call of a session with no sandbox: the daemon says whether Briefy asks about it, and with none to ask only a read of a
// secret and a publish are refused.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { digestsOf, dropDigests, holdDigests, MOST_STRETCHES } from '../core/known-digests.js';
import { err, ok, type Result } from '../core/result.js';
import { scan } from '../core/shell-scan.js';
import { MOVED_CALL, NOT_ANSWERING } from '../core/words.js';
import type { OwnCall } from '../providers/types.js';
import { sessionsHeld } from '../tools/session-held.js';
import { MARKED_CLI } from './adapter.js';
import { claudeCodeAdapter } from './claude-code.js';
import { tempDir, until } from './fixture.js';
import { roomDoors } from './index.js';
import { callsAt, lastAsked, LATE, sessionCalls, type SessionReads } from './session-calls.js';

const reads = claudeCodeAdapter.room?.reads;
if (reads === undefined) throw new Error('the CLI’s calls are not read');
/** A holder that has no list of the secrets Briefy knows. */
const UNKNOWN = { whole: () => false, slow: () => undefined } as const;
const GONE = err('the daemon is reconnecting');
const said = async (tool: string, input: object, answer: Result<unknown, string>, by: SessionReads = reads): Promise<{ readonly said: unknown; readonly asked: readonly unknown[]; readonly waits: readonly string[] }> => {
  const cwd = await tempDir(), asked: unknown[] = [], waits: string[] = [];
  await writeFile(join(cwd, '.env'), 'SERVICE_KEY=held\n');
  const calls = sessionCalls({ workerId: 'room-1', ask: (...call) => { asked.push(call); return Promise.resolve(answer); }, reads: by, weigh: sessionsHeld.weigh(cwd), ...UNKNOWN, asks: (id) => { waits.push(id); } });
  return { said: await calls({ tool, input, id: 'c-1', log: '', cwd: '' }), asked, waits };
};

describe('a call of a session with no sandbox', () => {
  it.each([['is the CLI’s own where the daemon says nothing', ok(null), null], ['is asked about for the daemon’s reason', ok('it publishes'), { asks: 'it publishes' }],
    ['goes on with the daemon’s yes', ok({ allowed: true }), { allowed: true }],
    ['is refused where the daemon’s card said no', ok({ refused: 'denied by user' }), { refused: 'denied by user' }],
    ['is refused once its task goes on in the sandbox', err(MOVED_CALL), { refused: MOVED_CALL }]] as const)('%s', async (_what, answer, told) => {
    const input = { command: 'ls' };
    expect(await said('Bash', input, answer)).toEqual({ said: told, asked: [['judge', { workerId: 'room-1', tool: 'Bash', input, call: { id: 'c-1', log: '', cwd: '' } }, undefined]], waits: answer.ok && typeof answer.value === 'string' ? ['c-1'] : [] });
  });

  it('is the CLI’s own with no daemon, but for a publish and a read of a secret, which say what makes them pass', async () => {
    const refused = (why: string): object => ({ refused: `${why}, and Briefy could not be asked. Open Briefy, then try again.` });
    const rows = [['Bash', { command: 'npm test' }, null], ['Edit', { file_path: 'a.txt', old_string: 'a', new_string: 'b' }, null], ['WebSearch', { query: 'a' }, null],
      ['Bash', { command: 'git push origin main' }, refused('it publishes')], ['Read', { file_path: '.env' }, refused('it reads a secret')], ['Bash', { command: 'sudo ls' }, null], ['Bash', { command: 'ssh host.test' }, null], ['Bash', { command: 'pbpaste' }, null], ['Bash', { command: 'echo "open' }, null],
      ['Bash', { command: 'sudo git push origin main' }, refused('it publishes')], ['Bash', { command: 'sudo ls && cat .env' }, refused('it reads a secret')],
      ['Bash', { command: 'git stash clear' }, { asks: 'it throws away stashed work, which ^Z cannot bring back' }]] as const;
    expect(await Promise.all(rows.map(async ([tool, input]) => (await said(tool, input, GONE)).said))).toEqual(rows.map(([, , told]) => told));
  });

  it('is refused with no daemon where a CLI’s own command publishes, posts or can spend, and beside a deletion too', async () => {
    const review = `${MARKED_CLI.program} ultrareview 5`, rows = [
      ['qwen autofix-pr push 5', 'Briefy could not check these commits for secrets. It publishes'], ['copilot -p hi --share-gist', 'it posts what others can read'],
      [review, 'it can spend money'], [`${review} --post`, 'it posts what others can read, and it can spend money'],
    ] as const;
    expect(await Promise.all(rows.map(async ([command]) => (await said('Bash', { command }, GONE)).said))).toEqual(rows.map(([, why]) => ({ refused: `${why}, and Briefy could not be asked. Open Briefy, then try again.` })));
    for (const command of ['git stash clear && git push origin main', `git stash clear && ${review}`]) expect((await said('Bash', { command }, GONE)).said).toHaveProperty('refused');
  });

  it('is the CLI’s own where it runs a program of a language Briefy does not know, in a line it cannot read whole too', async () => {
    const lines = ['./mylang build --emit=ir src/main.my', "./mylang check --want 'let a = 1"];
    expect(scan(lines[1] ?? '').unsure).toBe(true);
    expect(await Promise.all(lines.map(async (command) => (await said('Bash', { command }, GONE)).said))).toEqual([null, null]);
  });

  it('that cannot be read is the CLI’s own by the daemon’s word, and with no daemon is not run and may be made again', async () => {
    const answered = async (answer: Result<unknown, string>): Promise<unknown> =>
      sessionCalls({ workerId: 'room-1', ask: () => Promise.resolve(answer), reads, weigh: () => Promise.reject(new Error('unreadable')), ...UNKNOWN, asks: () => undefined })({ tool: 'Bash', input: { command: 'ls' }, id: 'c-1', log: '', cwd: '' });
    expect([await answered(ok(null)), await answered(GONE)]).toEqual([null, { refused: 'not run yet: Briefy could not read this call, which is no rule against it, and Briefy could not be asked. Open Briefy, then try again.' }]);
  });

  it('waits for a card where its CLI keeps no record of its prompt, and with no daemon is refused only for a publish, a secret and a deletion', async () => {
    const by = { callsIn: reads.callsIn }, refused = (why: string): object => ({ refused: `${why}, and Briefy could not be asked. Open Briefy, then try again.` });
    const rows = [['git push origin main', refused('it publishes')], ['cat .env', refused('it reads a secret')], ['git stash clear', refused('it throws away stashed work, which ^Z cannot bring back')], ['sudo ls', null], ['ssh host.test', null], ['ls', null]] as const;
    expect(await Promise.all(rows.map(async ([command]) => (await said('Bash', { command }, GONE, by)).said))).toEqual(rows.map(([, told]) => told));
    expect((await said('Bash', { command: 'ls' }, ok(null), by)).asked).toEqual([['judge', { workerId: 'room-1', tool: 'Bash', input: { command: 'ls' }, call: { id: 'c-1', log: '', cwd: '' } }, undefined]]);
  });

  it('has its hook told that it is asked about before the daemon answers, and no other call', async () => {
    const cwd = await tempDir(), told: string[] = [];
    const run = (command: string, answer: Promise<Result<unknown, string>>): ReturnType<ReturnType<typeof sessionCalls>> => {
      const calls = sessionCalls({ workerId: 'room-1', ask: () => answer, reads, weigh: sessionsHeld.weigh(cwd), ...UNKNOWN, asks: () => undefined });
      return calls({ tool: 'Bash', input: { command }, id: 'c-1', log: '', cwd: '' }, { signal: new AbortController().signal, asked: () => { told.push(command); } });
    };
    expect([await run('npm test', Promise.resolve(ok(null))), told]).toEqual([null, []]);
    const answer = Promise.withResolvers<Result<unknown, string>>(), pushes = run('git push origin main', answer.promise);
    expect(await until(() => told.length > 0, 5000)).toBe(true);
    answer.resolve(ok('it publishes'));
    expect([await pushes, new Set(told)]).toEqual([{ asks: 'it publishes' }, new Set(['git push origin main'])]);
  });

  it('has its hook wait where it takes long to read, and then goes by what was read in it', async () => {
    const answers: unknown[] = [];
    for (const found of [null, { why: 'it reads a secret', held: true }]) {
      const reading = Promise.withResolvers<typeof found>(), waits = Promise.withResolvers<undefined>();
      const calls = sessionCalls({ workerId: 'room-1', ask: () => Promise.resolve(GONE), reads: { callsIn: reads.callsIn }, weigh: () => reading.promise, ...UNKNOWN, asks: () => undefined });
      const said = calls({ tool: 'Bash', input: { command: 'cat notes.txt' }, id: 'c-1', log: '', cwd: '' }, { signal: new AbortController().signal, asked: () => { waits.resolve(undefined); } });
      await waits.promise;
      reading.resolve(found);
      answers.push(await said);
    }
    expect(answers).toEqual([null, { refused: 'it reads a secret, and Briefy could not be asked. Open Briefy, then try again.' }]);
  });

  it('is refused where the daemon is there and does not answer, asked once, with its hook told that it is taken', async () => {
    const taken = Promise.withResolvers<undefined>();
    let asked = 0;
    const ask = async (): Promise<Result<unknown, string>> => { asked += 1; await taken.promise; return err(LATE); };
    const calls = sessionCalls({ workerId: 'room-1', ask, reads: { callsIn: reads.callsIn }, weigh: () => Promise.resolve(null), ...UNKNOWN, asks: () => undefined });
    expect(await calls({ tool: 'Bash', input: { command: 'cat notes.txt' }, id: 'c-1', log: '', cwd: '' }, { signal: new AbortController().signal, asked: () => { taken.resolve(undefined); } })).toEqual({ refused: NOT_ANSWERING });
    expect(asked).toBe(1);
  });

  it('is the CLI’s own to ask about where the holder found something in it, over the daemon’s yes', async () => {
    expect((await said('Bash', { command: 'cat .env' }, ok({ allowed: true }))).said).toBeNull();
  });

  it('is the CLI’s own to ask about where the user’s rules say so at that call, over a yes, and refused all the same', async () => {
    const answers: Result<unknown, string>[] = [ok({ allowed: true }), ok({ allowed: true }), ok({ refused: 'denied by user' }), err(LATE)], rules = [false, true, true, true], at = { cwd: '/w', env: {} }, asked: unknown[] = [];
    const by: SessionReads = { callsIn: () => [], takesYes: true, refusesLate: true, keepsRules: (given) => { asked.push(given); return rules[asked.length - 1] === true; } };
    const calls = sessionCalls({ workerId: 'room-1', ask: () => Promise.resolve(answers.shift() ?? GONE), reads: by, at, weigh: () => Promise.resolve(null), whole: () => true, slow: () => undefined, asks: () => undefined });
    const said: unknown[] = [];
    for (let n = 0; n < 4; n += 1) said.push(await calls({ tool: 'Bash', input: { command: 'ls' }, id: 'c-1', log: '', cwd: '' }));
    expect(said).toEqual([{ allowed: true }, null, { refused: 'denied by user' }, { refused: NOT_ANSWERING }]);
    expect(asked).toEqual([at, at]);
  });

  describe('and the daemon does not answer in time', () => {
    const VALUE = 'a-value-that-is-kept';
    /** The CLIs whose calls are asked about, by the tool each hands a command to. */
    const SHELLS = new Map([['claude-code', 'Bash'], ['codex', 'Bash'], ['gemini', 'run_shell_command'], ['qwen', 'run_shell_command'], ['opencode', 'bash'], ['kilo', 'bash'], ['copilot', 'Bash'], ['crush', 'bash'], ['pi', 'bash'], ['goose', 'shell'], ['grok', 'run_terminal_command'], ['kimi', 'Bash']]);
    const readers = roomDoors().flatMap(({ capability: { id }, room }) => (room?.reads === undefined ? [] : [{ id, by: room.reads, tool: SHELLS.get(id) ?? '' }]));
    /** What is said of each command, and how often the row is told that Briefy is slow. */
    const late = async ({ by, tool }: { readonly by: SessionReads; readonly tool: string }, commands: readonly string[], card: Result<unknown, string> = err(LATE)): Promise<{ readonly said: readonly unknown[]; readonly slow: number }> => {
      const cwd = await tempDir(), slow = vi.fn(), said: unknown[] = [];
      await writeFile(join(cwd, '.env'), 'SERVICE_KEY=held\n');
      const ask = (method: string): Promise<Result<unknown, string>> => Promise.resolve(method === 'judge' ? err(LATE) : card);
      const calls = sessionCalls({ workerId: 'room-1', ask, reads: by, weigh: sessionsHeld.weigh(cwd), whole: sessionsHeld.whole, slow, asks: () => undefined });
      for (const command of commands) said.push(await calls({ tool, input: { command }, id: 'c-1', log: '', cwd: '' }));
      return { said, slow: slow.mock.calls.length };
    };
    const refusedFor = (why: string): unknown => { const has: unknown = expect.stringContaining(why); return { refused: has }; };
    const knows = (): void => { holdDigests(digestsOf([{ said: 'the value of KEPT', value: VALUE }], ['KEPT'], 'a key')); };
    afterEach(dropDigests);

    it('names a tool for each CLI whose calls are asked about', () => {
      expect(readers.map(({ id }) => id).toSorted()).toEqual([...SHELLS.keys()].toSorted());
    });

    it.each(readers)('lets $id run what was read to its end with nothing found, where its CLI refuses no late call, says once that Briefy is slow, and runs no publish, secret or deletion', async (cli) => {
      knows();
      const { said, slow } = await late(cli, ['ls', 'git push origin main', 'cat .env', 'git stash clear', 'npm test']);
      const no = refusedFor('Briefy could not be asked'), stashed: unknown = expect.stringContaining('stashed work'), asked = cli.by.record === undefined ? no : { asks: stashed };
      const [unheard, times] = cli.by.refusesLate === true ? [{ refused: NOT_ANSWERING }, 0] : [null, 1];
      expect(said).toEqual([unheard, no, no, asked, unheard]);
      expect(slow).toBe(times);
    });

    it('runs none that holds a value Briefy knows, that could not be read whole or that was not read to its end', async () => {
      knows();
      const cli = { by: { callsIn: reads.callsIn }, tool: 'Bash' }, open = "echo 'it";
      expect(scan(open).unsure).toBe(true);
      const { said, slow } = await late(cli, [`echo ${VALUE}`, open, `echo ${'x'.repeat(MOST_STRETCHES + VALUE.length)}`]);
      expect(said).toEqual([refusedFor('it reads a secret'), { refused: NOT_ANSWERING }, { refused: NOT_ANSWERING }]);
      expect(slow).toBe(0);
    });

    it('runs none until the holder has the list, also one that comes while the call is read', async () => {
      const cli = { by: { callsIn: reads.callsIn }, tool: 'Bash' };
      expect((await late(cli, ['ls'])).said).toEqual([{ refused: NOT_ANSWERING }]);
      const reading = Promise.withResolvers<null>(), slow = vi.fn();
      const calls = sessionCalls({ workerId: 'room-1', ask: () => Promise.resolve(err(LATE)), reads: cli.by, weigh: () => reading.promise, whole: sessionsHeld.whole, slow, asks: () => undefined });
      const said = calls({ tool: 'Bash', input: { command: 'ls' }, id: 'c-1', log: '', cwd: '' });
      knows();
      reading.resolve(null);
      expect([await said, slow.mock.calls]).toEqual([{ refused: NOT_ANSWERING }, []]);
    });

    it('waits for a card that is up, and goes by its answer', async () => {
      knows();
      const card = Promise.withResolvers<Result<unknown, string>>(), up = Promise.withResolvers<undefined>(), over = vi.fn(), slow = vi.fn();
      const ask = (method: string): Promise<Result<unknown, string>> => { if (method === 'judge') return Promise.resolve(ok('it reads a secret')); up.resolve(undefined); return card.promise; };
      const said = sessionCalls({ workerId: 'room-1', ask, reads: { callsIn: reads.callsIn }, weigh: () => Promise.resolve(null), whole: sessionsHeld.whole, slow, asks: () => undefined })({ tool: 'Bash', input: { command: 'ls' }, id: 'c-1', log: '', cwd: '' });
      void said.then(over);
      await up.promise;
      expect(over).not.toHaveBeenCalled();
      card.resolve(ok({ refused: 'denied by user' }));
      expect([await said, slow.mock.calls]).toEqual([{ refused: 'denied by user' }, []]);
    });
  });

  it.each([['on its card', { callsIn: reads.callsIn }, ['judge', 'judgeOnCard'], null], ['in its CLI’s prompt', reads, ['judge'], { asks: 'it reads a secret' }]] as const)(
    'that the daemon alone finds something in has its hook told before it is asked about, %s', async (_where, by, methods, told) => {
      const seen: string[] = [], ask = (method: string): Promise<Result<unknown, string>> => { seen.push(method); return Promise.resolve(ok(method === 'judge' ? 'it reads a secret' : null)); };
      const calls = sessionCalls({ workerId: 'room-1', ask, reads: by, weigh: () => Promise.resolve(null), ...UNKNOWN, asks: () => undefined });
      expect(await calls({ tool: 'Bash', input: { command: 'cat notes.txt' }, id: 'c-1', log: '', cwd: '' }, { signal: new AbortController().signal, asked: () => { seen.push('told'); } })).toEqual(told);
      expect(seen).toEqual(['judge', 'told', ...methods.slice(1)]);
    });

  it('is refused where the daemon found something in it and is gone before its card is answered', async () => {
    const ask = (method: string): Promise<Result<unknown, string>> => Promise.resolve(method === 'judge' ? ok('it reads a secret') : GONE);
    const calls = sessionCalls({ workerId: 'room-1', ask, reads: { callsIn: reads.callsIn }, weigh: () => Promise.resolve(null), ...UNKNOWN, asks: () => undefined });
    expect(await calls({ tool: 'Bash', input: { command: 'cat notes.txt' }, id: 'c-1', log: '', cwd: '' })).toEqual({ refused: 'it reads a secret, and Briefy could not be asked. Open Briefy, then try again.' });
  });

  it('says everything it is asked about, not the first alone', async () => {
    const by: SessionReads = { callsIn: () => [{ kind: 'read', path: 'notes.txt' }, { kind: 'read', path: '.env' }, { kind: 'shell', command: 'git stash clear' }] };
    expect((await said('Many', {}, GONE, by)).said).toEqual({ refused: 'it reads a secret; it throws away stashed work, which ^Z cannot bring back, and Briefy could not be asked. Open Briefy, then try again.' });
  });
});

describe('what a call does', () => {
  it('of a search is a read of where it looks and of each file it is held to, and is asked about where one is a secret', async () => {
    const at = (input: object): unknown => callsAt(reads, { tool: 'Grep', input, id: '', log: '', cwd: '/w' });
    expect(at({ pattern: 'a', path: 'src', glob: '{.env,a.ts} *.md' })).toEqual([{ kind: 'read', path: '/w/src', files: ['/w/src/.env', '/w/src/a.ts', '/w/src/*.md'], from: '/w' }]);
    const refused = { refused: 'it reads a secret, and Briefy could not be asked. Open Briefy, then try again.' };
    const searched = await Promise.all(['.env*', '{.env,a.ts}', '*.ts .env', '*.ts'].map(async (glob) => (await said('Grep', { pattern: 'a', glob }, GONE)).said));
    expect(searched).toEqual([refused, refused, refused, null]);
  });

  it('is read in the folder the call runs in, where its hook names one', () => {
    const calls: readonly OwnCall[] = [{ kind: 'shell', command: 'rm -rf notes' }, { kind: 'read', path: '.env' }, { kind: 'other', name: 'x', input: null }, { kind: 'read', path: 'src', files: ['src/.env'] }];
    const at = (cwd: string): unknown => callsAt({ callsIn: () => calls }, { tool: 'Bash', input: null, id: '', log: '', cwd });
    expect([at(''), at('/elsewhere')]).toEqual([calls, [{ kind: 'shell', command: 'rm -rf notes', from: '/elsewhere' }, { kind: 'read', path: '/elsewhere/.env', from: '/elsewhere' }, calls[2], { kind: 'read', path: '/elsewhere/src', files: ['/elsewhere/src/.env'], from: '/elsewhere' }]]);
  });
});

describe('the call a push goes out on', () => {
  it('is the last one the CLI was to ask about, where the user allowed that one', async () => {
    const last = lastAsked(), byUser = (id: string): Promise<boolean> => Promise.resolve(id !== 'c-2');
    expect(await last.allowed()).toBeNull();
    await last.asks('c-1');
    expect(await last.allowed()).toBeNull();
    last.hears({ env: {}, byUser, close: () => undefined });
    expect(await last.allowed()).toBe('c-1');
    await last.asks('c-2');
    expect(await last.allowed()).toBeNull();
  });
});
