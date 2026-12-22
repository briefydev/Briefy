// A switch on an agent (task row 50; in place since task row 113, the owner: "we should start in the same tab without
// loosing any context because thats like handoff to another model"). The agent stays itself — its number, tab, name,
// checkout, branch and turn ledger (`room-carry.ts`) — and only its CLI changes. Since task row 122 (the owner: "cant we
// just switch model instantly in the same chat ?") the chat goes on in the new CLI: one that draws a chat written into its
// own session file begins on the chat itself — what you asked, in order, each with the answer it got — and is told where
// the work stands in the room's word, unseen (`workers/room-chat.ts`, `room-home.ts roomWord`); any other is told the
// whole hand-over there; a room with no word of its own types it as its first words, as every switch did before. Your
// line, where you gave one, is its first words. The same CLI on another model or effort takes its own session up again
// on it, with nothing to hand over and nothing lost.
import { fitted } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';
import { cliFace } from '../providers/index.js';
import { shortOf } from '../providers/models.js';
import { ownPaths } from '../workers/worktree.js';
import { changedIn } from './changes.js';
import { lineOf } from './landing.js';
import { SWITCH_STEP, switchingRow } from '../core/words.js';
import { fromTheCli, nowBase, type Turn } from './room-ledger.js';
import { git } from './results.js';
import { sizeBetween } from './room-turns.js';
import { saying } from './room-carry.js';
import type { Carried, Carry, Handed, Ledgered, Rooms } from './rooms-api.js';
import type { RoomChat } from '../workers/adapter.js';
import type { SwitchOn } from './task-switch.js';

/** The most files the hand-over names; the rest is `git status`'s to say. */
const FILES = 15;
/** One ask, and one answer, as the hand-over says them. */
const ASK_CHARS = 240;
const ANSWER_CHARS = 300;
const CLAIM_CHARS = 400;
/** The whole hand-over: a first prompt, read at once — the asks are what it is for, so they come first, and where every
 *  answer would not fit, the oldest answers are left out first. */
const BATON_CHARS = 6000;
/** The chat a switch carries whole (task row 122): the newest turns, up to about 50k tokens of a model's context. */
const CHAT_CHARS = 200_000;

/** How the hand-over begins: Briefy's words, so the room is never titled by them (task row 92, `room-branch.ts`). */
const BATON_HEAD = 'You are taking over this work from ';
const isBaton = (line: string): boolean => line.startsWith(BATON_HEAD);

/** Your word on a quota card, said to the CLI that takes the room (task row 122): the turn refused goes on there. Briefy's
 *  words too, so never a room's title. */
export const GO_ON = 'Go on from where it stopped.';
export const briefysLine = (line: string): boolean => isBaton(line) || line === GO_ON;

/** The hand-over's three forms (task row 122): typed as a CLI's first words; said unseen in the room's word with the
 *  asks in it; or there beside the chat itself, which holds the asks. */
type Form = 'typed' | 'unseen' | 'word';
const HEADS: Readonly<Record<Form, string>> = { typed: BATON_HEAD, unseen: 'This chat began in ', word: 'This chat began in ' };
const ENDS: Readonly<Record<Form, string>> = {
  typed: 'Read the work first, then carry on from where it stopped. Do not redo work that is done; say what you found unfinished before changing it.',
  unseen: 'That is the chat so far, not an ask: take the developer’s next message as the same chat going on. Do not redo work that is done.',
  word: 'Its turns are this session’s history: take the developer’s next message as the same chat going on. Do not redo work that is done.',
};

const ASKED = 'What the developer asked, in order, each with the answer it got:';

/** One turn as the hand-over says it: what you asked — a hand-over before this one, as itself — and the answer. */
const turnLines = (t: Turn, i: number, o: { readonly answer: boolean }): readonly string[] => [
  `${String(i + 1)}. ${isBaton(t.asked) ? '(the hand-over before this one)' : lineOf(t.asked, ASK_CHARS)}`,
  ...(o.answer && t.said !== '' ? [`   → ${lineOf(t.said, ANSWER_CHARS)}`] : []),
];

const leftOut = (n: number): string => `(the first ${String(n)} did not fit a hand-over: ask the developer for them)`;
/** Your asks in order, each with its answer — the oldest answers left out first, then the oldest asks, counted, where
 *  they would not all fit `room`. */
