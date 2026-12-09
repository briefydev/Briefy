// **The daemon's news, said once** (task row 62, 2026-10-04). A landing reaches the conversation as a turn nobody typed
// (`harness/front-wake.ts`): its input is the news line, `event: task #1 done — …`, and the answer is the front's
// sentence about it — or, for a routine landing, the news line itself, answered locally at no cost. The room drew both:
// the input as a quiet note and the answer under it, so the dry run said "task #1 done — slug trims leading and
// trailing spaces · on branch … · /report 1 has the details" twice, three rows each, then `✳ 0s · 0k · done` under
// a turn that spent nothing. Measured on the owner's store: 81 such turns, none of them called a tool.
//
// What stays: the answer (the front's own words where a model judged the news), the note only where no answer came
// (a turn that failed), and a turn's end only where it spent something. A free answer about one task whose card is
// the block right above it says nothing the card does not, and goes too — the card takes the chips it offered.
//
// **And a goal's stop, and a notice said twice** (the owner, 2026-11-26: the chat "says one stop two or three times").
// `/kill g239` drew the goal's own row — `dropped ⎿ stopped by you` — and then the free news of that same event,
// `goal g239 dropped — stopped by you`, as a second line; and a hold the daemon raised twice was two identical notices,
// five rows each. The older of the two goes, never the newer: the latest answer is the one that offers the next move
// (`offer.ts`), so the news stays and the row or the earlier notice it repeats is not drawn.
import type { Keyed } from '../state.js';
import { waitingIn, type CardPlan } from './task-card.js';
import { GLYPH } from '../../core/glyphs.js';
import { c, owned, p, row, type Ink, type Row } from '../paint/model.js';
import { titledCells } from '../work-title.js';
import { wrapRuns } from './wrap.js';
import { GLYPHS } from './parts.js';
import { ID_REF } from '../links.js';
import { isGoalId } from '../../core/goal.js';
import { shownNews, WAITS_FOR_START } from '../../core/words.js';
import { commandNamed } from '../../core/commands.js';

/** What the news hides: the lines not drawn, the task whose card took a hidden answer's place (by that answer), and
 *  the free answers still drawn — a notice each line, one row (`conversation.ts newsRows`). */
export type NewsPlan = { readonly hidden: ReadonlySet<number>; readonly into: ReadonlyMap<number, string>; readonly brief: ReadonlySet<number> };

const TASK_ID = /#(\d+)\b/gu;
/** How the front's answer of a few words is marked as Briefy's command, not its sentence (`spokenAnswer`). */
const BARE = '→ ';

/** The one task a line is about, or null where it names none or several (a goal's tally names each) — the news's, and
 *  a reply a task's card already says (`card-said.ts`). */
export const oneTaskIn = (text: string): string | null => {
  const ids = new Set([...text.matchAll(TASK_ID)].map((m) => m[1] ?? ''));
  return ids.size === 1 ? ([...ids][0] ?? null) : null;
};

/** The wire's mark on the news (`harness/front-state.ts EVENT_PREFIX`). */
const NEWS_MARK = 'event: ';

/** A turn of news still open as the lines are walked: where its note stands, the news it says, and whether its answer
 *  was that news said back. */
type Open = { readonly note: number; readonly news: string; free: boolean };

/** **The lines that are news, by where they stand** — never by a turn's id alone. Turn ids start again at every
 *  daemon's boot (`state.ts ended`), and a room holds lines from several: read by id, the first answer of a new boot
 *  numbered like an old boot's news was that news's "answer", so a whole chat answer was drawn as notices — a `⏺` a
 *  line, its table, its bullets and its code as their raw marks (the live room, 2026-11-26) — and its end not at all.
 *  So a turn of news is its note, then the answer and the end that follow that note under its id: `answered`, the
 *  notes whose turn said something in words; `free`, the answers that are the news line itself, said back as it landed
 *  (`harness/front.ts wake`) — read off the words, never off a token count: a provider that reports no usage spends
 *  "nothing" on a sentence of its own (the R20 review); `ends`, the ends of those turns. Each a set of line numbers. */
