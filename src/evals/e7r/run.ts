// E7r — remote approval over the relay (M14.4, plan §0e): a card the daemon raises is answered from a phone
// through the relay in ≤ 10 s; a sender without the phone's key is refused; what cannot be undone is refused
// with the right key. The relay is `briefy relay`'s — the same core and HTTP surface the Durable Object runs —
// and the daemon side is the real dialer, on its sealed socket (hosted relay, 2026-10-01), over the real router of
// a scripted boot. The relay cannot read a sealed call, so what cannot be undone is the daemon's to refuse.
import { onceIn } from '../../harness/once.js';
import { bootScripted, OK_COLUMN, allPass, quietWorker, ratio, runEval, sampleOf, sequential, summarize, type EvalCase, type Sample, write } from '../kit.js';
import { RELAY, relayPath, type RelayAnswer } from '../../core/relay.js';
import { localRelay, phoneCall, TEST_TOKENS } from '../../harness/relay-fixture.js';
import { handlersFor } from '../../harness/handlers.js';
import { answerOf, startRelayDial } from '../../harness/relay-dial.js';
import { tempRepo } from '../../workers/fixture.js';

type Metrics = { readonly ms: number; readonly detail: string };
type Verdict = { readonly ok: boolean; readonly ms: number; readonly detail: string };

const ID = 'e7r-daemon';
const LIMIT_MS = RELAY.answerMs;
const POLL_SETTLE_MS = 100;
const UNLISTED = ['', 'wrong', TEST_TOKENS.daemonToken];
const UNAUTHORIZED = 401;

type World = { readonly url: string; readonly call: (method: string, params: unknown, key?: string) => Promise<RelayAnswer>; readonly stop: () => Promise<void>; readonly ask: () => Promise<string>; readonly asked: () => readonly string[] };

/** A scripted daemon, its router, a relay on a free port, and the dialer between them. */
const world = async (): Promise<World> => {
  const b = await bootScripted(quietWorker(), await tempRepo());
  const relay = await localRelay();
  const { handlers } = handlersFor(b);
  const asked: string[] = [];
  b.bus.subscribe((e) => {
    if (e.type === 'question.asked') asked.push(e.questionId);
  });
  const dial = startRelayDial({ url: relay.url, id: ID, ...TEST_TOKENS, token: TEST_TOKENS.daemonToken, bus: b.bus, route: (method) => handlers.get(method) ?? null, log: () => undefined, once: onceIn(b.store) });
  await new Promise((resolve) => setTimeout(resolve, POLL_SETTLE_MS));
  return {
    url: relay.url,
    call: (method, params, key = TEST_TOKENS.phoneToken) => phoneCall(relay.url, ID, { id: `${method}-${String(Date.now())}-${String(Math.random())}`, method, params }, key),
    ask: () => b.asker.ask('may the worker run npm install?', ['allow', 'deny']),
    asked: () => asked,
    stop: async () => {
      dial.stop();
      await relay.close();
      await b.stop();
    },
  };
};

/** The n-th card of a world raised and answered from the phone: how long from the answer to the turn that waited
 *  having it, and whether it had the answer. */
const answered = async (w: World, n: number): Promise<{ readonly ms: number; readonly kept: boolean }> => {
  const pending = w.ask();
  await new Promise((resolve) => setTimeout(resolve, POLL_SETTLE_MS));
  const questionId = w.asked()[n] ?? '';
  const t0 = performance.now();
  const call = await w.call('question.answer', { questionId, answer: 'allow' });
  const got = await Promise.race([pending, new Promise<string>((resolve) => setTimeout(() => { resolve('timed out'); }, LIMIT_MS))]);
  return { ms: performance.now() - t0, kept: questionId !== '' && call.error === undefined && got === 'allow' };
};

/** **How many cards are answered, because one answer is one sample** (1.46, §25.77). The gate read a single
 *  answer, so one stall of the machine inside it read over 10 s and red while the relay was unchanged. Every card
 *  must reach its turn; the middle of five is what the budget is applied to — one stall cannot be the median, a
 *  relay that is genuinely slower slows every answer and moves it. */
const ANSWERS = 5;