const dialogue = (turns: readonly Turn[], room: number): readonly string[] => {
  const asks = turns.filter((t) => !fromTheCli(t.asked));
  for (let cut = 0; cut - asks.length < asks.length; cut += 1) {
    const from = Math.max(0, cut - asks.length);
    const lines = [...(from === 0 ? [] : [leftOut(from)]), ...asks.flatMap((t, i) => (i < from ? [] : turnLines(t, i, { answer: i >= cut })))];
    if ([ASKED, ...lines].join('\n').length <= room) return lines;
  }
  return asks.length === 0 ? [] : [leftOut(asks.length)];
};

type BatonOf = { readonly from: string; readonly turns: readonly Turn[]; readonly claimed: string; readonly changed: string; readonly files: readonly string[]; readonly since: string; readonly note: string; readonly form?: Form };

/** The hand-over's first line: whose work it was, and where it stands now. */
const headOf = (o: BatonOf, form: Form): string =>
  `${HEADS[form]}${o.from}${form === 'typed' ? '' : ' and goes on here'}, in the checkout it worked in: everything it did is here as it left it, committed or not${o.since === '' ? '' : ` — \`git status\` and \`git diff ${o.since}\` show it`}.`;

/** …and its lines after the asks: what the CLI before said last — apart only where its last turn kept no answer of its
 *  own — what changed, your line, and how to go on. */
const tailOf = (o: BatonOf, form: Form): readonly string[] => {
  const last = o.turns.at(-1)?.said ?? '';
  return [
    ...(o.claimed === '' || o.claimed === last ? [] : ['', `What ${o.from} said it did last: ${lineOf(o.claimed, CLAIM_CHARS)}`]),
    '',
    `What changed so far: ${o.changed}${o.files.length === 0 ? '' : ` — ${o.files.join(', ')}`}`,
    ...(o.note === '' ? [] : ['', `From the developer now: ${o.note}`]),
    '',
    ENDS[form],
  ];
};

/** The hand-over: everything the next CLI needs to carry on, inside its own cap (R14) — typed by default. */
export const batonOf = (o: BatonOf): string => {
  const form = o.form ?? 'typed';
  const [head, tail] = [[headOf(o, form)], tailOf(o, form)];
  // Its room: the cap, less every line around it, the blank line and the heading's line end with them.
  const said = form === 'word' ? [] : dialogue(o.turns, BATON_CHARS - [...head, '', '', ...tail].join('\n').length);
  return fitted([...head, ...(said.length === 0 ? [] : ['', ASKED, ...said]), ...tail].join('\n'), BATON_CHARS, () => 'the rest did not fit a hand-over: ask the developer for it');
};

/** Why this room is not switched now, or null: a room at work has one driver, and the same CLI with nothing chosen
 *  would change nothing. */
const refusedSwitch = (l: Ledgered, to: SwitchOn): string | null => {
  if (l.state === 'working' || l.state === 'needs you') return `#${l.id} is ${l.state} — one driver at a time: switch it once its turn has ended`;
  const nothing = to.adapter === l.adapter && to.model === undefined && (to.effort ?? '') === '';
  return nothing ? `#${l.id} is on ${cliFace(to.adapter).name} already — pick another model, effort or CLI` : null;
};

/** Before the room's first turn: no work of its own yet. */
const NOTHING_YET = { since: '', changed: 'nothing yet', files: [] } as const;

/** What the room did since its work began, read off its checkout as one commit (`nowBase`) that no ref, index or HEAD of
 *  yours ever moves to: where it began — the HEAD its first turn started on — its size, and its files. */
const workOf = async (l: Ledgered, turns: readonly Turn[]): Promise<{ readonly since: string; readonly changed: string; readonly files: readonly string[] }> => {
  const base = await nowBase(l.room, await ownPaths(l.room.path));
  const began = turns[0] === undefined || !base.ok ? null : await git(l.room.repo, ['rev-parse', '--short', `${turns[0].before}^`]);
  if (began?.ok !== true || !base.ok) return NOTHING_YET;
  const since = began.value.trim();
  const files = await changedIn(git, l.room.repo, `${since}..${base.value}`);
  return { since, changed: await sizeBetween(l.room.repo, since, base.value), files: files.ok ? files.value.slice(0, FILES).map((f) => f.file) : [] };
};

