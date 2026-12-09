// What a piece of work is called wherever it is shown (the owner, 2026-10-29: "users should see what is happening or what
// the agent is working on instead of goals or g121 etc"). Work had an id and no title: none of 1,071 tasks filed in three
// days had a name, so the board read Briefy's own prompts ("You are reviewing a change, not fixing it…", "Bring your branch
// into this work (goal g165)…") and the chat read `goal g187`, `#2921`. The leading agent tools give each piece of work a
// short label of its own words and keep the id for links and commands (a subagent's 3–5 word label, a cloud task's title,
// a descriptive branch and PR title); so does this, read off the rows already held, with nothing new stored.
// The daemon's stored rows use the same resolver, every older row titled too.
//
// A name you gave it wins. Briefy's own work on another's is called by what it does to that work — `Review · …`,
// `Update from main · …` — never by the prompt it was given; anything else by the first sentence of what it was asked, and
// a goal by its ask. A brief none of these reads is titled by its first sentence, as the board drew it before.
import { isGoalId } from '../core/goal.js';
import { parseBriefLine, withoutOneTask } from '../core/intent.js';
import { phraseCut, withoutAsides } from '../core/phrase.js';
import type { Result } from '../core/result.js';
import { isFixLine } from '../harness/fix-line.js';
import { isDocsTask } from '../harness/goal-docs.js';
import { FIX_MARKER } from '../harness/integrate.js';
import { LAND_MARKER } from '../harness/land-fix.js';
import { ID_REF, inWords } from './links.js';
import { clipWords } from './paint/lay.js';
import { c, widthOf, type Cell, type Ink, type Row } from './paint/model.js';
import type { Store, TaskRow } from '../memory/store.js';

/** What titles are read off: each task as the client holds it, and each goal's ask (`forms.ts rememberName`). */
export type Titles = {
  readonly tasks: Readonly<Record<string, Held>>;
  readonly goals: Readonly<Record<string, string>> | undefined;
};
type Held = { readonly brief: string; readonly name: string; readonly reviewOf: string | null; readonly goal: string };
type StoredTitles = Pick<Store, 'task' | 'tasks' | 'goal'>;
const stored = (at: Titles | StoredTitles): at is StoredTitles => typeof at.tasks === 'function';

/** What a title asks of whoever holds the work: one task, a goal's ask, and a goal's tasks by their ids. */
type Rows = {
  readonly task: (id: string) => Held | undefined;
  readonly ask: (goalId: string) => string;
  readonly tasksOf: (goalId: string) => readonly (readonly [string, Held])[];
};
/** The rows, and how much of an ask's own words a title of them says: a label where it is drawn, all of it on a page. */
type Reading = Rows & { readonly cut: (title: string) => string };
const heldIn = (at: Titles): Rows => ({
  task: (id) => at.tasks[id],
  ask: (id) => at.goals?.[id] ?? '',
  tasksOf: (id) => Object.entries(at.tasks).filter(([, t]) => t.goal === id),
});
/** The four fields a title reads of a row, and no other: a listed row reads each field it does not keep back from the
 *  store, the whole row every time (`task-state.ts`), and a brief of two lines is one of those. */
const heldRow = (t: TaskRow): Held => ({ brief: t.brief, name: t.name, reviewOf: t.reviewOf, goal: t.goalId ?? '' });
/** **The daemon's own rows, each read by its key** (2026-11-24): one title copied every task row whole, so each of the
 *  owner's 4,808 was read back from the store once for every field a listing does not keep — 54 MB of saved requests among
 *  them — and the daemon's loop waited. The board is listed only for a goal with no ask of its own (`goalTitle`), and then
 *  no row but that goal's is read further. */
const storedIn = (at: StoredTitles): Rows => {
  const got = <T>(read: Result<T, Error>): T => {
    if (!read.ok) throw read.error;
    return read.value;
  };
  return {
    task: (id) => {
      const row = got(at.task(id));
      return row === null ? undefined : heldRow(row);
    },
    ask: (id) => got(at.goal(id))?.line ?? '',
    tasksOf: (id) => got(at.tasks()).flatMap((t) => (t.goalId === id ? [[t.id, heldRow(t)] as const] : [])),
  };
};

