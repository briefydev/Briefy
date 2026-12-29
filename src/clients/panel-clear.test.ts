import { describe, expect, it } from 'vitest';
import type { ToPanel } from '../browser/protocol.js';
import { clearing } from './panel-clear.js';
import { scriptedClient } from './panel-fixture.js';

const IDLE = { candidate: 'c', prefixHash: 'h', busy: false, pending: [] };
/** What the panel is told and what the daemon is asked, with these answers. */
const on = (answers: Readonly<Record<string, unknown>>) => {
  const c = scriptedClient(answers), told: ToPanel['type'][] = [];
  return { told, asked: () => c.calls.map((x) => x.method), chat: clearing(c.client, { tell: (m) => { told.push(m.type); }, said: () => undefined }) };
};

describe('a panel that was closed while the chat began anew', () => {
  const GONE = { 'transcript.since': { events: [], more: true } };
  it.each([
    ['its turn is still there', { 'transcript.since': { events: [{ seq: 5 }], more: false } }, 'kept'],
    ['the conversation starts after it', { ...GONE, 'transcript.tail': [{ seq: 7 }, { seq: 8 }] }, 'cleared'],
    ['the daemon does not say', {}, 'kept'],
  ])('%s', async (_, answers, want) => {
    const { chat, told } = on(answers);
    await chat.held(5);
    expect(told).toEqual([want]);
  });
});

describe('a new chat', () => {
  it.each([
    ['clears where nothing runs', { status: IDLE, 'chat.clear': '' }, { told: [], asked: ['status', 'chat.clear'] }],
    ['asks first where the daemon does not say whether one runs', { 'chat.clear': '' }, { told: ['uncleared'], asked: ['status'] }],
  ])('%s', async (_, answers, want) => {
    const { chat, told, asked } = on(answers);
    await chat.clear(false);
    expect({ told, asked: asked() }).toEqual(want);
  });
});
