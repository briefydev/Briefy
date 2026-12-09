// The judgement half of T58, with no model in it: what is done with what a reviser says, and what is not taken
// from it. The call itself is proved against a fake provider in `spec.test.ts`; these are the rules that hold
// whatever comes back — the owner's corrections kept, the lists capped, an empty list read as silence, and a
// contradiction believed only when it names a line that was really handed over and an answer really given.
import { describe, expect, it } from 'vitest';
import { SPEC } from '../core/budgets.js';
import { revisePrompt, revisedWith, workerCarried, type Answered, type Revised } from './spec-answered.js';
import { parseSpec, withSpec, type Spec } from './spec.js';
import { freshStore, recording } from './fixture.js';
import { landedTask } from '../memory/fixture.js';
import { createCurator } from '../memory/curator.js';

const ANSWER: Answered = { ask: 'should truncate append an ellipsis?', answer: 'yes, a single … counted inside max' };
const WAS = 'return a string of length max';
const NOW = 'return a string of at most max characters, ending in a single …';
const CORRECTION = 'never widen a public signature without saying so';

const spec = (over: Partial<Spec> = {}): Spec => ({
  size: 'large',
  files: ['src/truncate.ts'],
  follow: '',
  outOfScope: [],
  acceptance: [{ when: 'a long string is given', shall: WAS }],
  omissions: [{ when: 'this task is done', shall: CORRECTION }, { when: 'the new path is given input', shall: 'validate it and refuse what it cannot use' }],
  interfaces: ['truncate(text, max)'],
  assumptions: [],
  answers: [],
  notes: [],
  dropped: [],
  testsFirst: true,
  ...over,
});

describe('carried learning evidence', () => {
  // A fresh read, 2026-12-08: a task stopped while its start waited had its row written over — `spec compiled` after
  // its stop, `task.compiled` after `task.failed`. A stopped task keeps the line it has, and nothing is said.
  it('writes a carried spec again for a running task, and nothing over a stopped one', () => {
    const store = freshStore(), { bus, seen } = recording(), repo = '/r';
    expect(store.ensureTask('2', 'build a list', 'implement').ok).toBe(true);
    const input = { taskId: '2', mode: 'implement', cwd: repo, base: '', line: withSpec('build a list', spec({ writer: '9' })) } as const;
    const context = (): { readonly feedback: readonly string[]; readonly inGoal: boolean } => ({ feedback: [], inGoal: false });
    const compiled = (): number => seen.filter((e) => e.type === 'task.compiled').length;
    expect(workerCarried({ store, bus, repo }, { ...input, stopped: () => 'killed' }, context)).toEqual({ brief: input.line, refused: '' });
    expect(compiled()).toBe(0);
    expect(workerCarried({ store, bus, repo }, input, context)?.refused).toBe('');
    expect(compiled()).toBe(1);
    store.close();
  });

  it('labels ambiguous legacy citations as uncertain without growing the note on reuse', () => {
    const store = freshStore(), { bus } = recording(), repo = '/r';
    expect(store.ensureTask('2', 'build a list', 'implement').ok).toBe(true);
    const input = { taskId: '2', mode: 'implement', cwd: repo, base: '', line: withSpec('build a list', spec({ writer: '2', notes: ['#999 a retained observation'] })) } as const;
    const context = (): { readonly feedback: readonly string[] } => ({ feedback: [] });
    const first = workerCarried({ store, bus, repo }, input, context);
    if (first === null) throw new Error('missing carried spec');
    expect(parseSpec(first.brief)?.notes).toEqual(['#999 Unverified retained note (provenance unavailable): a retained observation']);
    expect(workerCarried({ store, bus, repo }, { ...input, line: first.brief }, context)).toEqual(first);
    store.close();
  });

  it('rechecks cached worker notes even for the same writer, preserving owner and nonmemory notes', () => {
    const store = freshStore(), { bus } = recording(), repo = '/r';
    landedTask(store, '1');
    expect(store.ensureTask('2', 'build a list', 'implement').ok).toBe(true);
    const curator = createCurator(store, bus, repo);
    const candidate = curator.propose({ text: 'when: a list reloads; cause: storage holds strings; fix: serialize it; check: reload the list', kind: 'project', source: 'task:1', provenance: 'worker' });
    const owner = curator.propose({ text: 'keep the public API stable', kind: 'project', source: 'turn:owner', provenance: 'user' });
    if (!candidate.ok || !owner.ok) throw new Error('missing fixture memory');
    const ownerNote = `#${String(owner.value.id)} keep the public API stable`;
    const input = { taskId: '2', mode: 'implement', cwd: repo, base: '', line: withSpec('build a list', spec({ writer: '2', notes: [`#${String(candidate.value.id)} old cached wording`, ownerNote, 'Owner note: preserve keyboard navigation'] })) } as const;
    const context = (): { readonly feedback: readonly string[]; readonly inGoal: boolean } => ({ feedback: [], inGoal: false });
    const first = workerCarried({ store, bus, repo }, input, context);
    if (first === null) throw new Error('missing carried candidate spec');
    const notes = parseSpec(first.brief)?.notes ?? [];
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain('Unverified lesson candidate (task:1)');
    expect(notes[0]).toContain('when: a list reloads');
    expect(notes.slice(1)).toEqual([ownerNote, 'Owner note: preserve keyboard navigation']);
    expect(store.updateTask('1', { brief: 'a different request' }).ok).toBe(true);
    const later = workerCarried({ store, bus, repo }, { ...input, line: first.brief }, context);
    expect(parseSpec(later?.brief ?? '')?.notes).toEqual([ownerNote, 'Owner note: preserve keyboard navigation']);
    expect(store.memoryById(candidate.value.id)).toMatchObject({ value: { source: 'task:1' } });
    store.close();
  });
});

