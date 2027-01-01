// Two CLIs on one prompt: `/room race <cli> <cli> <prompt>` opens a room for each from the same commit, each started on
// your prompt on its own command line — never typed in. As each turn ends, its work goes through `/done` like any room's.
// When both have a verdict, the evidence picks one: a room stopped at its checks is out, then one whose review did not
// come whole, then the fewest blocking findings, then the fewest of any kind, then the more tested, then the quicker,
// then the smaller change; speed comes late because it says nothing about the work. Only the winner's ready card is
// shown; the other room says why it lost and stays yours. A race lives while the daemon does: a restart leaves both rooms, each yours to `/done`.
//
// **Two results to look at, and you pick** (`kept-shown.ts pickCard`). Where every room passed its checks and each made a
// file Briefy drew a sheet of, one card shows each and your answer is the winner. Nobody answering leaves it to the
// evidence, said as such.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { AsPerson } from '../memory/work-origin.js';
import type { AdapterId } from '../workers/adapter.js';
import { daemonGit } from '../workers/daemon-git.js';
import { knownBlocking, type Checked } from './room-done.js';
import type { Verdict } from './room-verdict.js';
import { pickCard } from './kept-shown.js';
import { madeFrom, madeLooks, type MadeFile } from '../core/made.js';

const RACERS = 2;
const MS_PER_S = 1000;

/** One room in a race: its CLI, when it opened, whether its CLI has been asked the prompt, when it was sent to its
 *  checks, and its verdict. */
type Entry = { readonly taskId: string; readonly cli: string; readonly since: number; asked: boolean; sent: number; verdict: Verdict | null };

/** What a room made that a person looks at, off the record of its own verdict (`core/made.ts`); none where it stopped at its checks. */
const looksOf = (e: Pick<Entry, 'verdict'>): readonly MadeFile[] => (e.verdict === null || 'failed' in e.verdict ? [] : madeLooks(madeFrom(e.verdict.checked)));

/** A verdict with the numbers a race compares. */
type Standing = { readonly taskId: string; readonly passed: boolean; /** Why what blocks it is not known, or '' */ readonly unknown: string; readonly blocking: number; readonly found: number; readonly tested: number; readonly ms: number; readonly lines: number };

const linesOf = (changed: Checked['changed']): number => changed.reduce((n, f) => n + f.added + f.removed, 0);
/** A test file by the names the field gives them: `*.test.*`, `*.spec.*`, `*_test.*`, or under a tests folder. */
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|spec)\/|[._-](?:test|spec)\.[a-z]+$/u;

const standingOf = (e: Entry): Standing => {
  const v = e.verdict;
  const ms = e.sent - e.since;
  if (v === null || 'failed' in v) return { taskId: e.taskId, passed: false, unknown: '', blocking: 0, found: 0, tested: 0, ms, lines: 0 };
  const known = knownBlocking(v.read), tested = linesOf(v.checked.changed.filter((f) => TEST_FILE.test(f.file)));
  return { taskId: e.taskId, passed: true, unknown: 'unknown' in known ? known.unknown : '', blocking: 'count' in known ? known.count : 0, found: 'none' in v.read ? 0 : (v.read.found ?? v.read.findings.length), tested, ms, lines: linesOf(v.checked.changed) };
};

/** Better first: passed, then what blocks it known, then fewer blocking, then fewer found, then more tested, then quicker, then smaller. */
const better = (a: Standing, b: Standing): number => Number(b.passed) - Number(a.passed) || Number(a.unknown !== '') - Number(b.unknown !== '') || a.blocking - b.blocking || a.found - b.found || b.tested - a.tested || a.ms - b.ms || a.lines - b.lines;

/** Why `winner` beat `loser`, in the first measure that told them apart. */
const whyWon = (winner: Standing, loser: Standing): string => {
  if (!loser.passed) return 'its checks passed and the other’s did not';
  if (loser.unknown !== '' && winner.unknown === '') return `its review was read whole and the other’s was not: ${loser.unknown}`;
  if (winner.blocking !== loser.blocking) return `fewer blocking findings (${String(winner.blocking)} vs ${String(loser.blocking)})`;
  if (winner.found !== loser.found) return `fewer review notes (${String(winner.found)} vs ${String(loser.found)})`;
  if (winner.tested !== loser.tested) return `more tested (${String(winner.tested)} vs ${String(loser.tested)} lines of tests)`;
  if (winner.ms !== loser.ms) return `done sooner (${String(Math.round(winner.ms / MS_PER_S))} s vs ${String(Math.round(loser.ms / MS_PER_S))} s)`;
  return `a smaller change (${String(winner.lines)} vs ${String(loser.lines)} lines)`;
};

