// The side panel's half in the daemon (T10): the front beside the page. The panel in the user's Chrome knocks on the
// same loopback port as the extension's worker, at its own door (`DOORS.front`), and proves the same token in the
// same handshake (`browser/handshake.ts`); from there it is **a client of the daemon like any other** — the relay
// here opens a connection to the daemon's own socket for it, the way `clients/telegram.ts` does for a phone, and
// every call the panel makes lands in the same handlers, on the same attachment, through the same fan-out as the
// cockpit's. Nothing here decides what a turn or an answer means; the handlers do. What is here is the mapping: the
// bus to the panel's wire — a card as a line with buttons (`outbound.ts card`, one mapping for both relays), a reply
// as it streams, the board as rows — and the panel's wire to the daemon's calls: a line typed is `turn.run`, a button
// is `question.answer`, Stop is `turn.cancel`, and "this tab" is kept here and rides every `turn.run` the panel makes until the panel lets
// it go, so the front's state says which page the person is on (`harness/front-state.ts`). One connection per panel:
// the panel closes, the client closes, and the daemon counts one client fewer — a card that only the panel could
// answer is denied on its grace, as it would be for a cockpit that left.
import { CLOSE, type Peer } from '../browser/channel.js';
import { fromPanel, readWire, toPanel, type FromPanel, type PanelRow, type TabContext, type ToPanel } from '../browser/protocol.js';
import type { Stamped } from '../core/events.js';
import type { Result } from '../core/result.js';
import { pageOf } from '../core/fit.js';
import { CAN, PANEL_CLIENT } from '../core/hello.js';
import { senderWords } from '../core/relay.js';
import { boardResult, statusResult, type BoardRow } from '../core/rpc.js';
import { ownAnswer } from '../harness/ask.js';
import { TERMINAL } from '../harness/landing.js';
import { saidOnTheBus, type Client } from '../ui/client.js';
import { card, outbound, type Outbound } from './outbound.js';
import { clearing } from './panel-clear.js';
import { chatModels } from './panel-models.js';
import { turnSteps } from './panel-steps.js';
import { greet } from '../engine/greet.js';
import { runTurn } from '../ui/turn-wire.js';

export type PanelDeps = {
  /** A fresh connection to the daemon's own socket: the panel's seat among the clients. */
  readonly front: () => Promise<Result<Client, string>>;
  readonly log: (line: string) => void;
};

/** The finished rows the panel starts with above the live ones: the last few, until it asks for more. */
const FINISHED_ROWS = 3;
/** Task events come in bursts — filed, compiled, started — and the board is read once per burst. */
const ROWS_DEBOUNCE_MS = 100;

const parsed = (text: string): FromPanel | null => readWire(fromPanel, text);

/** Every word to the panel goes through the contract: what is on the wire is what `protocol.ts` says. */
const tell = (peer: Peer, m: ToPanel): void => {
  peer.send(JSON.stringify(toPanel.parse(m)));
};

/** The board as the panel draws it: every live task, and the last few finished, each by its brief's first line —
 *  and `finished`, how many of how many finished tasks they are, where the rows are not all of them. */
type Drawn = { readonly rows: PanelRow[]; readonly finished?: { readonly shown: number; readonly total: number } };
const drawn = (board: readonly BoardRow[], finished: number): Drawn => {
  const row = (r: BoardRow): PanelRow => ({ id: r.id, state: r.state, brief: r.brief.split('\n')[0] ?? '' });
  const done = pageOf(board.filter((r) => TERMINAL.has(r.state)).toReversed(), 0, finished);
  return { rows: [...done.items.toReversed(), ...board.filter((r) => !TERMINAL.has(r.state))].map(row), ...(done.next === undefined ? {} : { finished: { shown: done.items.length, total: done.total } }) };
};
export const rowsOf = (raw: unknown, finished = FINISHED_ROWS): Drawn => {
  const read = boardResult.safeParse(raw);
  return read.success ? drawn(read.data, finished) : { rows: [] };
};

/** **The board kept here** (scale step 6b): read once, then each `task.row` applied, where the daemon says rows — the
 *  board is no longer read whole after every burst of task events. A row an event brought before the read came back
 *  is newer than the read's, so the read fills only what is not kept yet; drawn in filing order. */
const keptBoard = (): { readonly fill: (raw: unknown) => void; readonly apply: (e: Stamped) => boolean; readonly rows: (finished: number) => Drawn } => {
  const kept = new Map<string, BoardRow>();
  return {
    fill: (raw) => {
      const read = boardResult.safeParse(raw);
      for (const r of read.success ? read.data : []) if (!kept.has(r.id)) kept.set(r.id, r);
    },
    apply: (e) => {
      if (e.type !== 'task.row') return false;
      if (e.row === null) kept.delete(e.taskId);
      else kept.set(e.taskId, e.row);
      return true;
    },
    rows: (finished) => drawn([...kept.values()].sort((a, b) => a.at - b.at), finished),
  };
};

/** The panel ticks the options of a card that takes several. */
const TICKS = { ticks: true };

