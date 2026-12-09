import { describe, expect, it } from 'vitest';
import { assemblePrefix } from './prefix.js';

describe('prefix', () => {
  const base = [
    { name: 'profile', text: 'You are the front.' },
    { name: 'rules', text: 'R1..R25' },
  ];
  it('is byte-stable for equal segments', () => {
    expect(assemblePrefix(base).hash).toBe(assemblePrefix([...base]).hash);
  });
  it('changes hash when a segment drifts', () => {
    const a = assemblePrefix(base);
    const b = assemblePrefix([base[0] ?? { name: '', text: '' }, { name: 'rules', text: 'R1..R26' }]);
    expect(a.hash).not.toBe(b.hash);
  });
});