const SEP = ' · ';
const SENTENCE_END = /(?<=[.!?])\s/u;
/** Briefy's own tag on a line it files (`(root-cause:dd023afa)`): its bookkeeping, never part of what the work is. */
const TAG = / ?\([a-z-]+:[0-9a-f]+\)/gu;
/** How far `Review · Fix review notes · …` is followed back: the work it is all about is at the end of the chain. */
const DEPTH = 3;

/** A fix of a pull request (`harness/pr-fix.ts`, `pr-review-fix.ts`): its brief names the PR's number, never a task's, so
 *  the work it is about is the one its link names. */
const PR_FIX = 'Fix PR';
const PR_FIX_OPENS = /^Fix PR #\d+ /u;

/** What Briefy's own work does, by how its brief opens. The openings are the ones its filers write (2026-10-29, the
 *  week's briefs): a new opening is titled by its first sentence until it is named here. **Read before the link**
 *  (2026-11-26): a fix carries the same `reviewOf` a review does (`harness/spend.ts`), and read link-first the owner's
 *  board called 107 finished fixes `Review · …` — rows that reviewed nothing. Only a row no opening names is a review. */
const DOES: readonly (readonly [(brief: string) => boolean, string])[] = [
  [(b) => isFixLine(b), 'Fix review notes'],
  [(b) => b.startsWith(LAND_MARKER), 'Update from main'],
  [(b) => b.startsWith(FIX_MARKER), 'Resolve merge'],
  [(b) => isDocsTask(b), 'Update docs'],
  [(b) => /^Read the code and plan (?:the goal|goal g\d+)/u.test(b), 'Plan'],
  [(b) => /^Review (?:the goal|goal g\d+) against its Done when/u.test(b), 'Check it is done'],
  [(b) => b.startsWith('Close what the goal judge found unmet'), 'Close what is left'],
  [(b) => b.startsWith('Fix what the merge queue found'), 'Fix the merge queue’s red'],
  [(b) => b.startsWith('Re-check fix #'), 'Re-check'],
  [(b) => PR_FIX_OPENS.test(b), PR_FIX],
];

/** **A title is a label, never the whole ask** (the owner, 2026-11-26: "nobody likes to read a lot"): a first sentence
 *  ran to 170 characters, and the chat said it whole — three rows in the link's ink — on every line about that work.
 *  Seventy-two cells is a commit subject's own outer limit, and one row of the chat; the ask itself stays on the work's
 *  card and its report. Cut at a word, last of all: the words a title is read out of (`inWords`) are found first. */
const TITLE_MAX = 72;
/** **A label cut short says so** (the sixth walk, 2026-11-29): cut where a phrase ends and said with no `…`, "Add a
 *  search command that finds links whose title" read whole, and ran on into the words drawn after it — a done card's
 *  "…whose title add search command: …", a receipt's "…a stored link's title keeps your message". A label that only
 *  dropped its asides is the ask, said short, and keeps no mark; one cut further ends in `…`, within the same cells. */
const label = (title: string): string => {
  const cut = clipPhrase(title, TITLE_MAX);
  if (cut === title || cut === withoutAsides(title) || cut.endsWith('…')) return cut;
  const shorter = clipPhrase(title, TITLE_MAX - 1);
  return shorter.endsWith('…') ? shorter : `${shorter}…`;
};

/** **A title cut where its words end, whole** (the repeat walk, 2026-11-28): cut at a word, `Make tag filtering in list
 *  --tag ignore case, as the README says, so…` was the task's name in the chat, the board, the report and the offers. A
 *  commit subject is cut as its writer would: its asides dropped, at the last clause that fits, else the last phrase —
 *  and says no `…`, being whole. Only words that hold neither are cut at a word. Review names cut this way too
 *  (`review-name.ts`), and keep no mark: a review's name is stored. A title on screen is a label, and `label` marks
 *  the cut there — a git subject never (`core/phrase.ts wholeSubject`). */
export const clipPhrase = (title: string, cols: number): string =>
  widthOf(title) <= cols ? title : (phraseCut(title, cols, widthOf) ?? clipWords(withoutAsides(title), cols));

