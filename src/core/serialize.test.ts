// What is asked while a run is under way joins it until it has taken what it was asked, and is run after it from then on.
import { expect, it } from 'vitest';
import { joined, type AskedRun } from './serialize.js';

type Run = { readonly asked: AskedRun<string>; readonly over: PromiseWithResolvers<string> };
const started = (): { readonly ask: (input: string) => Promise<string>; readonly runs: Run[] } => {
  const runs: Run[] = [];
  const ask = joined<string, string>((asked) => { const over = Promise.withResolvers<string>(); runs.push({ asked, over }); return over.promise; }, (waiting, next) => (next === 'alone' ? null : `${waiting}+${next}`));
  return { ask, runs };
};

it('begins the first at once, and gives it what is asked until it takes it', async () => {
  const { ask, runs } = started(), first = ask('a'), second = ask('b');
  expect([runs.length, runs[0]?.asked.takes()]).toEqual([1, 'a+b']);
  runs[0]?.over.resolve('done');
  expect(await Promise.all([first, second])).toEqual(['done', 'done']);
});

it('runs one after it what is asked once it has taken, what may not join, and what is asked as those wait', async () => {
  const { ask, runs } = started(), first = ask('a'), alone = ask('alone'), after = [ask('b')];
  expect(runs[0]?.asked.takes()).toBe('a+b');
  after.push(ask('c'));
  // One that fails holds up nothing that waits.
  runs[0]?.over.reject(new Error('it did not start'));
  await expect(first).rejects.toThrow('it did not start');
  await expect(after[0]).rejects.toThrow('it did not start');
  expect([runs.length, runs[1]?.asked.takes()]).toEqual([2, 'alone+c']);
  runs[1]?.over.resolve('done');
  expect(await Promise.all([alone, after[1]])).toEqual(['done', 'done']);
});
