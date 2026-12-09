import { cachedPublicationReviewHold, publicationReviewBasis, reviewRecordBasis } from './clean-review-record.js';
// Initial publication retains its exact inputs before dispatch. An uncertain create is read back, never repeated.
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { repoKey } from '../core/same-path.js';
import type { Store, PrRow, TaskRow } from '../memory/store.js';
import { taskRequest } from '../memory/task-completion.js';
import { goalDelivery } from '../memory/goal-completion.js';
import { git } from './results.js';
import type { Gh } from './gh.js';
import { ruleInto } from './lands-on.js';
import { publicationEvidence, publicationBody } from './pr-publication-evidence.js';
import { originPlace, pushUnresolved } from './pr-publication-remote.js';
export { publicationUnresolved } from './pr-publication-remote.js';
import { PR_WAITS } from './pr-offline.js';

const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
const PUBLICATION = 'pr-publication';
const DETAIL = 'PR publication intent recorded.';
const sha = z.string().regex(/^[0-9a-f]{40,64}$/u);
const remote = z.object({ nameWithOwner: z.string().regex(/^[\w.-]+\/[\w.-]+$/u), url: z.url() });
const localLanding = z.object({ branchBase: z.string(), checkout: z.string() });
const shape = z.object({ kind: z.literal(PUBLICATION), id: z.uuid(), workId: z.string().min(1), workAt: z.number().int().nonnegative(), request: z.string().min(1), brief: z.string(), summary: z.string(), repo: z.string(), transport: z.string(), target: z.string(), head: z.string(), base: z.string(), landing: localLanding.extend({ row: z.string().nullable(), rule: z.string().nullable() }), sha, state: z.enum(['planned', 'pushing', 'pushed', 'creating', 'confirmed']), body: z.string().optional(), title: z.string().optional(), attach: z.array(z.string()).optional(), evidence: z.string().optional(), evidenceDisposition: z.enum(['passing', 'accepted', 'ungated']).optional(), control: z.string().optional(), published: z.object({ number: z.number().int().positive(), url: z.string() }).optional(), merge: z.object({ number: z.number().int().positive(), url: z.string(), prior: z.string(), baseSha: sha, mergedSha: sha.optional(), publication: z.string() }).optional(), update: z.object({ number: z.number().int().positive(), url: z.string(), prior: z.string(), remoteBody: z.string() }).optional() });
export type PublicationIntent = z.infer<typeof shape>;
type Deps = { readonly store: Store; readonly bus: Pick<EventBus, 'inject'> };
const keyOf = (workId: string): string => `${PUBLICATION}:${workId}`;
export { publicationMarker, findPublication, observeCreated, type PublishedPr } from './pr-publication-remote.js';

