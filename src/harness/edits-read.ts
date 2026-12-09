// The reading half of the edited-after watch (`edited-after.ts`): the git logs a look reads and the walk that tells
// the owner's commits from Briefy's — run on the jobs thread (`jobs-thread.ts`, scale step 1), never on the daemon's
// loop. Read there, it held the loop: a week of landings read whole after a restart cost about 0.5 s at every boot on
// 2026-10-22, and up to 84 s under swap on 10-20. Plain data in and out — the store, the bus, what was said and every
// mark stay with the daemon, which alone holds them.
//
// **Briefy's own commits are not the owner's corrections** (S204). Every commit here is the owner's name, so a commit is
// Briefy's by what it says (`briefys`) and by where it came in: what a task or goal branch brought in through Briefy's
// merge is its workers' work, however it is worded (`reached`).
//
// **One walk per branch** (scale step 1): every landing on a branch is judged by the same walk from the branch's tip, so
// it is read once for all of them, not once each. The owner's week of 91 landings read 171 logs and 48 MB of git's
// output that way (2026-10-22, one look read whole); each landing's own log of the commits on its files stays its own.
import { git } from '../core/git-output.js';
import { sameTrailer } from '../workers/coauthor.js';

const UNIT = '\u001f';
const RECORD = '\u001e';
const FORMAT = `--format=%H${UNIT}%P${UNIT}%s${UNIT}%b${RECORD}`;
const BRIEFYS = /^Briefy-Task: /mu;
/** The subjects Briefy lands work with: a task or a goal merged (`results.ts`), a task landed on its goal (`landing.ts`),
 *  a capped task's work kept (`salvage.ts`). */
