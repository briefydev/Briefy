// Words typed on the usage card are a line of whoever sent them: run, or refused, as that sender's own line is.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CUT_OFF } from '../core/cut-off.js';
import type { Who } from '../core/hello.js';
import { notTypedHere, PHONE_FROM, PROGRAM_FROM, VIA_FROM } from '../core/relay.js';
import { err } from '../core/result.js';
import { useKeyRing } from '../providers/keys.js';
import { planOut, plansBack } from '../providers/openai-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { offlineFront } from './fixture.js';
import { handlersFor } from './handlers.js';
import { runOf } from './relay-dial.js';
import { TEST_TOKENS } from './relay-fixture.js';

type Params = Readonly<Record<string, string>>;

const FAR_OFF = 'it is not on until you press ↵ on full-auto in the dial';
const PHONE_DIAL = '/mode full-auto is not something a phone may do';

/** A front whose dial was moved off full-auto, its usage card, and each way an answer reaches it. */
const usageFront = async () => {
  const b = await offlineFront({ dial: 'auto-edits' });
  const { handlers } = handlersFor(b);
  const ran = vi.spyOn(b.front, 'run');
  const raised = (): string => {
    useKeyRing({ sealed: () => null, off: () => false, plan: () => true });
    planOut();
    return b.asker.pending().at(-1)?.questionId ?? '';
  };
  /** An answer on a connection whose other end the daemon knows as `who`. */
  const onConnection = (marks: Params, who: Who) => async (questionId: string, answer: string): Promise<unknown> =>
    handlers.get('question.answer')?.({ questionId, answer, ...marks }, undefined, () => Promise.resolve(who));
  const byPhone = async (questionId: string, answer: string, cut?: AbortSignal): Promise<unknown> =>
    runOf({ url: '', id: 'mac', ...TEST_TOKENS, token: '', bus: b.bus, route: (method) => handlers.get(method) ?? null, log: () => undefined }, { id: '1', method: 'question.answer', params: { questionId, answer, door: 'here' } }, cut);
  /** The words typed on a new card by `send`: what the chat was given, and what it said to them. */
  const typed = async (send: (questionId: string, answer: string) => Promise<unknown>, words: string): Promise<{ readonly given: unknown; readonly said: string }> => {
    ran.mockClear();
    await send(raised(), words);
    await vi.waitFor(() => { expect(ran).toHaveBeenCalledTimes(1); });
    const result: unknown = await ran.mock.results[0]?.value;
    return { given: ran.mock.calls[0], said: JSON.stringify(result) };
  };
  return { b, ran, onConnection, byPhone, typed };
};

afterEach(() => {
  plansBack();
  useKeyRing(null);
  vi.restoreAllMocks();
});

type Stand = Awaited<ReturnType<typeof usageFront>>;
type Sender = { readonly name: string; readonly send: (s: Stand) => (questionId: string, answer: string) => Promise<unknown>; readonly by: Params; readonly dial: string };
const SENDERS: readonly Sender[] = [
  { name: 'a phone', send: (s) => s.byPhone, by: { from: PHONE_FROM, sender: 'phone', door: 'remote' }, dial: PHONE_DIAL },
  { name: 'Slack', send: (s) => s.onConnection({ door: 'remote', via: 'slack' }, 'program'), by: { from: PHONE_FROM, sender: 'slack', door: 'remote' }, dial: PHONE_DIAL },
  { name: 'Telegram', send: (s) => s.onConnection({ door: 'remote', via: 'telegram' }, 'program'), by: { from: PHONE_FROM, sender: 'telegram', door: 'remote' }, dial: PHONE_DIAL },
  { name: 'briefy say', send: (s) => s.onConnection({ via: 'say' }, 'program'), by: { from: VIA_FROM.say, sender: 'say' }, dial: FAR_OFF },
  { name: 'an unnamed program', send: (s) => s.onConnection({}, 'program'), by: { from: PROGRAM_FROM, sender: 'program' }, dial: FAR_OFF },
  { name: 'a program that names only a door', send: (s) => s.onConnection({ door: 'here' }, 'program'), by: { from: PROGRAM_FROM, sender: 'program', door: 'here' }, dial: FAR_OFF },
];

describe('words typed on the usage card', () => {
  it.each(SENDERS)('are a line of $name: `!` and the dial are answered as there, ordinary words reach the chat', async ({ send, by, dial }) => {
    const s = await usageFront();
    try {
      const shell = await s.typed(send(s), '!echo typed-$((40+2))');
      expect(shell.given).toEqual(['!echo typed-$((40+2))', by]);
      expect(shell.said).toContain(notTypedHere(by['from']));
      const mode = await s.typed(send(s), '/mode full-auto');
      expect(mode.said).toContain(dial);
      expect(s.b.tasks.shadow().state).not.toBe('live');
      s.ran.mockResolvedValueOnce(err('no model here'));
      expect((await s.typed(send(s), 'it is reset now')).given).toEqual(['it is reset now', by]);
    } finally {
      await s.b.stop();
    }
  });

  it('from a phone that is cut off reach the chat, and run nothing there', async () => {
    const s = await usageFront(), phone = new AbortController();
    try {
      phone.abort();
      const { said } = await s.typed((questionId, answer) => s.byPhone(questionId, answer, phone.signal), 'it is reset now');
      expect(said).toContain(CUT_OFF);
    } finally {
      await s.b.stop();
    }
  });

  onHost.each([{ who: 'here', by: { sender: 'typed', here: true } }, { who: 'window', by: { sender: 'typed' } }] as const)('are the user’s own from a window of Briefy’s ($who)', async ({ who, by }) => {
    const s = await usageFront();
    const send = s.onConnection({}, who);
    try {
      const shell = await s.typed(send, '!echo typed-$((40+2))');
      expect(shell.given).toEqual(['!echo typed-$((40+2))', by]);
      expect(shell.said).toContain('typed-42');
      await s.typed(send, '/mode full-auto');
      expect(s.b.tasks.shadow().state).toBe('live');
    } finally {
      await s.b.stop();
    }
  });
});
