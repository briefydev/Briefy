// A room out of quota (task row 52): its CLI's refusal recorded where every choice reads quota, and one card offering
// to hand the room to another CLI that can take it — its room opens here, it is signed in, the quota has nothing
// against it — on your word, through the hand-over `/switch` makes.
import { describe, expect, it, vi } from 'vitest';
import { CUT_OFF, unlessCut, whyCut } from '../core/cut-off.js';
import { createBus } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import { openStore } from '../memory/store.js';
import { USAGE_LIMIT } from '../providers/plan-limits.js';
import { capabilityNamed } from '../evals/kit.js';
import type { AdapterId, RoomDoor, WorkerAdapter } from '../workers/adapter.js';
import { workedCheckout } from '../workers/fixture.js';
import { createAsker } from './ask.js';
import { createQuota } from './quota.js';
import { turnLedger } from './room-ledger.js';
import { roomRefusals } from './room-quota.js';
import type { Rooms } from './rooms-api.js';
import { answering } from './task-fixture.js';

const WORDS = 'You’ve hit your usage limit. Upgrade to Plus';
/** A CLI's door, signed in its vendor's own way or not (task row 106: asked, never read out of a store). */
const doorSigned = ({ signed }: { readonly signed: boolean }): RoomDoor => ({ ready: vi.fn(), open: vi.fn(), signedIn: () => Promise.resolve(signed) });
const adapterOf = (id: AdapterId): WorkerAdapter => ({ capability: capabilityNamed(id, 'plan'), spawn: vi.fn() });

/** Cards no one answers: a bus and its asker alone. */
const unanswered = (): { readonly asker: ReturnType<typeof createAsker>; readonly bus: ReturnType<typeof createBus>; readonly cards: readonly { readonly text: string; readonly options: readonly string[] }[] } => {
  const bus = createBus();
  return { asker: createAsker(bus), bus, cards: [] };
};

/** A room #3 on `from` at rest in a real checkout, the CLIs a room opens on here, and every card answered `answer`
 *  ('' leaves them up). What the rooms were asked to do is written to `calls`. */
const refusing = async (o: { readonly from: AdapterId; readonly clis: readonly AdapterId[]; readonly answer: string; readonly signedIn: readonly AdapterId[]; readonly keyless?: AdapterId; readonly paid?: Readonly<Partial<Record<AdapterId, string>>> }) => {
  const { w } = await workedCheckout();
  const store = openStore(':memory:');
  if (!store.ok) throw store.error;
  const { asker, bus, cards } = o.answer === '' ? unanswered() : answering(o.answer);
  const quota = createQuota([adapterOf(o.from), ...o.clis.map(adapterOf)], store.value, bus);
  const calls: string[] = [];
  const did = <T>(call: string, value: T): Promise<Result<T, string>> => {
    calls.push(call);
    return Promise.resolve(ok(value));
  };
  const said: string[] = [];
  const rooms: Pick<Rooms, 'clis' | 'ledger' | 'said' | 'carry'> = {
    clis: () => [o.from, ...o.clis].map((id) => ({ id, models: [], ...(o.paid?.[id] === undefined ? {} : { paid: o.paid[id] }) })),
    ledger: () => ok({ id: '3', ledger: turnLedger(w), state: 'idle', room: w, adapter: o.from }),
    said: () => null,
    carry: (id, to) => unlessCut(to.off, () => did(`carry ${id} to ${to.adapter ?? ''}: ${to.first?.split('\n')[0] ?? ''} | ${to.handed?.typed.split('\n')[0] ?? ''}`, 'said' as const)),
  };
  const heard = roomRefusals({ bus, asker, store: store.value, quota, doorOf: (cli) => ({ ...doorSigned({ signed: o.signedIn.includes(cli) }), readsKey: () => cli !== o.keyless }), rooms: () => rooms, say: (taskId, line) => said.push(`${taskId}: ${line}`) });
  return { heard, quota, bus, cards, calls, said, asker };
};