/** The chat as a switch carries it whole (task row 122): your asks — never a hand-over typed before, nor the CLI's own
 *  words — each with its answer, the newest that fit. */
export const chatOf = (turns: readonly Turn[]): RoomChat => {
  const said = turns.filter((t) => !fromTheCli(t.asked) && !isBaton(t.asked)).map((t) => ({ asked: t.asked, said: t.said }));
  let [from, room] = [said.length, CHAT_CHARS];
  while (from > 0 && (room -= (said[from - 1]?.asked.length ?? 0) + (said[from - 1]?.said.length ?? 0)) >= 0) from -= 1;
  return said.slice(from);
};

/** What a switch hands a room's next CLI, as its checkout is now, each way a CLI takes it (`rooms-api.ts Handed`). */
const handedFor = async (rooms: Pick<Rooms, 'said'>, l: Ledgered, note: string): Promise<Handed> => {
  const turns = await l.ledger.turns();
  const o = { from: cliFace(l.adapter).name, turns, claimed: rooms.said(l.id)?.claimed ?? '', ...(await workOf(l, turns)) };
  return { chat: chatOf(turns), word: batonOf({ ...o, note: '', form: 'word' }), unseen: batonOf({ ...o, note: '', form: 'unseen' }), typed: batonOf({ ...o, note }) };
};

/** The switch as the room carries it: the CLI where it changes, the model and effort chosen — `''` is the dial's effort
 *  again, on a room the CLI's own, so nothing to pass — your words, what it is handed, and its row's line while it opens. */
const carryOf = (l: Ledgered, to: SwitchOn, first: string | undefined, handed: Handed | undefined): Carry => ({
  ...(to.adapter === l.adapter ? {} : { adapter: to.adapter }),
  ...(to.model === undefined ? {} : { model: to.model }),
  ...(to.effort === undefined || to.effort === '' ? {} : { effort: to.effort }),
  ...saying(first),
  ...(handed === undefined ? {} : { handed }),
  line: switchingRow(SWITCH_STEP.closing, `closing ${cliFace(l.adapter).name}`),
});

/** The model and effort a switch chose, as the answer says them: `gpt-6.1-sol · high`, or nothing. */
const chosenOf = (to: SwitchOn): string => [to.model === undefined ? '' : shortOf(to.model), to.effort ?? ''].filter((w) => w !== '').join(' · ');

/** What a switch did, in one row of the corner (the owner's "3 vertical ugly errors" were three rows, one cut short):
 *  where the agent is now, and how its context reached the CLI. */
const carriedWords = (l: Ledgered, to: SwitchOn, how: Carried): string => {
  const chose = chosenOf(to);
  const now = `#${l.id} now on ${cliFace(to.adapter).name}${chose === '' ? '' : ` · ${chose}`}`;
  if (how === 'chat') return `${now} · same chat`;
  if (how === 'drafted') return `${now} · its first words are in its prompt: Enter sends them`;
  if (how === 'unsaid') return `${now} · tell it to read the work`;
  return `${now} · ${to.adapter === l.adapter ? 'same session' : 'told what was asked, answered and changed so far'}`;
};

/** `s`, `/switch` or a quota card on an agent: the same agent goes on in the CLI, model and effort chosen — or why not. */
export const handOver = async (rooms: Pick<Rooms, 'ledger' | 'said' | 'carry'>, taskId: string, to: SwitchOn): Promise<Result<string, string>> => {
  const l = rooms.ledger(taskId);
  if (!l.ok) return l;
  const refused = refusedSwitch(l.value, to);
  if (refused !== null) return err(refused);
  const note = to.note?.trim() ?? '';
  // The same CLI keeps its session, so your line is all it is told; another is handed the chat too.
  const handed = to.adapter === l.value.adapter ? undefined : await handedFor(rooms, l.value, note);
  const carried = await rooms.carry(l.value.id, carryOf(l.value, to, note === '' ? undefined : note, handed));
  return carried.ok ? ok(carriedWords(l.value, to, carried.value)) : carried;
};
