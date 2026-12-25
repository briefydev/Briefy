// Each worker whose model calls the daemon makes, as shipped, with no sandbox: the gate reads its commands, and none is
// given a key.
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import type { Provider } from '../providers/types.js';
import { openRun } from '../tools/open-run-fixture.js';
import { adaptersFor } from './index.js';
import { model, noModel } from './raw-model-fixture.js';

vi.mock('../providers/openai.js', async (real) => (await import('./raw-model-fixture.js')).standingIn(real));
vi.mock('../providers/anthropic.js', async (real) => (await import('./raw-model-fixture.js')).standingIn(real));

afterEach(() => { noModel(); vi.unstubAllEnvs(); });

const OPENAI = 'sk-kept-in-the-daemon-0123456789', ANTHROPIC = 'sk-ant-api03-kept-in-the-daemon-0123456789';
const read = (path: string) => ({ name: 'read_file', input: { path } });
const LINES = ['echo built', 'cat .env', 'git push origin HEAD:main'];

describe.each([['raw-ollama', 'ollama'], ['raw-openai', OPENAI], ['raw-anthropic', ANTHROPIC]] as const)('an open %s worker', (id, key) => {
  /** The shipped adapter, on a machine with both keys and a local model. */
  const adapter = (now: Provider) => {
    model.now = now;
    const found = adaptersFor({ ...NOTHING_SIGNED_IN, responsesKey: OPENAI, messagesKey: ANTHROPIC, ollama: true, ollamaModels: ['local'] }).find((a) => a.capability.id === id);
    if (found === undefined) throw new Error(`no adapter ${id}`);
    return found;
  };

  it('has a push and a read of a secret asked about, and runs the rest unasked', async () => {
    const { cards, answers, branches } = await openRun(LINES, { adapter, reply: 'deny' });
    expect(cards).toEqual([expect.stringContaining('cat .env'), expect.stringContaining('git push origin HEAD:main')]);
    expect([answers[0], branches]).toEqual(['built', '']);
  });

  it('has both parked on full-auto, with nobody asked', async () => {
    const { cards, parked, branches } = await openRun(LINES, { adapter, dial: 'full-auto' });
    expect([cards, parked.length, branches]).toEqual([[], 2, '']);
  });

  it('has a command that cannot be read whole declined on full-auto, with how to send it again, and goes on', async () => {
    const { cards, parked, answers } = await openRun(['echo "$(echo ")"', 'echo built'], { adapter, dial: 'full-auto' });
    expect([cards, parked.length]).toEqual([[], 1]);
    expect(answers).toEqual([expect.stringContaining('put its text into a file or split the command, and run it again'), 'built']);
  });

  it.each([
    ['plan', 'cat .env'], ['manual', 'cat .env'], ['auto-edits', 'cat .env'], ['full-auto', 'cat .env'],
    ['plan', read('.env')], ['manual', read('.env')], ['auto-edits', read('.env')], ['full-auto', read('.env')],
  ] as const)('asks on %s before %j reads a secret, or parks it on full-auto, and says what a yes means', async (dial, call) => {
    const { cards, parked } = await openRun([call], { adapter, dial, reply: 'deny' }), means = 'later commands of this task can use what it reads without asking again';
    expect([cards, parked]).toEqual(dial === 'full-auto' ? [[], [expect.stringContaining('.env')]] : [[expect.stringMatching(new RegExp(`\\.env.* · ${means}$`, 'u'))], []]);
  });

  it.each([['auto-edits', 'allow', 1, 0], ['auto-edits', 'deny', 1, 0], ['full-auto', 'deny', 0, 1]] as const)('holds no later command for a secret it read: on %s, answered %s, %i asked and %i parked', async (dial, reply, asked, held) => {
    const { cards, parked, answers } = await openRun(['cat .env', 'echo built'], { adapter, dial, reply });
    expect([cards.length, parked.length, answers[1]]).toEqual([asked, held, 'built']);
  });

  // Each dial's reading of a command is the one the chat's own shell has where the machine has no sandbox (`weighed.ts`).
  it.each([
    ['manual', ['echo built > out.txt', 'cat .env', 'git push origin HEAD:main', 'sh ship.sh'], 0],
    ['auto-edits', ['cat .env', 'git push origin HEAD:main', 'a command it ran pushes'], 0],
    ['full-auto', [], 3],
  ] as const)('on %s asks about %j alone', async (dial, asked, held) => {
    const { cards, parked, branches } = await openRun(['ls', 'echo built > out.txt', 'cat .env', 'git push origin HEAD:main', 'sh ship.sh'], { adapter, dial, reply: 'deny' });
    expect(cards.map((card, i) => card.includes(asked[i] ?? 'none'))).toEqual(asked.map(() => true));
    expect([parked.length, branches]).toEqual([held, '']);
  });

  it('has a file tool’s read of a secret asked about as the command’s is, and no other read', async () => {
    const { cards, answers } = await openRun([read('.env'), read('ship.sh')], { adapter, reply: 'deny' });
    expect(cards).toEqual([expect.stringContaining('.env')]);
    expect([answers[0]?.includes('held'), answers[1]]).toEqual([false, 'git push origin HEAD:main']);
    expect((await openRun([read('.env')], { adapter, dial: 'full-auto' })).parked).toHaveLength(1);
  });

  it('gives its commands no key, neither the one its model calls use nor one the daemon was started with', async () => {
    vi.stubEnv('OPENAI_API_KEY', OPENAI);
    vi.stubEnv('ANTHROPIC_API_KEY', ANTHROPIC);
    // Read from the file: a command's answer has the keys Briefy knows hidden in it.
    const { work } = await openRun(['env > seen.txt'], { adapter }), seen = await readFile(join(work, 'seen.txt'), 'utf8');
    expect(model.keys).toEqual([key]);
    expect(seen).toContain('PATH=');
    expect([seen.includes(OPENAI), seen.includes(ANTHROPIC)]).toEqual([false, false]);
  });
});
