// The supervisor's voice, rule by rule (§27 P8). Each `WHEN … SHALL …` of the item has its check here or in
// front-self.test.ts's E78 corpus; what a program cannot see is not asserted.
import { describe, expect, it } from 'vitest';
import { FILLER, fillerIn, VOICE } from './voice.js';
import { askedToBeExplained, firstLineAnswers, lineBudget, readingOf, voiceOf } from './voice-fixture.js';

describe('the first line is the answer', () => {
  it.each([
    ['#12 is queued behind #11'],
    ['$4.74 over 9 turns'],
    ['src/harness/front.ts:122'],
    ['no such command: /review-models — /help lists every command'],
    ['mode auto-edits · manual · auto-edits · full-auto · plan'],
    ['→ implement #1 · done when: the change is committed on the task branch'],
    ['Use `/merge 3`.'],
  ])('%s leads with it', (text) => {
    expect(firstLineAnswers(text)).toBe(true);
  });

  it.each([
    ['Sure — happy to look into that for you.'],
    ['Here you go:'],
    ['Great — so about that.'],
  ])('%s is a preamble, not an answer', (text) => {
    expect(firstLineAnswers(text)).toBe(false);
  });

  it('reads past a leading blank line, which says nothing', () => {
    expect(firstLineAnswers('\n\n#3 merged')).toBe(true);
  });
});

describe('the banned phrases are a list, and the list is the judge', () => {
  it.each([...FILLER])('%s opens nothing', (phrase) => {
    expect(fillerIn(`${phrase} the answer is 4.`)).toBe(phrase);
  });

  it('fires on an opener, never on the same words mid-sentence', () => {
    expect(fillerIn('The result is certainly wrong.')).toBeNull();
    expect(fillerIn('- Certainly, I can do that')).toBe('certainly');
  });

  it('counts zero hits on the answers Briefy writes itself', () => {
    for (const text of ['front: codex · workers: none ready here', '→ implement #1 · done when: tests pass', 'nothing priced · 0 tokens over 0 turns']) expect(fillerIn(text)).toBeNull();
  });
});

describe('the line budget', () => {
  it('is short unless being explained is what was asked for', () => {
    expect(lineBudget('what merged')).toBe(VOICE.answerLines);
    expect(lineBudget('/why 3')).toBe(VOICE.explainedLines);
    expect(lineBudget('explain the limiter')).toBe(VOICE.explainedLines);
    expect(lineBudget('walk me through the merge')).toBe(VOICE.explainedLines);
    expect(askedToBeExplained('/report 7')).toBe(true);
    // F-e4/R24, audit 2026-10-22: independent boundary twins for the
    // deterministic line judge. These fixtures say nothing about a live model.
    const four = ['#3 merged', 'checks passed', 'branch kept', 'done'].join('\n');
    expect(voiceOf('what merged', four).ok).toBe(true);
    expect(voiceOf('what merged', `${four}\nnext`).why).toBe('5 lines over 4');
    const twelve = Array.from({ length: 12 }, (_, i) => `step ${String(i + 1)}`).join('\n');
    expect(voiceOf('explain the limiter', twelve).ok).toBe(true);
    expect(voiceOf('explain the limiter', `${twelve}\nnext`).why).toBe('13 lines over 12');
  });
});

describe('the whole verdict', () => {
  // F-e78 ledger (§27 P8, task row 81): E78's unchanged judge moves to voice-fixture.ts, with the real
  // corpus replies in front-self.test.ts. Keep both line budgets and their first rejected line.
  it.each([['what merged', 4], ['explain what merged', 12]] as const)('holds %s to exactly its line budget', (input, budget) => {
    const reply = Array.from({ length: budget }, () => '#3 merged').join('\n');
    expect(voiceOf(input, reply)).toMatchObject({ ok: true, lines: budget, budget, leads: true, filler: null });
    expect(voiceOf(input, `${reply}\n#4 merged`)).toMatchObject({ ok: false, lines: budget + 1, budget });
  });

  it('names every rule a reply broke, and nothing else', () => {
    const bad = voiceOf('what merged', ['Great question!', 'a', 'b', 'c', 'd', 'e', 'f'].join('\n'));
    expect(bad.ok).toBe(false);
    expect(bad.why).toContain('filler: great question');
    expect(bad.why).toContain(`7 lines over ${String(VOICE.answerLines)}`);
    expect(voiceOf('what merged', '#3 merged into main').ok).toBe(true);
    expect(voiceOf('what merged', '').ok).toBe(false);
    expect(voiceOf('what merged', 'Hello there').leads).toBe(false);
    expect(voiceOf('what merged', 'Sure, #3 merged').filler).toBe('sure');
  });
});

// The owner, 2026-11-26: "nothing should be vague and everything should be in precise", "avoid being robotic" — as
// Briefy's default, and counted. What a program can count in an answer; what it cannot is said in `voice-fixture.ts`.
describe('one answer, read for what can be counted in it', () => {
  it('finds nothing off in an answer that leads, names its facts and stops', () => {
    const r = readingOf('is anything failing?', 'No. #142 is running and #141 is done.\nIt waits on `/merge 141`.');
    expect(r.faults).toEqual([]);
    expect(r).toMatchObject({ sentences: 3, bare: 1, hedges: [], closer: null, restates: false });
  });

  it('says what is off, each in the words a person would read', () => {
    const vague = readingOf('why is the build slow?', 'It might be the cache — perhaps. Builds are generally slow for many reasons. Things probably vary a lot.\nI hope this helps!');
    expect(vague.faults).toEqual(['4 hedges in 22 words: might, perhaps, generally, probably', 'no number, name, path or command in 4 sentences', '1 clauses joined by a dash', 'ends on a formula: i hope this helps']);
    expect(readingOf('q', `The build is slow because ${'the cache key changes on every single turn and '.repeat(4)}nothing is reused.`).faults).toEqual(['a sentence of 44 words']);
    expect(readingOf('q', 'We utilize the cache in order to save time, ensuring speed.').faults).toEqual(['stuffy: utilize, in order to', '1 comments tacked on']);
    expect(readingOf('can I drop the dev server task now?', 'You asked whether you can drop it. Yes.').faults).toEqual(['says the question back']);
    expect(readingOf('can I drop the dev server task now?', 'Can you drop the dev server task now? Yes.').restates).toBe(true);
    expect(readingOf('q', '## Answer\n\nYes.').faults).toEqual(['a heading on a short answer']);
  });

  it('counts prose only: a command is as long as it is, a table row is no sentence, and one doubt is honest', () => {
    const long = `Run this:\n\n\`\`\`sh\n${'npm run build && '.repeat(12)}true\n\`\`\`\n\n| option | cost |\n|---|---|\n| a — the first | $1 |`;
    expect(readingOf('how do I build?', long)).toMatchObject({ sentences: 1, longest: 2, dashed: 0, faults: [] });
    expect(readingOf('q', 'It is probably the cache: `key` changes each turn. Freeze it in src/cache.ts.').faults).toEqual([]);
    // An offer of the next step is the answer's last useful line, never a formula.
    expect(readingOf('q', 'SAVE20 is applied twice, so 100 gives 64.\nWant me to file a fix?').closer).toBeNull();
    expect(readingOf('q', '- one **bold** point in 2 files\n- two\n\n# Head\n\ntext\nmore\nlines\nhere\nnow')).toMatchObject({ bullets: 2, headings: 1, bold: 1, faults: [] });
  });
});
