// What an aside is handed (task #445's probe): the rules, the stable parts, the changing ones — in that order, never
// cut to fit, a held card pointed to, and nothing of one ask in another's message.
import { describe, expect, it } from 'vitest';
import { ASIDE_INPUT } from '../core/budgets.js';
import { ok, type Result } from '../core/result.js';
import { askInput, type Ask, type Once } from './answerer.js';
import { assembled, putAside, type AsideInput } from './aside-input.js';

const CARD = 'a node cli that sums numbers';
const input: AsideInput = {
  rules: 'answer in one word',
  parts: [
    { name: 'line', head: 'the line: ', text: 'add a flag', stable: false },
    { name: 'card', head: 'the project: ', text: CARD, stable: true },
    { name: 'empty', head: 'nothing: ', text: '', stable: false },
  ],
};

const promptOf = (r: Result<{ readonly prompt: string }, string>): string => (r.ok ? r.value.prompt : `refused: ${r.error}`);

describe('the order a cache can keep', () => {
  it('puts the rules first, the stable parts next and the changing ones last, a blank line between', () => {
    expect(promptOf(assembled(input, { budget: 100 }))).toBe(`answer in one word\n\nthe project: ${CARD}\n\nthe line: add a flag`);
  });

  it('leaves out a part with nothing in it, head and all', () => {
    expect(promptOf(assembled(input, { budget: 100 }))).not.toContain('nothing:');
  });
});

describe('a part the session already holds', () => {
  it('points to a card the prefix carries word for word, instead of sending it twice', () => {
    const prompt = promptOf(assembled(input, { budget: 100, held: CARD }));
    expect(prompt).not.toContain(CARD);
    expect(prompt).toContain('the project: (the same text as in your instructions above, unchanged)');
  });

  it('sends a card that changed since the session opened whole, so the aside reads it as it is now', () => {
    const changed = { ...input, parts: input.parts.map((p) => (p.name === 'card' ? { ...p, text: `${CARD}, and now multiplies` } : p)) };
    expect(promptOf(assembled(changed, { budget: 100, held: CARD }))).toContain(`${CARD}, and now multiplies`);
  });

  it('never points to a changing part, even one the prefix happens to carry', () => {
    expect(promptOf(assembled(input, { budget: 100, held: `${CARD}\nadd a flag` }))).toContain('the line: add a flag');
  });
});

describe('what cannot be put together', () => {
  it('refuses a budget that is not a whole number of tokens above 0', () => {
    for (const budget of [0, -1, 1.5, Number.NaN]) expect(promptOf(assembled(input, { budget }))).toMatch(/^refused: an aside's input budget/u);
  });
  it('refuses empty rules', () => {
    expect(promptOf(assembled({ ...input, rules: '  ' }, { budget: 100 }))).toMatch(/^refused: an aside needs the rules/u);
  });
  it('refuses a part with no name', () => {
    expect(promptOf(assembled({ ...input, parts: [{ name: ' ', text: 'x', stable: false }] }, { budget: 100 }))).toBe("refused: part 1 of the aside's input has no name");
  });
  it('refuses two parts of one name', () => {
    expect(promptOf(assembled({ ...input, parts: [...input.parts, { name: 'line', text: 'again', stable: false }] }, { budget: 100 }))).toBe("refused: the aside's input names “line” twice");
  });

  it('says an input over its budget, naming every part and its size — and cuts none of it', () => {
    const big = { ...input, parts: [...input.parts, { name: 'evidence', text: 'e'.repeat(1000), stable: false }] };
    const said = promptOf(assembled(big, { budget: 50 }));
    expect(said).toMatch(/^refused: the aside's decision inputs are ~\d+ tokens, over its budget of 50, and none of them is cut to fit: /u);
    for (const name of ['rules', 'card', 'line', 'evidence']) expect(said).toContain(`${name} ~`);
  });
});

/** A door that records what it is put, answering `ok` — with or without a card in its prefix. */
const door = (prefix = ''): { readonly once: Once; readonly prompts: string[] } => {
  const prompts: string[] = [];
  const once: Once = Object.assign(
    (prompt: string): Promise<Result<string, string>> => {
      prompts.push(prompt);
      return Promise.resolve(ok('ok'));
    },
    { held: () => prefix },
  );
  return { once, prompts };
};

describe('one aside on a door', () => {
  it('makes no call for an input over its budget, and returns why', async () => {
    const d = door();
    const said = await putAside(d.once, { ...input, parts: [{ name: 'evidence', text: 'e'.repeat(1000), stable: false }] }, { budget: 50, maxOutputTokens: 8 });
    expect(said.ok).toBe(false);
    expect(d.prompts).toHaveLength(0);
  });

  it('asks the door what its session holds', async () => {
    const d = door(`you are the supervisor.\n${CARD}`);
    await putAside(d.once, input, { budget: 100, maxOutputTokens: 8 });
    expect(d.prompts[0]).not.toContain(CARD);
  });
});

// The answerer's input: everything its decision needs, and nothing of a second worker's question.
describe('two workers asking at once', () => {
  const ask = (n: string): Ask => ({ question: `question ${n}?`, options: [`yes ${n}`, `no ${n}`], brief: `brief ${n}`, card: CARD, recalled: [`fact ${n}`], trace: [`call ${n}`] });
  /** Each worker's question put on one door, one after the other: the prompts the door was put, in order. */
  const asked = async (...workers: readonly string[]): Promise<readonly string[]> => {
    const d = door();
    for (const n of workers) await putAside(d.once, askInput(ask(n)), { budget: ASIDE_INPUT.answerer, maxOutputTokens: 8 });
    return d.prompts;
  };

  it('carries every input the answer is decided on', async () => {
    const [a = ''] = await asked('one');
    for (const piece of [CARD, 'brief one', 'fact one', 'call one', 'question one?', 'yes one · no one']) expect(a).toContain(piece);
  });

  it('shares the rules and the card as one leading run of bytes, and neither carries the other’s own parts', async () => {
    const [a = '', b = ''] = await asked('one', 'two');
    const shared = a.slice(0, a.indexOf('the owner asked for:'));
    expect(shared).toContain(CARD);
    expect(b.startsWith(shared)).toBe(true);
    for (const piece of ['brief one', 'fact one', 'call one', 'question one?']) expect(b).not.toContain(piece);
    for (const piece of ['brief two', 'fact two', 'call two', 'question two?']) expect(a).not.toContain(piece);
  });
});
