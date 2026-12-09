// A12: the brief stays structured to the adapter, and the adapter says it. Two things must hold or the idea is
// worse than the string it replaced — the rendering must be *stable* (R1 hashes the prefix for cache identity,
// so a shape that moves between turns costs a cache miss every turn), and it must lose nothing.
import { describe, expect, it } from 'vitest';
import { asLines, asMarkdown, type StructuredBrief } from './render.js';

const brief: StructuredBrief = {
  intent: {
    task: 'add a health endpoint',
    constraints: ['do not touch the fixtures'],
    doneWhen: ['GET /health returns 200', 'existing tests still pass'],
    mode: 'implement',
  },
  prefix: [{ name: 'project card', text: '- repo: briefy' }],
  context: [
    { name: 'spec', text: 'Accept: WHEN it is done, THE SYSTEM SHALL return 200' },
    { name: 'task rules', text: '- never use --no-verify' },
  ],
  rules: ['You may start at most 3 subagents; a fourth is refused.'],
  contract: 'Work until done, then output kind "report".',
};

describe('a brief is structure until an adapter says it', () => {
  for (const [idiom, render] of [['markdown', asMarkdown], ['lines', asLines]] as const) {
    it(`renders ${idiom} byte-identically across two runs`, () => {
      // R1: the prefix is hashed for cache identity, so an unstable shape is a cache miss on every single turn.
      expect(render(brief)).toBe(render(brief));
    });

    it(`loses nothing the developer typed when rendering ${idiom}`, () => {
      const said = render(brief);
      expect(said).toContain(brief.intent.task);
      for (const c of brief.intent.constraints) expect(said).toContain(c);
      for (const d of brief.intent.doneWhen) expect(said).toContain(d);
      for (const c of [...brief.prefix, ...brief.context]) expect(said).toContain(c.text);
      for (const r of brief.rules) expect(said).toContain(r);
      expect(said).toContain(brief.contract);
    });
  }

  it('gives the two idioms genuinely different shapes', () => {
    // If they were the same string there would be nothing to have built: the point is that improving one
    // vendor's phrasing no longer changes every other vendor's.
    expect(asMarkdown(brief)).not.toBe(asLines(brief));
    expect(asMarkdown(brief)).toContain('## Task');
    expect(asLines(brief)).not.toContain('## Task');
  });

  it('drops a section that has nothing in it rather than heading an empty one', () => {
    const bare: StructuredBrief = { ...brief, intent: { ...brief.intent, constraints: [] }, context: [], rules: [] };
    expect(asMarkdown(bare)).not.toContain('## Constraints');
    expect(asMarkdown(bare)).toContain('## Done when');
  });
});
