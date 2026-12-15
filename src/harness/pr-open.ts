// `/pr` (row 1, steps 1–2): push the work and open its pull request — against the right base, once. It used to
// run `gh pr create` with no `--base`, so the PR targeted the repo's default branch while `/merge` would have
// landed on the branch checked out; a second `/pr` failed with "already exists"; and the URL was printed and
// forgotten. Now the base is the branch's own (`branch.<name>.base`) or the one `/merge` would land on, the PR is
// kept on the task (`prs`), and a second `/pr` pushes and says "updated PR #N".
//
// Both acts run as the developer, outside the jail (13.8): the push is to the owner's own remote and `gh` reads
// the owner's own login. Each is put to the judge in its own words first (P11), so "never push" still stops it.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { taskRows, type PrRow } from '../memory/store.js';
import { mayBriefy, type OwnDeps } from './judge.js';
import { gh as realGh, type Gh } from './gh.js';
import { git, withBranch } from './results.js';
import { noVideo, prTitle, proofBody, type BodyInput } from './pr-body.js';
import { filmerFor } from './pr-video.js';
import { remoteBase } from './base-sync.js';
import { ruleInto } from './lands-on.js';
import type { Net } from './offline.js';
import { PR_WAITS, prOffline, whenGithubAnswers } from './pr-offline.js';
import { oneAtATime } from '../core/serialize.js';
import { repoKey } from '../core/same-path.js';
import { titledText, titleOf } from '../ui/work-title.js';
import { lifecycleState } from '../core/lifecycle.js';
import { checkPublication, findPublication, notOnGithub, observeCreated, planPublication, publicationMarker, publicationUnresolved, checkedPushPublication, readPublication, savePublication, type PublicationIntent, type PublishedPr } from './pr-publication.js';
import { updatePublication } from './pr-update.js';
import { publicationBody } from './pr-publication-evidence.js';
import { droppedPublication, publicationRemote, pushedOnly } from './pr-publication-remote.js';
import type { PrPatch } from '../memory/store-prs.js';

export type PrDeps = OwnDeps & { readonly bus: EventBus; readonly gh?: Gh; /** Asked while a PR waits for GitHub (`pr-offline.ts`); a test's own. */ readonly net?: Net };
/** How a video is decided (step 10): `auto` films it, the person having said yes; `ask` offers it on a card; `none`
 *  films nothing, as full-auto does (2026-12-13: it put two videos of unrelated screens on a pull request). `chosen` keeps the card's answer, so a PR made again once the network is back asks nothing twice. */
type Video = { readonly video?: 'auto' | 'ask' | 'none'; readonly chosen?: { video?: boolean } };

const SHORT = 8;

/** The base a row names: the branch it lands on — or, for an older row, its own `branch.<name>.base`, else your rule's. */
const namedBase = async (store: PrDeps['store'], repo: string, row: Pick<Branched, 'branch' | 'landsOn'>): Promise<string> => {
  if (row.landsOn !== null && row.landsOn !== undefined) return row.landsOn;
  const set = await git(repo, ['config', '--get', `branch.${row.branch}.base`]);
  return set.ok ? set.value.trim() : (ruleInto(store, repo) ?? '');
};

/** **Step 1: the right base.** The branch the work lands on (task row 123, `lands-on.ts`), so the pull request and `/merge`
 *  never name two branches; for a row filed before that was kept, the branch's own `branch.<name>.base` where the owner (or
 *  a tool) set one, else your rule's for this repo (`always merge into dev`, task row 93), else the one checked out. A
 *  detached checkout names no branch, and a branch that is its own base has nothing to be merged into. */
const baseFor = async (store: PrDeps['store'], repo: string, row: Pick<Branched, 'branch' | 'id' | 'landsOn'>): Promise<Result<string, string>> => {
  const { branch, id } = row;
  if (row.landsOn === '') return err(`${titleOf(id, store) || 'This work'} lands on no branch — your checkout was on none when it opened — /into ${id} <branch> names one, then /pr ${id}`);
  const named = await namedBase(store, repo, row);
  const onto = named === '' ? await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : ok(named);
  if (!onto.ok) return err(`your checkout is on no branch, so a PR has nothing to target — \`git switch <branch>\`, then /pr ${id}`);
  const base = onto.value.trim();
  return base === branch ? err(`${branch} is its own base — switch your checkout to the branch it should merge into, then /pr ${id}`) : ok(base);
};

