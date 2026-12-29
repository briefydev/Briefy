// What a caller is told of a reached goal whose answer is checked once more: a right answer, a wrong one, and a claim.
import { expect, it } from 'vitest';
import { played, SITE } from './loop-fixture.js';

const page = { url: SITE, lines: ['h1 "Desks" [e1]', 'text "Oak desk £120" [e2]', 'text "Pine desk £85" [e3]'] };
const says = (answer: string, more: object = {}): object => ({ steps: [], done: { answer, shows: ['Oak desk £120'], ...more } });
const verdict = (o: { readonly wrong?: readonly object[]; readonly unseen?: readonly object[] }): object => ({ steps: [], stuck: JSON.stringify({ asks: ['cheapest', 'its price'], wrong: [], unseen: [], ...o }) });
const CHEAPER = { ask: 1, fact: 'the oak desk is the cheapest', quote: 'Pine desk £85' };
const checked = (moves: readonly object[], ask: { readonly goal: string; readonly kind?: 'check' } = { goal: 'find the cheapest desk' }): ReturnType<typeof played> => played({ page, moves, ask, checksAnswer: true });

it('a wrong answer goes back once with the page’s own words, and the corrected one is given', async () => {
  const { ended, said } = await checked([says('Oak, £120.'), verdict({ wrong: [CHEAPER] }), says('Pine, £85.'), verdict({})]);
  expect(said[1]).toContain('The answer: Oak, £120.');
  expect(said[2]).toContain('the oak desk is the cheapest, but the page says "Pine desk £85"');
  expect(ended).toMatchObject({ by: 'done', said: 'Pine, £85.' });
});

it.each([['a goal', 'find the cheapest desk', undefined], ['a claim', 'the oak desk is the cheapest', 'check']] as const)('%s whose answer the page contradicts twice is not done', async (_what, goal, kind) => {
  const wrong = [says('Oak, £120.', { holds: true }), verdict({ wrong: [CHEAPER] })];
  const { ended, said } = await checked([...wrong, ...wrong], { goal, ...(kind === undefined ? {} : { kind }) });
  expect([ended.by, ended.said.includes('Pine desk £85')]).toEqual(['unconfirmed', true]);
  expect(said[1]?.includes('The claim holds. Oak')).toBe(kind === 'check');
});

it('an act that took effect is not made again after its answer was wrong, unless it is asked for once more', async () => {
  const add = { step: 'click', ref: 'e2', does: 'changes', outcome: 'milk is added' }, lines = (n: number): string[] => ['button "Add" [e2]', `status "${String(n)} to-dos" [e3]`];
  let count = 5;
  const list = { url: SITE, lines: lines(count) }, done = { answer: 'There are 7 to-dos.', shows: ['6 to-dos'] };
  const { ended, said, sent } = await played({
    page: list, checksAnswer: true, on: (_s, now) => { count += 1; now.lines = lines(count).map((l) => l.replace('e2', `e2${String(count)}`)); return undefined; },
    moves: [{ steps: [add], done }, verdict({ wrong: [{ ask: 1, fact: 'there are 7 to-dos', quote: '+ status "6\\tto-dos" [e3]\n+ button "Add" [e26]' }] }), { steps: [{ ...add, ref: 'e26' }] }, { steps: [{ ...add, ref: 'e26' }] }, { steps: [], stuck: 'enough' }],
  });
  expect(said[1]).toContain('+ status "6 to-dos" [e3]');
  expect(said[2]).toContain('do not make it again');
  expect(said[3]).toContain('was not made again: it ran before the answer was checked and took effect (milk is added)');
  expect(said[4]).toContain('7 to-dos');
  expect([sent.length, ended.by]).toEqual([2, 'stuck']);
});

it('a right answer stands against words the page never showed, and names what was not checked', async () => {
  const { ended, said } = await checked([says('Oak, £120.'), verdict({ wrong: [{ ...CHEAPER, quote: 'Ash desk £60' }], unseen: [{ ask: 2, fact: 'the price includes delivery' }] })]);
  expect(ended).toMatchObject({ by: 'done', said: 'Oak, £120.\nNot checked: the oak desk is the cheapest\nNot checked: the price includes delivery' });
  expect(said).toHaveLength(2);
});

it('an answer no verdict came for is not given as done', async () => {
  const { ended } = await checked([says('Oak, £120.'), { steps: [], stuck: 'all fine' }]);
  expect([ended.by, ended.said.includes('no verdict came')]).toEqual(['unconfirmed', true]);
});