const turnsOf = (lines: readonly Keyed[]): { readonly answered: ReadonlySet<number>; readonly free: ReadonlySet<number>; readonly ends: ReadonlySet<number> } => {
  const open = new Map<string, Open>();
  const answered = new Set<number>();
  const free = new Set<number>();
  const ends = new Set<number>();
  for (const [n, l] of lines.entries()) {
    if (l.kind === 'note' && l.news !== undefined) open.set(l.news, { note: n, news: shownNews(l.text.replace(NEWS_MARK, '')).trim(), free: false });
    else if (l.kind === 'reply') replied(open.get(l.turnId), l, { n, answered, free });
    else if (l.kind === 'ended') {
      if (open.get(l.turnId)?.free === true) ends.add(n);
      open.delete(l.turnId);
    }
  }
  return { answered, free, ends };
};

/** An answer under its turn's note, where it has one: it answers the note unless it is a bare command (no answer to
 *  read the news from, `harness/front-wake.ts spokenAnswer`: `→ merge 3` — its news stays), and it is free news where
 *  its words are the note's. */
const replied = (turn: Open | undefined, l: Extract<Keyed, { kind: 'reply' }>, o: { readonly n: number; readonly answered: Set<number>; readonly free: Set<number> }): void => {
  if (turn === undefined) return;
  if (!l.text.startsWith(BARE)) o.answered.add(turn.note);
  if (!l.done || turn.news !== l.text.trim()) return;
  o.free.add(o.n);
  turn.free = true;
};

/** The task whose card is the last block drawn before line `n`, or null. */
const cardBefore = (n: number, plan: CardPlan, hidden: ReadonlySet<number>): string | null => {
  for (let i = n - 1; i >= 0; i -= 1) {
    if (plan.folded.has(i) || hidden.has(i)) continue;
    return plan.at.get(i)?.task ?? null;
  }
  return null;
};

/** **Whether the card of `task` already says what this free notice of it says**: the card is the block right above the
 *  notice — or the notice is the wait for your start, which the card's own edge says ("needs your ok",
 *  `task-card.ts waitingIn`). The second needs no "right above": a line that files a task has its own rows between the
 *  card and the notice, and there the wait was said by both, twice on one screen (the live room, 2026-11-26). */
const cardSays = (lines: readonly Keyed[], plan: CardPlan, hidden: ReadonlySet<number>, at: { readonly n: number; readonly task: string }): boolean => {
  if (cardBefore(at.n, plan, hidden) === at.task) return true;
  const notice = lines[at.n];
  const card = [...plan.at.values()].find((x) => x.task === at.task);
  return card !== undefined && notice?.kind === 'reply' && notice.text.includes(WAITS_FOR_START) && waitingIn(lines, card);
};

type Turns = ReturnType<typeof turnsOf>;

/** Whether line `n` is a note or a turn's end the news makes redundant: a note its turn answered, a free turn's end. */
const quietNews = (n: number, t: Turns): boolean => t.answered.has(n) || t.ends.has(n);

/** The keys of a goal's moments its own row draws and its free news says again (`forms.ts`): its stop — dropped,
 *  failed, waiting again — its wait on a task, its end (the first-time walk, 2026-11-28: the goal's done news was
 *  said twice, and its wait under a task's card and again as news), its hold — `g1 not taken`, said by the alert's
 *  row and again as `goal g1 not taken — …` (the repeat walk, 2026-11-28) — and its merge (the sixth walk, 2026-11-29). */
const SAID_AGAIN_KEYS: readonly string[] = ['dropped:', 'waiting:', 'goal-done:', 'alert:', 'merged:'];
/** The free news of a goal's stop, alone on its line (`harness/front-wake.ts interruption`): the goal and its word — and
 *  a hold as an older daemon said it, `#g1: not taken`, still in a conversation it kept. */
