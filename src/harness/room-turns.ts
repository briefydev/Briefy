// A room's turn ledger (`room-ledger.ts`) as three commands (rooms P2, task row 6). `/turns` lists every prompt you
// sent a room and what each turn changed — with a number, what that turn's CLI said and its own diff; `/undo` puts the room's files back to
// how they were before a turn, what was there kept first; `/again` tries a turn in another CLI: a new room that starts
// where the turn began, with the same prompt as its CLI's first — on its command line, never typed into it — so the two
// answers to one prompt sit side by side, each its own turn's diff.
import { fitted } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';
import type { TaskControls } from '../tools/types.js';
import { roomAdapterOf } from '../workers/adapter.js';
import type { AsPerson } from '../memory/work-origin.js';
import { ownPaths } from '../workers/worktree.js';
import { changedIn, pathsOf, within } from '../core/changes.js';
import { lineOf } from './landing.js';
import { againBase, fromTheCli, type Room, type Turn } from './room-ledger.js';
import { DIFF_MAX_CHARS, git } from './results.js';
import type { Ledgered, Rooms } from './rooms.js';

export type TurnControls = Pick<TaskControls, 'turns' | 'turnChoices' | 'undo' | 'again'>;

const LINE_CHARS = 60;
const TIME_CHARS = 5;
const at = (ms: number): string => new Date(ms).toTimeString().slice(0, TIME_CHARS);
const oneLine = (text: string): string => lineOf(text, LINE_CHARS);

/** The turn a command names: none is null — the command's own choice — else its number. */
const turnOf = (word: string): Result<number | null, string> => {
  if (word === '') return ok(null);
  const n = Number(word);
  return Number.isInteger(n) && n > 0 ? ok(n) : err(`turn ${word}? a turn is named by its number — /turns lists them`);
};

/** What changed between two snapshots, as a row has room for it. */
export const sizeBetween = async (repo: string, from: string, to: string): Promise<string> => {
  const files = await changedIn(git, repo, `${from}..${to}`);
  if (!files.ok || files.value.length === 0) return 'changed nothing';
  const added = files.value.reduce((n, f) => n + f.added, 0);
  const removed = files.value.reduce((n, f) => n + f.removed, 0);
  return `+${String(added)} −${String(removed)} in ${String(files.value.length)} file${files.value.length === 1 ? '' : 's'}`;
};

const sizeOf = (room: Room, t: Turn): Promise<string> => (t.after === null ? Promise.resolve('not ended') : sizeBetween(room.repo, t.before, t.after));

/** A prompt as its row says it: the CLI's own note — a background task of its own that ended — is said as that. */
const promptLine = (prompt: string): string => (fromTheCli(prompt) ? '(its own note: a background task ended)' : oneLine(prompt));

const listed = async (l: Ledgered): Promise<Result<string, string>> => {
  const turns = await l.ledger.turns();
  if (turns.length === 0) return ok(`#${l.id} has had no prompt yet — its turns are kept from the first`);
  const rows = await Promise.all(turns.map(async (t) => ` ${String(t.n)}  ${promptLine(t.asked)} — ${await sizeOf(l.room, t)} · ${at(t.at)}${t.undone === null ? '' : ' · undone'}`));
  const how = `/turns ${l.id} <n> is a turn's diff · /undo ${l.id} [n] puts the files back before it · /again <cli> ${l.id} [n] tries it in another CLI`;
  return ok([`#${l.id}'s turns · ${l.room.branch}`, ...rows, how].join('\n'));
};

/** Turn `n` of a room — none named is its newest you asked, never a note its CLI wrote to itself — or why there is none. */
const turnIn = async (l: Ledgered, n: number | null): Promise<Result<Turn, string>> => {
  const turns = await l.ledger.turns();
  const t = n === null ? [...turns].reverse().find((x) => !fromTheCli(x.asked)) : turns.find((x) => x.n === n);
  if (t !== undefined) return ok(t);
  return err(n === null ? `#${l.id} has had no prompt yet` : `#${l.id} has no turn ${String(n)} — /turns ${l.id} lists them`);
};

/** The most of a turn's last word its diff quotes. */
const SAID_MAX_CHARS = 6000;
/** What a turn's CLI said at its end, as the turn's diff opens with it: every line marked (`> `), so a reader of the
 *  answer — a phone's turn, which shows no screen of the room — tells its words from the diff under them. */
const saidLines = (said: string, id: string): readonly string[] => (said === '' ? [] : ['it said:', ...fitted(said, SAID_MAX_CHARS, () => `the rest is in #${id}'s room, where it said it`).split('\n').map((line) => `> ${line}`)]);

