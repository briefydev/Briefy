// What a worker is never given of the person's environment: a secret by where its value came from, whatever its format,
// until the chat model or the person says its variable holds a setting.
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import { seedStore } from '../memory/fixture.js';
import { askedRow, replying } from '../providers/answers-fixture.js';
import type { StreamEvent } from '../providers/types.js';
import { tempDir } from './fixture.js';
import { keptOutOf } from './kept-out.js';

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

/** The modules fresh, so one test's answers and chat model are not the next one's. */
const fresh = async (): Promise<{ readonly kept: typeof import('./kept-out.js'); readonly keys: typeof import('../providers/keys.js') }> => {
  vi.resetModules();
  return { kept: await import('./kept-out.js'), keys: await import('../providers/keys.js') };
};
/** A chat model whose door without tools answers `reply`. */
const chatModel = (id: string, reply: string): ReturnType<typeof askedRow> => askedRow(id, replying(reply));
const GOPROXY = 'https://proxy.golang.org,direct', TOKEN = 'q8Zr-31kd-Lw0p-77xa-Hc2n';
const SHELL = { PATH: '/usr/bin:/bin', GOPROXY, DEPLOY_TOKEN: TOKEN };
const nobody = (): Promise<Readonly<Record<string, boolean>>> => Promise.resolve({});
/** Fresh modules judging on a new store, with nobody's word, and what they said. */
const judging = async (): Promise<Awaited<ReturnType<typeof fresh>> & { readonly store: ReturnType<typeof seedStore>; readonly said: string[] }> => {
  const modules = await fresh(), store = seedStore([]), said: string[] = [];
  await modules.kept.judgeEnvNames({ store, yours: nobody, said: (line) => said.push(line) });
  return { ...modules, store, said };
};

describe('which environment variables hold a secret, asked of the chat model by name', () => {
  it('follows every value until the chat model answers, sends it names alone, keeps its answer and follows only secrets', async () => {
    const { kept, keys, store, said } = await judging();
    expect(await kept.takeShellEnv(SHELL)).toEqual(ok(2));
    expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe('[secret hidden] [secret hidden]');
    expect(keys.keyVariables(['GOPROXY', 'DEPLOY_TOKEN'])).toEqual(['GOPROXY', 'DEPLOY_TOKEN']);
    const chat = chatModel('openai-api:m', '```json\n{"GOPROXY": false, "DEPLOY_TOKEN": true}\n```');
    kept.chatIs(chat.c);
    await vi.waitFor(() => { expect(said).toHaveLength(1); });
    const sent = JSON.stringify(chat.asked);
    expect([sent.includes('GOPROXY'), sent.includes('DEPLOY_TOKEN'), sent.includes(GOPROXY), sent.includes(TOKEN), chat.asked.map((q) => q.tools)]).toEqual([true, true, false, false, [[]]]);
    expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe(`${GOPROXY} [secret hidden]`);
    expect(keys.keyVariables(['GOPROXY', 'DEPLOY_TOKEN'])).toEqual(['DEPLOY_TOKEN']);
    expect(store.envNamesJudged()).toEqual(ok(new Map([['GOPROXY', false], ['DEPLOY_TOKEN', true]])));
    expect([said[0]?.includes('GOPROXY'), said[0]?.includes('DEPLOY_TOKEN'), chat.closed()]).toEqual([true, false, 1]);
  });

  it('asks a name once: a later daemon reads the kept answer, and your word stands over the model', async () => {
    const store = seedStore([]);
    expect([store.judgeEnvName('GOPROXY', false), store.judgeEnvName('DEPLOY_TOKEN', true)]).toEqual([ok(undefined), ok(undefined)]);
    const { kept, keys } = await fresh(), chat = chatModel('openai-api:m', '{}');
    await kept.judgeEnvNames({ store, yours: () => Promise.resolve({ GOPROXY: true }), said: () => undefined });
    await kept.takeShellEnv(SHELL);
    kept.chatIs(chat.c);
    expect(chat.asked).toEqual([]);
    expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe('[secret hidden] [secret hidden]');
    await kept.judgeEnvNames({ store, yours: () => Promise.resolve({ DEPLOY_TOKEN: false }), said: () => undefined });
    expect(keys.secretsHidden(`${GOPROXY} ${TOKEN}`)).toBe(`${GOPROXY} ${TOKEN}`);
  });

  it('keeps every value a secret where the reply cannot be read, and asks the next chat model again', async () => {
    const { kept, keys, store, said } = await judging();
    await kept.learnKeptOut(SHELL);
    const vague = chatModel('openai-api:vague', 'GOPROXY looks like a setting to me.');
    kept.chatIs(vague.c);
    await vi.waitFor(() => { expect(vague.closed()).toBe(1); });
    expect([keys.secretsHidden(`${GOPROXY} ${TOKEN}`), store.envNamesJudged()]).toEqual(['[secret hidden] [secret hidden]', ok(new Map())]);
    const next = chatModel('openai-api:next', '{"GOPROXY": false}');
    kept.chatIs(next.c);
    await vi.waitFor(() => { expect(said).toHaveLength(1); });
    expect([keys.secretsHidden(`${GOPROXY} ${TOKEN}`), next.asked]).toEqual([`${GOPROXY} [secret hidden]`, [expect.anything()]]);
  });

  it('asks again at the next chance where the question failed, and says why the values stay secrets', async () => {
    const { kept, keys, said } = await judging();
    await kept.learnKeptOut(SHELL);
    const events: StreamEvent[] = [{ type: 'error', message: 'the network is down' }], chat = askedRow('openai-api:m', events);
    kept.chatIs(chat.c);
    await vi.waitFor(() => { expect(said.map((line) => line.includes('the network is down'))).toEqual([true]); });
    expect([said[0]?.includes('2 environment variables'), keys.secretsHidden(`${GOPROXY} ${TOKEN}`)]).toEqual([true, '[secret hidden] [secret hidden]']);
    events.splice(0, events.length, ...replying('{"GOPROXY": false, "DEPLOY_TOKEN": true}'));
    expect(await kept.takeShellEnv(SHELL)).toEqual(ok(0));
    await vi.waitFor(() => { expect(said).toHaveLength(2); });
    expect([keys.secretsHidden(`${GOPROXY} ${TOKEN}`), chat.asked.length]).toEqual([`${GOPROXY} [secret hidden]`, 2]);
  });
});
