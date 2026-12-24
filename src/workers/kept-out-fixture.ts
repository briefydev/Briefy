// The chat model being asked which environment variables hold secrets, its answer held until a test lets it come, and all
// of it forgotten as that test ends.
import { onTestFinished, vi } from 'vitest';
import { seedStore } from '../memory/fixture.js';
import { askedOn } from '../providers/answers.js';
import { askedRow, replying } from '../providers/answers-fixture.js';
import { chatIs, judgeEnvNames, learnKeptOut, namesAnswered } from './kept-out.js';

export const SETTING = 'GOPROXY', TOKEN = 'DEPLOY_TOKEN';

/** `SETTING` and `TOKEN` learnt and asked about under a chat model named `id`; `answer` lets its `reply` come; `said`: what
 *  the person was told. */
export const namesBeingAsked = async (id: string, reply = JSON.stringify({ [SETTING]: false, [TOKEN]: true })): Promise<{ readonly answer: () => void; readonly said: readonly string[] }> => {
  const told: string[] = [];
  let answer = (): void => undefined;
  const heard = new Promise<void>((resolve) => { answer = resolve; });
  const chat = askedRow(id, replying(reply), heard);
  const judge = { store: seedStore([]), yours: () => Promise.resolve({}), said: (line: string) => { told.push(line); } };
  onTestFinished(async () => {
    answer();
    await namesAnswered();
    await learnKeptOut({});
    // No model signed in, and a store that has answered nothing: as a daemon starts.
    chatIs({ ...chat.c, id: 'none:offline' }, askedOn(chat.c, (door) => door));
    await judgeEnvNames({ ...judge, store: seedStore([]) });
  });
  await learnKeptOut({ PATH: '/usr/bin:/bin', [SETTING]: 'https://proxy.golang.org,direct', [TOKEN]: 'q8Zr-31kd-Lw0p-77xa-Hc2n' });
  await judgeEnvNames(judge);
  chatIs(chat.c, askedOn(chat.c, (door) => door));
  await vi.waitFor(() => { if (chat.asked.length === 0) throw new Error('not asked yet'); });
  return { answer, said: told };
};
