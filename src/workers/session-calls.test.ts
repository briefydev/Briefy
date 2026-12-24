// A call of a session with no sandbox: the daemon says whether Briefy asks about it, and with none to ask only a read of a
// secret and a publish are refused.
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { scan } from '../core/shell-scan.js';
import { MOVED_CALL } from '../core/words.js';
import { sessionsHeld } from '../tools/session-held.js';
import { MARKED_CLI } from './adapter.js';
import { claudeCodeAdapter } from './claude-code.js';
import { tempDir } from './fixture.js';
import { lastAsked, sessionCalls } from './session-calls.js';

const reads = claudeCodeAdapter.room?.reads;
if (reads === undefined) throw new Error('the CLI’s calls are not read');
const GONE = err('the daemon is reconnecting');
const said = async (tool: string, input: object, answer: Result<unknown, string>): Promise<{ readonly said: unknown; readonly asked: readonly unknown[]; readonly waits: readonly string[] }> => {
  const cwd = await tempDir(), asked: unknown[] = [], waits: string[] = [];
  const calls = sessionCalls({ workerId: 'room-1', ask: (...call) => { asked.push(call); return Promise.resolve(answer); }, reads, weigh: sessionsHeld.weigh(cwd), asks: (id) => { waits.push(id); } });
  return { said: await calls({ tool, input, id: 'c-1', log: '' }), asked, waits };
};

describe('a call of a session with no sandbox', () => {
  it.each([['is the CLI’s own where the daemon says nothing', ok(null), null], ['is asked about for the daemon’s reason', ok('it publishes'), { asks: 'it publishes' }],
    ['is refused once its task goes on in the sandbox', err(MOVED_CALL), { refused: MOVED_CALL }]] as const)('%s', async (_what, answer, told) => {
    const input = { command: 'ls' };
    expect(await said('Bash', input, answer)).toEqual({ said: told, asked: [['judge', { workerId: 'room-1', tool: 'Bash', input, call: { id: 'c-1', log: '' } }]], waits: answer.ok && answer.value !== null ? ['c-1'] : [] });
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
    const lines = ['./mylang build --emit=ir src/main.my', "./mylang check --want-fd 3 <<'IN' 3<<'OUT'\nlet a = 1\nIN\nit's 1\nOUT"];
    expect(scan(lines[1] ?? '').unsure).toBe(true);
    expect(await Promise.all(lines.map(async (command) => (await said('Bash', { command }, GONE)).said))).toEqual([null, null]);
  });

  it('that cannot be read is the CLI’s own by the daemon’s word, and with no daemon is not run and may be made again', async () => {
    const answered = async (answer: Result<unknown, string>): Promise<unknown> =>
      sessionCalls({ workerId: 'room-1', ask: () => Promise.resolve(answer), reads, weigh: () => Promise.reject(new Error('unreadable')), asks: () => undefined })({ tool: 'Bash', input: { command: 'ls' }, id: 'c-1', log: '' });
    expect([await answered(ok(null)), await answered(GONE)]).toEqual([null, { refused: 'not run yet: Briefy could not read this call, which is no rule against it, and Briefy could not be asked. Open Briefy, then try again.' }]);
  });
});

describe('the call a push goes out on', () => {
  it('is the last one the CLI was to ask about, where the user allowed that one', async () => {
    const last = lastAsked(), byUser = (id: string): Promise<boolean> => Promise.resolve(id !== 'c-2');
    expect(await last.allowed()).toBeNull();
    last.asks('c-1');
    expect(await last.allowed()).toBeNull();
    last.hears({ env: {}, byUser, close: () => undefined });
    expect(await last.allowed()).toBe('c-1');
    last.asks('c-2');
    expect(await last.allowed()).toBeNull();
  });
});