/** A message with buttons, as the panel's wire spells one. */
const line = (out: Outbound): ToPanel => ({ type: 'line', text: out.text, ...(out.options === undefined ? {} : { options: [...out.options] }), ...(out.several === true ? { several: true } : {}), ...(out.questionId === undefined ? {} : { questionId: out.questionId }) });
type Question = Parameters<typeof card>[0] & { readonly taskId?: string | undefined };
const asking = (q: Question): ToPanel => { const m = line(card(q, TICKS)); return m.type === 'line' && (q.taskId ?? '') !== '' ? { ...m, task: true } : m; };

/** A line another sender typed (front-door E2: `briefy say`, an agent, the phone), as every panel draws it: in the
 *  daemon's voice under its sender's name, never as yours — a panel of any version reads `kind` and never `from`. */
const startedOf = (e: Extract<Stamped, { type: 'turn.started' }>): ToPanel => ({ type: 'turn', turnId: e.turnId, stops: true, seq: e.seq, ...(e.from === undefined ? { kind: e.kind, input: e.input } : { kind: 'event', input: `${senderWords(e.from)} › ${e.input}` }) });

/** One bus event as the panel hears it, or nothing: a turn's start, its deltas and its end are the reply
 *  streaming; a card taken anywhere ends the card here; the rest is what the phone would be told. */
export const panelOf = (e: Stamped): ToPanel | null => {
  if (e.type === 'turn.started') return startedOf(e);
  if (e.type === 'turn.delta') return { type: 'delta', turnId: e.turnId, text: e.text };
  if (e.type === 'turn.done') return { type: 'done', turnId: e.turnId };
  if (e.type === 'chat.cleared') return { type: 'cleared' };
  if (e.type === 'question.answered') return { type: 'answered', questionId: e.questionId, answer: e.answer, ...(ownAnswer(e.answer) ? {} : { closed: true }) };
  if (e.type === 'question.asked') return asking(e);
  const out = outbound(e, TICKS);
  return out === null ? null : line(out);
};

/** A task event is a board that moved. */
const movesBoard = (e: Stamped): boolean => e.type.startsWith('task.') || e.type.startsWith('goal.');

/** The panel's session, once it said hello: the daemon's events forwarded, the panel's words made calls. What
 *  comes back is the hearing, so words that arrived while the seat was being taken can be heard too. */