/** Say it where the owner is looking, and on the row's own line. */
export const sayPr = (d: Pick<PrDeps, 'store' | 'bus'>, id: string, detail: string): void => {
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
  return pr.workId.startsWith('g') ? ok(undefined) : d.store.updateTask(pr.workId, { lastAction: detail });
});

/** A repair cannot continue from a missing or unreadable PR snapshot. */
export const prSnapshot = (store: PrDeps['store'], workId: string): PrRow => {
  const read = store.prOf(workId);
  if (!read.ok) throw read.error;
  if (read.value === null) throw new Error('PR disappeared during reconciliation');
  return read.value;
};

type Branched = Parameters<Parameters<typeof withBranch>[2]>[0];

/** A typed `/pr` offers it, and a caller with nobody to ask films nothing. */
const wantsVideo = async (d: PrDeps, row: Branched, o: Video): Promise<boolean> => {
  if (o.video === 'auto') return true;
  if (o.video === 'none' || d.asker === undefined) return false;
  const yes = (await d.asker.ask(`open the PR for ${titleOf(row.id, d.store) || 'this work'} with a before/after video of the change?`, ['with video', 'without'], { taskId: row.id, kind: 'question' })) === 'with video';
  if (o.chosen !== undefined) o.chosen.video = yes;
  return yes;
};

/** **The video, decided** (step 10): filmed where the change can be seen and the owner said yes, on
 *  a "with video" card. What comes back is the `--attach` flags, what the body
 *  says (the players' places, or why there is no video) and the line that says what happened. */
type Filmed = { readonly attach: readonly string[]; readonly body: string; readonly line: string; readonly drop?: () => Promise<void> };

const filmed = async (d: PrDeps, row: Branched, at: { readonly repo: string; readonly base: string }, o: Video): Promise<Filmed> => {
  const f = filmerFor(row.repo ?? '');
  // The "before" is the base as GitHub has it, not the owner's local branch of that name (2026-09-25: it sat on its
  // first commit after two merges, and neither PR got a video).
  const base = f === null ? at.base : await remoteBase(at.repo, at.base);
  const why = f === null ? 'nothing to see' : await f.why(row.branch, base);
  if (f === null || why !== '') return { attach: [], body: '', line: why.startsWith('nothing to see') ? '' : `no video: ${why}` };
  if (!(await wantsVideo(d, row, o))) return { attach: [], body: '', line: '' };
  const took = await f.take({ id: row.id, branch: row.branch, base, line: (row.brief.split('\n')[0] ?? '') });
  return took.ok ? { ...took.value, body: took.value.section } : { attach: [], body: noVideo(took.error), line: `no video: ${took.error}` };
};

/** `uploaded`: false where `gh` refused the call that carried the files — the PR stands, the video may not. */
type Made = PublishedPr;