const said = (over: Partial<Revised> = {}): Revised => ({ accept: [], omissions: [], interfaces: [], contradicts: [], ...over });

const lines = (n: number, word: string): { when: string; shall: string }[] =>
  Array.from({ length: n }, (_v, i) => ({ when: 'this task is done', shall: `${word} ${String(i)}` }));

describe('the lines, re-derived with what the developer answered', () => {
  it('takes the re-derived lines and keeps the answer in the brief in their words', () => {
    const { spec: out, refused } = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [CORRECTION], said: said({ accept: [{ when: 'a long string is given', shall: NOW }], interfaces: ['truncate(text: string, max: number): string'] }) });
    expect(refused).toBe('');
    expect(out.acceptance.map((a) => a.shall)).toEqual([NOW]);
    expect(out.interfaces).toEqual(['truncate(text: string, max: number): string']);
    expect(out.answers).toEqual([`${ANSWER.ask} — ${ANSWER.answer}`]);
  });

  it('reads an empty list as nothing to say, never as delete them all', () => {
    const { spec: out } = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [CORRECTION], said: said() });
    expect(out.acceptance.map((a) => a.shall)).toEqual([WAS]);
    expect(out.omissions.map((a) => a.shall)).toEqual([CORRECTION, 'validate it and refuse what it cannot use']);
    expect(out.interfaces).toEqual(['truncate(text, max)']);
  });

  it('settles without widening: a list grows by SPEC.answeredLines at most', () => {
    const { spec: out } = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [CORRECTION], said: said({ accept: lines(20, 'more') }) });
    expect(out.acceptance).toHaveLength(1 + SPEC.answeredLines);
  });

  it('puts the owner’s own correction back at the head of an omission list that dropped it', () => {
    const { spec: out } = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [CORRECTION], said: said({ omissions: [{ when: 'the new path is given input', shall: 'refuse a max below zero' }] }) });
    expect(out.omissions[0]?.shall).toBe(CORRECTION);
    expect(out.omissions.map((a) => a.shall)).toContain('refuse a max below zero');
    expect(out.omissions.length).toBeLessThanOrEqual(SPEC.omissions);
  });

  // The thin-line research, 2026-11-16: the branch-naming line's right answer rewrote an existing test it never named.
  it('makes an answer about a pinned test line an Accept line that names it, inside SPEC.answeredLines', () => {
    const pin = { at: 'src/core/branch.test.ts:59', text: "expect(slugOf('ajoute une tâche — écrans')).toBe('ajoute-une-tache-ecrans');" };
    const answered = [{ ...ANSWER, pin }];
    const naming = (s: Spec): readonly string[] => s.acceptance.filter((a) => a.when.includes(pin.at)).map((a) => a.shall);
    // Written by code: there whether or not the re-derivation could be asked, the line it had kept beside it.
    const unreachable = revisedWith({ spec: spec(), answered, feedback: [], said: null }).spec;
    expect(unreachable.acceptance.map((a) => a.shall)).toContain(WAS);
    expect(naming(unreachable)).toEqual([`meet the answer to “${ANSWER.ask}”: ${ANSWER.answer} — that line is rewritten to expect it`]);
    // A model line gives way to it at the cap, never the reverse.
    const crowded = revisedWith({ spec: spec(), answered, feedback: [], said: said({ accept: lines(20, 'more') }) }).spec;
    expect(crowded.acceptance).toHaveLength(1 + SPEC.answeredLines);
    expect(naming(crowded)).toHaveLength(1);
    // …and where the re-derivation already named the line, it is not said twice.
    const own = { when: `${pin.at} runs`, shall: 'return ajoute-une-tache' };
    expect(naming(revisedWith({ spec: spec(), answered, feedback: [], said: said({ accept: [own] }) }).spec)).toEqual([own.shall]);
    // The reviser is shown the line the answer settles.
    expect(revisePrompt({ base: '', spec: spec(), answered })).toContain(`(it settles what ${pin.at} expects: ${pin.text})`);
  });

  it('changes nothing at all when nobody answered, or when no rung could', () => {
    const none = revisedWith({ spec: spec(), answered: [], feedback: [], said: said({ accept: [{ when: 'x', shall: 'y' }] }) });
    expect(none.spec.acceptance.map((a) => a.shall)).toEqual([WAS]);
    expect(none.spec.answers).toEqual([]);
    const unreachable = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [], said: null });
    expect(unreachable.refused).toBe('');
    expect(unreachable.spec.acceptance.map((a) => a.shall)).toEqual([WAS]);
    expect(unreachable.spec.answers).toHaveLength(1);
  });
});

