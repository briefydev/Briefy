// When-rules (task row 87): the grammar reads a line of its one shape and nothing else, the composer keeps it as a rule
// where a question stays chat, the ack and the read-back say what it does, and no worker's brief carries it.
import { describe, expect, it } from 'vitest';
import { route } from '../core/router.js';
import { compileMemory } from './compile.js';
import { seedStore } from './fixture.js';
import { standingLine } from './own-words.js';
import { ackFor, readBackOf } from './rules.js';
import { isWhen, whenEffect, whenOf } from './when.js';

const RULE = 'when any agent stops on an API error, say continue';

describe('the grammar', () => {
  it('reads the agent, the moment and the words', () => {
    expect(whenOf(RULE)).toEqual({ who: '', moment: 'failed', words: 'continue' });
    expect(whenOf('When Codex finishes a turn, say run the tests')).toEqual({ who: 'codex', moment: 'done', words: 'run the tests' });
    expect(whenOf('whenever an agent stops, type /review')).toEqual({ who: '', moment: 'done', words: '/review' });
    expect(whenOf('when the gemini agent errors out then tell it "try again"')).toEqual({ who: 'gemini', moment: 'failed', words: 'try again' });
    expect(whenOf('when my codex agent hits an error, reply continue')).toEqual({ who: 'codex', moment: 'failed', words: 'continue' });
  });

  it('keeps commas of yours in the words, and reads a line typed over several', () => {
    expect(whenOf('when an agent hits an error, reply continue, and keep going')?.words).toBe('continue, and keep going');
    expect(whenOf('when\nan agent stops,\nsay continue')).toEqual({ who: '', moment: 'done', words: 'continue' });
  });

  it('leaves every other line alone: a question, a remark, a moment it does not know, a refusal', () => {
    for (const line of ['when does the build run?', 'when i run the tests they fail, why', 'when the tests fail, say fix them', "when an agent stops, don't say anything", 'when an agent stops, say', 'say continue when an agent stops']) {
      expect(isWhen(line)).toBe(false);
    }
  });

  it('never reads a paste', () => {
    expect(isWhen(`${RULE} ${'x'.repeat(5000)}`)).toBe(false);
  });
});

describe('the doors a rule goes through', () => {
  // The chat's model keeps it with `remember` (developer drive, 2026-12-10): no word pattern keeps it before the model.
  it('leaves the line to the model, which keeps it as a when-rule, and a question as a question', () => {
    expect(route(RULE).kind).toBe('chat');
    expect([standingLine(RULE), standingLine('when does the build run?')]).toEqual([true, false]);
  });

  it('says what the rule does in the ack and the read-back, never that nothing can enforce it', () => {
    const ack = ackFor({ id: 12, strength: 'advice', text: RULE, where: '' });
    expect(ack).toBe(`kept m12 everywhere: ${RULE} — when an agent’s turn fails on an API error, briefy puts “continue” in its prompt for you to send; /why explains it`);
    expect(readBackOf([{ id: 12, text: RULE, strength: 'advice' }], '')).toContain('(drafts “continue”)');
    expect(whenEffect({ who: 'codex', moment: 'done', words: 'go on' }).said).toBe('when codex’s turn ends, briefy puts “go on” in its prompt for you to send');
  });

  it('keeps a when-rule out of every brief, and the never-rule beside it in', () => {
    const store = seedStore([
      { text: RULE, kind: 'rule' },
      { text: 'never push to main', kind: 'rule' },
    ]);
    const rules = compileMemory(store, '').rules;
    expect(rules).toContain('never push to main');
    expect(rules).not.toContain('say continue');
  });
});
