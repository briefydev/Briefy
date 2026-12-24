// What this client does when a repo event arrives: the folder it stands in became a repo, a project left briefy
// or came back, rows were set aside or returned. Out of `loop.ts`, which is at its line cap (R6), and one owner
// for the four reactions that share the same three actions.
import { basename } from 'node:path';
import type { Stamped } from '../core/events.js';
import { latestHeard, saysPlan } from '../core/meter.js';
import { chatFollowed, leftBriefy } from '../core/repo.js';
import { pathId } from '../core/same-path.js';
import { standsIn, type FileTask } from './file-task.js';
import type { Session } from './session.js';

type Actions = {
  readonly say: (text: string, undo?: string, o?: { readonly quiet?: true }) => void;
  readonly switchRepo: (path: string) => Promise<void>;
  /** Whether a line, hashed, is one this window sent (`file-task.ts sentHere`). */
  readonly sentHere: FileTask['sentHere'];
  /** Run once the turn on screen has ended, where this client still stands (`file-task.ts afterTurn`). */
  readonly afterTurn: FileTask['afterTurn'];
  /** The rail asks for its rows again. */
  readonly reposChanged: () => void;
  /** This folder's conversation read again from the daemon, its lines rebuilt and nothing else (task row 104). */
  readonly rechat: () => void;
  /** The folders the sidebar lists, as the daemon answers now (`repos.list`). */
  readonly listed: () => Promise<readonly { readonly repo: string }[]>;
};

/** A folder become a repo where this client stands: made by hand (T32), or on the card. Nothing is promised: the line
 *  that raised the card was filed in its own call, and its answer says so (piece 10 of the cards step). */
const bornSaid = (e: Extract<Stamped, { type: 'repo.initialised' }>): string =>
  e.how === 'hand' ? `${e.folder} is a git repo now${e.kept === true ? '' : ' — briefy attached to it again'}` : `${e.folder} is a git project now — Briefy made its first commit (${String(e.files)} file${e.files === 1 ? '' : 's'}${e.ignored ? ', and a .gitignore' : ''})`;

/** The folder this client is sitting in just became a repo, on the card. The daemon has dropped the attachment
 *  that was decided when it was not one, so re-attaching is what gives this session a pool — and it is the
 *  difference between the offer working and the folder being a repo nobody can run a task in.
 *
 *  **Whichever folder this session is standing in** (§4b), not only the one briefy was started in: a folder
 *  added from the sidebar became a repo and the client never re-attached, so the offer worked and the session
 *  still said tasks were off — the dead end one step later (R29). */
const born = (s: Session, a: Actions, e: Extract<Stamped, { type: 'repo.initialised' }>): void => {
  // A project Briefy made for a line moves nobody: the line is filed there, and that filing moves its window (`chosen`).
  if (e.made !== undefined || !standsIn(s, e.folder)) return;
  // Made outside briefy — `git init` in a terminal, `! git init` here, a clone — and found by the daemon (T32):
  // no first commit to count; the sentence says what happened and nothing more.
  // **Grown in place** (`kept`, item 17): the daemon files the line in its own turn, so nothing is promised or sent here —
  // the filing's own answer says what was filed — and the attach waits for the turn on screen.
  a.say(bornSaid(e));
  // `add <path>`, not the bare path: a plain target is looked up among the repos the daemon already knows, and
  // this one was a repo a moment ago at most — the lookup answered "no such repo · known: none" when this was
  // driven by hand (R27). The `add` form attaches the folder itself.
  if (e.kept === true) a.afterTurn(() => void a.switchRepo(`add ${e.folder}`));
  else void a.switchRepo(`add ${e.folder}`);
};

/** **The line this client sent, filed in the project made for it** (the owner, 2026-11-30): the daemon filed it there in the
 *  same call, so this window goes there once its turn is over, and sends nothing again. Every other client stays put. */
const chosen = (s: Session, a: Actions, e: Extract<Stamped, { type: 'repo.chosen' }>): void => {
  if (e.filed !== true || !a.sentHere(e.asked)) return;
  a.say(`your work is filed in ${e.place} — this window goes there when Briefy has answered`);
  a.afterTurn(() => {
    const turn = turnLines(s.state().screen.lines);
    void a.switchRepo(`add ${e.folder}`).then(() => { carried(s, e.folder, turn); });
  });
};

/** **The turn that filed the line, taken along** (the walk, 2026-11-30): the turn ran in the folder it was typed in, so its
 *  line and its reply are that folder's events, and the project's tail the window lands on held none of them — the step-1
 *  answer was not on the project's screen. The turn's own lines (from its `›` line: the line, its calls and their answers,
 *  the reply) go along; a note of this client's — "this window goes there" — stays behind. */