const BRIEFY_SUBJECT = /^(?:Merge (?:task #\d|goal )|Land task #\d+ on |Keep task #\d+'s work)/u;

/** A task merged: the commit it landed as, the branch and its files. */
export type Landed = { readonly taskId: string; readonly sha: string; readonly into: string; readonly files: readonly string[] };
export type Commit = { readonly sha: string; readonly parents: readonly string[]; readonly subject: string; readonly body: string };
/** The commits after a landing on its files: the owner's, and the shas of every other — Briefy's, or a merge. */
type Edits = { readonly owners: readonly Commit[]; readonly others: ReadonlySet<string> };
export type Git = typeof git;

const commitsOf = (text: string): readonly Commit[] =>
  text.split(RECORD).flatMap((entry) => {
    const [sha = '', parents = '', subject = '', body = ''] = entry.trim().split(UNIT);
    return sha === '' ? [] : [{ sha, parents: parents.split(' ').filter((p) => p !== ''), subject, body }];
  });

/** A commit that says it is Briefy's: one of its landing subjects, its task trace, or its co-author line. */
const briefys = (c: Commit, coauthors: readonly string[]): boolean =>
  BRIEFY_SUBJECT.test(c.subject) || BRIEFYS.test(c.body) || c.body.split('\n').some((line) => coauthors.some((a) => sameTrailer(line, a)));

/** The commits the tip reaches without going down the side of Briefy's merges: a branch Briefy merged was its workers',
 *  and a branch the owner merged is the owner's. `--topo-order` puts the tip first. */
const reached = (commits: readonly Commit[], mine: (c: Commit) => boolean): ReadonlySet<string> => {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const seen = new Set<string>();
  const next = commits.slice(0, 1).map((c) => c.sha);
  while (next.length > 0) {
    const c = bySha.get(next.pop() ?? '');
    if (c === undefined || seen.has(c.sha)) continue;
    seen.add(c.sha);
    next.push(...(mine(c) ? c.parents.slice(0, 1) : c.parents));
  }
  return seen;
};

/** One look's reading: its git, each branch's tip read once, whether one tip goes on from another asked once — every
 *  task landed on main shares main's tip and its mark — and the lines it has to say. */
type Reading = {
  readonly cwd: string;
  readonly run: Git;
  readonly coauthors: readonly string[];
  readonly tips: Map<string, Promise<string | null>>;
  readonly onto: Map<string, Promise<boolean>>;
  readonly said: string[];
};

const readingOf = (cwd: string, coauthors: readonly string[], run: Git): Reading => ({ cwd, run, coauthors, tips: new Map(), onto: new Map(), said: [] });

const once = <T>(known: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> => {
  const p = known.get(key) ?? read();
  known.set(key, p);
  return p;
};

const tipOf = (r: Reading, into: string): Promise<string | null> =>
  once(r.tips, into, async () => {
    const tip = await r.run(r.cwd, ['rev-parse', '--verify', '--quiet', `${into}^{commit}`]);
    return tip.ok && tip.value.trim() !== '' ? tip.value.trim() : null;
  });

const goesOn = (r: Reading, mark: string, tip: string): Promise<boolean> =>
  once(r.onto, `${mark}..${tip}`, async () => (await r.run(r.cwd, ['merge-base', '--is-ancestor', mark, tip])).ok);

/** A landing as one look reads it: the `git log` revisions of its range, its branch's tip, and the floor the range
 *  stands on — the mark it goes on from, or the landing itself where it is read whole. */
type Plan = { readonly l: Landed; readonly tip: string; readonly revs: readonly string[]; readonly floor: string; readonly whole: boolean };

/** What a look reads of a landing: nothing (`[]`) where its branch has not moved since the mark, only the commits since
 *  the mark where the branch went on from it, and the whole range from the landing where there is no mark or the branch
 *  no longer goes on from it — rewound, or the mark gone — which is said once it is read, so a full read is never
 *  passed off as a continued one. A commit new since the mark is reached from the tip only through commits as new, so
 *  the walk reaches it the same way either way. Null where git cannot say where the branch is. */
const planOf = async (r: Reading, l: Landed, mark: string | undefined): Promise<Plan | null> => {
  const tip = await tipOf(r, l.into);
  if (tip === null) return null;
  if (mark === tip) return { l, tip, revs: [], floor: mark, whole: false };
  if (mark !== undefined && (await goesOn(r, mark, tip))) return { l, tip, revs: [tip, `^${l.sha}`, `^${mark}`], floor: mark, whole: false };
  return { l, tip, revs: [`${l.sha}..${tip}`], floor: l.sha, whole: true };
};

/** The rewound landing's line, said as it is read again from the landing. */
const sayRewound = (r: Reading, p: Plan, mark: string | undefined): void => {
  if (p.whole && mark !== undefined) r.said.push(`edited-after: ${p.l.into} no longer goes on from ${mark}, where task #${p.l.taskId}'s last look stopped; read its edits again from the landing`);
};

/** The commits in a landing's range that touch its files: what may be the owner's edits. Null where git failed. */
const candidatesOf = async (r: Reading, p: Plan): Promise<readonly Commit[] | null> => {
  if (p.revs.length === 0) return [];
  const touched = await r.run(r.cwd, ['log', FORMAT, ...p.revs, '--', ...p.l.files]);
  return touched.ok ? commitsOf(touched.value) : null;
};

/** The walk over one log, null where git failed. */
const walkOver = async (r: Reading, revs: readonly string[]): Promise<ReadonlySet<string> | null> => {
  const whole = await r.run(r.cwd, ['log', '--topo-order', FORMAT, ...revs]);
  return whole.ok ? reached(commitsOf(whole.value), (c) => briefys(c, r.coauthors)) : null;
};

/** The one range that holds every landing's range on a branch: the landing's own where there is one, else from the tip
 *  down to a floor under every landing's (`git merge-base --octopus`). Null where git cannot name one. */
const sharedRange = async (r: Reading, on: readonly Plan[]): Promise<readonly string[] | null> => {
  const [one, ...more] = on;
  if (one === undefined) return null;
  if (more.length === 0) return one.revs;
  const floors = [...new Set(on.map((p) => p.floor))];
  if (floors.length === 1) return [one.tip, `^${floors[0] ?? ''}`];
  const base = await r.run(r.cwd, ['merge-base', '--octopus', ...floors]);
  return base.ok && base.value.trim() !== '' ? [one.tip, `^${base.value.trim()}`] : null;
};

/** The walk each landing's candidates are judged by, read once per branch tip. A range from the tip down to a floor
 *  under every landing's holds each landing's range whole, and the walk from the tip reaches a commit of a landing's
 *  range only through commits of that range — what lies under a floor is all under it — so the one walk answers for
 *  every landing exactly as its own would. Where git names no shared floor, each landing walks its own range. */
const walksOf = async (r: Reading, plans: readonly Plan[]): Promise<ReadonlyMap<Plan, ReadonlySet<string> | null>> => {
  const walks = new Map<Plan, ReadonlySet<string> | null>();
  for (const tip of new Set(plans.map((p) => p.tip))) {
    const on = plans.filter((p) => p.tip === tip);
    const shared = await sharedRange(r, on);
    const walked = shared === null ? null : await walkOver(r, shared);
    for (const p of on) walks.set(p, shared === null ? await walkOver(r, p.revs) : walked);
  }
  return walks;
};

/** Each landing's edits: its candidates, judged by the walk from its branch's tip — the owner's apart from the rest. Null
 *  where git could not say, so a failed read is never taken for "not the owner's". */
const editsOf = async (r: Reading, plans: readonly Plan[]): Promise<ReadonlyMap<Plan, Edits | null>> => {
  const found = new Map<Plan, readonly Commit[] | null>();
  for (const p of plans) found.set(p, await candidatesOf(r, p));
  const walks = await walksOf(r, plans.filter((p) => (found.get(p)?.length ?? 0) > 0));
  const mine = (c: Commit): boolean => briefys(c, r.coauthors);
  return new Map(plans.map((p): [Plan, Edits | null] => {
    const candidates = found.get(p) ?? null;
    if (candidates === null) return [p, null];
    if (candidates.length === 0) return [p, { owners: [], others: new Set() }];
    const walked = walks.get(p) ?? null;
    if (walked === null) return [p, null];
    const owners = candidates.filter((c) => walked.has(c.sha) && !mine(c) && !c.subject.startsWith('Merge '));
    return [p, { owners, others: new Set(candidates.filter((c) => !owners.includes(c)).map((c) => c.sha)) }];
  }));
};

/** One look, as the daemon asks it: each landing with the mark its last read stopped at, at most `cap` read whole. */
export type EditsAsk = { readonly cwd: string; readonly coauthors: readonly string[]; readonly landings: readonly (Landed & { readonly mark?: string })[]; readonly cap: number };

/** A landing's answer: its edits — the owner's, newest first — and the tip its next look goes on from; no tip where it
 *  was not read through (git failed, or the look's cap of whole reads was spent), so its mark stays where it was. */
type LandingRead = { readonly taskId: string; readonly sha: string; readonly owners: readonly Commit[]; readonly tip: string | null };

/** What one look read: each landing's answer, in the order asked, the lines it has to say, and how many landings the
 *  cap left for the next look. */
export type EditsRead = { readonly landings: readonly LandingRead[]; readonly said: readonly string[]; readonly left: number };

/** The look's reading: each landing from its mark to its branch's tip now. A landing with no mark, or whose branch was
 *  rewound past it, is read whole from the landing — at most `cap` of those per look, so the first look after a restart
 *  never reads a week of history in one go: the rest wait for the next look, their marks unmoved. */
export const readEdits = async (ask: EditsAsk, run: Git = git): Promise<EditsRead> => {
  const r = readingOf(ask.cwd, ask.coauthors, run);
  const plans = new Map<number, Plan | null>();
  let whole = 0;
  for (const [i, l] of ask.landings.entries()) {
    const p = await planOf(r, l, l.mark);
    if (p?.whole === true && whole >= ask.cap) continue;
    if (p?.whole === true) whole += 1;
    if (p !== null) sayRewound(r, p, l.mark);
    plans.set(i, p);
  }
  const edits = await editsOf(r, [...plans.values()].flatMap((p) => (p === null ? [] : [p])));
  const landings = ask.landings.map((l, i): LandingRead => {
    const p = plans.get(i) ?? null;
    const e = p === null ? null : (edits.get(p) ?? null);
    return { taskId: l.taskId, sha: l.sha, owners: e?.owners ?? [], tip: p !== null && e !== null ? p.tip : null };
  });
  return { landings, said: r.said, left: ask.landings.length - plans.size };
};

/** What the sweep asks: every landing that has edits said of it before this process, read whole. */
export type SweepAsk = { readonly cwd: string; readonly coauthors: readonly string[]; readonly landings: readonly Landed[] };

/** Per landing, the commits on its files after it that are not the owner's — Briefy's, or a merge — in the order asked;
 *  none for a landing git could not read. */
export type SweepRead = { readonly others: readonly { readonly taskId: string; readonly shas: readonly string[] }[] };

/** The edits said before, read again under S204's rule: each landing's edits from the landing to its branch's tip now. */
export const sweepEdits = async (ask: SweepAsk, run: Git = git): Promise<SweepRead> => {
  const r = readingOf(ask.cwd, ask.coauthors, run);
  const plans = await Promise.all(ask.landings.map((l) => planOf(r, l, undefined)));
  const edits = await editsOf(r, plans.flatMap((p) => (p === null ? [] : [p])));
  const others = ask.landings.map((l, i) => {
    const p = plans[i] ?? null;
    const e = p === null ? null : (edits.get(p) ?? null);
    return { taskId: l.taskId, shas: [...(e?.others ?? [])] };
  });
  return { others };
};
