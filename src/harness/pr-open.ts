// `/pr`: push the work and open its pull request — against the right base, once. A `gh pr create` with no `--base`
// would target the repo's default branch while `/merge` lands on the branch checked out, and a second one would fail
// with "already exists". So the base is the branch's own (`branch.<name>.base`) or the one `/merge` would land on, the
// PR is kept on the task (`prs`), and a second `/pr` pushes and says "updated PR #N".
//
// Both acts run as the developer, outside the jail: the push is to the user's own remote and `gh` reads
// the user's own login. One taken up unasked is held while the jail is off (`own-delivery.ts mayBriefy`).
import { err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { hashOf } from '../core/prefix.js';
import { taskIn, taskRows, type PrRow } from '../memory/store.js';
import { takenBack, unaskedHolds } from './merge-wait.js';
import { mayBriefy, type OwnDeps } from './own-delivery.js';
import { gh as realGh, type Gh } from './gh.js';
import { git, withBranch, type Branched } from './results.js';
import { prTitle, proofBody, videoIn } from './pr-body.js';
import { remoteBase } from './base-sync.js';
import { nothingNew, nothingNewSaid } from '../workers/branch-history.js';
import { intoSet } from './lands-on.js';
import type { Net } from './offline.js';
import { causeIn, faulted } from '../core/fault.js';
import { afterRemote, hostUrl, PR_WAITS, remoteErr, whenGithubAnswers } from './pr-offline.js';
import { oneAtATime } from '../core/serialize.js';
import { repoKey } from '../core/same-path.js';
import { titledText, titleOf } from '../ui/work-title.js';
import { lifecycleState } from '../core/lifecycle.js';
import { notOnGithub, publicationOf, pushPublication, verifiedTip, type Publication } from './pr-publication.js';
import { publicationBody } from './pr-publication-evidence.js';
import { findOpen, publicationRemote, publicationTarget, pushedOnly, type PublishedPr } from './pr-publication-remote.js';
import type { PrPatch } from '../memory/store-prs.js'; import { isOff, unlessCut, type Off } from '../core/cut-off.js';

export type PrDeps = OwnDeps & { readonly bus: EventBus; readonly gh?: Gh; /** Asked while a PR waits for GitHub (`pr-offline.ts`); a test's own. */ readonly net?: Net; /** Why it is not published, asked as its turn comes and again before the push. */ readonly off?: Off | undefined };
/** One `/pr`, over all its tries. `said`: the branch it pushed and what is still to come, '' where there is neither. */
type Call = PrDeps & { readonly sent: { said: string } };
export const SHORT = 8;

/** The base a row names: the branch it lands on — or, for an older row, its own `branch.<name>.base`, else your setting's. */
const namedBase = async (repo: string, row: Pick<Branched, 'branch' | 'landsOn'>): Promise<string> => {
  if (row.landsOn !== null && row.landsOn !== undefined) return row.landsOn;
  const set = await git(repo, ['config', '--get', `branch.${row.branch}.base`]);
  return set.ok ? set.value.trim() : (intoSet(repo) ?? '');
};

/** **Step 1: the right base.** The branch the work lands on (`lands-on.ts`), so the pull request and `/merge`
 *  never name two branches; for a row filed before that was kept, the branch's own `branch.<name>.base` where the user (or
 *  a tool) set one, else your `into` setting for this repo, else the one checked out. A detached checkout names no
 *  branch, and a branch that is its own base has nothing to be merged into. */
const baseFor = async (store: PrDeps['store'], repo: string, row: Pick<Branched, 'branch' | 'id' | 'landsOn'>): Promise<Result<string, string>> => {
  const { branch, id } = row;
  if (row.landsOn === '') return err(`${titleOf(id, store) || 'This work'} lands on no branch — your checkout was on none when it opened — /into ${id} <branch> names one, then /pr ${id}`);
  const named = await namedBase(repo, row);
  const onto = named === '' ? await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : ok(named);
  if (!onto.ok) return err(`your checkout is on no branch, so a PR has nothing to target — \`git switch <branch>\`, then /pr ${id}`);
  const base = onto.value.trim();
  return base === branch ? err(`${branch} is its own base — switch your checkout to the branch it should merge into, then /pr ${id}`) : ok(base);
};

/** A notice of a work's PR is said once while the PR stands as it does (the watch's own marks aside), kept in the store
 *  (`memory/store-notices.ts`): the watch reads every PR each tick, and a restart is no news. */
const WATCHS_OWN: ReadonlySet<string> = new Set(['seen', 'tries', 'updatedAt']);
const changed = (d: Pick<PrDeps, 'store'>, id: string, detail: string): boolean => {
  const read = d.store.prOf(id);
  return d.store.firstSaid(`PR of ${id}`, hashOf(JSON.stringify(read.ok ? read.value : null, (key, value: unknown) => (WATCHS_OWN.has(key) ? undefined : value))), detail);
};

/** Say it where the user is looking, and on the row's own line. */
export const sayPr = (d: Pick<PrDeps, 'store' | 'bus'>, id: string, detail: string): void => {
  if (!changed(d, id, detail)) return;
  if (!id.startsWith('g')) d.store.updateTask(id, { lastAction: detail });
  d.bus.emit({ type: 'task.alert', taskId: id, kind: 'pr', detail });
};

/** The PR snapshot, its board line and its durable notice share the outermost commit. */
export const sayPrState = (d: Pick<PrDeps, 'store' | 'bus'>, pr: PrRow, patch: PrPatch, detail: string): Result<void, Error> => d.store.transaction(() => {
  const saved = d.store.writeRowEvent(
    { kind: 'pr', id: pr.workId, expectedState: pr.state, patch },
    { type: 'task.alert', taskId: pr.workId, kind: 'pr', detail, repo: pr.repo, at: Date.now() },
    d.bus.inject,
  );
  if (!saved.ok) return saved;
  changed(d, pr.workId, detail);
  return pr.workId.startsWith('g') ? ok(undefined) : d.store.updateTask(pr.workId, { lastAction: detail });
});

/** A repair cannot continue from a missing or unreadable PR snapshot. */
export const prSnapshot = (store: PrDeps['store'], workId: string): PrRow => {
  const read = store.prOf(workId);
  if (!read.ok) throw read.error;
  if (read.value === null) throw new Error('PR disappeared during reconciliation');
  return read.value;
};

const ghOf = (d: PrDeps): Gh => d.gh ?? realGh;
const bodyOf = (d: PrDeps, p: Publication, video?: string): string => publicationBody(d.store, proofBody(d.store, { id: p.workId, brief: p.brief, summary: p.summary, ...(video === undefined ? {} : { video }) }), p);
const create = async (d: PrDeps, repo: string, p: Publication): Promise<Result<PublishedPr, string>> => {
  const localBase = await git(repo, ['rev-parse', '--verify', '--quiet', p.base]);
  const from = localBase.ok ? p.base : await remoteBase(repo, p.base);
  const subjects = await git(repo, ['log', '--no-merges', '-1', '--format=%s', `${from}..${p.sha}`, '--']);
  if (!subjects.ok) return err(`could not read PR title commits: ${subjects.error}`);
  const made = await ghOf(d)(repo, ['pr', 'create', '--repo', p.target, '--base', p.base, '--head', p.head, '--title', prTitle(p.brief, p.summary, subjects.value), '--body', bodyOf(d, p)]);
  const url = made.ok ? made.value.trim().split('\n').at(-1) ?? '' : '', number = Number(url.split('/').at(-1));
  if (Number.isSafeInteger(number) && number > 0) return ok({ number, url, base: p.base, adopted: false });
  // Its answer was lost, or another hand was first: GitHub says what stands, and its own words say why where nothing does.
  const found = await findOpen(ghOf(d), repo, p);
  if (found.ok && found.value !== null) return ok(found.value);
  return made.ok ? err(`GitHub did not name the pull request it made — /pr ${p.workId} looks for it again`) : remoteErr(`the pull request was not opened: ${made.error}`);
};
/** An open PR of the branch is taken up, never a second one made; its body becomes this work's. */
const createOrAdopt = async (d: Call, repo: string, p: Publication): Promise<Result<PublishedPr, string>> => {
  const found = await findOpen(ghOf(d), repo, p);
  if (!found.ok) return found;
  // The push may have taken long: asked again before a pull request is made or its text is changed.
  const why = d.off?.() ?? null;
  if (found.value === null) return why === null ? create(d, repo, p) : err(why);
  if (why !== null) return ok({ ...found.value, unedited: `${why} · ${p.head} is pushed` });
  const edited = await ghOf(d)(repo, ['pr', 'edit', String(found.value.number), '--repo', p.target, '--body', bodyOf(d, p)]);
  return ok(edited.ok ? found.value : { ...found.value, unedited: edited.error });
};

const publicationSaid = (d: PrDeps, id: string, made: PublishedPr): string => `${made.adopted ? 'adopted' : 'opened'} PR #${String(made.number)} → ${made.base} for ${titleOf(id, d.store) || 'this work'} · ${made.url}${made.unedited === undefined ? '' : ` — its text was not updated: ${made.unedited}`}`;

/** The first `/pr`: the right base, an open PR adopted rather than refused as "already exists", and the row kept. */
const open = async (d: Call, repo: string, row: Branched, p: Publication): Promise<Result<string, string>> => {
  const made = await createOrAdopt(d, repo, p);
  if (!made.ok) return made;
  d.sent.said = '';
  const { number, url, base } = made.value;
  const saved = d.store.keepPr(row.id, { repo: row.repo ?? repo, number, url, base, branch: p.head, pushed: p.sha, state: 'open', fromStates: ['open', 'closed', 'stopped'], seen: [], tries: {}, fixing: '', answering: [] });
  if (!saved.ok) return err(`PR #${String(number)} exists at ${url}, but could not be saved: ${saved.error.message}`);
  const said = publicationSaid(d, row.id, made.value);
  sayPr(d, row.id, said);
  return ok(said);
};

/** A stopped PR is its owner's: their own `/pr` hands it back, and nothing Briefy does by itself. */
const takesMore = (d: PrDeps, had: PrRow): Result<PrRow, string> => {
  if (had.state === 'open' || had.state === 'waiting' || (had.state === 'stopped' && d.unattended !== true)) return ok(had);
  return err(had.state === 'stopped' ? `PR #${String(had.number)} is stopped and yours — /pr ${had.workId} hands it back` : `PR #${String(had.number)} already belongs to this work; reconcile that PR before publishing again`);
};
/** The open PR this work already has, or why there can be no other. */
const liveOf = (d: PrDeps, row: Branched): Result<PrRow | null, string> => {
  const kept = d.store.prOf(row.id);
  if (!kept.ok) return err(`could not read recorded PR: ${kept.error.message}`);
  const had = kept.value;
  if (had !== null && !lifecycleState('pr', had.state)) return err(`invalid recorded PR state: ${had.state} — repair the recorded state before publishing`);
  if (had?.state === 'merged') return err(`PR #${String(had.number)} for ${titleOf(row.id, d.store) || 'this work'} is already merged — ${had.url}`);
  return had === null ? ok(had) : takesMore(d, had);
};

const ready = async (d: PrDeps, repo: string, row: Branched, base: string): Promise<Result<Publication, string>> =>
  publicationOf(d, ghOf(d), repo, { workId: row.id, branch: row.branch, head: row.named ?? row.branch, base });
/** A branch pushed where no PR can be opened, once the push is allowed: the push alone, and why there is no pull
 *  request, said plainly. */
const pushOnly = async (d: PrDeps, repo: string, row: Branched, at: { readonly origin: string; readonly why: string }): Promise<Result<string, string>> => {
  const head = row.named ?? row.branch, tip = await verifiedTip(d.store, repo, { workId: row.id, branch: row.branch, remote: at.origin });
  if (!tip.ok) return tip;
  const pushed = await unlessCut(d.off, () => git(repo, ['push', at.origin, `${tip.value.sha}:refs/heads/${head}`]));
  if (!pushed.ok) return remoteErr(`push failed: ${pushed.error}`);
  const said = pushedOnly(head, at);
  sayPr(d, row.id, said);
  return ok(said);
};
/** The row says so first, so a restart in the middle finds it (`rearmWaitingPrs`); what it said comes back on a refusal. */
const sayingSo = async (d: PrDeps, row: Branched, opening: () => Promise<Result<string, string>>): Promise<Result<string, string>> => {
  const was = row.kind === 'task' ? taskIn(d.store, row.id) : undefined;
  if (was === undefined) return opening();
  d.store.updateTask(row.id, { lastAction: PR_OPENING });
  const made = await opening();
  if (!made.ok) d.store.updateTask(row.id, { lastAction: was.lastAction });
  return made;
};
const initial = async (d: Call, repo: string, row: Branched): Promise<Result<string, string>> => {
  const plain = await notOnGithub(ghOf(d), repo);
  if (plain !== null) return pushOnly(d, repo, row, plain);
  const base = await baseFor(d.store, repo, row);
  if (!base.ok) return base;
  const none = await nothingNew(repo, { base: base.value, fork: row.base ?? '', tip: row.branch });
  if (none !== null) return err(nothingNewSaid(none, { work: titleOf(row.id, d.store) || 'This work', base: base.value, id: row.id }));
  const p = await ready(d, repo, row, base.value);
  if (!p.ok) return p;
  return sayingSo(d, row, async () => {
    const pushed = await unlessCut(d.off, () => pushPublication(repo, p.value));
    if (!pushed.ok) return pushed;
    d.sent.said = `${p.value.head} is pushed; no pull request is recorded`;
    return open(d, repo, row, p.value);
  });
};

const rewritten = async (d: Call, repo: string, p: Publication, at: { readonly number: number; readonly body: string }): Promise<Result<string, string>> => {
  const body = bodyOf(d, p, videoIn(at.body));
  if (body === at.body) return ok('');
  const why = d.off?.() ?? null;
  if (why !== null) return err(why);
  const edited = await ghOf(d)(repo, ['pr', 'edit', String(at.number), '--repo', p.target, '--body', body]);
  return edited.ok ? edited : remoteErr(`${d.sent.said}: ${edited.error}`);
};
/** A second `/pr`: its branch pushed as it is now and the PR's text made this work's, its videos kept. */
const again = async (d: Call, repo: string, row: Branched, pr: PrRow): Promise<Result<string, string>> => {
  const target = publicationTarget(pr.url, pr.number);
  if (!target.ok) return target;
  const remote = await publicationRemote(ghOf(d), repo, { target: target.value, head: pr.branch, base: pr.base }, pr.number);
  if (!remote.ok) return remote;
  const p = await ready(d, repo, row, pr.base);
  if (!p.ok) return p;
  const pushed = await unlessCut(d.off, () => pushPublication(repo, p.value));
  if (!pushed.ok) return pushed;
  d.sent.said = `pushed ${p.value.sha.slice(0, SHORT)} to PR #${String(pr.number)}, but its text was not updated`;
  const kept = pr.pushed === p.value.sha ? ok(undefined) : d.store.keepPr(row.id, { pushed: p.value.sha });
  if (!kept.ok) return err(`pushed to PR #${String(pr.number)}, but could not be saved: ${kept.error.message}`);
  const edited = await rewritten(d, repo, p.value, { number: pr.number, body: remote.value.body });
  if (!edited.ok) return edited;
  d.sent.said = '';
  return handedBack(d, pr, `updated PR #${String(pr.number)} for ${titleOf(pr.workId, d.store) || 'this work'} — pushed ${p.value.sha.slice(0, SHORT)} · ${pr.url}`);
};
/** The PR updated, and a stopped one is watched again; what it was stopped at is kept, so nothing is tried anew. */
const handedBack = (d: PrDeps, pr: PrRow, said: string): Result<string, string> => {
  if (pr.state !== 'stopped') { sayPr(d, pr.workId, said); return ok(said); }
  const line = `${said} · watched again`;
  const back = sayPrState(d, pr, { state: 'open', fromStates: ['stopped'] }, line);
  return back.ok ? ok(line) : err(`${said} — still stopped: ${back.error.message}`);
};

/** Whether this push may go, and unasked never for work whose merge you undid. */
const mayPublish = (d: PrDeps, id: string): ReturnType<typeof mayBriefy> => {
  const undone = d.unattended === true ? takenBack(d.store, id) : null;
  return undone === null ? mayBriefy(d, 'push') : err(`${undone} — /pr ${id} publishes it`);
};

/** Push and open (or update) once per work. Recovery and live calls share the same lock and reread the kept PR. */
const prOnce = (d: Call, repo: string, id: string): Promise<Result<string, string>> =>
  oneAtATime(`pr:${repoKey(repo)}:${id}`, () => unlessCut(d.off, () => withBranch(d.store, id, async (row) => {
    if (row.kind === 'task' && row.goalId !== null && row.goalId !== undefined) return err(`${titleOf(row.id, d.store) || 'This task'} belongs to ${titleOf(row.goalId, d.store) || 'planned work'} — /pr ${row.goalId} publishes its branch`);
    const live = liveOf(d, row);
    if (!live.ok) return live;
    // Opening a PR or updating one pushes first, so the push is what an unattended hold names.
    const may = mayPublish(d, id);
    if (!may.ok) return may;
    return live.value === null ? initial(d, repo, row) : again(d, repo, row, live.value);
  }))).then((r) => r.ok ? r : faulted(r.error.replace(/^(?:no )?(?:goal g\d+|task #\d+)/u, (ref) => titledText(ref, (workId) => titleOf(workId, d.store)).text), { cause: causeIn(r) }));

/** Whether it ends with whoever asked for it, its branch pushed by this try or an earlier one. */
const left = (d: Call): boolean => d.sent.said !== '' && isOff(d.off);
/** The same, and where it ends so, that the branch is pushed: on the row too, as the answer may reach nobody. */
const tried = async (d: Call, repo: string, id: string): Promise<Result<string, string>> => {
  const made = await prOnce(d, repo, id);
  if (made.ok || !left(d)) return made;
  const said = made.error.startsWith(d.sent.said) ? made.error : `${d.sent.said}: ${made.error}`;
  sayPr(d, id, said);
  return err(said);
};

/** Push the work and open (or update) its PR — and where GitHub could not be reached, wait for it and make the same PR
 *  when it answers (`pr-offline.ts`). */
export const prTask = async (asked: PrDeps, repo: string, id: string): Promise<Result<string, string>> => {
  const d: Call = { ...asked, sent: { said: '' }, ...(asked.unattended === true ? { off: () => asked.off?.() ?? unaskedHolds(asked.store, id) } : {}) };
  let r = await tried(d, repo, id);
  if (causeIn(r)?.kind !== 'remote') return r;
  const origin = await git(repo, ['remote', 'get-url', '--push', 'origin']), host = hostUrl(origin.ok ? origin.value.trim() : '');
  let next = await afterRemote(r, host, d.net);
  // Dropped by a host that answers: once more, and what it says then stands.
  if (next === 'again') { r = await tried(d, repo, id); next = await afterRemote(r, host, d.net); }
  if (next !== 'wait') return r;
  sayPr(d, id, PR_WAITS);
  whenGithubAnswers(() => tried(d, repo, id), (line) => { if (!left(d)) sayPr(d, id, line); }, { host, net: d.net, off: d.off });
  return ok(PR_WAITS);
};

/** **A PR that waited for the network waits past a restart** (front-door E4: intent reconciled at boot). The wait lived in
 *  the daemon's memory, so a restart left its row saying it "opens by itself" and nothing ever tried again. At the repo's
 *  boot each standalone task whose row still says so and has no kept PR is taken up through the same door:
 *  an open PR on its branch is adopted, never opened twice (`adoptable`). Only on full-auto, which is what opens a PR
 *  unasked: on any other dial — full-auto turned
 *  off meanwhile, or a `/pr` of yours whose wait the restart dropped — the row says the one command that opens it, and
 *  nothing is pushed on silence. The ids found. */
export const rearmWaitingPrs = (d: PrDeps, repo: string, o: { readonly dial: string }): readonly string[] => {
  const rows = taskRows(d.store).filter((r) => {
    const kept = d.store.prOf(r.id);
    return r.goalId === null && (r.lastAction === PR_WAITS || r.lastAction === PR_OPENING) && kept.ok && kept.value === null;
  });
  for (const { id, lastAction } of rows) {
    // Taken up unasked, so a refusal — the jail off among them (`own-delivery.ts mayBriefy`) — or a throw is said where the wait was.
    if (o.dial === 'full-auto') void prTask({ ...d, unattended: true }, repo, id).then((r) => { if (!r.ok) sayPr(d, id, `not published — ${r.error}`); }, (error: unknown) => { sayPr(d, id, `not published — ${String(error)}`); });
    else sayPr(d, id, `${lastAction === PR_WAITS ? PR_DROPPED : PR_CUT} — /pr ${id} opens it`);
  }
  return rows.map((r) => r.id);
};

/** What a waiting PR's row says when a restart dropped its wait and nothing may open it unasked. */
export const PR_DROPPED = 'its PR waited for the network when Briefy restarted';
const PR_OPENING = 'opening its pull request';
const PR_CUT = 'its PR was being opened when Briefy restarted';
