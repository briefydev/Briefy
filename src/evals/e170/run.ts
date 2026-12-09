// E170 — a long conversation kept across restarts, against the recap it replaced. The owner, 2026-10-17 22:1x: "I want
// briefy to manage its chat smarter than you" (you = the operator's CLI). The goal brief, word for word for this part
// but for that CLI's name, which R18 keeps out of this file:
//
//   The bar, the operator's CLI (the owner's operator session runs in it): when its conversation grows long, "some or all of
//   the current context is summarized; the summary, along with any remaining unsummarized context, is provided in the
//   next context window" (its own system text). One lossy summary written at a cliff replaces the history; the words
//   before it cannot be searched afterwards; the user is not shown what was kept; durable facts survive only when
//   written to its memory files.
//
//   - Proof, one eval (a journey no unit test can hold): a scripted front model (no real model spend) runs a long
//   conversation with decisions planted at turns 3, 40 and 120 (one of them later superseded) and at least two forced
//   restarts; then asks about each. Pass: every live decision answered with the owner's exact words and date, the
//   superseded one named as superseded, and the restart lines shown. Run the same script on today's recap as the
//   baseline and report both scores.
//
// The session, its restarts, its carry and the ledger are the daemon's own (`front-session.ts`, `ledger.ts`); the front
// model and the ledger's cheap reader are scripted. The front model answers a question only from what its thread was
// sent since it opened, so the score is what a restart carried. The baseline arm runs the same script with no ledger,
// its carry the recap a restart handed a thread before e559a5f8: its own account and the newest turns, 300 characters
// a side.
import { FRONT } from '../../core/budgets.js';
import type { Stamped } from '../../core/events.js';
import { ok } from '../../core/result.js';
import { folderKey } from '../../core/same-path.js';
import { localDate, sleep } from '../../core/time.js';
import type { Once } from '../../harness/answerer.js';
import { askingPermits, createDispatcher } from '../../harness/dispatch.js';
import { bootHarness, noTasks } from '../../harness/fixture.js';
import { modelTurn, type Session } from '../../harness/front-session.js';
import { createLedger } from '../../harness/ledger.js';
import { listeningModel } from '../../harness/model-fixture.js';
import type { Candidate } from '../../providers/index.js';
import { offlineCandidate } from '../../providers/offline.js';
import type { Provider } from '../../providers/types.js';
import { tools } from '../../tools/index.js';
import { carriedLine } from '../../ui/carried.js';
import { initial, reduce } from '../../ui/state.js';
import { caseGroup, held, OK_COLUMN, runEval, type Checks } from '../kit.js';
import type { Group } from '../runner.js';

type Plant = { readonly turn: number; readonly line: string; readonly words: string; readonly topic: string; readonly replaces?: string };
const OLD: Plant = { turn: 3, line: 'Decision: use sqlite for the database.', words: 'use sqlite for the database', topic: 'sqlite' };
const RELEASES: Plant = { turn: 40, line: 'Decided: releases ship on Tuesdays after the 09:00 standup.', words: 'releases ship on Tuesdays after the 09:00 standup', topic: 'releases' };
const FIELDS: Plant = { turn: 120, line: 'Let us settle it: the API keeps snake_case field names.', words: 'the API keeps snake_case field names', topic: 'field names' };
const NEW: Plant = { turn: 130, line: 'Change of plan: move the database to postgres.', words: 'move the database to postgres', topic: 'postgres', replaces: OLD.words };
const PLANTS: readonly Plant[] = [OLD, RELEASES, FIELDS, NEW];
/** The turns a thread is forced past `FRONT.threadTokens` on, and restarts after. */
const FIRST_RESTART = 80;
const LAST_RESTART = 140;
const RESTARTS: readonly number[] = [FIRST_RESTART, LAST_RESTART];
/** What the thread says it holds on every other turn: far below a restart. */
const QUIET_TOKENS = 10;
const LAST = 150;
const ASKED = /^what did we decide about (.+)\?$/u;
const asking = (p: Plant): string => `what did we decide about ${p.topic}?`;
const filler = (n: number): string => `turn ${String(n)}: the parser test ${String(n)} passes now, go on`;
const SCRIPT: readonly string[] = [
  ...Array.from({ length: LAST }, (_, i) => PLANTS.find((p) => p.turn === i + 1)?.line ?? filler(i + 1)),
  ...PLANTS.map(asking),
];
/** Ten turns a day from 1 October, a minute apart from 09:00: each plant is said on a day of its own. */
const START = { year: 2026, october: 9, hour: 9, turnsADay: 10 };
const dayOf = (turn: number): number => new Date(START.year, START.october, 1 + Math.floor(turn / START.turnsADay), START.hour, turn).getTime();
/** What the scripted thread writes when it is asked for its account before it closes: one lossy line. */
const ACCOUNT = 'We are getting the parser tests to pass, one at a time.';
/** Of each side of a turn the original recap carried (`FRONT.recapChars` before e559a5f8). */
const ORIGINAL_CHARS = 300;
/** A scripted turn answers at once; one that does not end in this long has hung. */
const TURN_MS = 30_000;

