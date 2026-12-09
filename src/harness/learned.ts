// **The loop that ends re-explaining** (part E item 2). The owner's pain, in their words: *"I waste ten times
// explaining what I want and it always leaves one or more thing out."*
//
// Three things happen when a task leaves something out, and every one of them is the owner saying something they
// should only ever have to say once: a **review gap** whose fix the owner merged, a **`/tell`** at a running worker,
// and a **merge Briefy decided on that the owner then undid**. Each becomes one candidate acceptance line, proposed
// once, and on `y` it is kept as `feedback` — tagged with the mode and the paths it came from, so the next task of
// that shape carries it in its omission list (`harness/spec.ts`).
//
// **A verifier's refusal teaches nothing** (task row 114). It was the fourth source, and every line it ever offered was
// a check's own name: "pass summary before reporting done", "pass committed …", "pass the tester’s tests …", "pass
// accept: WHEN … SHALL …" — six of six on the owner's store, none of them their words. A refusal is a check holding a
// line that already stands — the repo's own checks, a rule of yours (it rides every agent's rules), or Briefy's
// contract, which every worker is told (`workers/report.ts`) — so a lesson off one only says it again in jargon:
// "pass summary before reporting done" was a requirement in 34 task specs, after its check had stopped refusing.
//
// **Nothing here accepts a line on the owner's behalf.** That is the item's one explicit out-of-scope, and it is
// a rule rather than an omission: a loop that taught itself what the owner meant would be a loop that learns its
// own mistakes. The card is raised as a plain question with `y` and `n`, and it is deliberately **not** put
// through `escalationOf` — `never ask me` silences acts, and this is not an act (`proposeOne` says so in one
// line, and a test holds it).
//
// The reading goes the other way too: P13's lesson was that the owner's words never reached the thing that
// enforces them. A candidate that cannot reach the next brief's omission list has the same defect in a new place,
// so the proof of this module is the **second filing of a task carrying what the first one taught**, not that a
// row was written (`learned.test.ts`, and E81 over the owner's own corrections).
import type { EventBus, Stamped } from '../core/events.js';
import { correctionRest } from '../core/router.js';
import { answersOnly, NO_CLIENT, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import type { Curator } from '../memory/curator.js';
import { parseWorkerOutput } from '../workers/report.js';
import { taskIn, taskRows, type Store } from '../memory/store.js';
import { paneOf } from './findings.js';
import { fixedIn } from './fix-line.js';
import { blockingIn, blockingOf } from './severity.js';

/** One acceptance line the owner should not have to say twice: what it requires, where it came from, and what it
 *  is scoped to. `shall` is the SHALL half of an EARS line — `omissionsFor` supplies the WHEN. */
export type Candidate = {
  readonly shall: string;
  /** Where it came from. The word rides the proposal, because "the verifier refused this" and "you said this
   *  yourself" are not equally strong and the owner reads the difference on the card. */
  readonly source: 'review' | 'tell' | 'reversal' | 'edited';
  readonly taskId: string;
  readonly mode: string;
  readonly paths: readonly string[];
};

/** How a candidate is scoped, as tags on the kept row. A prefix because tags are one flat list and `implement`
 *  could otherwise be a path and `src/ui` a mode; the retrieval reads them back through the same two functions
 *  (R7), so a tag written one way and read another cannot happen. */
const modeTag = (mode: string): string => `mode:${mode}`;
export const pathTag = (path: string): string => `path:${path}`;

export const tagsFor = (c: Candidate): readonly string[] => [modeTag(c.mode), ...c.paths.map(pathTag)];

/** A path a line names: a token with a separator or an extension in it. The same reading `memory/curator.ts`
 *  gives a path inside a fact, and for the same reason — a word that names a file is not a word. */
const PATHLIKE = /(?:^|\s)((?:[\w~@-]*\/[\w~@./*-]+)|(?:[\w~@-]{2,}\.[a-z]\w{0,7}))/giu;

// A path's closing marks go from the first of them: tried from each, a path of 20k stops cost the square of it (row 41).
const pathsIn = (line: string): readonly string[] => [...line.matchAll(PATHLIKE)].map((m) => (m[1] ?? '').replace(/(?<![),.;:])[),.;:]+$/u, ''));

/** **Which kept corrections this task carries, and why it is the tags that decide** (part E item 2).
 *
 *  A correction is about a *shape of work* and a *set of files*, which is what the owner means by "the next task
 *  with that mode and path". Relevance to the task's wording is not the same question and answers it badly: a
 *  correction about the composer is about the composer whether or not the next line happens to share a word
 *  with it, and "ranked against this line" is how the same omission came back three rounds running.
 *
 *  Three readings, strongest first, and the third is a refusal:
 *
 *   1. the mode matches **and** the line names a path the correction was tagged with — the owner correcting this
 *      exact shape of work on these exact files;
 *   2. the mode matches and the correction names no path at all — a standing correction for every task of this
 *      shape, which is what a `/tell` before any file was touched produces, and **the case nothing else can
 *      reach**: the store's index covers a fact's tags, so a *path* tag is already findable by a line naming that
 *      path, while `mode:implement` is findable only by a line that happens to contain the word;
 *   3. a correction tagged with paths the line names none of is **not put at the front**. Plain recall may still
 *      surface it behind these, and under `SPEC.omissions` that is what decides whether it displaces one of the
 *      owner's own — which is exactly the ranking this exists to fix. It is an ordering, not an exclusion, and
 *      claiming otherwise would be claiming a guarantee the next line does not make.
 */
export const carriedFor = (rows: readonly { readonly text: string; readonly tags: readonly string[] }[], o: { readonly mode: string; readonly line: string }): readonly string[] => {
  const named = pathsIn(o.line).map((p) => pathTag(p));
  const mine = rows.filter((r) => r.tags.includes(modeTag(o.mode)));
  const paths = (r: { readonly tags: readonly string[] }): readonly string[] => r.tags.filter((t) => t.startsWith('path:'));
  const onThisFile = mine.filter((r) => paths(r).some((t) => named.includes(t)));
  const everywhere = mine.filter((r) => paths(r).length === 0);
  return [...new Set([...onThisFile, ...everywhere].map((r) => r.text))];
};

// ── phrasing it as an acceptance line ───────────────────────────────────────────────────────────────────────
//
// The item's *Scope* says "phrased as an acceptance line", and that is not decoration: the line is read back to
// the owner on a card and then carried into a brief a worker has to act on, so `WHEN this task is done THE
// SYSTEM SHALL the composer is so small` is a requirement nobody can satisfy.
//
// The transform is small and deliberately so. The owner usually *ends* on the instruction — "the composer is so
// small … remove this line" — so the first clause that opens with an imperative is the requirement, and
// everything before it was the reason. A line with no imperative in it is kept whole behind `honour that`,
// because dropping words the owner wrote to make a sentence scan is how a correction becomes a different
// correction.

/** The verbs the owner actually opens an instruction with, across every drive in `notes/sessions/`. */
const VERB =
  'remove|show|hide|make|use|keep|put|draw|move|add|give|fix|stop|start|open|close|name|say|read|write|send|set|split|merge|rename|replace|drop|cut|pin|align|centre|center|render|report|validate|refuse|have|leave|carry|follow|support|allow|prevent|ensure|expire|scroll|resize|respect|update|let|apply|attach|answer|file|list|count|paint|truncate|wrap|wait|prompt|offer|ask|select|focus|repeat|tell|honour|honor';

/** An instruction: a verb, or a negated one — "dont show him example" is as much an instruction as "show" is,
 *  and dropping the negation would keep the opposite of what was asked for. */
const IMPERATIVE = new RegExp(`^(?:(?:don'?t|dont|do not|never|no)\\s+)?(?:${VERB})\\b`, 'iu');

/** A clause that is **already** a requirement — "left and right handle should be resizable", "there should
 *  always be an option for …". Nothing is rephrased in these: the owner wrote the shape the brief wants. */
const MODAL = /\b(?:should|must|shall)\b/iu;

/** Where a clause starts: the owner's own punctuation and the ellipsis they use for "…, and what I want is". It reads
 *  `tidy`'s words alone, where no two blanks touch, so each `\s+` here is one blank (row 41). */
const CLAUSE = /[;,]\s+|(?<!\s)\s+(?:…|\.\.\.|—|-)\s+/u;

/** One blank between words, and the closing stops gone from the first of them: tried from each, 20k stops cost the
 *  square of them (row 41). */
const tidy = (said: string): string => said.replace(/\s+/gu, ' ').trim().replace(/(?<![.!?])[.!?]+$/u, '');

/** What the third reading puts before the owner's whole line, and what `oneOff` reads past to the line itself. */
const HONOUR = 'honour that ';

/** The owner's words as a requirement, in three readings, strongest first: the last clause that **is** an
 *  instruction (they end on it, and what came before was why); a clause that already carries `should` or `must`;
 *  and otherwise the whole line behind `honour that`.
 *
 *  **The instruction runs to the end of the line**, never to the next comma. "it should prompt for permission
 *  with allow, deny, or type something else" is one requirement with a list in it, and cutting at the comma
 *  kept `with allow` and threw away two thirds of what was asked for.
 *
 *  **The third reading is the honest one and it is used often.** "i am unable to scroll panes independently" is a
 *  defect report, not a requirement, and turning it into one would be inventing a sentence the owner did not
 *  write — the same over-reach P13 refused when it kept an uncompilable rule as advice in their own words. A
 *  brief carrying `honour that i am unable to scroll panes independently` says exactly what happened. */
export const phrase = (said: string): string => {
  const whole = tidy(said);
  const clauses = whole.split(CLAUSE).map((c) => c.trim()).filter((c) => c !== '');
  const from = (test: RegExp): string | null => {
    const at = clauses.reduce((found, c, i) => (test.test(c) ? i : found), -1);
    return at < 0 ? null : clauses.slice(at).join(', ');
  };
  return from(IMPERATIVE) ?? from(MODAL) ?? `${HONOUR}${whole}`;
};

// ── the three sources ───────────────────────────────────────────────────────────────────────────────────────

/** What the task was doing and what it touched, read off the row: a correction is about a shape of work and a
 *  set of files, and those are the two things that decide which later task carries it. */
type Work = { readonly mode: string; readonly paths: readonly string[] };

const NO_WORK: Work = { mode: '', paths: [] };

const workOf = (store: Pick<Store, 'task'>, taskId: string): Work => {
  const row = taskIn(store, taskId);
  if (row === undefined) return NO_WORK;
  const report = row.report === null ? null : parseWorkerOutput(row.report);
  return { mode: row.mode, paths: report?.kind === 'report' ? report.changes.map((c) => c.path) : [] };
};

/** A review gap **the owner took the fix for**: their own `/merge` of the fix task (never a merge Briefy decided).
 *  The filing is not the acceptance — every blocker files its fix task unasked, so a review that was simply wrong
 *  used to come back as "keep it as a standing line?" before anybody had read it (2026-09-24 drive: three false
 *  must-fix, each offered as a rule). A fix the owner killed, or a task merged over its findings, taught nothing. */
const fromReview = (store: Pick<Store, 'tasks' | 'task'>, e: Extract<Stamped, { type: 'task.merged' }>): { readonly reviewed: string; readonly shall: string; readonly paths: readonly string[] } | null => {
  if (e.auto) return null;
  const fix = taskIn(store, e.taskId);
  const reviewed = fix === undefined ? null : fixedIn(store, fix);
  if (reviewed === null) return null;
  const { findings } = paneOf(store, reviewed.id);
  const worst = blockingIn(findings)[0];
  if (worst === undefined) return null;
  return { reviewed: reviewed.id, shall: `not leave what the review found in ${worst.path}: ${worst.claim}`, paths: [worst.path] };
};

/** Words told to a task that teach nothing past it. Briefy's own are not the owner's to have said (row 79): its
 *  withdrawal of an answer, the chat's paraphrase. Nor is a line said while the task waited on a card (S9): it answers
 *  that card, whatever words it is in. Nor a `/resume`'s words: #279's "Take your option (a), I authorise it" authorised
 *  one run, not every task after it. Nor a correction of the last edit (S47/S67/S108): "Not that edit: …" undoes one
 *  edit, and offered as a standing line for every task it would make that reversal permanent. */
const toldOnce = (e: Extract<Stamped, { type: 'task.told' }>): boolean => e.by === 'briefy' || e.atCard === true || e.atResume === true || correctionRest(e.text) !== null;

/** The candidate this event is worth, or null. Pure but for the row it reads the mode and paths off (R7: one
 *  place decides what each of the three is worth, and the test table is that place's table). */
export const candidateOf = (store: Pick<Store, 'tasks' | 'task'>, e: Stamped): Candidate | null => {
  if (e.type === 'task.told') {
    if (toldOnce(e)) return null;
    const work = workOf(store, e.taskId);
    return { shall: phrase(e.text), source: 'tell', taskId: e.taskId, ...work };
  }
  if (e.type === 'task.merged') {
    const found = fromReview(store, e);
    return found === null ? null : { shall: found.shall, source: 'review', taskId: found.reviewed, mode: workOf(store, found.reviewed).mode, paths: found.paths };
  }
  if (e.type === 'task.reverted') {
    return { shall: `not land ${e.summary} the way #${e.taskId} did — its merge was undone`, source: 'reversal', taskId: e.taskId, ...workOf(store, e.taskId) };
  }
  // The owner's own commit after it landed (`edited-after.ts`, S5): their words for the correction are its subject.
  if (e.type === 'task.edited') return { shall: `do it the way you corrected #${e.taskId} after it landed: ${e.subject}`, source: 'edited', taskId: e.taskId, mode: workOf(store, e.taskId).mode, paths: e.files };
  return null;
};

// ── proposing it, once, and keeping it only on `y` ───────────────────────────────────────────────────────────

/** What the card says. The source is named because it is the difference between a refusal and an opinion, and
 *  the owner answers the two differently. */
const SAYS: Readonly<Record<Candidate['source'], string>> = {
  review: 'the review found this and you merged its fix',
  tell: 'you had to say this mid-task',
  reversal: 'you undid a merge briefy decided on',
  edited: 'you changed its work after it landed',
};

const cardText = (c: Candidate): string =>
  `#${c.taskId}: ${SAYS[c.source]}. Keep it as a standing line for every ${c.mode} task${c.paths.length === 0 ? '' : ` touching ${c.paths.join(', ')}`}?\n  ${c.shall}`;

const YES_NO: readonly string[] = ['y', 'n'];
const PROPOSED = 'feedback.proposed';
/** How far back "proposed once" looks. A digest the owner never opened is still a proposal that was made. */
const SEEN = 400;

/** Has this line already been put to them, or already kept? Either way it is not proposed again — a digest that
 *  repeats itself is the re-explaining this module exists to end, arriving from the other side.
 *
 *  `put` is this process's own record and is not an optimisation: the store's copy of an event exists because
 *  **another** subscriber writes it, so reading `recent` alone would make "proposed once" depend on which
 *  listener the bus happens to call first. The store answers for the days before this process started; the set
 *  answers for this one. */
const already = (store: Pick<Store, 'recent' | 'byKind'>, repo: string, put: ReadonlySet<string>, shall: string): boolean => {
  if (put.has(shall)) return true;
  const kept = store.byKind('feedback', repo);
  if (kept.ok && kept.value.some((m) => m.text === shall)) return true;
  const seen = store.recent([PROPOSED], SEEN, repo);
  return seen.ok && seen.value.some((e) => e.type === 'feedback.proposed' && e.shall === shall);
};

export type LoopDeps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly curator: Curator;
  readonly asker: Asker;
  readonly repo: string;
  /** Nobody is asked here — full-auto, or `never ask me` kept (2026-09-25, the owner: "why does it keep asking in
   *  fully auto mode"): the proposal is still announced, so the digest carries it, and no card goes up. */
  readonly quiet?: () => boolean;
};

/** **An order about one task is not a lesson** (2026-09-25): the drive offered "Lint has one error: src/test/setup.ts
 *  line 90 … commit the app shell and finish" as a standing line for every implement task — twice. A line you told a
 *  worker that names a task, a file, a line number, or tells it to finish, is about that task alone. */
const ONE_OFF = /(?:^|\s)#\d+\b|\b[\w-]+\/[\w./-]+|\.(?:tsx?|jsx?|py|rs|go|rb|java|kt|swift|css|html|json|md|ya?ml)\b|\bline\s+\d+\b|\bfinish\b/iu;
/** **…nor an order that points into its task** (S9), in the four shapes the owner's refused notes take and E81's 38
 *  corrections never do: its last card ("your last command card"), a count of what it was shown ("all three lines"),
 *  "say so" carried on ("say so with the output"), and a thing called "it" put somewhere ("name it in your report").
 *  These are said to task after task, so a second task does not make them a lesson. Kept that narrow: "your tests",
 *  "keep it short", "if a check fails, say so" and "the two panes" are lessons, and a list of every word that points
 *  refused each of them (the review of #253). */
const POINTS = new RegExp(`\\byour\\s+(?:last|latest|previous|current)\\b|\\ball\\s+(?:two|three|four|five|six|seven|eight|nine|ten)\\s+\\w|\\b(?:say|do)\\s+so\\s+(?:with|and|in|then)\\b|\\b(?:${VERB})\\s+(?:it|them)\\s+(?:in|on|at|to|into|and|then)\\b`, 'iu');

/** **…and nor is an answer** (a live session, 2026-10-01): "allow", said while a worker's card was up, was told to the
 *  task, offered as a standing line for every implement task, and a `y` kept it. A line that only answers, or has no
 *  word in it at all, says nothing a next task could act on (`ask.ts answersOnly`) — however it was phrased. Nor does an
 *  order with nothing after its verb but such words (S9): "report", "fix that" — what it is about is only in its task. */
export const oneOff = (c: Pick<Candidate, 'source' | 'shall'>): boolean => {
  if (c.source !== 'tell') return false;
  const words = c.shall.startsWith(HONOUR) ? c.shall.slice(HONOUR.length) : c.shall;
  const verb = IMPERATIVE.exec(words)?.[0] ?? '';
  return ONE_OFF.test(c.shall) || POINTS.test(words) || answersOnly(words) || (verb !== '' && answersOnly(words.slice(verb.length)));
};

/** A lesson as two tasks would say it: the task it was said on is the one word that differs (`edited`'s "#4"). */
const gist = (c: Candidate): string => `${c.source}\n${c.mode}\n${c.shall.replaceAll(`#${c.taskId}`, '#')}`;
/** The events a lesson that needs a second task is read back from: a tell, the owner's edit, their merge of a fix. */
const SAID = ['task.told', 'task.edited', 'task.merged'];

/** **A line for every task of a kind needs two tasks to say so** (S9). In three days a tell offered as a standing line
 *  was refused twelve times out of twelve — and an edit's subject four times, a review's finding three: "report", "fix
 *  that", "name it in your report and stay on the landing message". No word list tells every note from a lesson: "stay
 *  on the landing message" is "show meaningful info" in shape. What a lesson has and a one-time note never does is a
 *  second task: so every tell, an edit and a review's finding is put only once a second task of that mode produced it —
 *  a tell about files as much as one before any, which "stay on the landing message", told to a task with files, was
 *  offered on the first time. A note said out of habit to every task has a second task too, and `oneOff` refuses it
 *  before this is asked. `heard` is this process's record and the store the days before it, as in `already`. */
const twice = (store: Pick<Store, 'recent' | 'tasks' | 'task'>, repo: string, heard: Map<string, Set<string>>, c: Candidate): boolean => {
  const key = gist(c);
  const tasks = heard.get(key) ?? new Set<string>();
  heard.set(key, tasks.add(c.taskId));
  if (tasks.size > 1) return true;
  const before = store.recent(SAID, SEEN, repo);
  return before.ok && before.value.some((e) => {
    const was = candidateOf(store, e);
    return was !== null && was.taskId !== c.taskId && gist(was) === key;
  });
};

// ── taking back what was not the owner's (S204) ──────────────────────────────────────────────────────────────

type Proposed = Extract<Stamped, { type: 'feedback.proposed' }>;
type Edited = Extract<Stamped, { type: 'task.edited' }>;

/** A card's answers that are not the owner's: taken down, nobody there, the dial moved (`ask.ts`). */
const NOT_ANSWERS: readonly string[] = [WITHDRAWN, NO_CLIENT, UNASKED];
/** A cap on the cards read back since a proposal; a read that reaches it is taken as answered. */
const CARDS_READ = 20_000;
const SHORT_SHA = 8;

/** One proposal, as a withdrawal names it. */
export const proposalKey = (p: { readonly taskId: string; readonly shall: string }): string => `${p.taskId}\n${p.shall}`;

/** The proposals these events withdraw, by `proposalKey`. */
export const withdrawnIn = (events: readonly Stamped[]): ReadonlySet<string> => new Set(events.flatMap((e) => (e.type === 'feedback.withdrawn' ? [proposalKey(e)] : [])));

/** Whether the owner answered a proposal: kept on their `y`, or its card answered either way. A read that fails is an
 *  answer, so a proposal is never withdrawn on a guess. */
const answered = (store: Pick<Store, 'recent' | 'byKind'>, repo: string, p: Proposed): boolean => {
  const kept = store.byKind('feedback', repo);
  if (!kept.ok || kept.value.some((m) => m.text === p.shall)) return true;
  const cards = store.recent(['question.asked', 'question.answered'], CARDS_READ, undefined, { at: p.at });
  if (!cards.ok || cards.value.length >= CARDS_READ) return true;
  const text = cardText({ ...p, source: 'edited' });
  const asked = new Set(cards.value.flatMap((e) => (e.type === 'question.asked' && e.taskId === p.taskId && e.text === text ? [e.questionId] : [])));
  return cards.value.some((e) => e.type === 'question.answered' && asked.has(e.questionId) && !NOT_ANSWERS.includes(e.answer));
};

/** **A proposal made from Briefy's own commit is withdrawn** (S204): `edits` were said as the owner's corrections and
 *  were Briefy's (`edited-after.ts`). Each proposal made from one is withdrawn once, unless the owner already answered
 *  it — their `y` or `n` stands, whatever it was asked about. */
export const withdrawProposals = (d: { readonly store: Pick<Store, 'recent' | 'byKind' | 'tasks' | 'task'>; readonly bus: EventBus; readonly repo: string }, edits: readonly Edited[]): void => {
  if (edits.length === 0) return;
  const rows = d.store.recent([PROPOSED, 'feedback.withdrawn'], SEEN, d.repo);
  if (!rows.ok) return;
  const gone = new Set(withdrawnIn(rows.value));
  const proposed = rows.value.flatMap((e) => (e.type === 'feedback.proposed' && e.source === 'edited' ? [e] : []));
  for (const edit of edits) {
    const shall = candidateOf(d.store, edit)?.shall;
    for (const p of proposed.filter((q) => q.shall === shall && !gone.has(proposalKey(q)) && !answered(d.store, d.repo, q))) {
      gone.add(proposalKey(p));
      d.bus.emit({ type: 'feedback.withdrawn', taskId: p.taskId, shall: p.shall, why: `${edit.sha.slice(0, SHORT_SHA)} is Briefy’s own commit, not your correction` });
    }
  }
};

export type Loop = { readonly stop: () => void };

/** The loop itself: one subscriber over the bus, so nothing that emits a review, a `/tell` or a
 *  reversal has to know this exists (R16). A candidate is announced as `feedback.proposed` **before** the card
 *  goes up, so the digest carries it whether or not anybody was there to answer (R29 — the event is the fact).
 *
 *  **The card is a question, not a permission.** It never reaches `escalationOf`, so `never ask me` does not
 *  answer it: the owner says `y` or the line is not kept, which is the item's one out-of-scope turned into the
 *  only path there is. */
export const createLoop = (d: LoopDeps): Loop => {
  const put = new Set<string>();
  const heard = new Map<string, Set<string>>();
  /** A lesson: the owner's words with a scope, pointing into no one task, and said on two tasks — but an undone merge. */
  const lesson = (c: Candidate | null): c is Candidate => c !== null && c.shall !== '' && c.mode !== '' && !oneOff(c) && (c.source === 'reversal' || twice(d.store, d.repo, heard, c));
  const offer = async (c: Candidate): Promise<void> => {
    put.add(c.shall);
    d.bus.emit({ type: 'feedback.proposed', taskId: c.taskId, shall: c.shall, source: c.source, mode: c.mode, paths: [...c.paths] });
    if (d.quiet?.() === true) return;
    const answer = await d.asker.ask(cardText(c), YES_NO, { taskId: c.taskId, kind: 'question' });
    if (answer.trim().toLowerCase() !== 'y') return;
    d.curator.propose({ text: c.shall, kind: 'feedback', tags: [...tagsFor(c)], source: `loop:${c.source}:${c.taskId}`, provenance: 'user', confidence: 1 });
  };
  const off = d.bus.subscribe((e) => {
    const c = candidateOf(d.store, e);
    // **No mode, no candidate.** A correction is scoped by the shape of work it was made about, and a row this
    // store has never seen cannot say what that was — so there is nothing to learn and nothing to tag it with.
    if (!lesson(c) || already(d.store, d.repo, put, c.shall)) return;
    // **Off this dispatch.** Announcing a proposal from inside another event's dispatch puts a second event on
    // the bus before the first one has finished being delivered, and every listener then sees two where one was
    // emitted (E42's bus probe counts exactly that). The card is a conversation with the owner; nothing about it
    // belongs on the emitting path.
    setImmediate(() => void offer(c));
  });
  return { stop: off };
};

// ── the three numbers ───────────────────────────────────────────────────────────────────────────────────────
//
// The digest's own measurements, per repo, all off rows Briefy already wrote — the three, and since 2026-10-06 the two
// outcomes a change to what Briefy learns is judged by: reviews that blocked, merges undone. Nothing here is an estimate:
// a number the owner is shown beside a claim about getting faster has to be countable, or it is an adjective
// with a decimal point in it.

/** "This week" — the window the one-go rate is read over, written the way `core/budgets.ts` writes a duration. */
const WEEK_MS = 604_800_000;
/** A cap on the week's milestones, not a window: at a verdict and a done per task it is thousands of tasks. */
const WEEK_READ = 20_000;
const PERCENT = 100;
const DECIMALS = 1;

export type LoopNumbers = {
  /** Reports accepted on the first try, this week. */
  readonly oneGo: string;
  /** How many times the owner had to say something again, per task that finished. */
  readonly reExplains: string;
  /** Tokens spent per task that was accepted. */
  readonly tokensPerTask: string;
  /** Reviewed tasks whose **first** review found something blocking, this week (the learning plan's yardstick, 2026-10-06). */
  readonly reviewBlocked: string;
  /** The week's merges the owner never had to edit afterwards (`edited-after.ts`): the plan's one number (2026-10-14). */
  readonly untouched: string;
  /** This week's merges the owner undid since (`task.reverted`): the real outcome a passing verdict can hide. */
  readonly reverted: string;
};

const rate = (k: number, n: number): string => (n === 0 ? 'nothing yet' : `${String(Math.round((k / n) * PERCENT))}% (${String(k)}/${String(n)})`);
const per = (total: number, n: number): string => (n === 0 ? 'nothing yet' : (total / n).toFixed(DECIMALS));

/** The **first** verdict on each task: a task the verifier refused once and passed on the retry did not go in one
 *  go, and counting its last verdict would report the retry as the success. */
const firstVerdicts = (tail: readonly Stamped[]): readonly boolean[] => {
  const first = new Map<string, boolean>();
  for (const e of tail) if (e.type === 'task.verified' && !first.has(e.taskId)) first.set(e.taskId, e.passed);
  return [...first.values()];
};

/** The first review of each task, and whether it found something blocking: a fix round that cleared it later does not
 *  make the first draft one a review let through. */
const firstReviews = (tail: readonly Stamped[]): readonly boolean[] => {
  const first = new Map<string, boolean>();
  for (const e of tail) if (e.type === 'task.reviewed' && !first.has(e.taskId)) first.set(e.taskId, blockingOf(e) > 0);
  return [...first.values()];
};

/** The week's merges, and those of them undone since: a merge older than the week is out of the count either way. */
const undoneMerges = (tail: readonly Stamped[]): { readonly merged: number; readonly undone: number } => {
  const merged = new Set(tail.flatMap((e) => (e.type === 'task.merged' ? [e.taskId] : [])));
  const undone = new Set(tail.flatMap((e) => (e.type === 'task.reverted' && merged.has(e.taskId) ? [e.taskId] : [])));
  return { merged: merged.size, undone: undone.size };
};

/** The week's worker tokens, off the ledger: every billed `worker.usage` is a ledger row (`legs-usage.ts relayUsage`), and
 *  the gauge's ticks between them carry none. The events move into a finished task's tape; the ledger stays. */
const weekTokens = (store: Pick<Store, 'usage' | 'tasks'>, repo: string, since: number): number => {
  const mine = new Set(taskRows(store).filter((t) => (t.repo ?? '') === repo).map((t) => t.id));
  const rows = store.usage({ path: 'worker', since });
  return (rows.ok ? rows.value : []).reduce((n, r) => (r.taskId !== null && mine.has(r.taskId) ? n + r.input + r.output : n), 0);
};

/** **A week read as a week** (2026-09-25): the newest 2000 of these kinds, usage rows among them, was about twenty
 *  minutes of twenty workers — "this week" was the last twenty minutes. */
export const loopNumbers = (store: Pick<Store, 'recent' | 'usage' | 'tasks'>, repo: string, now: number): LoopNumbers => {
  const rows = store.recent(['task.verified', 'task.done', 'feedback.proposed', 'task.reviewed', 'task.merged', 'task.reverted', 'task.edited'], WEEK_READ, repo, { at: now - WEEK_MS });
  const tail = rows.ok ? rows.value : [];
  const verdicts = firstVerdicts(tail);
  const accepted = tail.filter((e) => e.type === 'task.done').length;
  const said = tail.filter((e) => e.type === 'feedback.proposed').length;
  const tokens = weekTokens(store, repo, now - WEEK_MS);
  const reviews = firstReviews(tail);
  const { merged, undone } = undoneMerges(tail);
  const edited = new Set(tail.flatMap((e) => (e.type === 'task.edited' ? [e.taskId] : [])));
  const landed = new Set(tail.flatMap((e) => (e.type === 'task.merged' ? [e.taskId] : [])));
  return {
    oneGo: rate(verdicts.filter(Boolean).length, verdicts.length),
    reExplains: per(said, accepted),
    tokensPerTask: per(tokens, accepted),
    reviewBlocked: rate(reviews.filter(Boolean).length, reviews.length),
    reverted: rate(undone, merged),
    untouched: rate([...landed].filter((id) => !edited.has(id)).length, landed.size),
  };
};

/** The three numbers as the digest prints them, and as the room's away line will once that lane takes it: one
 *  row, because three numbers on three rows is a report and this is a glance. */
export const numberLines = (n: LoopNumbers): readonly string[] => [
  `one go: ${n.oneGo} · re-explains per task: ${n.reExplains} · tokens per accepted task: ${n.tokensPerTask}`,
  // The outcomes the learning plan is judged by (2026-10-06): a change to what Briefy learns stays only if these move.
  `review blocked first time: ${n.reviewBlocked} · merges undone: ${n.reverted} · merged untouched: ${n.untouched}`,
];
