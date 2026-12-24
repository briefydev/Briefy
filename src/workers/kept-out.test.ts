// What a worker is never given of the person's environment: a secret by where its value came from, whatever its format,
// until the chat model or the person says its variable holds a setting.
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import { seedStore } from '../memory/fixture.js';
import { askedOn } from '../providers/answers.js';
import { askedRow, replying } from '../providers/answers-fixture.js';
import type { Candidate } from '../providers/index.js';
import type { StreamEvent } from '../providers/types.js';
import { tempDir } from './fixture.js';
import { keptOutOf, type Ask } from './kept-out.js';

describe('the environment kept out of workers', () => {
  it('knows each value it keeps out by the value, whatever its format: never one a worker gets, a place, or one too short to follow', async () => {
    const [home, place, other] = await Promise.all([tempDir(), tempDir(), tempDir()]), missing = join(home, 'not-there-on-disk');
    const base = {
      PATH: `/usr/bin:${missing}/bin`, HOME: home, CLOUD_SECRET: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', PLAIN_NAME: 'correct-Horse-9-battery',
      COPY_OF_PATH: missing, WORKDIR: place, SEARCH: `${place}:${other}`, NODE_ENV: 'development', SHORT: 'hunter2', WORDS: 'bun --bun src/daemon.ts',
    };
    expect(await keptOutOf(base)).toEqual([{ said: 'the value of CLOUD_SECRET', value: base.CLOUD_SECRET, variable: 'CLOUD_SECRET' }, { said: 'the value of PLAIN_NAME', value: base.PLAIN_NAME, variable: 'PLAIN_NAME' }]);
  });
});

const logged = vi.hoisted((): string[] => []);
vi.mock('../core/log.js', async (original) => ({ ...(await original<typeof import('../core/log.js')>()), log: (line: string) => { logged.push(line); } }));

/** The modules fresh, so one test's answers and chat model are not the next one's. */
const fresh = async (): Promise<{ readonly kept: typeof import('./kept-out.js'); readonly keys: typeof import('../providers/keys.js') }> => {
  vi.resetModules();
  logged.length = 0;
  return { kept: await import('./kept-out.js'), keys: await import('../providers/keys.js') };
};
/** How the session puts a question to `c` (`front-session.ts asideFor`), unmetered here. */
const askOf = (c: Candidate): Ask => askedOn(c, (door) => door);
/** A chat model whose door without tools answers `reply`. */
const chatModel = (id: string, reply: string): ReturnType<typeof askedRow> => askedRow(id, replying(reply));
const GOPROXY = 'https://proxy.golang.org,direct', TOKEN = 'q8Zr-31kd-Lw0p-77xa-Hc2n';
const SHELL = { PATH: '/usr/bin:/bin', GOPROXY, DEPLOY_TOKEN: TOKEN };
const nobody = (): Promise<Readonly<Record<string, boolean>>> => Promise.resolve({});
/** Fresh modules judging on a new store, with nobody's word, and what the person was told. */
const judging = async (): Promise<Awaited<ReturnType<typeof fresh>> & { readonly store: ReturnType<typeof seedStore>; readonly said: string[] }> => {
  const modules = await fresh(), store = seedStore([]), said: string[] = [];
  await modules.kept.judgeEnvNames({ store, yours: nobody, said: (line) => said.push(line) });
  return { ...modules, store, said };
};

/** The chat moves to a model that answers GOPROXY holds a setting, and is heard once its answer is applied. */
const nextModelHeard = async (judged: Awaited<ReturnType<typeof judging>>): Promise<ReturnType<typeof chatModel>> => {
  const next = chatModel('openai-api:next', '{"GOPROXY": false}');
  judged.kept.chatIs(next.c, askOf(next.c));
  await vi.waitFor(() => { expect(judged.keys.keyVariables(['GOPROXY'])).toEqual([]); });
  return next;
};

