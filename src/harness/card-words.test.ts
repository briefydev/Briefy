// Words typed on the usage card are a line of whoever sent them: run, or refused, as that sender's own line is.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TERMINAL_CLIENT, WIRE, type Hello } from '../core/hello.js';
import { notTypedHere, PHONE_FROM, VIA_FROM } from '../core/relay.js';
import { err } from '../core/result.js';
import { useKeyRing } from '../providers/keys.js';
import { planOut, plansBack } from '../providers/openai-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { offlineFront } from './fixture.js';
import { handlersFor } from './handlers.js';
import { answeredOn } from './hello.js';
import { answerOf, TEST_TOKENS } from './relay-fixture.js';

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
  /** An answer on a connection that said `hello`, or none. */
  const onConnection = (marks: Params = {}, hello?: Hello) => async (questionId: string, answer: string): Promise<unknown> =>
    handlers.get('question.answer')?.(answeredOn(hello, { questionId, answer, ...marks }));
  const byPhone = async (questionId: string, answer: string): Promise<unknown> =>
    answerOf({ url: '', id: 'mac', ...TEST_TOKENS, token: '', bus: b.bus, route: (method) => handlers.get(method) ?? null, log: () => undefined }, { id: '1', method: 'question.answer', params: { questionId, answer, door: 'here' } });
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

const helloFrom = (client: string): Hello => ({ wire: WIRE, client, capabilities: [] });

afterEach(() => {
  plansBack();
  useKeyRing(null);
  vi.restoreAllMocks();
});

type Stand = Awaited<ReturnType<typeof usageFront>>;
type Sender = { readonly name: string; readonly send: (s: Stand) => (questionId: string, answer: string) => Promise<unknown>; readonly by: Params; readonly dial: string };
const SENDERS: readonly Sender[] = [
  { name: 'a phone', send: (s) => s.byPhone, by: { from: PHONE_FROM, sender: 'phone', door: 'remote' }, dial: PHONE_DIAL },
  { name: 'Slack', send: (s) => s.onConnection({ door: 'remote', via: 'slack' }), by: { from: PHONE_FROM, sender: 'slack', door: 'remote' }, dial: PHONE_DIAL },
  { name: 'Telegram', send: (s) => s.onConnection({ door: 'remote', via: 'telegram' }), by: { from: PHONE_FROM, sender: 'telegram', door: 'remote' }, dial: PHONE_DIAL },
  { name: 'briefy say', send: (s) => s.onConnection({ via: 'say' }, helloFrom('say')), by: { from: VIA_FROM.say, sender: 'say' }, dial: FAR_OFF },
  { name: 'an unnamed program', send: (s) => s.onConnection(), by: { from: VIA_FROM.mcp, sender: 'mcp' }, dial: FAR_OFF },
  { name: 'a program that names only a door', send: (s) => s.onConnection({ door: 'here' }), by: { from: VIA_FROM.mcp, sender: 'mcp' }, dial: FAR_OFF },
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

  onHost.each([TERMINAL_CLIENT, 'panel'])('are the user’s own from the window that said hello as `%s`', async (client) => {
    const s = await usageFront();
    const send = s.onConnection({}, helloFrom(client));
    try {
      const shell = await s.typed(send, '!echo typed-$((40+2))');
      expect(shell.given).toEqual(['!echo typed-$((40+2))', { sender: 'typed', door: 'here' }]);
      expect(shell.said).toContain('typed-42');
      await s.typed(send, '/mode full-auto');
      expect(s.b.tasks.shadow().state).toBe('live');
    } finally {
      await s.b.stop();
    }
  });
});
