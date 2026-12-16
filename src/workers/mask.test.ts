import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../providers/types.js';
import { fuller, MASKED, maskedCount, shownLess, shownTo } from './mask.js';

const tool = (i: number): ChatMessage => ({ role: 'tool', callId: String(i), name: 'run', output: `out ${String(i)}`, isError: false });
const trail = (n: number): ChatMessage[] => [{ role: 'user', content: 'go' }, ...Array.from({ length: n }, (_, i) => [{ role: 'assistant' as const, content: '', toolCalls: [] }, tool(i)]).flat()];
/** What a path that clears nothing itself is shown. */
const masked = (h: readonly ChatMessage[], keep: number): readonly ChatMessage[] => shownTo({}, h, keep).messages;
const outputs = (h: readonly ChatMessage[]): readonly string[] => h.flatMap((m) => (m.role === 'tool' ? [m.output] : []));

describe('masked', () => {
  it('leaves a short history whole', () => {
    const h = trail(19);
    expect(masked(h, 10)).toBe(h);
  });
  it('masks the oldest in whole steps, keeping between keep and 2·keep − 1', () => {
    expect([9, 10, 19, 20, 29, 30].map((n) => maskedCount(n, 10))).toEqual([0, 0, 0, 10, 10, 20]);
    const shown = outputs(masked(trail(25), 10));
    expect(shown.slice(0, 10).every((o) => o === MASKED)).toBe(true);
    expect(shown.slice(10)).toEqual(Array.from({ length: 15 }, (_, i) => `out ${String(i + 10)}`));
  });
  it('holds the prompt still between steps, so the cached prefix survives', () => {
    const at = (n: number): string => JSON.stringify(masked(trail(n), 10).slice(0, 41));
    expect(at(21)).toBe(at(29));
  });
  it('never touches the model’s own turns, nor the history it was given', () => {
    const h = trail(30);
    const shown = masked(h, 10);
    expect(shown.filter((m) => m.role !== 'tool')).toEqual(h.filter((m) => m.role !== 'tool'));
    expect(outputs(h)[0]).toBe('out 0');
  });
  it('leaves the clearing to a vendor that clears — the history whole, the same count — and masks for every other', () => {
    const h = trail(25);
    expect(shownTo({ clearsOutputs: true }, h, 10)).toEqual({ messages: h, clearOutputs: 10 });
    expect(shownTo({}, h, 10)).toEqual({ messages: masked(h, 10) });
  });
  it('lets go of the count a full chat asks for, and never takes one back', () => {
    const h = trail(25);
    expect(outputs(shownLess({}, h, 3).messages).filter((o) => o === MASKED)).toHaveLength(3);
    expect(shownLess({ clearsOutputs: true }, h, 3)).toEqual({ messages: h, clearOutputs: 3 });
    expect([fuller(h, 10, 0), fuller(h, 10, 20), fuller(trail(12), 10, 0)]).toEqual([10, 20, 0]);
  });
  it('shows every output whole and clears none in a bench arm with masking off', () => {
    const h = trail(25);
    vi.stubEnv('BRIEFY_MASK_OUTPUTS', '0');
    try {
      expect(shownTo({ clearsOutputs: true }, h, 10)).toEqual({ messages: h });
      expect(shownTo({}, h, 10)).toEqual({ messages: h });
    } finally { vi.unstubAllEnvs(); }
    expect(outputs(shownTo({}, h, 10).messages)).toContain(MASKED);
  });
});