/** The first sentence of what was asked: no framing of Briefy's (`One task.`, its tags), no stop at its end. */
const asked = (line: string): string => {
  const first = withoutOneTask(parseBriefLine(line).task.split('\n')[0] ?? '').replace(TAG, '').trim();
  return (first.split(SENTENCE_END)[0] ?? first).replace(/[.:;]$/u, '');
};

/** The work a title is about: its last part, never `Review · Fix review notes · …`. */
const about = (title: string): string => title.split(SEP).at(-1) ?? title;

/** The work `brief` is Briefy's own work on — the last it names (`Re-check fix #2 of task #1` is about #1) — else its goal. */
const workOn = (t: Held): string | null => {
  const named = [...t.brief.split('\n')[0]?.matchAll(new RegExp(ID_REF.source, 'gu')) ?? []].map((m) => m[1] ?? m[2] ?? '');
  return named.at(-1) ?? (t.goal === '' ? null : t.goal);
};

const helperOf = (t: Held): { readonly does: string; readonly of: string | null } | null => {
  const linked = t.reviewOf !== null && t.reviewOf !== '' ? t.reviewOf : null;
  const does = DOES.find(([opens]) => opens(t.brief))?.[1];
  if (does === undefined) return linked === null ? null : { does: 'Review', of: linked };
  return { does, of: does === PR_FIX ? linked : workOn(t) ?? linked };
};

/** A name Briefy wrote on its own review row (`harness/review-name.ts`: `Review #7 · …`, `Re-check #9 for #7 · …`): a
 *  title of its own work by an id, which this file says in words. */
const BRIEFY_NAMED = /^(?:Review #\d+|Re-check #\d+ for #\d+)(?: · |$)/u;
/** **Your name for it** (task row 66), '' where it has none of yours — one Briefy wrote is not one. */
export const ownName = (t: Pick<Held, 'name'>): string => (BRIEFY_NAMED.test(t.name) ? '' : t.name);
/** A name Briefy wrote on a review of no task of its own (`harness/review-name.ts namedJob`): `Review PR #7 · …`,
 *  `Prove PR #7 · …`, `Reply on PR #7 · …`. It has no `reviewOf`, and its brief is the reviewer's prompt too. */
const BRIEFY_JOB = /^(?:Review|Prove|Reply on) PR #\d+(?: · |$)/u;
/** **A review row with its name**: the name says what it reviews, so the brief, only the reviewer's prompt, is never said. */
const namedReview = (t: Pick<Held, 'name' | 'reviewOf'>): boolean => t.reviewOf !== null || BRIEFY_JOB.test(t.name);

const taskTitle = (t: Held, at: Reading, depth: number): string => {
  if (ownName(t) !== '') return t.name;
  const helper = helperOf(t);
  if (helper === null) return at.cut(asked(t.brief));
  const of = helper.of === null || depth >= DEPTH ? '' : about(titleIn(helper.of, at, depth + 1));
  return of === '' ? helper.does : `${helper.does}${SEP}${of}`;
};

/** A goal by its ask; an older one, whose planning was never replayed to this client (`rememberName` hears only what is
 *  replayed on connect, so the owner's chat still read `goal g165 failed`, 2026-10-29), by the first of its own tasks the
 *  client holds — the board's rows carry each task's goal (`tree-board.ts`) — never by Briefy's own work on it. */
const worded = (title: string): string => inWords(title) || title;
const goalTitle = (id: string, at: Reading): string => {
  const ask = at.ask(id);
  if (ask !== '') return at.cut(worded(asked(ask)));
  const first = at.tasksOf(id).filter(([, t]) => helperOf(t) === null).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))[0]?.[1];
  return first === undefined ? '' : worded(ownName(first)) || at.cut(worded(asked(first.brief)));
};

const rowsIn = (at: Titles | StoredTitles): Rows => (stored(at) ? storedIn(at) : heldIn(at));
const titleIn = (id: string, at: Reading, depth: number): string => {
  if (isGoalId(id)) return goalTitle(id, at);
  const t = at.task(id);
  return t === undefined ? '' : titledText(taskTitle(t, at, depth), () => '').text;
};