/** One turn's own diff: what its CLI said at its end, then its checkout after it, read against its checkout before it. */
const diffed = async (l: Ledgered, n: number): Promise<Result<string, string>> => {
  const t = await turnIn(l, n);
  if (!t.ok) return t;
  if (t.value.after === null) return err(`#${l.id}'s turn ${String(n)} has not ended — its diff comes when it does`);
  const range = `${t.value.before}..${t.value.after}`;
  const [stat, diff] = await Promise.all([git(l.room.repo, ['diff', '--stat', range, ...pathsOf()]), git(l.room.repo, ['diff', range, ...pathsOf()])]);
  if (!diff.ok) return diff;
  const head = [`#${l.id} · turn ${String(n)} — ${oneLine(t.value.asked)}`, ...saidLines(t.value.said, l.id)];
  if (diff.value.trim() === '') return ok([...head, 'it changed no file'].join('\n'));
  return ok([...head, stat.ok ? stat.value.trimEnd() : '', '```diff', within(diff.value, DIFF_MAX_CHARS).text.trimEnd(), '```'].join('\n'));
};

const undone = async (l: Ledgered, n: number | null): Promise<Result<string, string>> => {
  if (l.state === 'working' || l.state === 'needs you') return err(`#${l.id} is ${l.state} — /undo once its turn has ended`);
  const r = await l.ledger.undo(n);
  return r.ok ? ok(`#${l.id} ${r.value}`) : err(`#${l.id}: ${r.error}`);
};

/** `/again`: a room on `cli` whose branch starts where the turn began, and whose CLI starts on the turn's prompt. That
 *  prompt may be another sender's, so the new room is the person's only where the one it comes from is. */
const tried = async (rooms: Rooms, { cli, asPerson }: { readonly cli: string; readonly asPerson: AsPerson | undefined }, l: Ledgered, n: number | null): Promise<Result<string, string>> => {
  const adapter = cli === '' ? null : roomAdapterOf(cli);
  if (adapter === null) return err(cli === '' ? 'again in which CLI? /again <cli> [task] [n]' : `no CLI called ${cli} — /again with its name as you type it`);
  const t = await turnIn(l, n);
  if (!t.ok) return t;
  const base = await againBase(l.room, t.value, await ownPaths(l.room.path));
  if (!base.ok) return err(`where turn ${String(t.value.n)} began could not be kept: ${base.error}`);
  const opened = await rooms.open(adapter, { from: base.value, again: l.id, first: t.value.asked, asPerson: rooms.traced(l.id) ? asPerson : undefined });
  if (!opened.ok) return opened;
  const carries = t.value.n === 1 ? '' : `, on its turns before it, which land with it`;
  return ok(`agent #${opened.value} runs #${l.id}'s turn ${String(t.value.n)} in ${cli}${carries} — ^A a on its row takes you in · /turns ${l.id} ${String(t.value.n)} and /turns ${opened.value} 1 compare the two`);
};

/** The three commands on the rooms of a repo with workers — or why there are none. */
export const turnControls = (rooms: Rooms | null, noPool: string): TurnControls => {
  const on = async (taskId: string, turn: string, act: (r: Rooms, l: Ledgered, n: number | null) => Promise<Result<string, string>>): Promise<Result<string, string>> => {
    if (rooms === null) return err(noPool);
    const n = turnOf(turn);
    const l = rooms.ledger(taskId);
    if (!n.ok) return n;
    return l.ok ? act(rooms, l.value, n.value) : l;
  };
  return {
    turnChoices: async (taskId) => {
      if (rooms === null) return err(noPool);
      const l = rooms.ledger(taskId);
      if (!l.ok) return l;
      const turns = await l.value.ledger.turns();
      return ok(await Promise.all(turns.map(async (t) => ({ value: String(t.n), label: `${String(t.n)} · ${t.asked}`, description: `${await sizeOf(l.value.room, t)} · ${new Date(t.at).toLocaleString()}${t.undone === null ? '' : ' · undone'}` }))));
    },
    turns: (taskId, turn) => on(taskId, turn, (_r, l, n) => (n === null ? listed(l) : diffed(l, n))),
    undo: (taskId, turn) => on(taskId, turn, (_r, l, n) => undone(l, n)),
    again: (cli, taskId, turn, asPerson) => on(taskId, turn, (r, l, n) => tried(r, { cli, asPerson }, l, n)),
  };
};