type Creation = { readonly repo: string; readonly body: string; readonly attach: readonly string[]; readonly intent: PublicationIntent };
const adoptInitial = async (d: PrDeps, at: Creation, found: Made): Promise<Result<Made, string>> => {
  const { repo, intent } = at, gh = d.gh ?? realGh;
  if (intent.state === 'creating') return ok(found);
  const checked = await checkInitial(d, repo, intent);
  if (!checked.ok) return checked;
  const remote = await publicationRemote(gh, repo, intent, found.number);
  if (!remote.ok) return remote;
  const current = await checkInitial(d, repo, intent);
  if (!current.ok) return current;
  const marked = `${at.body}\n\n${publicationMarker(intent)}`;
  const saved = savePublication(d, { ...intent, state: 'creating', body: marked, attach: [...at.attach] }, 'pushed');
  if (!saved.ok) return err(saved.error.message);
  const edited = await gh(repo, ['pr', 'edit', String(found.number), '--repo', intent.target, '--body', marked, ...at.attach]);
  const observed = await observeCreated(gh, repo, intent, found.url);
  return observed.ok ? ok({ ...observed.value, adopted: true, uploaded: edited.ok ? '' : edited.error }) : observed;
};
const attemptCreate = async (gh: Gh, repo: string, next: PublicationIntent): Promise<Result<Made, string>> => {
  const attempted = await tryCatch(() => gh(repo, ['pr', 'create', '--repo', next.target, '--base', next.base, '--head', next.head, '--title', next.title ?? '', '--body', next.body ?? '', ...(next.attach ?? [])]));
  const made = attempted.ok ? attempted.value : err(publicationUnresolved);
  if (!made.ok) {
    const observed = await findPublication(gh, repo, next, { uncertain: true });
    return observed.ok && observed.value !== null ? ok({ ...observed.value, adopted: false, uploaded: made.error }) : err(publicationUnresolved);
  }
  const url = made.value.trim().split('\n').at(-1) ?? '';
  return observeCreated(gh, repo, next, url);
};
const createInitial = async (d: PrDeps, at: Creation): Promise<Result<Made, string>> => {
  const { repo, intent } = at;
  const localBase = await git(repo, ['rev-parse', '--verify', '--quiet', intent.base]);
  const titleBase = localBase.ok ? intent.base : await remoteBase(repo, intent.base);
  const subjects = await git(repo, ['log', '--no-merges', '-1', '--format=%s', `${titleBase}..${intent.sha}`, '--']);
  if (!subjects.ok) return err(`could not read PR title commits: ${subjects.error}`);
  const next: PublicationIntent = { ...intent, state: 'creating', body: `${at.body}\n\n${publicationMarker(intent)}`, title: prTitle(intent.brief, intent.summary, subjects.value), attach: [...at.attach] };
  const checked = await checkInitial(d, repo, intent);
  if (!checked.ok) return checked;
  const saved = savePublication(d, next, 'pushed');
  return saved.ok ? attemptCreate(d.gh ?? realGh, repo, next) : err(saved.error.message);
};
/** A dispatched create is never replayed. Readback is tied to the saved target, artifact and marker. */
const createOrAdopt = async (d: PrDeps, at: Creation): Promise<Result<Made, string>> => {
  const found = await findPublication(d.gh ?? realGh, at.repo, at.intent, { uncertain: at.intent.state === 'creating' });
  return !found.ok ? found : found.value === null ? createInitial(d, at) : adoptInitial(d, at, found.value);
};

/** A video that did not reach GitHub leaves no path in the body pointing at a file that is gone: the body says why. */
const unfilmed = async (d: PrDeps, repo: string, made: Made, { input, film, intent }: { readonly input: BodyInput; readonly film: Filmed; readonly intent: PublicationIntent }): Promise<string> => {
  if (made.uploaded === '' || film.attach.length === 0) return film.line;
  const why = `the upload failed — ${made.uploaded.split('\n')[0] ?? ''}`;
  await (d.gh ?? realGh)(repo, ['pr', 'edit', String(made.number), '--repo', intent.target, '--body', `${publicationBody(d.store, proofBody(d.store, { ...input, video: noVideo(why) }), intent)}\n\n${publicationMarker(intent)}`]);
  return `no video: ${why}`;
};

const publicationSaid = (d: PrDeps, id: string, made: Made, line: string): string => `${made.adopted ? 'adopted' : 'opened'} PR #${String(made.number)} → ${made.base} for ${titleOf(id, d.store) || 'this work'} · ${made.url}${line === '' ? '' : ` · ${line}`}`;

const dropFilm = async (film: Filmed): Promise<void> => { await film.drop?.(); };

/** The first `/pr`: the right base, an open PR adopted rather than refused as "already exists", and the row kept.
 *  The film comes first, so the body can hold it — or say why there is none. */