/** The race's word: the winner and why each other room lost, or null when none passed its checks. */
export const judgeRace = (standings: readonly Standing[]): { readonly winner: string; readonly lost: ReadonlyMap<string, string> } | null => {
  const [first, ...rest] = [...standings].sort(better);
  if (first?.passed !== true) return null;
  return { winner: first.taskId, lost: new Map(rest.map((s) => [s.taskId, whyWon(first, s)])) };
};

/** The commit your branch is at now: where both rooms of a race start. */
export const repoHead = async (repo: string): Promise<Result<string, string>> => {
  const head = await daemonGit(repo, ['rev-parse', 'HEAD']);
  return head.ok ? ok(head.value.trim()) : err(head.error.message);
};

export type RoomRace = {
  readonly start: (clis: readonly AdapterId[], prompt: string, /** The person starts it: each room is opened as theirs. */ asPerson?: AsPerson) => Promise<Result<string, string>>;
  /** A room's verdict: true where a race holds it — no card is raised for it then. */
  readonly judged: (taskId: string, v: Verdict) => boolean;
  /** A room's CLI was asked a prompt (its prompt's hook): from here its next rest is its turn's end. */
  readonly asked: (taskId: string) => void;
  readonly close: () => void;
};

export type RaceDeps = {
  readonly bus: EventBus;
  /** The commit both rooms start from: your branch's now. */
  readonly base: () => Promise<Result<string, string>>;
  readonly open: (cli: AdapterId, again: { readonly from: string; readonly first: string; readonly asPerson?: AsPerson | undefined }) => Promise<Result<string, string>>;
  readonly done: (taskId: string) => Promise<Result<string, string>>;
  readonly card: (taskId: string, v: Extract<Verdict, { readonly checked: Checked }>) => void;
  readonly say: (taskId: string, line: string) => void;
  /** A card of yours with these answers, and the one you gave. Without it every race is the evidence's to pick. */
  readonly pick?: (text: string, options: readonly string[]) => Promise<string>;
};

type Word = NonNullable<ReturnType<typeof judgeRace>>;