describe('a room whose CLI is out of quota', () => {
  it('is recorded where quota is read, and offered on one card to the signed-in CLIs with quota left, the most headroom first', async () => {
    const r = await refusing({ from: 'codex', clis: ['raw-openai', 'gemini', 'raw-ollama'], answer: 'go on in raw-ollama (this machine)', signedIn: ['raw-openai', 'raw-ollama'], paid: { 'raw-ollama': 'this machine' } });
    // The other API's vendor said no a moment ago: it has no quota to take the room on.
    r.bus.emit({ type: 'worker.quota', adapter: 'raw-openai', status: 'rejected', utilization: null, resetsAt: null, window: 'five_hour' });
    r.heard('3', 'codex', { kind: 'refused', words: WORDS });
    expect(r.quota.view()['codex']?.status).toBe('rejected');
    expect(r.quota.load('codex')).toBe(Number.POSITIVE_INFINITY);
    await vi.waitFor(() => {
      expect(r.calls).toHaveLength(1);
    });
    // Task row 113: the same agent goes on in the other CLI, in its own tab — nothing is closed, no new agent is filed.
    expect(r.cards.map((c) => [c.text, c.options])).toEqual([[`#3's Codex is out of quota: ${WORDS}\ncarry it on in another CLI — the same agent, in its own tab, with your asks, the answers and the work`, ['go on in raw-ollama (this machine)', 'not now']]]);
    // Task row 122: the CLI is handed the chat, and told to go on with the turn that was refused.
    expect(r.calls[0]).toMatch(/^carry 3 to raw-ollama: Go on from where it stopped\. \| You are taking over this work from Codex, in the checkout it worked in/u);
  });

  it('says beside each CLI what pays for it, also where that is not known, and leaves out one whose version reads no key', async () => {
    const r = await refusing({ from: 'codex', clis: ['copilot', 'gemini', 'kilo'], answer: 'not now', signedIn: ['copilot', 'gemini', 'kilo'], keyless: 'kilo', paid: { copilot: 'the key you gave its agents', gemini: '' } });
    r.heard('3', 'codex', { kind: 'refused', words: WORDS });
    await vi.waitFor(() => { expect(r.cards).toHaveLength(1); });
    expect([...(r.cards[0]?.options ?? [])].sort()).toEqual(['go on in Copilot (the key you gave its agents)', 'go on in Gemini (what pays is not known here)', 'not now']);
    expect(r.calls).toEqual([]);
  });

  it('is left as it is on "not now", and says so on its row where no CLI can take it — with no card', async () => {
    const left = await refusing({ from: 'codex', clis: ['raw-ollama'], answer: 'not now', signedIn: ['raw-ollama'] });
    left.heard('3', 'codex', { kind: 'refused', words: WORDS });
    await vi.waitFor(() => {
      expect(left.cards).toHaveLength(1);
    });
    expect(left.calls).toEqual([]);
    const alone = await refusing({ from: 'codex', clis: ['gemini'], answer: 'not now', signedIn: [] });
    alone.heard('3', 'codex', { kind: 'refused', words: WORDS });
    await vi.waitFor(() => {
      expect(alone.said).toEqual([`3: Codex is out of quota: ${WORDS} — no other CLI signed in here has quota left to take it; + opens an agent on one of your API keys`]);
    });
    expect(alone.cards).toEqual([]);
  });

  it('is not switched for a phone that answered its card and was cut off before the switch', async () => {
    const phone = new AbortController(), r = await refusing({ from: 'codex', clis: ['raw-ollama'], answer: '', signedIn: ['raw-ollama'] });
    r.bus.subscribe((e) => {
      if (e.type !== 'question.asked') return;
      r.asker.answer(e.questionId, e.options[0] ?? '', undefined, { off: whyCut(phone.signal) });
      phone.abort();
    });
    r.heard('3', 'codex', { kind: 'refused', words: WORDS });
    await vi.waitFor(() => {
      expect(r.said).toEqual([`3: ${CUT_OFF}`]);
    });
    expect(r.calls).toEqual([]);
  });

  it('takes its card down once its CLI is asked again, and hears its next answered turn as its quota back', async () => {
    const r = await refusing({ from: 'codex', clis: ['raw-ollama'], answer: '', signedIn: ['raw-ollama'] });
    r.heard('3', 'codex', { kind: 'refused', words: WORDS });
    await vi.waitFor(() => {
      expect(r.asker.pending()).toHaveLength(1);
    });
    // The room's checks take its task's cards down after every turn: this one is the refused turn's, and stays.
    r.asker.withdraw('3');
    expect(r.asker.pending()).toHaveLength(1);
    r.heard('3', 'codex', { kind: 'asked', prompt: 'go on' });
    expect(r.asker.pending()).toEqual([]);
    r.heard('3', 'codex', { kind: 'claimed', text: 'did it' });
    expect(r.quota.view()['codex']?.status).toBe('allowed');
    expect(r.calls).toEqual([]);
  });

  it('takes its card down when its plan answers again elsewhere, and leaves another CLI’s up', async () => {
    const r = await refusing({ from: 'codex', clis: ['raw-ollama', 'gemini'], answer: '', signedIn: ['raw-ollama', 'gemini'] });
    r.heard('3', 'codex', { kind: 'refused', words: WORDS });
    r.heard('4', 'gemini', { kind: 'refused', words: WORDS });
    await vi.waitFor(() => {
      expect(r.asker.pending()).toHaveLength(2);
    });
    // Another window's word on the plan is not its usage limit lifted: the card stays.
    r.bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'allowed', utilization: 0.1, resetsAt: null, window: 'five_hour' });
    expect(r.asker.pending()).toHaveLength(2);
    // The chat's call on the ChatGPT plan answered (`keys.ts planBack`): its limit is cleared, and the room's card with it.
    r.bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'allowed', utilization: null, resetsAt: null, window: USAGE_LIMIT });
    expect(r.asker.pending().map((p) => p.taskId)).toEqual(['4']);
    expect(r.calls).toEqual([]);
  });
});
