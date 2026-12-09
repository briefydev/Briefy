// When-rules in a room (task row 87): its CLI's own word that a turn ended — done, or failed on an API error — puts the
// newest matching rule's words in its prompt; a rule you let send sends them once per prompt of yours, never in a loop.
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { AdapterId, RoomNews } from '../workers/adapter.js';
import { bootHarness } from './fixture.js';
import { roomWhens, ruleFor, sendsGrant } from './room-when.js';

const FAILED: RoomNews = { kind: 'ended', how: 'failed' };
const DONE: RoomNews = { kind: 'ended', how: 'done' };
/** A turn begins: the room at work again. */
const TURN: RoomNews = { kind: 'reading', state: 'working', line: '' };
const DAY = 86_400_000;

type Room = { readonly drafts: string[]; readonly tells: string[]; readonly lines: string[]; readonly hear: (news: RoomNews, cli?: AdapterId) => void; readonly store: Store };

/** A room of task `1` in a repo holding `rules`, whose prompt takes drafts and whose `/tell` answers `told`. */
const room = (rules: readonly string[], told: Result<string, string> = ok('told')): Room & { readonly ids: readonly number[] } => {
  const { store } = bootHarness();
  const ids = rules.map((text) => {
    const id = store.insertMemory({ text, kind: 'rule' });
    if (!id.ok) throw id.error;
    return id.value;
  });
  const drafts: string[] = [];
  const tells: string[] = [];
  const lines: string[] = [];
  const rooms = () => ({
    draft: (_taskId: string, words: string) => {
      drafts.push(words);
      return 'a draft is in #1’s prompt';
    },
    tell: (_taskId: string, words: string) => {
      tells.push(words);
      return told;
    },
  });
  const hearOf = roomWhens({ store, repo: '', say: (_taskId, line) => lines.push(line), rooms });
  return { store, ids, drafts, tells, lines, hear: (news, cli = 'codex') => { hearOf('1', cli, news); } };
};

const letSend = (r: Room, id: number): void => {
  const now = Date.now();
  r.store.grant({ ...sendsGrant(id), createdAt: now, expiresAt: now + DAY, source: 'test' });
};

describe('a when-rule at a turn’s end', () => {
  it('drafts its words when the moment is its own, and says which rule did', async () => {
    const r = room(['when any agent stops on an API error, say continue']);
    r.hear(DONE);
    expect(r.drafts).toEqual([]);
    r.hear(TURN);
    r.hear(FAILED);
    expect(r.drafts).toEqual(['continue']);
    await Promise.resolve();
    expect(r.lines).toEqual([`when m${String(r.ids[0])}: a draft is in #1’s prompt`]);
    expect(r.tells).toEqual([]);
  });

  it('fires for the agent it names alone, by the name you type it by', () => {
    const r = room(['when codex finishes a turn, say run the tests']);
    r.hear(DONE, 'gemini');
    expect(r.drafts).toEqual([]);
    r.hear(TURN);
    r.hear(DONE, 'codex');
    expect(r.drafts).toEqual(['run the tests']);
  });

  it('lets the newest of two matching rules act, and none for other news or a room with no CLI known', () => {
    const r = room(['when an agent stops, say first', 'never push to main', 'when any agent finishes, say second']);
    r.hear({ kind: 'reading', state: 'idle', line: 'your turn' });
    r.hear({ kind: 'asked', prompt: 'hi' });
    expect(r.drafts).toEqual([]);
    r.hear(DONE);
    expect(r.drafts).toEqual(['second']);
    expect(ruleFor(r.store, { repo: '', cli: 'codex', moment: 'failed' })).toBeNull();
  });
});

describe('a turn told ended twice', () => {
  it('is acted on once, until the next turn begins', () => {
    const r = room(['when any agent finishes, say continue']);
    r.hear(DONE, 'cursor');
    r.hear(DONE, 'cursor');
    expect(r.drafts).toEqual(['continue']);
    r.hear({ kind: 'asked', prompt: 'go on' });
    r.hear(DONE, 'cursor');
    expect(r.drafts).toEqual(['continue', 'continue']);
  });
});

describe('a rule you let send', () => {
  it('sends once after a prompt of yours, drafts at the end of the turn its own words started, and sends again after your next', () => {
    const r = room(['when any agent finishes, say continue']);
    letSend(r, r.ids[0] ?? 0);
    r.hear(DONE);
    expect(r.tells).toEqual(['continue']);
    r.hear({ kind: 'asked', prompt: 'continue' });
    r.hear(DONE);
    expect(r.tells).toEqual(['continue']);
    expect(r.drafts).toEqual(['continue']);
    r.hear({ kind: 'asked', prompt: 'now fix the login' });
    r.hear(DONE);
    expect(r.tells).toEqual(['continue', 'continue']);
  });

  it('says why it could not send, and never counts a send that did not happen', () => {
    const r = room(['when any agent stops on an API error, say continue'], err('#1 is working — one driver at a time'));
    letSend(r, r.ids[0] ?? 0);
    r.hear(FAILED);
    r.hear(TURN);
    r.hear(FAILED);
    expect(r.tells).toEqual(['continue', 'continue']);
    expect(r.lines.at(-1)).toBe(`when m${String(r.ids[0])}: #1 is working — one driver at a time`);
  });
});