export const createRoomRace = (d: RaceDeps): RoomRace => {
  const races = new Map<string, Entry[]>();
  const raceOf = (taskId: string): { readonly id: string; readonly entry: Entry; readonly all: Entry[] } | null => {
    for (const [id, all] of races) {
      const entry = all.find((e) => e.taskId === taskId);
      if (entry !== undefined) return { id, entry, all };
    }
    return null;
  };
  /** The race's word, said: the winner's card is shown, the others say why they lost. */
  const announce = (id: string, all: readonly Entry[], word: Word): void => {
    for (const [taskId, why] of word.lost) d.say(taskId, `race ${id}: lost to #${word.winner} — ${why}; the agent stays yours`);
    const won = all.find((e) => e.taskId === word.winner)?.verdict;
    if (won !== undefined && won !== null && 'checked' in won) {
      d.say(word.winner, `race ${id}: won over ${[...word.lost.keys()].map((t) => `#${t}`).join(', ')}`);
      d.bus.emit({ type: 'room.race', race: id, taskIds: all.map((e) => e.taskId), winner: word.winner, line: `#${word.winner} won — ${[...word.lost.values()].join('; ')} · its ready card is up` });
      d.card(word.winner, won);
    }
  };
  /** **Your pick of two results to look at**: one card, each result with where its sheet is. The answer is the winner;
   *  a card nobody answered, or one that came down, leaves the evidence's word standing and says so. */
  const yours = async (id: string, all: readonly Entry[], evidence: Word, pick: NonNullable<RaceDeps['pick']>): Promise<void> => {
    // Each result with what its review left, as the worker race's card says it: a must-fix is yours to weigh (seen live,
    // 2026-11-29: the card offered two results alike, and one's review had left a must-fix).
    const card = pickCard(id, all.map((e) => ({ taskId: e.taskId, by: e.cli, looks: looksOf(e), note: `${String(standingOf(e).blocking)} must-fix left` })));
    const winner = card.picked(await pick(card.text, card.options).catch(() => ''));
    if (winner === null) { announce(id, all, { winner: evidence.winner, lost: new Map([...evidence.lost].map(([taskId, why]) => [taskId, `nobody picked, so the evidence did: ${why}`])) }); return; }
    announce(id, all, { winner, lost: new Map(all.filter((e) => e.taskId !== winner).map((e) => [e.taskId, `you picked #${winner}`])) });
  };
  /** Every room has its verdict: the evidence picks — or you do, of two results to look at. */
  const settle = (id: string, all: readonly Entry[]): void => {
    if (all.some((e) => e.verdict === null)) return;
    races.delete(id);
    const word = judgeRace(all.map(standingOf));
    if (word === null) {
      for (const e of all) d.say(e.taskId, `race ${id}: no winner — no agent passed its checks; each agent stays yours`);
      d.bus.emit({ type: 'room.race', race: id, taskIds: all.map((e) => e.taskId), winner: '', line: 'no winner — no agent passed its checks; each agent stays yours' });
      return;
    }
    if (d.pick !== undefined && all.every((e) => looksOf(e).length > 0)) void yours(id, all, word, d.pick);
    else announce(id, all, word);
  };
  const judged = (taskId: string, v: Verdict): boolean => {
    const r = raceOf(taskId);
    if (r === null) return false;
    r.entry.verdict = v;
    if (r.entry.sent === 0) r.entry.sent = Date.now();
    settle(r.id, r.all);
    return true;
  };
  /** A raced room's work to its checks, once, as of when its turn ended. */
  const send = (entry: Entry, at: number): void => {
    entry.sent = at;
    void d
      .done(entry.taskId)
      .then((sent) => (sent.ok ? '' : sent.error))
      .catch((e: unknown) => (e instanceof Error ? e.message : String(e)))
      .then((failed) => {
        if (failed !== '' && entry.verdict === null) judged(entry.taskId, { failed });
      });
  };
  /** A reading of a raced room: at rest after its CLI was asked the prompt, its turn has ended. A rest before that is
   *  the CLI starting — a spinner, then a dialog of its own (the second CLI's folder screen) — never the turn: live, that
   *  sent a room to its checks before its prompt ran, and it lost a race it never ran (2026-09-30). */
  const heard = (entry: Entry, state: string, at: number): void => {
    // A room whose CLI closed mid-race is at rest too: its checks settle it, or the race waited on it for ever.
    if (entry.sent === 0 && entry.asked && (state === 'idle' || state === 'closed')) send(entry, at);
  };
  // What each room said while a race was being set up: the first room's turn can end before the second is open.
  const early = new Map<string, Entry>();
  let starting = 0;
  const earlyOf = (taskId: string): Entry => {
    const seen = early.get(taskId) ?? { taskId, cli: '', since: 0, asked: false, sent: 0, verdict: null };
    early.set(taskId, seen);
    return seen;
  };
  const asked = (taskId: string): void => {
    const r = raceOf(taskId);
    if (r !== null) r.entry.asked = true;
    else if (starting > 0) earlyOf(taskId).asked = true;
  };
  const close = d.bus.subscribe((e) => {
    if (e.type !== 'room.state') return;
    const r = raceOf(e.taskId);
    if (r !== null) heard(r.entry, e.state, e.at);
    else if (starting > 0) {
      const seen = earlyOf(e.taskId);
      if (e.state === 'idle' && seen.asked && seen.sent === 0) seen.sent = e.at;
    }
  });
  /** The rooms opened, in the order given, or why one did not open. */
  const opening = async (clis: readonly AdapterId[], how: Parameters<RaceDeps['open']>[1]): Promise<Result<readonly string[], string>> => {
    const opened: string[] = [];
    for (const cli of clis) {
      const got = await d.open(cli, how);
      if (!got.ok) return err(`${cli} did not open: ${got.error}${opened.length === 0 ? '' : ` — #${opened.join(', #')} is open and yours`}`);
      opened.push(got.value);
    }
    return ok(opened);
  };
  const start: RoomRace['start'] = async (clis, prompt, asPerson): Promise<Result<string, string>> => {
    if (clis.length !== RACERS || prompt.trim() === '') return err('usage: /drive race <cli> <cli> <prompt> — two agents on one prompt, the evidence picks the winner');
    const base = await d.base();
    if (!base.ok) return err(`no commit to race from: ${base.error}`);
    const since = Date.now();
    starting += 1;
    const opened = await opening(clis, { from: base.value, first: prompt.trim(), asPerson }).finally(() => {
      starting -= 1;
    });
    if (!opened.ok) return opened;
    // Named by its first room, so no two races in a repo's conversation share a name — a count began again at each
    // restart, and "race rr1" came twice in one conversation (live, 2026-09-30).
    const id = `rr${opened.value.slice(0, 1).join('')}`;
    const entries: Entry[] = opened.value.map((taskId, i) => ({ taskId, cli: clis[i] ?? '', since, asked: early.get(taskId)?.asked === true, sent: 0, verdict: null }));
    races.set(id, entries);
    d.bus.emit({ type: 'room.race', race: id, taskIds: [...opened.value], winner: '', line: '' });
    // A turn that ended while the race was being set up goes to its checks now, timed from when it ended.
    for (const entry of entries) {
      const endedAt = early.get(entry.taskId)?.sent ?? 0;
      early.delete(entry.taskId);
      if (endedAt > 0) send(entry, endedAt);
    }
    if (starting === 0) early.clear();
    return ok(`race ${id}: ${opened.value.map((t, i) => `#${t} (${clis[i] ?? ''})`).join(' and ')} on your prompt — each is checked and reviewed as its turn ends, and the winner's card is shown; where each makes a result to look at, you pick`);
  };
  return { start, judged, asked, close };
};