/** **What `id` is called**: its title — '' where nothing is held; display callers say "planned work" there. Publishers read
 *  the same titles from stored rows that the client reads from its replay. */
export const titleOf = (id: string, at: Titles | StoredTitles): string => titleIn(id, { ...rowsIn(at), cut: label }, 0);
/** **The same title with every word of its ask**, for a page that is read, never a row that is glanced at: a pull
 *  request's description. The label's cut is the chat's and the board's (2026-11-26: it reached GitHub through
 *  `harness/pr-body.ts`, where a description would say the work cut short, ending `…`). */
export const wholeTitleOf = (id: string, at: Titles | StoredTitles): string => titleIn(id, { ...rowsIn(at), cut: (title) => title }, 0);

/** **What a task's row says** (the board's, a box's): your name for it, then what was asked, so a cut title keeps the
 *  name (task row 66) — or, unnamed, its title, so Briefy's own work is said by what it does, never by its prompt. A
 *  named review's name says what it reviews (`review-name.ts`, a PR review's too), and its brief is only the prompt. */
export const rowTitle = (id: string, at: Titles): string => {
  const t = at.tasks[id];
  if (t === undefined) return '';
  if (ownName(t) === '') return titleOf(id, at) || t.brief;
  const title = titleOf(id, at);
  return namedReview(t) ? title : `${title}${SEP}${t.brief}`;
};

/** What a piece of work is called, as a drawing asks it: '' where it has no title. */
type Lookup = (id: string) => string;
/** Where a drawn row says the first id it titled, and which. */
export type Said = { readonly id: string; readonly from: number; readonly to: number };
const SAID_ALONE = /^(?:#(\d+)|(g\d+))$/u;
const WORDED_REF = new RegExp(`(?:\\b(?:[Tt]ask|[Gg]oal) )?(?:${ID_REF.source})`, 'gu');
const KIND_BEFORE = /\b(?:[Tt]ask|[Gg]oal) $/u;
const MISSING_TITLE = 'planned work';
type Span = { readonly from: number; readonly to: number };
/** Literal code, command arguments, paths and link destinations keep the identities their readers execute. */
const LITERAL = /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|(?:https?|file):\/\/[^\s<>]+|\]\([^)]*\)|\b(?:[\w.-]+\/)*[\w-]+\.\w+\b|\b(?:PR|pull request|issue|fixes|closes|resolves|refs) #\d+\b|(?<![\w/])\/[a-z][\w-]*(?:[ \t]+(?:--?[\w-]+(?:=[\w./-]+)?|g\d+|#?\d+)\b)+/giu;
const literalSpans = (text: string): readonly Span[] => [...text.matchAll(LITERAL)].map((m) => ({ from: m.index, to: m.index + m[0].length }));

/** An id's complete title; the caller lays it out at the pane's current width. */
export const shownId = (said: string, titled: Lookup): string => {
  const m = SAID_ALONE.exec(said);
  const title = m === null ? '' : titled(m[1] ?? m[2] ?? '');
  return m === null ? said : title || MISSING_TITLE;
};

/** **A pair's head as it is drawn**: its id verb as its work's title, its subject's ids too; and a pair about its own work
 *  (`forms.ts runningForm`: `#58  put the limiter on the retry path`) says its words once, whole, as its verb. */
export const titledHead = (verb: string, subject: string, o: { readonly titled: Lookup; readonly ink: Ink }): { readonly verb: string; readonly subject: readonly Cell[] } => {
  const shown = shownId(verb, o.titled);
  const said = titledText(subject, o.titled).text;
  return shown === verb ? { verb, subject: [c(o.ink, said)] } : { verb: '', subject: [c(o.ink, opensWith(said, shown) ? said : `${shown} ${said}`.trimEnd())] };
};
/** A title cut to its label (`label`) still opens the words it was cut from, so they are said once (2026-11-26): read
 *  with their asides too, which a label drops first (`phraseCut`). */
const opensWith = (said: string, shown: string): boolean => [said, withoutAsides(said)].some((words) => words.startsWith(shown.replace(/…$/u, '')));

