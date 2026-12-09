// Task row 122: how a switch's chat reaches the CLI it hands the room to — its own session where it draws one, the
// room's word where the room has one of its own, typed as its first words where it has not.
import { describe, expect, it } from 'vitest';
import { err } from '../core/result.js';
import type { RoomDoor } from '../workers/adapter.js';
import { firstOf, retuneOf, type Target } from './room-carry.js';
import type { Handed } from './rooms-api.js';

const HANDED: Handed = { chat: [{ asked: 'add a.txt', said: 'wrote a.txt' }], word: 'the work', unseen: 'the chat and the work', typed: 'You are taking over…' };

/** A switch to a CLI at `version` whose door is `door`, handed `handed`, with your line. */
const to = (door: Partial<RoomDoor>, version: string, handed: Handed = HANDED): Target => ({
  adapter: 'codex',
  door: { ready: () => Promise.resolve(err('unused')), open: () => { throw new Error('unused'); }, ...door },
  cli: { file: '/bin/cli', version, note: '' },
  first: 'go on',
  handed,
});

describe('a switch to another CLI hands it the chat (task row 122)', () => {
  it('as its own session where it draws one — from the version proven — with your line as its first words', () => {
    const chat = to({ chat: '0.160.0' }, '0.161.2');
    expect([firstOf(chat), retuneOf(chat).chat]).toEqual(['go on', HANDED.chat]);
  });

  it('unseen in the room’s word on an older CLI, a CLI that draws none, or a chat with nothing in it yet', () => {
    for (const t of [to({ chat: '0.160.0' }, '0.159.9'), to({}, '1.0.0'), to({ chat: '0.160.0' }, '0.160.0', { ...HANDED, chat: [] })]) expect([firstOf(t), retuneOf(t).chat]).toEqual(['go on', undefined]);
  });

  it('typed as its first words where the room’s word is not its own', () => {
    const typed = to({ ownWord: false }, '1.0.0');
    expect([firstOf(typed), retuneOf(typed).chat]).toEqual(['You are taking over…', undefined]);
  });
});