describe('which environment variables hold a secret, asked of the chat model by name', () => {
  it('follows every value until the chat model answers, sends it names alone, keeps its answer and follows only secrets', async () => {
    const { kept, keys, store, said } = await judging();
    expect(await kept.takeShellEnv(SHELL)).toEqual(ok(2));
    expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe('[secret hidden] [secret hidden]');
    expect(keys.keyVariables(['GOPROXY', 'DEPLOY_TOKEN'])).toEqual(['GOPROXY', 'DEPLOY_TOKEN']);
    const chat = chatModel('openai-api:m', '```json\n{"GOPROXY": false, "DEPLOY_TOKEN": true}\n```');
    kept.chatIs(chat.c, askOf(chat.c));
    await vi.waitFor(() => { expect(logged).toHaveLength(1); });
    const sent = JSON.stringify(chat.asked);
    expect([sent.includes('GOPROXY'), sent.includes('DEPLOY_TOKEN'), sent.includes(GOPROXY), sent.includes(TOKEN), chat.asked.map((q) => q.tools)]).toEqual([true, true, false, false, [[]]]);
    expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe(`${GOPROXY} [secret hidden]`);
    expect(keys.keyVariables(['GOPROXY', 'DEPLOY_TOKEN'])).toEqual(['DEPLOY_TOKEN']);
    expect(store.envNamesJudged()).toEqual(ok(new Map([['GOPROXY', false], ['DEPLOY_TOKEN', true]])));
    // It holds nothing of the person's, so it is the log's to keep and no news to them.
    expect([logged[0]?.includes('GOPROXY holds a setting, not a secret'), logged[0]?.includes('put "GOPROXY": true inside "envSecrets"'), logged[0]?.includes('DEPLOY_TOKEN'), chat.closed()]).toEqual([true, true, false, 1]);
    ['GOPROXY', 'DEPLOY_TOKEN'].forEach(kept.secretHeld);
    expect(said).toEqual([]);
  });

  it('asks a name once: a later daemon reads the kept answer, and your word stands over the model', async () => {
    const store = seedStore([]);
    expect([store.judgeEnvName('GOPROXY', false), store.judgeEnvName('DEPLOY_TOKEN', true)]).toEqual([ok(undefined), ok(undefined)]);
    const { kept, keys } = await fresh(), chat = chatModel('openai-api:m', '{}');
    await kept.judgeEnvNames({ store, yours: () => Promise.resolve({ GOPROXY: true }), said: () => undefined });
    await kept.takeShellEnv(SHELL);
    kept.chatIs(chat.c, askOf(chat.c));
    expect(chat.asked).toEqual([]);
    expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe('[secret hidden] [secret hidden]');
    await kept.judgeEnvNames({ store, yours: () => Promise.resolve({ DEPLOY_TOKEN: false }), said: () => undefined });
    expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe(`${GOPROXY} ${TOKEN}`);
  });

  it('keeps every value a secret where the reply cannot be read, and asks the next chat model again', async () => {
    const judged = await judging(), { kept, keys, store } = judged;
    await kept.learnKeptOut(SHELL);
    const vague = chatModel('openai-api:vague', 'GOPROXY looks like a setting to me.');
    kept.chatIs(vague.c, askOf(vague.c));
    await vi.waitFor(() => { expect(vague.closed()).toBe(1); });
    expect([keys.secretsHidden(`${GOPROXY} ${TOKEN}`), store.envNamesJudged()]).toEqual(['[secret hidden] [secret hidden]', ok(new Map())]);
    const next = await nextModelHeard(judged);
    expect([keys.secretsHidden(`${GOPROXY} ${TOKEN}`), next.asked]).toEqual([`${GOPROXY} [secret hidden]`, [expect.anything()]]);
  });

  it('asks again at the next chance where the question failed, and says why a value stays a secret only once it holds work', async () => {
    const { kept, keys, said } = await judging();
    await kept.learnKeptOut(SHELL);
    const events: StreamEvent[] = [{ type: 'error', message: 'the network is down' }], chat = askedRow('openai-api:m', events);
    kept.chatIs(chat.c, askOf(chat.c));
    await vi.waitFor(() => { expect(logged.map((line) => line.includes('the network is down'))).toEqual([true]); });
    expect(said).toEqual([]);
    // Named as a read of it is, by its value; told once, and never of a file or a variable answered for.
    ['the value of DEPLOY_TOKEN', 'DEPLOY_TOKEN', '.env'].forEach(kept.secretHeld);
    expect([said.length, said[0]?.includes('DEPLOY_TOKEN may hold a secret, and openai-api:m could not be asked whether it does (the network is down)'), keys.secretsHidden(`${GOPROXY} ${TOKEN}`)]).toEqual([1, true, '[secret hidden] [secret hidden]']);
    events.splice(0, events.length, ...replying('{"GOPROXY": false, "DEPLOY_TOKEN": true}'));
    expect(await kept.takeShellEnv(SHELL)).toEqual(ok(0));
    await vi.waitFor(() => { expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe(`${GOPROXY} [secret hidden]`); });
    ['GOPROXY', 'DEPLOY_TOKEN'].forEach(kept.secretHeld);
    expect([said.length, chat.asked.length]).toEqual([1, 2]);
  });

  it('holds the read of a short variable only once it is said to hold a secret, never its value, and follows a long one with spaces then', async () => {
    const { kept, keys, said } = await judging(), PHRASE = 'correct horse battery staple', SHORT = 'hunter2';
    expect(await kept.takeShellEnv({ PATH: '/usr/bin:/bin', DB_PASS: SHORT, PASSPHRASE: PHRASE, NODE_ENV: 'development', MODE: 'fast' })).toEqual(ok(0));
    const names = ['DB_PASS', 'PASSPHRASE', 'NODE_ENV', 'MODE'];
    expect([keys.keyVariables(names), keys.secretsHidden(`${SHORT} ${PHRASE}`)]).toEqual([[], `${SHORT} ${PHRASE}`]);
    const chat = chatModel('openai-api:m', '{"DB_PASS": true, "PASSPHRASE": true, "NODE_ENV": false}');
    kept.chatIs(chat.c, askOf(chat.c));
    await vi.waitFor(() => { expect(keys.keyVariables(names)).toEqual(['DB_PASS', 'PASSPHRASE']); });
    expect([keys.secretsHidden(`${SHORT} ${PHRASE}`), JSON.stringify(chat.asked).includes(SHORT), said]).toEqual([`${SHORT} [secret hidden]`, false, []]);
  });

  it('waits 15 seconds for an answer that does not come, or until the call is stopped, then keeps the value a secret', async () => {
    const { kept, keys } = await judging(), WAIT_MS = 15_000, stop = new AbortController();
    await kept.learnKeptOut(SHELL);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const silent = askedRow('openai-api:silent', [], new Promise(() => undefined));
      let over = 0;
      const count = (): void => { over += 1; };
      kept.chatIs(silent.c, askOf(silent.c));
      const waits = [kept.namesAnswered().then(count), kept.namesAnswered(stop.signal).then(count)];
      stop.abort();
      await waits[1];
      await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
      expect([over, kept.inQuestion('GOPROXY'), kept.inQuestion('the value of GOPROXY'), kept.inQuestion('.env')]).toEqual([1, true, true, false]);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all(waits);
      expect([over, kept.inQuestion('GOPROXY'), keys.keyVariables(['GOPROXY'])]).toEqual([2, false, ['GOPROXY']]);
    } finally { vi.useRealTimers(); }
  });

  it('asks again after a round that throws, and logs that it could not ask', async () => {
    const { kept, keys, said, store } = await judging(), judge = { yours: nobody, said: (line: string) => said.push(line) };
    await kept.judgeEnvNames({ ...judge, store: { envNamesJudged: store.envNamesJudged, judgeEnvName: () => { throw new Error('the store is closed'); } } });
    const chat = chatModel('openai-api:m', '{"GOPROXY": false, "DEPLOY_TOKEN": true, "DB_PASS": true}');
    kept.chatIs(chat.c, askOf(chat.c));
    await kept.takeShellEnv({ ...SHELL, DB_PASS: 'hunter2' });
    await vi.waitFor(() => { expect(logged.map((line) => line.includes('the store is closed'))).toEqual([true]); });
    await kept.judgeEnvNames({ ...judge, store });
    await vi.waitFor(() => { expect(keys.keyVariables(['GOPROXY', 'DEPLOY_TOKEN', 'DB_PASS'])).toEqual(['DEPLOY_TOKEN', 'DB_PASS']); });
    expect(said).toEqual([]);
  });

  // An agent chat's only door besides its conversation runs the agent with its own tools in the person's folder.
  it('asks nothing of a chat model with no door without tools, keeps every value a secret, says so once one holds work, and asks the next model', async () => {
    const judged = await judging(), { kept, keys, said } = judged;
    await kept.learnKeptOut(SHELL);
    const agent = askedRow('acp:cursor', replying('{"GOPROXY": false}')), c = { ...agent.c, sealed: null, proof: agent.c.open };
    kept.chatIs(c, askOf(c));
    await vi.waitFor(() => { expect(logged).toHaveLength(1); });
    expect([said, agent.asked, keys.secretsHidden(`${GOPROXY} ${TOKEN}`)]).toEqual([[], [], '[secret hidden] [secret hidden]']);
    ['GOPROXY', 'GOPROXY'].forEach(kept.secretHeld);
    expect([said.length, said[0]?.includes('GOPROXY may hold a secret, and acp:cursor is not asked which variables do (the chat’s model (acp:cursor) has no tool-free door to ask through)')]).toEqual([1, true]);
    // The line to paste keeps it a secret as it stands, so pasted unread it gives nothing away.
    expect(said[0]).toContain('put "GOPROXY": true inside "envSecrets"');
    expect(await kept.takeShellEnv({ ...SHELL, OTHER_TOKEN: 'Zx81-Qp02-Lm77-Rt45-Kd19' })).toEqual(ok(1));
    await new Promise((resolve) => setImmediate(resolve));
    expect([said.length, agent.asked]).toEqual([1, []]);
    const next = await nextModelHeard(judged);
    expect([keys.secretsHidden(`${GOPROXY} ${TOKEN}`), JSON.stringify(next.asked).includes('OTHER_TOKEN')]).toEqual([`${GOPROXY} [secret hidden]`, true]);
  });
});