/** An id a text said, and the title it reads as now. */
export type Heard = { readonly id: string; readonly shown: string };

/** Titles keep their task press after wrapping: locate their complete words across rows, then let the existing
 *  cell matcher own each visible part. Whitespace is layout; offsets still point into the original drawn text. */
export const heardRows = (rows: readonly Row[], heard: readonly Heard[] = []): readonly (readonly Heard[])[] => {
  const out: Heard[][] = rows.map(() => []);
  if (heard.length === 0) return out;
  let joined = '';
  const laid = rows.map((r) => {
    const text = r.cells.map((cell) => cell.text).join('');
    const from = joined.length;
    const offsets = Array.from({ length: text.length }, (_, i) => i).filter((i) => !/\s/u.test(text.charAt(i)));
    joined += offsets.map((i) => text.charAt(i)).join('');
    return { text, from, offsets };
  });
  // References were heard in text order: never match inside an earlier reference's title.
  let after = 0;
  for (const h of heard) {
    const needle = h.shown.replace(/\s/gu, '');
    if (needle === '') continue;
    const at = joined.indexOf(needle, after);
    if (at < 0) continue;
    after = at + needle.length;
    laid.forEach((line, i) => {
      const from = Math.max(0, at - line.from);
      const to = Math.min(line.offsets.length, at + needle.length - line.from);
      if (from < to) out[i]?.push({ id: h.id, shown: line.text.slice(line.offsets[from], (line.offsets[to - 1] ?? 0) + 1) });
    });
  }
  return out;
};

/** **`text` as it is drawn**: each id it says — and a `task` or `goal` before it — as its work's title, before it is laid
 *  out, so a wrapped line is wrapped as it reads; and what it titled, which a press finds it by (`titledCells`). */
