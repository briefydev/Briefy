// E171's incident phase (front-door E6, docs/research/front-door-2026-10-27.md): the day the front door failed, at once.
// In the 24 h to 2026-10-27 13:00 the one chat lane held 41 `/merge` turns for 86 min, 129 news turns for 22 min, and 13
// lines behind one chat turn that dug for 26 min. Here the chat is held by one `!` line while 13 `briefy say --task`
// filings, 13 `/status`, a `/resume N` then `/merge N` and 129 lines of news come — each RPC timed from its send to its
// answer over the daemon's own socket, on a client in the daemon's process, so the reading carries the daemon's loop
// and the wire both (and the client's own parsing on top: the bias is against the gate). A script's retry of one filing
// under its request id, and a stop aimed at a turn no longer on show, ride the same burst. It gates on p95 under 1 s,
// p99 under 2 s, no line lost, each `say` line drawn as `briefy say`'s, the retry filed once and the stale stop stopping
// nothing.
import { sleep } from '../../core/time.js';
import { percentile } from '../../core/stats.js';
import { attachHere } from '../../engine/attach.js';
import type { Booted } from '../../harness/booted.js';
import { connect, saidOnTheBus } from '../../ui/client.js';

const SAYS = 13;
const STATUSES = 13;
const NEWS = 129;
/** How long the `!` line holds the chat: past every answer the gate waits on. */
const HOLD_S = 20;
/** An answer not back in this long is lost, whatever comes after. */
const LOST_MS = 30_000;
const HELD_POLL_MS = 50;
const P95 = 0.95;
const P99 = 0.99;
const P95_MS = 1_000;
const P99_MS = 2_000;
const SAY = 'briefy say';
/** The filing a script sends twice under one request id, its answer lost the first time. */
const RETRIED = 'incident retry: add a line to the scale file';

/** What the incident read: each answer's time, the lines lost, the `say` lines not drawn as `briefy say`'s, the filings a
 *  retry under one request id made past the first, and the turns a stop aimed at another one stopped. */
export type Incident = { readonly ms: readonly number[]; readonly lost: number; readonly unnamed: number; readonly twice: number; readonly wrongStops: number };

/** The gate, on fixed numbers (`measure.test.ts`): p95 under 1 s, p99 under 2 s, nothing lost, every sender named. */
/** The filings are the incident's, not the workload's: stopped once read, or they waited on slots past the drivers' end
 *  and held the stand's idle exit — 48 s to idle on 2026-10-28, its memory holder left behind (3 s before the incident). */
const stopFiled = (b: Booted, rows: readonly { readonly id: string; readonly brief: string }[]): void => {
  for (const r of rows) if (r.brief.startsWith('incident ') || r.brief === RETRIED) b.tasks.kill(r.id);
};

export const incidentVerdict = (i: Incident): { readonly ok: boolean; readonly line: string } => {
  const sorted = [...i.ms].sort((a, b) => a - b);
  const [p95, p99] = [percentile(sorted, P95), percentile(sorted, P99)];
  const ok = sorted.length > 0 && p95 < P95_MS && p99 < P99_MS && i.lost === 0 && i.unnamed === 0 && i.twice === 0 && i.wrongStops === 0;
  const said = sorted.length === 0 ? 'no answer timed' : `${String(sorted.length)} answers p95 ${String(Math.round(p95))} ms / p99 ${String(Math.round(p99))} ms`;
  return { ok, line: `the chat held, ${String(SAYS)} say --task, ${String(STATUSES)} /status, /resume→/merge and ${String(NEWS)} news at once: ${said} (under ${String(P95_MS)} / ${String(P99_MS)} ms), ${String(i.lost)} lost, ${String(i.unnamed)} not drawn as ${SAY}'s, ${String(i.twice)} filed twice, ${String(i.wrongStops)} stopped by a stale stop` };
};

type Call = (method: string, params?: unknown) => Promise<{ readonly ok: boolean; readonly error?: string }>;

/** One line's turn, timed from its send to its answer: null where it never came, came as the socket's loss, or was refused
 *  before it was ever taken — "a turn is already running" (`ui/client.ts saidOnTheBus`): a line not taken is a line lost. */
const timed = (call: Call, params: object): Promise<number | null> => {
  const t0 = performance.now();
  const answered = call('turn.run', params).then((r) => (r.ok || saidOnTheBus('turn.run', r.error ?? '') ? performance.now() - t0 : null));
  return Promise.race([answered, sleep(LOST_MS).then(() => null)]);
};

/** The incident on `b`'s repo, over `socket`: `history` names a finished row of its own for the `/resume`→`/merge`. */
export const incident = async (b: Booted, socket: string, history: string): Promise<Incident> => {
  const connected = await connect(socket);
  if (!connected.ok) throw new Error(`the incident's client: ${connected.error}`);
  const client = connected.value;
  await attachHere(client, b.repo);
  const started: { readonly input: string; readonly from: string | undefined }[] = [];
  const off = client.onEvent((e) => {
    if (e.type === 'turn.started') started.push({ input: e.input, from: e.from });
  });
  const holding = `!sleep ${String(HOLD_S)}`;
  const held = client.call('turn.run', { input: holding });
  while (!started.some((s) => s.input === holding)) await sleep(HELD_POLL_MS);
  const says = Array.from({ length: SAYS }, (_, k) => ({ input: `incident ${String(k)}: add a line to the scale file`, kind: 'task', via: 'say' }));
  const retry = { input: RETRIED, kind: 'task', via: 'say', ref: `${RETRIED} ${String(Date.now())}` };
  const lines = [...says, ...Array.from({ length: STATUSES }, () => ({ input: '/status', via: 'say' })), { input: `/resume ${history}`, via: 'say' }, { input: `/merge ${history}`, via: 'say' }, retry, retry];
  const answers = lines.map((p) => timed(client.call, p));
  const stale = await client.call('turn.cancel', { turnId: 'a turn long over' });
  for (let k = 0; k < NEWS; k += 1) void b.front.wake(`event: task #${String(k)} done — incident news ${String(k)}`);
  const ms = await Promise.all(answers);
  await held;
  off();
  client.close();
  const unnamed = lines.filter((l) => !started.some((s) => s.input === l.input && s.from === SAY)).length;
  const rows = b.store.tasks();
  const twice = Math.max(0, (rows.ok ? rows.value.filter((r) => r.brief === RETRIED).length : 0) - 1);
  stopFiled(b, rows.ok ? rows.value : []);
  return { ms: ms.flatMap((m) => (m === null ? [] : [Math.round(m)])), lost: ms.filter((m) => m === null).length, unnamed, twice, wrongStops: stale.ok && stale.value === true ? 1 : 0 };
};