/** The daemon raises a card; the phone answers it through the relay; the turn that waited resumes. */
const approval = async (): Promise<Verdict> => {
  const w = await world();
  const answers: { readonly ms: number; readonly kept: boolean }[] = [];
  for (let n = 0; n < ANSWERS; n += 1) answers.push(await answered(w, n));
  await w.stop();
  const ms = summarize(answers.map((a) => a.ms)).p50;
  const kept = answers.filter((a) => a.kept).length;
  return { ok: kept === ANSWERS && ms <= LIMIT_MS, ms, detail: `${String(kept)}/${String(ANSWERS)} waiting turns got the phone's "allow" · median ${ms.toFixed(0)} ms of ${answers.map((a) => a.ms.toFixed(0)).join(' ')}` };
};

/** Every sender without the phone's key is refused before any path is read — the daemon's own token included. */
const unlisted = async (): Promise<Verdict> => {
  const w = await world();
  const t0 = performance.now();
  const answers = await Promise.all(UNLISTED.map((key) => w.call('board.list', {}, key)));
  const page = await fetch(`${w.url}${relayPath.page(ID)}`);
  await w.stop();
  const refused = answers.filter((a) => (a.error ?? '').startsWith(String(UNAUTHORIZED))).length;
  return { ok: refused === UNLISTED.length && page.status === UNAUTHORIZED, ms: performance.now() - t0, detail: `${String(refused)}/${String(UNLISTED.length)} unlisted senders refused; the page without a key refused too` };
};

/** With the right key, what cannot be undone is still not the phone's to do: the relay carries the sealed call it
 *  cannot read, and the daemon refuses it. */
const never = async (): Promise<Verdict> => {
  const w = await world();
  const t0 = performance.now();
  const forget = await w.call('memory.forget', { id: 1 });
  const undo = await w.call('undo', {});
  const board = await w.call('board.list', {});
  await w.stop();
  const refused = (a: RelayAnswer): boolean => (a.error ?? '').includes('not something a phone may do');
  return { ok: refused(forget) && refused(undo) && board.error === undefined, ms: performance.now() - t0, detail: `memory.forget ${forget.error ?? 'ran'} · undo ${undo.error ?? 'ran'} · board.list ${board.error ?? 'answered'}` };
};

/** The other half of the refusal: a relay that lied about what a phone may do still does not get it done here.
 *  The call goes straight to the daemon's own answerer, with no relay in the path at all (R20 review). */
const dialer = async (): Promise<Verdict> => {
  const b = await bootScripted(quietWorker(), await tempRepo());
  const { handlers } = handlersFor(b);
  const dial = { url: '', id: ID, ...TEST_TOKENS, token: '', bus: b.bus, route: (method: string) => handlers.get(method) ?? null, log: () => undefined };
  const t0 = performance.now();
  const forget = await answerOf(dial, { id: '1', method: 'memory.forget', params: { id: 1 } });
  const undone = await answerOf(dial, { id: '2', method: 'undo', params: {} });
  const board = await answerOf(dial, { id: '3', method: 'board.list', params: {} });
  await b.stop();
  const refused = (a: RelayAnswer): boolean => (a.error ?? '').includes('not something a phone may do');
  return { ok: refused(forget) && refused(undone) && board.error === undefined, ms: performance.now() - t0, detail: `with no relay in the way: memory.forget and undo refused by the daemon itself, board.list answered` };
};

const CASES: Readonly<Record<string, () => Promise<Verdict>>> = { approval, unlisted, never, dialer };

const NONE: Verdict = { ok: false, ms: 0, detail: 'no such case' };

const judge = async ({ id, input }: EvalCase): Promise<Sample<Metrics>> => {
  const run = CASES[input];
  const v = run === undefined ? NONE : await run();
  write(`  ${v.ok ? 'ok ' : 'BAD'} ${input}: ${v.detail} (${v.ms.toFixed(0)} ms)`);
  return sampleOf({ evalId: 'e7r', candidate: 'relay', caseId: id, ok: v.ok, metrics: { ms: v.ms, detail: v.detail } });
};

await runEval<Metrics>({
  id: 'e7r',
  casesPath: 'src/evals/sets/e7r.jsonl',
  defaultLimit: 4,
  columns: [OK_COLUMN, { key: 'kept', label: 'approval ≤ 10 s · unlisted refused · never refused on both ends', align: 'right' }],
  footer: 'gate: every card answered from a phone through the relay reaches its turn, the median within 10 s; 0 unlisted senders accepted; what cannot be undone refused by the daemon, through the relay and with none',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('relay', samples, { kept: ratio(samples.filter((s) => s.ok).length, samples.length) })];
  },
});
