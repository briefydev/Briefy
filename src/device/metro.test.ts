import { describe, expect, it } from 'vitest';
import { listenMetro, metroFact } from './metro.js';

describe('metro', () => {
  it('reads an error or a warning the app logged as a console fact, and nothing else', () => {
    expect(metroFact({ type: 'client_log', level: 'error', data: ['boom', { at: 3 }] })).toEqual({ kind: 'console', data: { level: 'error', text: 'boom {"at":3}' } });
    expect(metroFact({ type: 'client_log', level: 'warn', data: 'slow' })).toEqual({ kind: 'console', data: { level: 'warn', text: 'slow' } });
    expect(metroFact({ type: 'client_log', level: 'info', data: 'hi' })).toBeNull();
    expect(metroFact({ type: 'bundle_build_done' })).toBeNull();
    expect(metroFact('nope')).toBeNull();
  });

  it('listens for nothing when Metro is not up', async () => {
    const heard: unknown[] = [];
    const off = await listenMetro((f) => { heard.push(f); });
    off();
    expect(heard).toEqual([]);
  });
});