type Lines = ReturnType<Session['state']>['screen']['lines'];
const TURN_KINDS: ReadonlySet<string> = new Set(['you', 'call', 'result', 'reply']);
const turnLines = (lines: Lines): Lines => {
  const from = lines.findLastIndex((l) => l.kind === 'you');
  return from < 0 ? [] : lines.slice(from).filter((l) => TURN_KINDS.has(l.kind));
};
/** Put under the project's own lines once the window stands there — and only there: a move refused leaves them where they were. */
const carried = (s: Session, folder: string, turn: Lines): void => {
  const { screen, attached } = s.state();
  if (turn.length === 0 || pathId(attached.folder) !== pathId(folder)) return;
  const had = new Set(screen.lines.map((l) => l.seq));
  s.set({ screen: { ...screen, lines: [...screen.lines, ...turn.filter((l) => !had.has(l.seq))] } });
};

/** A project left briefy (E7), from this terminal, another one or the phone: the corner says what happened, with the
 *  `^Z` that takes it back. The sentence is the daemon's own (R7): the transcript's record and this card cannot come to
 *  disagree about what was given back. The hint under it names what was done in its own words: a set-aside is hidden
 *  (M7). Said where the line was not typed: in the folder it was typed in, the command's own answer is in the corner
 *  already, the long form of the same news, and the two made two cards for one act (task row 104). */
const left = (s: Session, a: Actions, e: Extract<Stamped, { type: 'repo.left' }>): void => {
  if (e.repo !== s.state().attached.folder) a.say(leftBriefy(e), e.label === undefined ? `leaving ${e.name}` : `hiding ${e.label}`, { quiet: true });
};

/** **The chat follows the sidebar** (the owner, 2026-10-13). Two windows were started in a folder that was then removed:
 *  one added another and went to it, the other kept the removed folder's chat while its sidebar listed only the new one,
 *  and a whole design conversation searched the wrong project. So whenever a folder leaves the sidebar or joins it, and
 *  the folder this chat stands in is not listed, the chat moves to one that is — the one that joined, else the first —
 *  and says so. A set-aside is no folder, and nothing moves while the sidebar lists none. */
type Moved = Extract<Stamped, { type: 'repo.left' | 'repo.joined' }>;
const listing = (listed: readonly { readonly repo: string }[], path: string): boolean => listed.some((r) => pathId(r.repo) === pathId(path));
/** Where the chat goes, or null where it stays: the folder that joined where it is listed, else the first listed. */
const nextOf = (e: Moved, listed: readonly { readonly repo: string }[], here: string): string | null => {
  if (listing(listed, here)) return null;
  const next = e.type === 'repo.joined' && listing(listed, e.path) ? e.path : listed[0]?.repo;
  return next === undefined || pathId(next) === pathId(here) ? null : next;
};
const followed = async (s: Session, a: Actions, e: Moved): Promise<void> => {
  const here = s.state().attached.folder;
  if (here === '' || (e.type === 'repo.left' && e.label !== undefined)) return;
  const next = nextOf(e, await a.listed(), here);
  if (next === null) return;
  await a.switchRepo(next);
  a.say(chatFollowed(basename(here) || here, basename(next) || next));
};

/** What came back to the folder this client stands in, read again: rows that came **back** (`^Z` after a set-aside,
 *  `renew.ts`) re-read the board and the room whole, the way a switch reads them; its conversation put back (`^Z`
 *  after leaving, task row 104) is its lines read again, and nothing else. */
const readAgain = (s: Session, a: Actions, e: Stamped): void => {
  const here = s.state().attached.folder;
  if (e.type === 'repo.renewed' && e.how === 'back' && e.path === here) void a.switchRepo(e.path);
  if (e.type === 'chat.restored' && e.repo === here) a.rechat();
};

/** A CLI on the chat's plan, its own or a worker's, said where that plan stands: this client's copy of the list takes it, so the list is not asked for again. */
const limitHeard = (s: Session, e: Stamped): void => {
  if (e.type !== 'worker.quota' || !saysPlan(e)) return;
  s.setExtra((x) => (x.fronts === null ? x : { ...x, fronts: { ...x.fronts, fronts: x.fronts.fronts.map((f) => (f.allowanceAdapter === e.adapter ? { ...f, heard: latestHeard(f.heard ?? [], e, e.at) } : f)) } }));
};

/** A repo event, on this client: the rail asks for its rows again on any change to them — the list is fetched on a
 *  change and this is the change — and each event does its own part besides. */
export const repoEvents = (s: Session, a: Actions) => (e: Stamped): void => {
  if (e.type === 'repo.initialised') born(s, a, e);
  if (e.type === 'repo.chosen') chosen(s, a, e);
  if (e.type === 'repo.left' || e.type === 'repo.joined' || e.type === 'repo.renewed') a.reposChanged();
  readAgain(s, a, e);
  limitHeard(s, e);
  if (e.type === 'repo.left') left(s, a, e);
  if (e.type === 'repo.left' || e.type === 'repo.joined') void followed(s, a, e);
};