const open = async (d: PrDeps, repo: string, row: Branched, o: Video & { readonly input: BodyInput; readonly intent: PublicationIntent }): Promise<Result<string, string>> => {
  const { intent } = o;
  const snapshot = { ...row, brief: intent.brief, summary: intent.summary };
  const film: Filmed = intent.state === 'creating' ? { body: '', attach: [], line: '' } : await filmed(d, snapshot, { repo, base: intent.base }, o);
  const checked = await checkInitial(d, repo, intent);
  if (!checked.ok) { await dropFilm(film); return checked; }
  const made = await createOrAdopt(d, { repo, intent, body: publicationBody(d.store, proofBody(d.store, { ...o.input, video: film.body }), intent), attach: film.attach });
  await dropFilm(film);
  if (!made.ok) return made;
  const { number, url } = made.value;
  const unchanged = await checkInitial(d, repo, intent);
  if (!unchanged.ok) return err(publicationUnresolved);
  const line = await unfilmed(d, repo, made.value, { input: o.input, film, intent });
  const final = await observeCreated(d.gh ?? realGh, repo, intent, url);
  if (!final.ok) return final;
  const current = await checkInitial(d, repo, intent);
  if (!current.ok) return err(publicationUnresolved);
  const saved = d.store.transaction(() => {
    const pending = readPublication(d.store, repo, row.id);
    if (!pending.ok) return pending;
    if (pending.value?.id !== intent.id || pending.value.state !== 'creating') return err(new Error('PR publication intent changed before confirmation'));
    const existing = d.store.prOf(row.id);
    if (!existing.ok) return existing;
    if (existing.value !== null) return err(new Error('this publication already has a PR row; its progress was preserved'));
    const kept = d.store.keepPr(row.id, { repo: row.repo ?? repo, number, url, base: made.value.base, branch: intent.head, pushed: intent.sha, state: 'open', fromStates: ['open', 'closed', 'stopped'], seen: [], tries: {}, fixing: '', answering: [] });
    return kept.ok ? savePublication(d, { ...pending.value, state: 'confirmed', published: { number, url } }, 'creating') : kept;
  });
  if (!saved.ok) return err(`PR #${String(number)} exists at ${url}, but could not be saved: ${saved.error.message}`);
  const said = publicationSaid(d, row.id, made.value, line);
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

/** Two acts, two rulings (P11): a rule may name either — "never push to origin", "ask me before you open a PR".
 *  An update opens nothing, so only its push is asked. */
const mayPublish = async (d: PrDeps, branch: string, o: { readonly opening: boolean }): Promise<Result<void, string>> => {
  const push = await mayBriefy(d, 'push', `${branch} to origin`);
  if (!push.ok || !o.opening) return push;
  return mayBriefy(d, 'pr', `a pull request for ${branch}`);
};

/** Read the current durable row after every await; a captured row cannot certify its successor. */
const checkInitial = (d: PrDeps, repo: string, intent: PublicationIntent): Promise<Result<string, string>> => withBranch(d.store, intent.workId, async (now) => {
  if ((now.named ?? now.branch) !== intent.head) return err('the publication head ref changed');
  const base = await baseFor(d.store, repo, now);
  return base.ok ? checkPublication(d.store, repo, intent, { base: base.value, branch: now.branch }) : base;
});
const initialPermission = async (d: PrDeps, repo: string, row: Branched): Promise<Result<void, string>> => {
  const prior = readPublication(d.store, repo, row.id);
  if (!prior.ok) return err(prior.error.message);
  return prior.value?.state === 'creating' ? ok(undefined) : mayPublish(d, row.named ?? row.branch, { opening: true });
};
/** A branch pushed where no PR can be opened, once the push is allowed: the push alone, and why there is no pull
 *  request, said plainly. */
const pushOnly = async (d: PrDeps, repo: string, row: Branched, at: { readonly origin: string; readonly why: string }): Promise<Result<string, string>> => {
  const head = row.named ?? row.branch;
  const pushed = await git(repo, ['push', at.origin, `${row.branch}:refs/heads/${head}`]);
  if (!pushed.ok) return err(`push failed: ${pushed.error}`);
  const said = pushedOnly(head, at);
  sayPr(d, row.id, said);
  return ok(said);
};
const initial = async (d: PrDeps, repo: string, row: Branched, o: Video): Promise<Result<string, string>> => {
  const may = await initialPermission(d, repo, row);
  if (!may.ok) return may;
  const plain = await notOnGithub(d.gh ?? realGh, repo);
  if (plain !== null) return pushOnly(d, repo, row, plain);
  const base = await baseFor(d.store, repo, row);
  if (!base.ok) return base;
  const planned = await planPublication(d, d.gh ?? realGh, repo, { workId: row.id, branch: row.branch, head: row.named ?? row.branch, base: base.value });
  if (!planned.ok) return planned;
  const pushed = await checkedPushPublication(d, repo, planned.value, (intent) => checkInitial(d, repo, intent));
  if (!pushed.ok) return pushed;
  return open(d, repo, row, { ...o, intent: pushed.value, input: { id: row.id, brief: pushed.value.brief, summary: pushed.value.summary } });
};

/** A second `/pr`: the commit this PR already holds was delivered; any other needs completion evidence of its own
 *  (`publicationEvidence`) before it is pushed. */
const again = async (d: PrDeps, repo: string, row: Branched, pr: PrRow): Promise<Result<string, string>> => {
  const pending = readPublication(d.store, repo, row.id);
  if (!pending.ok) return err(pending.error.message);
  const may = pending.value?.state === 'creating' && pending.value.update !== undefined ? ok(undefined) : await mayPublish(d, row.branch, { opening: false });
  if (!may.ok) return may;
  const updated = await updatePublication(d, repo, { workId: row.id, branch: row.branch, head: row.named ?? row.branch, pr, check: (intent) => checkInitial(d, repo, intent) });
  if (!updated.ok) return updated;
  const said = `updated PR #${String(pr.number)} for ${titleOf(pr.workId, d.store) || 'this work'} — pushed ${updated.value.slice(0, SHORT)} · ${pr.url}`;
  return handedBack(d, pr, said);
};
/** The PR updated, and a stopped one is watched again; what it was stopped at is kept, so nothing is tried anew. */
const handedBack = (d: PrDeps, pr: PrRow, said: string): Result<string, string> => {
  if (pr.state !== 'stopped') { sayPr(d, pr.workId, said); return ok(said); }
  const line = `${said} · watched again`;
  const back = sayPrState(d, pr, { state: 'open', fromStates: ['stopped'] }, line);
  return back.ok ? ok(line) : err(`${said} — still stopped: ${back.error.message}`);
};

/** Push and open (or update) once per work. Recovery and live calls share the same lock and reread the kept PR. */
const prOnce = (d: PrDeps, repo: string, id: string, o: Video = {}): Promise<Result<string, string>> =>
  oneAtATime(`pr:${repoKey(repo)}:${id}`, () => withBranch(d.store, id, async (row) => {
    if (row.kind === 'task' && row.goalId !== null && row.goalId !== undefined) return err(`${titleOf(row.id, d.store) || 'This task'} belongs to ${titleOf(row.goalId, d.store) || 'planned work'} — /pr ${row.goalId} publishes its branch`);
    const live = liveOf(d, row);
    if (!live.ok) return live;
    return live.value === null ? initial(d, repo, row, o) : again(d, repo, row, live.value);
  })).then((r) => r.ok ? r : err(r.error.replace(/^(?:no )?(?:goal g\d+|task #\d+)/u, (ref) => titledText(ref, (workId) => titleOf(workId, d.store)).text)));

/** Push the work and open (or update) its PR — and where GitHub could not be reached, wait for it and make the same PR
 *  when it answers (`pr-offline.ts`), with the video the owner already chose. */
export const prTask = async (d: PrDeps, repo: string, id: string, o: Video = {}): Promise<Result<string, string>> => {
  const chosen: { video?: boolean } = {};
  const r = await prOnce(d, repo, id, { ...o, chosen });
  if (r.ok || !prOffline(r.error)) return r;
  sayPr(d, id, PR_WAITS);
  const video = chosen.video === undefined ? o.video : chosen.video ? 'auto' : 'none';
  whenGithubAnswers(() => prOnce(d, repo, id, video === undefined ? {} : { video }), (line) => { sayPr(d, id, line); }, d.net);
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
  const intents = new Map<string, { readonly intent: PublicationIntent | null; readonly waited: boolean }>();
  const ids = taskRows(d.store).filter((r) => {
    if (r.goalId !== null) return false;
    const intent = readPublication(d.store, repo, r.id);
    if (!intent.ok) { sayPr(d, r.id, 'PR publication intent cannot be read; no publication was replayed'); return false; }
    if (r.lastAction !== PR_WAITS && (intent.value === null || intent.value.state === 'confirmed')) return false;
    const kept = d.store.prOf(r.id);
    intents.set(r.id, { intent: intent.value, waited: r.lastAction === PR_WAITS });
    return kept.ok && (kept.value === null || (intent.value?.update !== undefined && intent.value.state !== 'confirmed'));
  }).map((r) => r.id);
  for (const id of ids) {
    // Taken up unasked, so a refusal — the jail off among them (`judge.ts mayBriefy`) — or a throw is said where the wait was.
    if (o.dial === 'full-auto') void prTask({ ...d, unattended: true }, repo, id).then((r) => { if (!r.ok) sayPr(d, id, `not published — ${r.error}`); }, (error: unknown) => { sayPr(d, id, `not published — ${String(error)}`); });
    else {
      const kept = d.store.prOf(id);
      const at = intents.get(id);
      sayPr(d, id, droppedPublication(id, at?.intent ?? null, { kept: kept.ok && kept.value !== null, waited: at?.waited === true ? PR_DROPPED : null }));
    }
  }
  return ids;
};

/** What a waiting PR's row says when a restart dropped its wait and nothing may open it unasked. */
export const PR_DROPPED = 'its PR waited for the network when Briefy restarted';