export const publicationRequest = (store: Store, id: string): Result<string, Error> => {
  if (!id.startsWith('g')) return taskRequest(store, id);
  return attempt(() => { const row = store.goal(id); if (!row.ok) throw row.error; if (row.value === null) throw new Error('publication goal is missing'); return goalDelivery(store, row.value); });
};
const sameRepository = (durable: string | null, caller: string): void => {
  if (durable === null || repoKey(durable) !== repoKey(caller)) throw new Error('publication caller does not match the durable repository');
};
type Words = { readonly at: number; readonly brief: string; readonly summary: string; readonly branch: string | null; readonly landing: string | null; readonly rule: string | null };
const publicationWords = (store: Store, id: string, repo: string): Result<Words, Error> => attempt(() => {
  const rules = store.byKind('rule', repo); if (!rules.ok) throw rules.error;
  const read = id.startsWith('g') ? store.goal(id) : store.task(id);
  if (!read.ok) throw read.error;
  if (read.value === null) throw new Error('publication work is missing');
  const row = read.value;
  sameRepository(row.repo, repo);
  return { at: row.at, brief: 'brief' in row ? row.brief : row.line, summary: row.summary, branch: row.branch, landing: 'landsOn' in row ? row.landsOn : null, rule: ruleInto(store, repo) };
});
const publicationInputs = (store: Store, id: string, repo: string): { readonly request: string; readonly words: Words } => {
  const request = publicationRequest(store, id), words = publicationWords(store, id, repo);
  if (!request.ok) throw request.error;
  if (!words.ok) throw words.error;
  return { request: request.value, words: words.value };
};
export const readPublication = (store: Store, repo: string, workId: string): Result<PublicationIntent | null, Error> => attempt(() => {
  const read = store.findReceipt(keyOf(workId));
  if (!read.ok) throw read.error;
  if (read.value === null) return null;
  const intent = shape.parse(JSON.parse(read.value.body));
  if (read.value.name !== PUBLICATION || intent.workId !== workId || intent.repo !== repoKey(repo)) throw new Error('invalid PR publication intent');
  return intent;
});
const matchesWords = (request: string, words: Words, intent: PublicationIntent): void => {
  if (words.at !== intent.workAt) throw new Error('the work creation record changed; reconcile its earlier publication');
  if (request !== intent.request || words.brief !== intent.brief || words.summary !== intent.summary) throw new Error('the publication request changed');
  if (words.branch !== intent.head || words.landing !== intent.landing.row || words.rule !== intent.landing.rule) throw new Error('the publication landing inputs changed');
};
/** A completed replay reads committed progress; the transition to confirmed still owns the prior CAS. */
const alreadyConfirmed = (store: Store, intent: PublicationIntent): boolean => {
  if (intent.state !== 'confirmed') return false;
  const saved = readPublication(store, intent.repo, intent.workId);
  if (!saved.ok) throw saved.error;
  return JSON.stringify(saved.value) === JSON.stringify(intent);
};
const matchesPr = (store: Store, intent: PublicationIntent): void => {
  const target = intent.merge ?? intent.update;
  if (target === undefined) return;
  if (alreadyConfirmed(store, intent)) return;
  const current = store.prOf(intent.workId);
  if (!current.ok) throw current.error;
  if (current.value === null || publicationPrSnapshot(current.value) !== target.prior) throw new Error('PR progress changed during publication; its current state was preserved');
};
export const publicationWorkCurrent = (store: Store, intent: PublicationIntent): Result<void, Error> => attempt(() => {
  const { request, words } = publicationInputs(store, intent.workId, intent.repo);
  matchesWords(request, words, intent);
  if (intent.control !== publicationControl(store, intent.workId, { head: intent.sha, evidence: intent.evidence })) throw new Error('publication ownership or stop state changed; reconcile legacy attempts before retrying');
  const evidence = publicationEvidence(store, intent.workId, intent.sha);
  if (!evidence.ok) throw evidence.error;
  if (evidence.value.key !== intent.evidence || evidence.value.disposition !== intent.evidenceDisposition) throw new Error('captured publication completion evidence is missing or changed; verify this work again before publishing');
});
const matchesRequest = (store: Store, intent: PublicationIntent): Result<void, Error> => attempt(() => {
  const work = publicationWorkCurrent(store, intent);
  if (!work.ok) throw work.error;
  matchesPr(store, intent);
});
export const publicationBinding = (store: Store, repo: string, pr: PrRow): Result<string, Error> => attempt(() => {
  const request = publicationRequest(store, pr.workId), words = publicationWords(store, pr.workId, repo), evidence = publicationEvidence(store, pr.workId, pr.pushed);
  if (!request.ok) throw request.error;
  if (!words.ok) throw words.error;
  if (!evidence.ok) throw evidence.error;
  return hash(JSON.stringify([request.value, words.value, evidence.value, publicationControl(store, pr.workId, { head: pr.pushed, evidence: evidence.value.key }), publicationPrSnapshot(pr)]));
});
const publicationPrSnapshot = (pr: PrRow): string => hash(JSON.stringify(pr));
const taskControl = (store: Store, row: TaskRow): string => hash(JSON.stringify([row.state, row.ownerRevision ?? 0, row.ownerToken ?? '', row.stopRevision ?? 0, row.stopReason ?? '', reviewRecordBasis(store, row)]));
const goalControl = (store: Store, id: string): string => {
  const row = store.goal(id), crew = store.goalTasks(id);
  if (!row.ok) throw row.error;
  if (!crew.ok) throw crew.error;
  if (row.value === null) throw new Error('publication goal is missing');
  return hash(JSON.stringify([row.value.state, row.value.owner, crew.value.map((child) => [child.id, taskControl(store, child)])]));
};
const publicationControl = (store: Store, id: string, at: { readonly head: string; readonly evidence: string | undefined }): string => {
  const review = publicationReviewBasis(store, { workId: id, ...at });
  if (id.startsWith('g')) return hash(JSON.stringify([goalControl(store, id), review]));
  const row = store.task(id); if (!row.ok) throw row.error;
  if (row.value === null) throw new Error('publication task is missing');
  return hash(JSON.stringify([taskControl(store, row.value), review]));
};
type Expected = PublicationIntent['state'] | 'new' | { readonly id: string; readonly state: PublicationIntent['state'] };
const claimMatches = (prior: PublicationIntent | null, intent: PublicationIntent, expected: Expected): boolean => expected === 'new' ? prior === null : prior?.id === (typeof expected === 'string' ? intent.id : expected.id) && prior.state === (typeof expected === 'string' ? expected : expected.state);
const recordPublication = (d: Deps, intent: PublicationIntent): void => {
  const key = keyOf(intent.workId);
  const kept = d.store.keepReceipt({ key, repo: intent.repo, head: intent.sha, tree: '', name: PUBLICATION, at: Date.now(), body: JSON.stringify(intent) });
  if (!kept.ok) throw kept.error;
  const event = { type: 'task.alert', taskId: intent.workId, kind: 'pr', detail: DETAIL, why: key, repo: intent.repo, at: Date.now() } as const;
  const recorded = intent.workId.startsWith('g')
    ? d.store.writeRowEvent({ kind: 'goal', id: intent.workId, patch: {} }, event, d.bus.inject)
    : d.store.writeRowEvent({ kind: 'task', id: intent.workId, patch: {} }, event, d.bus.inject);
  if (!recorded.ok) throw recorded.error;
};
export const savePublication = (d: Deps, intent: PublicationIntent, expected: Expected): Result<void, Error> => d.store.transaction(() => attempt(() => {
  shape.parse(intent);
  const current = matchesRequest(d.store, intent), prior = readPublication(d.store, intent.repo, intent.workId);
  if (!current.ok) throw current.error;
  if (!prior.ok) throw prior.error;
  if (!claimMatches(prior.value, intent, expected)) throw new Error('the publication intent changed; reconcile its existing attempt');
  recordPublication(d, intent);
}));
/** **A merge GitHub refused changed nothing**: the record it was planned over (`mergeTarget`) goes back, only while this
 *  very attempt still stands unsettled. Left `creating`, its PR was never read again (2026-11-24). */