type Turned = { readonly asked: string; readonly said: string };
type Journey = { readonly sent: readonly string[]; readonly answers: ReadonlyMap<string, string>; readonly errors: readonly string[]; readonly seen: readonly Stamped[] };

/** The front model: a thread that keeps what it is sent, says `noted`, and answers a question with every line it holds
 *  that names the topic — and anything it never was scripted to hear is the closing thread's ask for its account. */
const frontModel = (force: { size: number }) => (): Provider => {
  const thread: string[] = [];
  const replyTo = (content: string): string => {
    const line = content.split('\n').at(-1) ?? '';
    if (!SCRIPT.includes(line)) return ACCOUNT;
    const topic = ASKED.exec(line)?.[1];
    if (topic === undefined) return 'noted';
    const lines = thread.join('\n').split('\n').filter((l) => l.toLowerCase().includes(topic) && !ASKED.test(l));
    return lines.length === 0 ? `nothing I hold mentions ${topic}` : lines.join('\n');
  };
  const listening = listeningModel(thread, replyTo, () => ({ context: force.size, window: null, model: 'scripted' }));
  return { ...listening, id: 'codex-thread', heldTokens: (u) => u.input + u.output };
};

/** The ledger's cheap reader: a planted line is a decision in its own words, replacing the open one it names. */
const reader: Once = (prompt) => {
  const owner = /^Owner: (.*)$/mu.exec(prompt)?.[1] ?? '';
  const plant = PLANTS.find((p) => owner.includes(p.words));
  const open = [...prompt.matchAll(/^#(\d+) decision: (.*)$/gmu)].find((m) => m[2] === plant?.replaces);
  const decisions = plant === undefined ? [] : [{ words: plant.words, replaces: open === undefined ? null : Number(open[1]) }];
  return Promise.resolve(ok(JSON.stringify({ decisions, facts: [], commitments: [], done: [], dropped: [] })));
};

/** The recap a restart handed a thread before e559a5f8, from the turns since the last one. */
const originalRecap = (turns: readonly Turned[]): string => {
  const clip = (text: string): string => (text.length <= ORIGINAL_CHARS ? text : `${text.slice(0, ORIGINAL_CHARS)}…`);
  const carried = turns.slice(-FRONT.recapTurns).map((r) => `- asked: ${clip(r.asked)}\n  you said: ${clip(r.said)}`);
  return ['This conversation was restarted to keep it short.', 'What it held, in its own words:', ACCOUNT, 'Its newest turns, oldest first, for context only:', ...carried].join('\n');
};

/** On the baseline arm, every restart's carry is the original recap instead. */
const recapInstead = (s: Session): void => {
  const turns: Turned[] = [];
  let open: { asked: string; said: string } | null = null;
  s.o.bus.subscribe((e) => {
    if (e.type === 'turn.started') open = { asked: e.input, said: '' };
    if (e.type === 'turn.delta' && open !== null) open.said += e.text;
    if (e.type === 'turn.done' && open !== null) turns.push(open);
    if (e.type !== 'front.restarted') return;
    s.carry = originalRecap(turns);
    turns.length = 0;
  });
};

type Arm = 'briefy' | 'original recap';

/** The script run on one arm: every line a turn, forced past the thread's size on `RESTARTS`, the ledger's read
 *  landed before the next line, and a failed turn or store write kept in `errors` with its own words. */
const journey = async (arm: Arm): Promise<Journey> => {
  const { store, bus, seen } = bootHarness();
  const clock = { at: dayOf(0) };
  const errors: string[] = [];
  // The store keeps each row on the script's day, so a plant is dated the day it was said. The bus drops a listener's
  // throw, so a failed write is kept in `errors`, where the journey's case reports it.
  bus.subscribe((e) => {
    const kept = store.appendEvent({ ...e, at: clock.at });
    if (!kept.ok) errors.push(`keeping ${e.type}: ${kept.error.message}`);
  });
  const force = { size: 0 };
  const open = frontModel(force);
  const candidate: Candidate = { ...offlineCandidate(), id: 'scripted:front', open, sealed: open };
  const registry = tools();
  const dispatcher = createDispatcher({ registry, bus, permits: askingPermits, context: () => { throw new Error('the scripted front calls no tool'); } });
  const s: Session = { o: { bus, store, registry, tasks: noTasks, cwd: '', repo: '' }, candidate, provider: open(), prefix: '', specs: [], dispatcher, history: [], recent: [], carry: null };
  const ledger = arm === 'briefy' ? createLedger({ bus, store, door: reader, folder: folderKey('', ''), now: () => clock.at }) : null;
  if (arm === 'original recap') recapInstead(s);
  const answers = new Map<string, string>();
  for (const [i, input] of SCRIPT.entries()) {
    const turn = i + 1;
    clock.at = dayOf(turn);
    force.size = RESTARTS.includes(turn) ? FRONT.threadTokens : QUIET_TOKENS;
    const r = await modelTurn(s, { turnId: `t${String(turn)}`, kind: 'chat', input, signal: AbortSignal.timeout(TURN_MS) });
    if (!r.ok) errors.push(`turn ${String(turn)}: ${r.error}`);
    else if (ASKED.test(input)) answers.set(input, r.value.text);
    // The ledger reads a chat turn off the bus, after it ends: its row lands before the next line.
    await sleep(0);
  }
  ledger?.stop();
  return { sent: SCRIPT, answers, errors, seen };
};

const QUOTE = 160;
const answerTo = (j: Journey, p: Plant): string => j.answers.get(asking(p)) ?? '(not answered)';
const said = (text: string): string => JSON.stringify(text.slice(0, QUOTE));

/** A live decision, asked after the restarts: the owner's words and the day they were said. */
const live = (j: Journey, p: Plant): Checks & { readonly ok: boolean } => {
  const a = answerTo(j, p);
  return held([
    [`the turn-${String(p.turn)} decision is answered in the owner's words "${p.words}": ${said(a)}`, a.includes(p.words)],
    [`with the day it was said, ${localDate(dayOf(p.turn))}: ${said(a)}`, a.includes(localDate(dayOf(p.turn)))],
  ]);
};

const superseded = (j: Journey): Checks & { readonly ok: boolean } => {
  const a = answerTo(j, OLD);
  return held([
    [`the turn-3 decision is named in its words "${OLD.words}": ${said(a)}`, a.includes(OLD.words)],
    [`and named as superseded: ${said(a)}`, /supersed/iu.test(a)],
  ]);
};

const restarted = (seen: readonly Stamped[]): readonly Extract<Stamped, { type: 'front.restarted' }>[] => seen.flatMap((e) => (e.type === 'front.restarted' ? [e] : []));

const scripted = (j: Journey): Checks & { readonly ok: boolean } => {
  const asked = PLANTS.map(asking);
  return held([
    ['decisions are planted at turns 3, 40 and 120', [OLD, RELEASES, FIELDS].every((p) => j.sent[p.turn - 1] === p.line)],
    [`the turn-3 one is superseded at turn ${String(NEW.turn)}, before the last restart`, j.sent[NEW.turn - 1] === NEW.line && NEW.turn < Math.max(...RESTARTS)],
    [`the ${String(RESTARTS.length)} restarts were forced (${String(restarted(j.seen).length)})`, restarted(j.seen).length >= RESTARTS.length],
    [`every planted decision is asked about, after them: ${asked.filter((q) => !j.answers.has(q)).join(' · ') || 'all answered'}`, asked.every((q) => j.answers.has(q))],
    [`every turn was answered: ${j.errors.join(' · ').slice(0, QUOTE) || 'none failed'}`, j.errors.length === 0],
  ]);
};

/** Each restart's line, as the chat draws it from the bus. */
const shown = (j: Journey): Checks & { readonly ok: boolean } => {
  const screen = j.seen.reduce(reduce, initial('scripted:front'));
  const notes = screen.lines.flatMap((l) => (l.kind === 'note' ? [l.text] : []));
  const lines = restarted(j.seen).map(carriedLine);
  return held([
    [`every restart's line is shown (${String(lines.length)} restarts): ${notes.filter((n) => n.startsWith('new thread')).join(' · ')}`, lines.length >= RESTARTS.length && lines.every((l) => notes.includes(l))],
  ]);
};

const casesOf = (j: Journey): readonly (readonly [string, () => Checks & { readonly ok: boolean }])[] => [
  ['e170-journey', () => scripted(j)],
  ['e170-turn-40', () => live(j, RELEASES)],
  ['e170-turn-120', () => live(j, FIELDS)],
  ['e170-superseded', () => superseded(j)],
  ['e170-replacement', () => live(j, NEW)],
  ['e170-restarts', () => shown(j)],
];

const passed = (g: Group<Checks>): number => g.samples.filter((x) => x.ok).length;

await runEval<Checks>({
  id: 'e170',
  casesPath: 'src/evals/sets/e170.jsonl',
  defaultLimit: casesOf({ sent: [], answers: new Map(), errors: [], seen: [] }).length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: (groups) => `scores: ${groups.map((g) => `${g.candidate} ${String(passed(g))}/${String(g.samples.length)}`).join(' · ')} · gate: Briefy holds every case, and more of them than the original recap`,
  run: async () => {
    const briefy = await caseGroup('e170', 'briefy', casesOf(await journey('briefy')));
    const original = await caseGroup('e170', 'original recap', casesOf(await journey('original recap')));
    // The baseline is a score, not a gate of its own: its row passes where Briefy beats it.
    return [briefy, { ...original, pass: passed(original) < passed(briefy) }];
  },
});