const STOP_NEWS = /^(?:goal |#)(\S+?):? (\S+)/u;

/** What the news since anyone last spoke has drawn, and on which line: each goal's stop as its own row (`g239 dropped`),
 *  and each free notice by its words. A line you typed, or an answer in words, starts it again. Only a stop: a goal's
 *  other moments say more than their news does. */
type Burst = { readonly stops: Map<string, number>; readonly notices: Map<string, number> };
const newBurst = (): Burst => ({ stops: new Map(), notices: new Map() });

/** The line a free notice repeats in its burst, or null: the same words said just before, else the row its goal's stop
 *  drew. News of several things at once repeats no one row. */
const repeated = (text: string, said: Burst): number | null => {
  const line = text.trim();
  const stop = line.includes('\n') ? null : STOP_NEWS.exec(line);
  return said.notices.get(line) ?? (stop === null ? null : said.stops.get(`${stop[1] ?? ''} ${stop[2] ?? ''}`) ?? null);
};

/** The burst as it stands at line `n`: a goal's stop row is remembered where it was drawn, and words anyone said — a
 *  line of yours, an answer that is not free news — start a new one. */
const burstAt = (said: Burst, l: Keyed, o: { readonly n: number; readonly free: boolean }): Burst => {
  if (l.kind === 'pair') {
    if (isGoalId(l.verb) && SAID_AGAIN_KEYS.some((key) => l.key.startsWith(key))) said.stops.set(`${l.verb} ${l.subject.split(' ')[0] ?? ''}`, o.n);
    return said;
  }
  return l.kind === 'you' || (l.kind === 'reply' && !o.free) ? newBurst() : said;
};

/** A free notice takes its place in the burst, and says which older line it repeats, if any. */
const noticed = (said: Burst, text: string, n: number): number | null => {
  const older = repeated(text, said);
  said.notices.set(text.trim(), n);
  return older;
};

/** A task's good news that its merge makes old: it is done, with the `/merge` that would land it, and its review found
 *  no must-fix. The live room, 2026-11-26: after the merge the foot still said `done — /merge 4819 lands it`, the
 *  review's verdict and the merge, under a card that says all three. */
const BEFORE_MERGE = /^task #\d+ done\b|^review of #\d+: no must-fix\b/iu;
const MERGED = /^task #\d+ merged\b/iu;
/** A goal's the same (goal g306, 2026-12-04): after `goal g306 merged into main`, its clean `done` still offered
 *  `/merge g306` above it. A goal's tally names each of its tasks, so the goal is read off the line's head. */
const GOAL_NEWS = /^goal (g\d+) (done|merged)\b/iu;

/** The lines a free notice of one task or goal makes old: its earlier good news, once this one says it merged. Good
 *  news that is no merge is kept in `good` for the merge to come; a failure is never among it. */
const outdated = (good: Map<string, number[]>, at: { readonly n: number; readonly task: string | null; readonly text: string }): readonly number[] => {
  const news = goodNews(at.text.trim(), at.task);
  if (news === null) return [];
  if (news.merged) return good.get(news.work) ?? [];
  if (news.before) good.set(news.work, [...(good.get(news.work) ?? []), at.n]);
  return [];
};
/** Whose news a line is — a goal's off its head, else its one task's — and whether it is a merge or the good news before it. */
const goodNews = (line: string, task: string | null): { readonly work: string; readonly merged: boolean; readonly before: boolean } | null => {
  const goal = GOAL_NEWS.exec(line);
  if (goal !== null) return { work: goal[1] ?? '', merged: goal[2] === 'merged', before: goal[2] === 'done' };
  return task === null ? null : { work: task, merged: MERGED.test(line), before: BEFORE_MERGE.test(line) };
};

/** A free notice takes its place, and names the older lines it makes old: the same words said just before, and a
 *  merged task's earlier good news. */
const madeOld = (o: { readonly said: Burst; readonly good: Map<string, number[]> }, at: { readonly n: number; readonly task: string | null; readonly text: string }): readonly number[] => {
  const older = noticed(o.said, at.text, at.n);
  return [...(older === null ? [] : [older]), ...outdated(o.good, at)];
};

/** A one-time tip about one task (`harness/first-tips.ts`) is that task's good news too: its merge makes it old (walk 3,
 *  2026-11-28: "ready to take: … m merges it" stayed in the chat after the merge). */
const tipped = (good: Map<string, number[]>, l: Keyed, n: number): void => {
  if (l.kind === 'step' && l.task !== undefined) good.set(l.task, [...(good.get(l.task) ?? []), n]);
};

/** **A rule's receipt is said once** (walk 3, 2026-11-28: "# kept #14: never change package.json", then the chat's own
 *  "kept #14 for linkbox3: … — the judge refuses it …"): a memory line whose row the conversation's answer acknowledges
 *  with its enforcer (`memory/rules.ts ackFor`) is the same news, and the answer, which says more, stays. The row is
 *  named as `rules.ts memoryRef` says it, `m14` — and an answer saved before that said `#14`, so history read again
 *  still says it once. */
const MEMO_ID = /^(?:kept|.* with) [m#](\d+): /u;
const ackedMemos = (lines: readonly Keyed[]): readonly number[] => {
  const answers = lines.flatMap((l) => (l.kind === 'reply' ? [l.text] : []));
  return [...lines.entries()].flatMap(([n, l]) => {
    const id = l.kind === 'memo' ? MEMO_ID.exec(l.text)?.[1] : undefined;
    const acked = id === undefined ? null : new RegExp(`(?:kept|with) [m#]${id} (?:for |everywhere|as advice)`, 'u');
    return acked !== null && answers.some((t) => acked.test(t)) ? [n] : [];
  });
};

/** **A merge the chat made is said by its own call** (walk 7: "merge it" drew the call's `merged task #3 … — 2 files`,
 *  then the news `#3 merged — 2 files landed`, then the chat's sentence): the news of a task whose merge call came back
 *  whole is the same news, and the call row, which the chat's answer follows, stays. */
const MERGING = /^merging #(\d+)$/u;
const mergedByCall = (lines: readonly Keyed[]): ReadonlySet<string> => {
  const failed = new Set(lines.flatMap((l) => (l.kind === 'result' && l.failed === true ? [l.callId] : [])));
  return new Set(lines.flatMap((l) => (l.kind === 'call' && !failed.has(l.callId) ? [MERGING.exec(l.doing ?? '')?.[1] ?? ''] : [])).filter((id) => id !== ''));
};
/** The free merge news its call already said goes, once it has made the task's older good news old (`madeOld`). */
const saidByItsCall = (lines: readonly Keyed[], o: { readonly brief: Set<number>; readonly hidden: Set<number> }): void => {
  const byCall = mergedByCall(lines);
  for (const n of [...o.brief]) {
    const l = lines[n];
    const task = l?.kind === 'reply' && MERGED.test(l.text.trim()) ? oneTaskIn(l.text) : null;
    if (task !== null && byCall.has(task)) { o.brief.delete(n); o.hidden.add(n); }
  }
};

export const newsPlan = (lines: readonly Keyed[], plan: CardPlan): NewsPlan => {
  const t = turnsOf(lines);
  const hidden = new Set<number>(ackedMemos(lines));
  const into = new Map<number, string>();
  const brief = new Set<number>();
  const good = new Map<string, number[]>();
  let said = newBurst();
  for (const [n, l] of lines.entries()) {
    // An answer of news that is the news line itself: Briefy's own words, not a model's.
    const free = t.free.has(n);
    // The task a free answer of news repeats, where it is about one task.
    const task = free && l.kind === 'reply' ? oneTaskIn(l.text) : null;
    said = burstAt(said, l, { n, free });
    tipped(good, l, n);
    if (quietNews(n, t)) hidden.add(n);
    else if (task !== null && cardSays(lines, plan, hidden, { n, task })) {
      hidden.add(n);
      into.set(n, task);
    } else if (free && l.kind === 'reply') {
      for (const old of madeOld({ said, good }, { n, task, text: l.text })) hidden.add(old);
      brief.add(n);
    }
  }
  saidByItsCall(lines, { brief, hidden });
  return { hidden, into, brief };
};

/** The old heading identifies its work even inside a model's free reply. */
export const LEGACY_WORK_FAILED_NOTICE = /^(?:event: )?goal g\d+ failed\b/imu;
/** Titles can contain separators; another notice verb ends the heading before its summary can say `failed —`.
 *  Shared with merge offers, which know which input came from the daemon. **A count is no verb** (the repeat walk,
 *  2026-11-28): a clean goal's news ends its tally on `0 failed — /merge g1 lands it` (`core/events.ts goalTally`), and
 *  was marked a failure — a red ✕ on `done · 5 done · 0 failed`, and no merge offered under it. */
export const WORK_FAILED_NOTICE = new RegExp(`${LEGACY_WORK_FAILED_NOTICE.source}|^(?:event: )?(?:(?! (?:done|merged|dropped|waits(?: on #\\d+)?) — ).)+(?<!\\d) failed(?= — )`, LEGACY_WORK_FAILED_NOTICE.flags);

/** What a notice's mark is, read off the daemon's own words for the landing (`harness/front-wake.ts wakeLine`): the first
 *  that matches, else the tool's dot. */
const NOTICE_MARKS: readonly (readonly [RegExp, string, Ink])[] = [
  [WORK_FAILED_NOTICE, GLYPH.failed, 'fail'],
  [/^task #\d+ failed\b|^goal \S+ dropped\b|^.+ dropped(?= — )/iu, GLYPH.failed, 'fail'],
  [/^review of #\d+: no must-fix\b|^task #\d+ (?:done|merged)\b|^goal \S+ (?:done|merged)\b|^.+ (?:done|merged)(?= — )/iu, GLYPH.ready, 'ok'],
  [/^review of #\d+:/u, GLYPH.failed, 'fail'],
  [/^task #\d+ is not started\b|^goal \S+ (?:waits|not taken)\b|^#\d+:|^.+ waits(?: on .+)?(?= — )/iu, GLYPH.needsYou, 'fail'],
];
const markOf = (line: string): { readonly glyph: string; readonly ink: Ink } => {
  const hit = NOTICE_MARKS.find(([re]) => re.test(line));
  return hit === undefined ? { glyph: GLYPHS.tool, ink: 't4' } : { glyph: hit[1], ink: hit[2] };
};

/** The command a notice names first — `/merge 12`, `/resume 12` — and its words without the commands' own sentences:
 *  each ` · ` part cut where its command starts (`: /merge 12 lands it`, ` — /review 12 reads them`), and gone when
 *  nothing is left of it (`/report 12 has the details`). **Only a command's own sentence goes**: the command, the work
 *  it names, a few words of what it does, and the next such command after a comma — to the end of its part. Read as
 *  any `/word` to the end, a hold lost the sentence that says how to switch full-auto on: `… waits for /merge g1 —
 *  /mode, then ↵ on full-auto, switches it on` (the repeat walk, 2026-11-28); that `/mode` names no work. */
/** **A command starts a word and is one Briefy has** (g305's docs task, 2026-12-04): a summary saying
 *  `future/duplicate row skipping` drew `/duplicate row` as the row's command, in place of its `/report 4873`. */
const NEXT_COMMAND = /(?<![^\s(])\/[a-z]+ #?[\w-]+/gu;
const nextCommand = (line: string): string =>
  [...line.matchAll(NEXT_COMMAND)].map((m) => m[0]).find((said) => commandNamed(said.split(' ')[0] ?? '') !== null) ?? '';
const OWN_SENTENCE = String.raw`\/[a-z]+ #?[\w-]+(?: [\p{Ll}’'-]+)*`;
const COMMAND_TAIL = new RegExp(String.raw`(?:^|\s—\s|:\s)${OWN_SENTENCE}(?:, ${OWN_SENTENCE})*$`, 'u');
const noticeParts = (line: string): { readonly said: string; readonly next: string } => ({
  // `task #12 done` reads as `#12 done`: the mark and the id already say it is a task.
  said: line.replace(/^task (?=#\d)/u, '').split(' · ').map((part) => part.replace(COMMAND_TAIL, '').trim()).filter((part) => part !== '').join(' · '),
  next: nextCommand(line),
});

/** The columns between a notice's words and the command after them. */
const NOTICE_GAP = 3;

export const noticeRows = (line: string, o: { readonly width: number; readonly indent: number; readonly dim: Ink; readonly titled: (id: string) => string }): readonly Row[] => {
  const { said, next } = noticeParts(line);
  const mark = markOf(line);
  const tail = next === '' ? [] : [p(' '.repeat(NOTICE_GAP)), c(o.dim, next)];
  // The task or goal id in the link's accent: the row is a press on it (`taskLinked`).
  const id = ID_REF.exec(said);
  const told = id === null ? [c('t2', said)] : [c('t2', said.slice(0, id.index)), c('accent', id[0]), c('t2', said.slice(id.index + id[0].length))].filter((cell) => cell.text !== '');
  const named = titledCells(told, o.titled);
  return wrapRuns([...named.cells, ...tail], Math.max(1, o.width - o.indent)).map((cells, i) => {
    const r = row('base', [i === 0 ? c(mark.ink, `${mark.glyph} `) : p(' '.repeat(o.indent)), ...cells]);
    return named.first === null ? r : owned(r, { kind: 'task', id: named.first.id });
  });
};