const relay = (peer: Peer, client: Client, log: (line: string) => void): ((text: string) => void) => {
  // Before anything else, so a panel knows from the first thing it hears whether a line's pictures would be dropped.
  tell(peer, { type: 'takes', pictures: true });
  let context: TabContext | null = null;
  let rowsTimer: ReturnType<typeof setTimeout> | null = null;
  // Null until the daemon says it sends rows: until then, and from a daemon that does not, the board is read per burst.
  let board: ReturnType<typeof keptBoard> | null = null;
  let finished = FINISHED_ROWS;
  const rows = async (): Promise<void> => {
    if (board !== null) {
      tell(peer, { type: 'rows', ...board.rows(finished) });
      return;
    }
    const read = await client.call('board.list');
    if (read.ok) tell(peer, { type: 'rows', ...rowsOf(read.value, finished) });
  };
  /** The hello: where the daemon sends rows, the board is read once and kept from then on. */
  const greeted = async (): Promise<void> => {
    if (!(await greet(client, { client: PANEL_CLIENT, capabilities: [CAN.rows] })).includes(CAN.rows)) return;
    const kept = keptBoard();
    board = kept;
    const read = await client.call('board.list');
    if (read.ok) kept.fill(read.value);
  };
  const rowsSoon = (): void => {
    if (rowsTimer !== null) return;
    rowsTimer = setTimeout(() => {
      rowsTimer = null;
      void rows();
    }, ROWS_DEBOUNCE_MS);
  };
  /** The cards already up when the panel opened: a person who opens the panel late is shown what waits. */
  const pending = async (): Promise<void> => {
    const status = await client.call('status');
    const read = status.ok ? statusResult.safeParse(status.value) : null;
    for (const q of read?.success === true ? read.data.pending : []) tell(peer, asking(q));
  };
  // A failure the **bus** will carry is not said here as well (`saidOnTheBus`): a turn that refused arrives as
  // `turn.error`, which `panelOf` already forwards as a line. Since a refused command became a `turn.error` too
  // (2026-09-22 row 7) that is every `/merge` that did not land, and the panel said each one twice.
  const said = (method: string, r: Result<unknown, string>): void => {
    if (!r.ok && !saidOnTheBus(method, r.error)) tell(peer, { type: 'line', text: `error: ${r.error}` });
    // Where its text went instead of to the card, which only this reply says.
    if (r.ok && method === 'question.answer' && typeof r.value === 'string') tell(peer, { type: 'line', text: r.value });
  };
  /** The end of a turn that was stopped is the bus's to say; a stop that reached none is said here. */
  const stop = async (turnId: string): Promise<void> => {
    const stopped = await client.call('turn.cancel', { turnId });
    said('turn.cancel', stopped);
    if (!stopped.ok || stopped.value !== true) tell(peer, { type: 'unstopped', turnId });
  };
  const models = chatModels(client, (m) => { tell(peer, m); });
  /** A choice and no line of the chat. It waits its turn behind the lines before it, so it cuts no answer. */
  const use = (id: string): Promise<void> => models.waits(id, async () => { said('front.select', await client.call('front.select', { id, queued: true })); });
  /** A setting and no line of the chat: it cuts no answer and leaves none. */
  const tune = (word: string): Promise<void> => models.tunes(word, async (effort) => {
    const set = await client.call('settings.set', { effort });
    said('settings.set', set);
    return set.ok;
  });
  /** Lines the panel named, by the turn that answers each. */
  const refs = new Map<string, string>(), mine = new Set<string>();
  const run = async ({ input, ref, images }: Extract<FromPanel, { type: 'turn' }>): Promise<void> => {
    if (ref !== undefined) mine.add(ref);
    const r = await runTurn(client, { input, ...(context === null ? {} : { context }), ...(ref === undefined ? {} : { ref }), ...(images === undefined ? {} : { images }) });
    if (ref === undefined) {
      said('turn.run', r);
      return;
    }
    mine.delete(ref);
    tell(peer, { type: 'settled', ref, ...(r.ok || saidOnTheBus('turn.run', r.error) ? {} : { why: r.error }) });
  };
  /** A turn named by the panel's line, from its first event on. */
  const naming = (e: Stamped): string | undefined => {
    if (e.type === 'turn.doing' && e.ref !== undefined) refs.set(e.turnId, e.ref);
    if (e.type === 'turn.doing' && e.ref !== undefined && mine.has(e.ref)) tell(peer, { type: 'begins', ref: e.ref, turnId: e.turnId });
    if (e.type !== 'turn.started') return undefined;
    const ref = refs.get(e.turnId);
    refs.delete(e.turnId);
    return ref;
  };
  const chat = clearing(client, { tell: (m) => { tell(peer, m); }, said });
  /** What changes the chat itself rather than speaks in it. */
  const ofChat = async (m: Extract<FromPanel, { type: 'use' | 'effort' | 'held' | 'clear' }>): Promise<void> => {
    if (m.type === 'use') await use(m.id);
    else if (m.type === 'effort') await tune(m.word);
    else if (m.type === 'held') await chat.held(m.seq);
    else await chat.clear(m.stops === true);
  };
  const receive = async (m: Exclude<FromPanel, { type: 'hello' }>): Promise<void> => {
    if (m.type === 'turn') await run(m);
    else if (m.type === 'answer') said('question.answer', await client.call('question.answer', { questionId: m.questionId, answer: m.answer, ...(m.picked === undefined ? {} : { picked: m.picked }) }));
    else if (m.type === 'stop') await stop(m.turnId);
    else if (m.type === 'context') context = m.context;
    else if (m.type === 'finished') {
      finished = m.rows;
      await rows();
    } else await ofChat(m);
  };
  const steps = turnSteps();
  const off = client.onEvent((e) => {
    if (board?.apply(e) === true) {
      rowsSoon();
      return;
    }
    // Its line names no turn, so the end is said by id first.
    if (e.type === 'turn.error') tell(peer, { type: 'done', turnId: e.turnId });
    const ref = naming(e), m = steps(e) ?? panelOf(e);
    if (m !== null) tell(peer, m.type === 'turn' && ref !== undefined ? { ...m, ref } : m);
    if (movesBoard(e) && board === null) rowsSoon();
    models.hear(e);
  });
  const hear = (text: string): void => {
    const m = parsed(text);
    if (m !== null && m.type !== 'hello') void receive(m);
  };
  peer.onText(hear);
  peer.onClose(() => {
    off();
    if (rowsTimer !== null) clearTimeout(rowsTimer);
    client.close();
    log('panel: closed');
  });
  log('panel: open');
  void greeted().then(pending).then(rows).then(models.read);
  return hear;
};

/** The panel's end, counted among those that are open for as long as it is. */
export const countedIn = (panels: Set<Peer>, peer: Peer): Peer => {
  panels.add(peer);
  return { ...peer, onClose: (heard) => { peer.onClose((end) => { panels.delete(peer); heard(end); }); } };
};

/** A session at the front door whose hello proved it (`clients/browser.ts greet`): seated among the daemon's
 *  clients — or told why not and closed. */
export const panelDoor = (d: PanelDeps, peer: Peer): void => {
  // "This tab" can follow hello by a millisecond; the seat takes a connect. Kept until it is taken.
  const early: string[] = [];
  peer.onText((line) => early.push(line));
  void d.front().then((client) => {
    if (!client.ok) {
      tell(peer, { type: 'error', code: 'front', text: `the daemon's socket did not answer — ${client.error}` });
      peer.close(CLOSE.normal);
      return;
    }
    const hear = relay(peer, client.value, d.log);
    for (const line of early) hear(line);
  });
};