export const restorePublication = (d: Deps, intent: PublicationIntent): Result<void, Error> => d.store.transaction(() => attempt(() => {
  const saved = readPublication(d.store, intent.repo, intent.workId);
  if (!saved.ok) throw saved.error;
  if (intent.merge === undefined || saved.value?.id !== intent.id || saved.value.state !== 'creating') throw new Error('the publication intent changed; reconcile its existing attempt');
  recordPublication(d, shape.parse(JSON.parse(intent.merge.publication)));
}));

/** Credential-bearing/query URLs are refused before they can enter a receipt or an error message. */
const safeUrl = (url: URL): boolean => ['https:', 'ssh:'].includes(url.protocol) && url.password === '' && safeUser(url) && url.search === '' && url.hash === '';
const safeUser = (url: URL): boolean => url.username === '' || (url.protocol === 'ssh:' && url.username === 'git');
const safeTransport = (value: string): boolean => {
  if (/[\r\n\0]/u.test(value) || value.startsWith('-')) return false;
  if (/^(?:\/|\.{1,2}\/)/u.test(value)) return true;
  if (/^git@[\w.-]+:[\w./-]+$/u.test(value)) return true;
  return URL.canParse(value) && safeUrl(new URL(value));
};
const publicationTransport = async (repo: string): Promise<Result<string, string>> => {
  const read = await git(repo, ['remote', 'get-url', '--push', 'origin']);
  if (!read.ok) return err(/no such remote ['"]?origin/iu.test(read.error) ? 'publication origin is missing; no push or PR create was attempted' : 'cannot read the publication origin; no publication was attempted');
  return safeTransport(read.value.trim()) ? ok(read.value.trim()) : err('publication origin is unsupported or contains private credentials/query data; no publication was attempted');
};
/** **Where origin is no GitHub repository, a pull request has no place** (the 17-job matrix, 2026-11-30: a project whose
 *  origin was a bare repo in another folder of this Mac got "cannot resolve the captured publication target", and its
 *  branch was never pushed; the plain agent pushed it). Its origin and why there is no PR: a folder on this computer,
 *  or a host that is no GitHub and that `gh` cannot find. Null where origin is on GitHub, or cannot be read. */
const hostOf = (origin: string): string => (/^git@([\w.-]+):/u.exec(origin)?.[1] ?? (URL.canParse(origin) ? new URL(origin).hostname : '')).toLowerCase();
export const notOnGithub = async (gh: Gh, repo: string): Promise<{ readonly origin: string; readonly why: string } | null> => {
  const transport = await publicationTransport(repo);
  if (!transport.ok) return null;
  const origin = transport.value;
  const place = originPlace(origin);
  // A GitHub Enterprise host is GitHub's too, and one gh cannot reach now may be offline (`pr-offline.ts`).
  if (place === 'github') return null;
  const found = await gh(repo, ['repo', 'view', origin, '--json', 'nameWithOwner,url']);
  if (found.ok) return null;
  return { origin, why: place === 'folder' ? 'origin is a folder on this computer, not a GitHub repository' : `origin is on ${hostOf(origin)}, not on GitHub` };
};
const targetIdentity = (text: string): string => {
  const value = remote.parse(JSON.parse(text)), url = new URL(value.url);
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname.replace(/^\//u, '').replace(/\/$/u, '').toLowerCase() !== value.nameWithOwner.toLowerCase()) throw new Error('GitHub returned an ambiguous publication target');
  return `${url.host.toLowerCase()}/${value.nameWithOwner}`;
};
type InitialArgs = { readonly workId: string; readonly branch: string; readonly head: string; readonly base: string; readonly merge?: { readonly pr: PrRow; readonly baseSha: string; readonly binding: string }; readonly update?: { readonly pr: PrRow; readonly body: (words: { readonly brief: string; readonly summary: string }) => string; readonly remoteBody: string } };
const updateTarget = (repo: string, at: InitialArgs, target: string): PublicationIntent['update'] => {
  const update = at.update;
  if (update === undefined) return undefined;
  const pr = update.pr;
  if (repoKey(pr.repo) !== repoKey(repo) || pr.branch !== at.head || pr.base !== at.base || pr.url !== `https://${target}/pull/${String(pr.number)}`) throw new Error('recorded PR repository or refs differ from the publication target');
  return { number: pr.number, url: pr.url, prior: publicationPrSnapshot(pr), remoteBody: update.remoteBody };
};
const checkMergeBinding = (store: Store, repo: string, merge: InitialArgs['merge']): void => {
  if (merge === undefined) return;
  const binding = publicationBinding(store, repo, merge.pr);
  if (!binding.ok) throw binding.error;
  if (binding.value !== merge.binding) throw new Error('merge request or control changed while approval/checks were in flight');
};
const mergeTarget = (at: NonNullable<InitialArgs['merge']>, target: string, head: string, prior: PublicationIntent | null): NonNullable<PublicationIntent['merge']> => {
  if (at.pr.url !== `https://${target}/pull/${String(at.pr.number)}` || at.pr.pushed !== head) throw new Error('merge target or artifact changed');
  return { number: at.pr.number, url: at.pr.url, prior: publicationPrSnapshot(at.pr), baseSha: at.baseSha, publication: JSON.stringify(prior) };
};
const readLocalLanding = async (repo: string, head: string): Promise<Result<z.infer<typeof localLanding>, string>> => {
  const branch = await git(repo, ['config', '--default', '', '--get', `branch.${head}.base`]);
  const checkout = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return !branch.ok || !checkout.ok ? err('cannot read current publication landing inputs') : ok({ branchBase: branch.value.trim(), checkout: checkout.value.trim() });
};
const preparePublication = async (gh: Gh, repo: string, at: InitialArgs) => {
  const transport = await publicationTransport(repo);
  if (!transport.ok) return transport;
  const identity = await gh(repo, ['repo', 'view', transport.value, '--json', 'nameWithOwner,url']);
  if (!identity.ok) return err('cannot resolve the captured publication target');
  const target = attempt(() => targetIdentity(identity.value));
  if (!target.ok) return err(target.error.message);
  const ref = await git(repo, ['check-ref-format', `refs/heads/${at.head}`]);
  if (!ref.ok) return err('the publication head ref is invalid');
  const tip = await git(repo, ['rev-parse', '--verify', '--end-of-options', `${at.branch}^{commit}`]);
  if (!tip.ok) return tip;
  const landing = await readLocalLanding(repo, at.head);
  if (!landing.ok) return landing;
  return ok({ transport: hash(transport.value), target: target.value, sha: tip.value.trim(), landing: landing.value });
};

const legacyWait = (store: Store, workId: string): Result<void, string> => {
  const task = workId.startsWith('g') ? ok(null) : store.task(workId);
  if (!task.ok) return err(task.error.message);
  return task.value?.lastAction === PR_WAITS ? err('legacy PR publication has no saved intent; reconcile its existing outcome before retrying') : ok(undefined);
};
/** A `planned` intent dispatched nothing: a steered request or a moved branch plans it again under the same identity.
 *  Every later state has a push or a create behind it and is only ever read back. */
const stalePlan = async (store: Store, repo: string, prior: PublicationIntent, at: InitialArgs): Promise<boolean> => {
  if (prior.state !== 'planned') return false;
  if (!store.transaction(() => matchesRequest(store, prior)).ok) return true;
  const tip = await git(repo, ['rev-parse', '--verify', '--end-of-options', `${at.branch}^{commit}`]);
  return tip.ok && tip.value.trim() !== prior.sha;
};
/** The saved intent this call must keep, or null where a new plan is due. */
const heldPlan = async (store: Store, repo: string, prior: PublicationIntent | null, at: InitialArgs): Promise<Result<PublicationIntent, string> | null> => {
  if (prior === null || await stalePlan(store, repo, prior, at)) return null;
  if ((at.update !== undefined || at.merge !== undefined) && prior.state === 'confirmed') return null;
  return prior.state === 'confirmed' ? err('this initial publication is already confirmed; reconcile its existing PR instead of creating another') : ok(prior);
};
const nextPublicationId = (prior: PublicationIntent | null): string => prior?.state === 'confirmed' ? randomUUID() : prior?.id ?? randomUUID();
export const planPublication = async (d: Deps, gh: Gh, repo: string, at: InitialArgs): Promise<Result<PublicationIntent, string>> => {
  const prior = readPublication(d.store, repo, at.workId);
  if (!prior.ok) return err(prior.error.message);
  const held = await heldPlan(d.store, repo, prior.value, at);
  if (held !== null) return held;
  const bound = publicationWords(d.store, at.workId, repo);
  if (!bound.ok) return err(bound.error.message);
  const legacy = legacyWait(d.store, at.workId);
  if (!legacy.ok) return legacy;
  const input = await preparePublication(gh, repo, at);
  if (!input.ok) return input;
  const planned = d.store.transaction(() => attempt(() => {
    const { request, words } = publicationInputs(d.store, at.workId, repo);
    checkMergeBinding(d.store, repo, at.merge);
    const evidence = publicationEvidence(d.store, at.workId, input.value.sha);
    if (!evidence.ok) throw evidence.error;
    if (words.branch !== at.head) throw new Error('the publication head ref changed');
    const update = updateTarget(repo, at, input.value.target);
    const merge = at.merge === undefined ? undefined : mergeTarget(at.merge, input.value.target, input.value.sha, prior.value);
    const proof = { evidence: evidence.value.key, evidenceDisposition: evidence.value.disposition };
    const intent: PublicationIntent = { kind: PUBLICATION, id: nextPublicationId(prior.value), workId: at.workId, workAt: words.at, request, brief: words.brief, summary: words.summary, repo: repoKey(repo), transport: input.value.transport, target: input.value.target, head: at.head, base: at.base, sha: input.value.sha, landing: { ...input.value.landing, row: words.landing, rule: words.rule }, state: 'planned', control: publicationControl(d.store, at.workId, { head: input.value.sha, evidence: evidence.value.key }), ...proof, ...(merge === undefined ? {} : { merge }), ...(at.update === undefined ? {} : { body: publicationBody(d.store, at.update.body(words), proof), update }) };
    const expected: Expected = prior.value === null ? 'new' : { id: prior.value.id, state: prior.value.state };
    const saved = savePublication(d, intent, expected);
    if (!saved.ok) throw saved.error;
    return intent;
  }));
  return planned.ok ? planned : err(`could not save PR publication intent: ${planned.error.message}`);
};
const remoteArtifact = async (repo: string, transport: string, intent: PublicationIntent): Promise<Result<void, string>> => {
  if (intent.state === 'planned' || intent.state === 'pushing') return ok(undefined);
  const found = await git(repo, ['ls-remote', '--refs', transport, `refs/heads/${intent.head}`]);
  return found.ok && found.value.trim().split(/\s/u)[0] === intent.sha ? ok(undefined) : err('the publication remote head changed or cannot be read');
};
const sameLocalLanding = (now: z.infer<typeof localLanding>, intent: PublicationIntent): boolean => now.branchBase === intent.landing.branchBase && now.checkout === intent.landing.checkout;
export const checkPublication = async (store: Store, repo: string, intent: PublicationIntent, at: { readonly base: string; readonly branch: string }): Promise<Result<string, string>> => {
  const transport = await publicationTransport(repo);
  if (!transport.ok) return transport;
  if (hash(transport.value) !== intent.transport || at.base !== intent.base) return err('the publication target or base changed');
  const tip = await git(repo, ['rev-parse', '--verify', '--end-of-options', `${at.branch}^{commit}`]);
  if (!tip.ok || tip.value.trim() !== intent.sha) return err('the publication artifact changed');
  const local = await readLocalLanding(repo, intent.head);
  if (!local.ok) return local;
  if (!sameLocalLanding(local.value, intent)) return err('the publication landing inputs changed');
  const remote = await remoteArtifact(repo, transport.value, intent);
  if (!remote.ok) return remote;
  return finishPublicationCheck(store, repo, intent, transport.value);
};
const finishPublicationCheck = async (store: Store, repo: string, intent: PublicationIntent, transport: string): Promise<Result<string, string>> => {
  const review = intent.evidenceDisposition === 'passing' ? await cachedPublicationReviewHold(store, repo, { workId: intent.workId, head: intent.sha, evidence: intent.evidence }) : null;
  if (review !== null) return err(review);
  const read = store.transaction(() => matchesRequest(store, intent));
  return read.ok ? ok(transport) : err(read.error.message);
};
export const pushPublication = async (d: Deps, repo: string, intent: PublicationIntent, transport: string): Promise<Result<PublicationIntent, string>> => {
  if (intent.state === 'pushed' || intent.state === 'creating') return ok(intent);
  if (intent.state === 'pushing') {
    const found = await git(repo, ['ls-remote', '--refs', transport, `refs/heads/${intent.head}`]);
    if (!found.ok || found.value.trim().split(/\s/u)[0] !== intent.sha) return err(pushUnresolved(intent));
  } else {
    const saved = savePublication(d, { ...intent, state: 'pushing' }, 'planned');
    if (!saved.ok) return err(saved.error.message);
    const pushed = await git(repo, ['push', transport, `${intent.sha}:refs/heads/${intent.head}`]);
    if (!pushed.ok) return err(`push failed: ${pushed.error}`);
  }
  const next: PublicationIntent = { ...intent, state: 'pushed' };
  const saved = savePublication(d, next, 'pushing');
  return saved.ok ? ok(next) : err(saved.error.message);
};

/** Creation and update both recheck their captured intent immediately before the protected push. */
export const checkedPushPublication = async (d: Deps, repo: string, intent: PublicationIntent, check: (intent: PublicationIntent) => Promise<Result<string, string>>): Promise<Result<PublicationIntent, string>> => {
  const checked = await check(intent);
  return checked.ok ? pushPublication(d, repo, intent, checked.value) : checked;
};