export const titledText = (text: string, titled: Lookup, literals: readonly Span[] = literalSpans(text)): { readonly text: string; readonly first: Said | null; readonly heard: readonly Heard[] } => {
  let out = '';
  let from = 0;
  let first: Said | null = null;
  const heard: Heard[] = [];
  const refs = [...text.matchAll(WORDED_REF)].filter((m) => !literals.some((s) => m.index >= s.from && m.index < s.to));
  const again = new Set(refs.map(idOf).filter((id, i, all) => all.indexOf(id) !== i));
  const said = new Set<string>();
  for (const m of refs) {
    const id = idOf(m);
    // **A title is said once** (walk 7, 2026-11-29: one answer drew a goal's 60-character title five times, and
    // `#24's` as "Fix the lost-update race in src/store.js…'s"): the first mention says the title, with its id where the
    // answer names it again; a later mention, and an id a possessive follows, stay the short id the answer wrote.
    const short = said.has(id) || POSSESSIVE.test(text.slice(m.index + m[0].length));
    said.add(id);
    const { shown, drawn, next } = short ? { shown: m[0], drawn: m[0], next: m.index + m[0].length } : titledMention(text, m, { title: titled(id) || MISSING_TITLE, again: again.has(id) });
    out = short ? out + text.slice(from, m.index) : saidOnce(out + text.slice(from, m.index), shown);
    first ??= { id, from: out.length, to: out.length + shown.length };
    heard.push({ id, shown });
    out += drawn;
    from = next;
  }
  return { text: out + text.slice(from), first, heard };
};
const idOf = (m: RegExpMatchArray): string => m[1] ?? m[2] ?? '';
/** The first mention as its title — with its id after it where the text names it again (`titledText`). */
const titledMention = (text: string, m: RegExpMatchArray & { readonly index: number }, o: { readonly title: string; readonly again: boolean }): { readonly shown: string; readonly drawn: string; readonly next: number } => {
  const at = placed(text, m.index + m[0].length, o.title);
  const ref = m[1] === undefined ? idOf(m) : `#${idOf(m)}`;
  return o.again && at.drawn !== '' ? { ...at, drawn: `${at.drawn} (${ref})` } : at;
};
const POSSESSIVE = /^['’]s\b/u;

/** An id drawn as its `title`, the id's text ending at `after`: the words that show it, what is drawn in the id's place,
 *  and where the text goes on. **An id said with its title** (the review of the fifth walk's fixes, 2026-11-29: `/status`
 *  says `#7 add auth` for a phone or a chat app, which draw no titles, and the chat drew it `add auth add auth`): where
 *  the words right after the id open with its title, less a cut's `…`, those words say it, once, as `opensWith` does for
 *  a pair, and nothing is drawn for the id. */
const placed = (text: string, after: number, title: string): { readonly shown: string; readonly drawn: string; readonly next: number } => {
  const words = title.replace(/…$/u, '');
  return words !== '' && text.startsWith(` ${words}`, after) ? { shown: words, drawn: '', next: after + 1 } : { shown: title, drawn: title, next: after };
};

/** **A word said once** (walk 3, 2026-11-28: the chat wrote "Review #17's summary" and the room drew "Review Review ·
 *  Convert…'s summary"): where the words before an id end on the word its title opens with, that word is not said again. */
const saidOnce = (before: string, shown: string): string => {
  const lead = /^[\p{L}-]+/u.exec(shown)?.[0] ?? '';
  const at = before.length - lead.length - 1;
  const whole = at === 0 || (at > 0 && !/[\p{L}-]/u.test(before[at - 1] ?? ''));
  return lead !== '' && whole && before.slice(at).toLowerCase() === `${lead.toLowerCase()} ` ? before.slice(0, at) : before;
};

/** The cell before a reference set apart in its own cell (`blocks.ts`), without the `task` or `goal` it ends on. */
const withoutKind = (prev: Cell, cell: Cell, titled: Lookup, o: { readonly literal: boolean }): Cell =>
  !o.literal && cell.link === undefined && KIND_BEFORE.test(prev.text) && shownId(cell.text, titled) !== cell.text ? { ...prev, text: prev.text.replace(KIND_BEFORE, '') } : prev;

/** **The cells as they are drawn**: every id they say as its work's title (the owner, 2026-10-29: "users should see what is
 *  happening or what the agent is working on instead of goals or g121 etc"), and where the first one stands — its title,
 *  or neutral words where it has none — so the row's press opens that work. A cell that already links keeps its words.
 *  Already rendered rows only recover presses: their commands and code may now be split across wrapped cells. */
export const titledCells = (cells: readonly Cell[], titled: Lookup, heard: readonly Heard[] = [], o: { readonly rendered?: boolean } = {}): { readonly cells: readonly Cell[]; readonly first: Said | null } => {
  const original = cells.map((cell) => cell.text).join('');
  if (o.rendered === true) return { cells, first: heardIn(original, heard) };
  const out: Cell[] = [];
  let first: Said | null = null;
  const literals = literalSpans(original);
  let offset = 0;
  for (const cell of cells) {
    const prev = out.pop();
    if (prev !== undefined) out.push(withoutKind(prev, cell, titled, { literal: literals.some((s) => offset >= s.from && offset < s.to) }));
    const at = out.reduce((n, c) => n + c.text.length, 0);
    const said = cell.link === undefined ? titledText(cell.text, titled, literals.map((s) => ({ from: s.from - offset, to: s.to - offset }))) : { text: cell.text, first: null };
    offset += cell.text.length;
    if (first === null && said.first !== null) first = { ...said.first, from: at + said.first.from, to: at + said.first.to };
    out.push({ ...cell, text: said.text });
  }
  const text = out.map((c) => c.text).join('');
  return { cells: out, first: first ?? heardIn(text, heard) };
};

/** A literal identity, else the first title this row says from before it was laid out (`titledText`). */
const heardIn = (text: string, heard: readonly Heard[]): Said | null =>
  idIn(text) ?? heard.map((h) => ({ id: h.id, from: text.indexOf(h.shown), to: text.indexOf(h.shown) + h.shown.length })).filter((h) => h.from >= 0).sort((a, b) => a.from - b.from)[0] ?? null;

/** The first id `text` says, where it has no title to be said by. */
const idIn = (text: string): Said | null => {
  const m = ID_REF.exec(text);
  return m === null ? null : { id: m[1] ?? m[2] ?? '', from: m.index, to: m.index + m[0].length };
};
