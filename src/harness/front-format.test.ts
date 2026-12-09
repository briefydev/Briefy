import { describe, expect, it } from 'vitest';
import { humanTokens, sinceStart, traceMarkdown } from './front-format.js';
import { stampedSchema, type Stamped } from '../core/events.js';

const AT = 1_700_000_000_000;
const at = (s: number): number => AT + s * 1000;
/** A stamped event built through the schema, so a test can never assert a shape the bus cannot produce. */
const ev = (o: Record<string, unknown>): Stamped => stampedSchema.parse({ seq: 0, taskId: '2', workerId: 'w1', ...o });

describe('command answers as markdown', () => {
  it('reads a number instead of spelling it out', () => {
    expect(humanTokens(300849)).toBe('301k');
    expect(humanTokens(1_240_000)).toBe('1.2M');
    expect(humanTokens(812)).toBe('812');
  });

  it('measures time from the start of the run, not off the wall clock', () => {
    expect(sinceStart(at(66), AT)).toBe('1:06');
    expect(sinceStart(AT - 5000, AT)).toBe('0:00');
  });

  it('glues the sentences a worker said, one after the other, into one thing said', () => {
    const md = traceMarkdown('2', [ev({ at: at(1), type: 'worker.text', text: 'I will read AGENTS.md.' }), ev({ at: at(2), type: 'worker.text', text: 'Then the tests.' })]);
    expect(md).toContain('I will read AGENTS.md. Then the tests.');
    expect(md.split('\n').filter((l) => l.includes('says'))).toHaveLength(1);
  });

  it('counts a repeat instead of printing it eight times', () => {
    const same = Array.from({ length: 8 }, (_, i) => ev({ at: at(i), type: 'worker.tool', name: 'Bash', input: { command: 'npm test' }, parent: null }));
    const md = traceMarkdown('2', same);
    expect(md).toContain('tool Bash ×8');
    expect(md.split('\n').filter((l) => l.includes('Bash'))).toHaveLength(1);
  });

  it('never puts a worker JSON on the screen', () => {
    const md = traceMarkdown('2', [ev({ at: at(1), type: 'worker.text', text: '{"kind":"checkpoint","summary":"I will run the tests"}' })]);
    expect(md).toContain('I will run the tests');
    expect(md).not.toContain('{');
    expect(md).not.toContain('checkpoint');
  });

  it('drops the events that say nothing to a reader', () => {
    const md = traceMarkdown('2', [ev({ at: at(1), type: 'worker.usage', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 10, costUsd: 0, model: null }), ev({ at: at(2), type: 'task.done', summary: 'ok', confidence: 1 })]);
    expect(md).not.toContain('usage');
    expect(md).toContain('done');
  });


  it('says so rather than drawing an empty table', () => {
    expect(traceMarkdown('9', [])).toBe('no events for task #9');
  });
});