describe('a contradiction, checked rather than believed', () => {
  it('refuses the task, naming the line and the developer’s own answer', () => {
    const { refused, spec: out } = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [], said: said({ contradicts: [{ shall: WAS, answer: ANSWER.answer }] }) });
    expect(refused).toContain(WAS);
    expect(refused).toContain(ANSWER.answer);
    expect(refused).toContain('answer again to settle it');
    expect(refused).not.toContain('/resume'); // the pause carries the lift; the reason does not repeat it
    // The lines stand as they were: a refused compile writes no spec at all, and never a half-revised one.
    expect(out.acceptance.map((a) => a.shall)).toEqual([WAS]);
  });

  it('names the rest by count, because a row is one line', () => {
    const two = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [CORRECTION], said: said({ contradicts: [{ shall: WAS, answer: ANSWER.answer }, { shall: CORRECTION, answer: ANSWER.answer }] }) });
    expect(two.refused).toContain('(and 1 more)');
  });

  it('reads a line it was handed however the reviser spaced or cased it', () => {
    const { refused } = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [], said: said({ contradicts: [{ shall: '  Return a  string of LENGTH max ', answer: ANSWER.answer }] }) });
    expect(refused).toContain(WAS);
  });

  it('takes a paraphrase of the answer, and quotes the developer instead', () => {
    const { refused } = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [], said: said({ contradicts: [{ shall: WAS, answer: 'the ellipsis counted inside max' }] }) });
    expect(refused).toContain(ANSWER.answer);
  });

  it('stops no task over a line nobody wrote, or an answer nobody gave', () => {
    const invented = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [], said: said({ contradicts: [{ shall: 'a line the spec never carried', answer: ANSWER.answer }] }) });
    expect(invented.refused).toBe('');
    const unrelated = revisedWith({ spec: spec(), answered: [ANSWER], feedback: [], said: said({ contradicts: [{ shall: WAS, answer: 'the copyright holder should be named' }] }) });
    expect(unrelated.refused).toBe('');
  });
});

describe('what the reviser is shown', () => {
  it('names every answer and every line it may change, and says what stopping a task takes', () => {
    const text = revisePrompt({ base: 'Task: add a truncate helper', spec: spec(), answered: [ANSWER] });
    expect(text).toContain(`1. ${ANSWER.ask} → ${ANSWER.answer}`);
    expect(text).toContain(`WHEN a long string is given, THE SYSTEM SHALL ${WAS}`);
    expect(text).toContain(CORRECTION);
    expect(text).toContain('truncate(text, max)');
    expect(text).toContain('a task is stopped by what you put here');
  });

  it('says `(none)` rather than an empty heading, so a list is never read as a missing one', () => {
    const text = revisePrompt({ base: '', spec: spec({ acceptance: [], interfaces: [] }), answered: [ANSWER] });
    expect(text).toContain('Accept:\n(none)');
    expect(text).toContain('Interface:\n(none)');
  });
});
