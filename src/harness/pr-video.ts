// **A before/after video on the PR** (row 1, step 10; the owner: "record a video of the fix and attach to the PR —
// think it wisely", then "whenever there is something runnable in the task"). Whenever the repo has an app — a page,
// or a program run in a terminal (row 5, `pr-term.ts`) — and the change touches what it runs, not only tests, docs
// or config. Once, after the checks are green, just before the
// PR opens; and again for each fix Briefy pushes to it. The same steps twice — planned on the branch, where the change
// is, and walked again on the base with no model at all, so the "before" is the very clicks of the "after" on the code
// before it and stops where that code cannot follow — recorded from the goal's own background tab in the "Briefy"
// group, page only, and attached with
// `gh … --attach` (gh ≥ 2.99). Never committed; never faked: the branch side must reach the change, the two
// sides must end on different pictures, and a run that fails leaves no video and says why.
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeSeed, goalsOn } from '../browser/goals.js';
import { createFlows, type Flows } from '../drive/flows.js';
import type { PlanStep } from '../drive/plan.js';
import { backendFor, type Backend } from '../browser/backend.js';
import { log } from '../core/log.js';
import type { DriveDeps, Outcome } from '../drive/drive.js';
import { driveInSession, type WorkerDrive } from '../drive/worker.js';
import type { BrowserAccess } from '../workers/browser-tool.js';
import type { Capability } from '../workers/adapter.js';
import { err, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { Front } from './front.js';
import type { Once, Zoom } from './answerer.js';
import { secretIn } from './floors.js';
import type { Gh } from './gh.js';
import { mayBriefy } from './judge.js';
import { freePort } from '../workers/env.js';
import { APP_EXITED, appOf, startApp, type WebApp } from './pr-app.js';
import { inTerminal, type Walking } from './pr-term.js';
import { videoBlock } from './pr-body.js';
import { encode, hasFfmpeg, inTime, recorder, type Reel } from './pr-film.js';
import { stepShown } from './pr-captions.js';
import { git } from './results.js';
import { checkoutAt } from './throwaway.js';
import { showsOf, shownWords, type Demo } from './pr-demo.js';
import { walkOn } from './pr-walk.js';
import { taskRows } from '../memory/store.js';

/** What never changes what an app shows: tests, CI, lock files, the licence, the root's own notes and dotfiles.
 *  Everything else counts — a `.ts` the page reads as much as a `.tsx`; where it shows nothing, the two sides end
 *  on the same picture and there is no video. */
const NOT_RUN = /(?:^|\/)(?:__tests__|__mocks__|tests?|spec|e2e|\.github|\.husky|\.vscode|\.storybook)\/|\.(?:test|spec|stories)\.[^/]+$|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|LICEN[CS]E[^/]*)$|^[^/]+\.(?:md|txt)$|^\.[^/]+$/u;
export const runs = (path: string): boolean => path !== '' && !NOT_RUN.test(path);

/** `gh version 2.96.0 (…)` → whether it attaches. The first `gh` whose `pr create|edit|comment` takes `--attach`
 *  is 2.99 (2026-09-01). */
const ATTACH_MAJOR = 2;
const ATTACH_MINOR = 99;
export const ghAttaches = (version: string): boolean => {
  const [major = 0, minor = 0] = (/gh version (\d+)\.(\d+)/u.exec(version) ?? []).slice(1).map(Number);
  return major > ATTACH_MAJOR || (major === ATTACH_MAJOR && minor >= ATTACH_MINOR);
};

/** One side's whole walk, the planner's turn included. Past it every call is refused and the side has no film. */
const WALK_MS = 90_000;
const MS_PER_S = 1000;
const USD_DECIMALS = 2;
const SHORT = 8;
const LATE = 'the film ran out of time';
/** Whose tab the film walks in: the goal's, or the terminal's page. */
/** Each film its own tab: one name for every film, two PRs filmed at once shared a tab, and the first to finish shut
 *  the other's — "tab 2 is not one of Briefy's" (proof run 7, 2026-09-26). */
export const callerOf = (): string => `video-${randomUUID().slice(0, SHORT_ID)}`;
const SHORT_ID = 8;

/** The planner's doors (the front's sealed one, the ladder's cheapest, the eye's zoom) and the browser the goal
 *  runs in — the daemon's pick unless a caller hands one. */
export type FilmDeps = { readonly store: Store; readonly repo: string; readonly cwd: string; readonly gh: Gh; readonly doors: { readonly once: Once; readonly cheap: Once; readonly zoom: Zoom | null }; readonly link?: () => Backend | null; readonly ownCalls?: () => boolean; readonly worker?: FilmSession };

/** A lease the caller already holds, with its established tool transport and permission channels. `turn` must
 *  stop on the film's deadline, using the worker's existing send/interrupt mechanism. No pool is opened here. */
export type FilmSession = {
  readonly access: Pick<BrowserAccess, 'worker'>;
  readonly capability: Pick<Capability, 'id' | 'hostsTools' | 'roomOnly'>;
  readonly turn: (input: string, signal: AbortSignal) => Promise<Result<void, string>>;
  readonly permissions: (signal: AbortSignal) => Pick<DriveDeps, 'profile' | 'card' | 'question'>;
};

type BoundSession = Pick<FilmSession, 'turn' | 'permissions'> & { readonly drive: WorkerDrive };
const NO_SESSION = 'cannot film in this worker session: screenshots and drive continuations are unavailable; no film ran';
const filmTools = (c: FilmSession['capability']): boolean => c.hostsTools === true || c.id === 'codex' || c.id === 'codex-native';

/** The same preflight before a pool claim and before a recorder opens. */
export const filmRefusal = (capability: FilmSession['capability']): string | null => {
  if (capability.roomOnly === true) return `cannot film in ${capability.id}: this CLI is yours to drive in a room and cannot take an autonomous film job; no film ran`;
  return filmTools(capability) ? null : `cannot film in ${capability.id}: its tool loop cannot receive screenshots and answer drive continuations; use a worker CLI with those tools; no film ran`;
};

/** Only the existing MCP and file-relay task workers can take an autonomous film turn. A room-only CLI belongs
 *  to its person; a raw tool loop cannot read the inline images or resume the drive. Refuse before recording. */
const sessionFor = (d: FilmDeps): Result<BoundSession | null, string> => {
  if (d.ownCalls?.() !== true) return ok(null);
  if (d.worker === undefined) return err(NO_SESSION);
  const { access, capability, ...session } = d.worker;
  const refused = filmRefusal(capability);
  if (refused !== null) return err(refused);
  const drive = access.worker?.() ?? null;
  return drive === null ? err(NO_SESSION) : ok({ ...session, drive });
};

/** The doors a front lends the film. */
export const doorsOf = (front: Front): FilmDeps['doors'] => ({ once: front.goal.plan, cheap: front.goal.quick, zoom: front.zoom });
/** `attach`: the `--attach` flags. `section`: the body's before/after, naming each file where its player goes —
 *  `gh` swaps the path for the upload — under the words saying which side is which, since a video takes no alt
 *  text. `drop`: the files gone once GitHub has them — a video is never kept, and never committed. */
type Film = { readonly attach: readonly string[]; readonly section: string; readonly line: string; readonly drop: () => Promise<void> };
/** Why nothing is filmed, or '' when it can be. */
export type Filmer = { readonly why: (branch: string, base: string) => Promise<string>; readonly take: (w: { readonly id: string; readonly branch: string; readonly base: string; readonly line: string }) => Promise<Result<Film, string>> };

/** The after side did not reach the change: what a film is refused for, and what `take` films again, reached. */
const NOT_SHOWN = 'after: the change could not be shown';
const notShown = (why: string): string => `${NOT_SHOWN} — ${why === '' ? 'the goal did not finish' : why}`;

type Walked = { readonly usd: number; readonly done: boolean; readonly why: string; readonly reel: Reel };
type FilmWalk = Walking & { readonly zoom: Zoom | null; readonly caller: string };
type FilmRun = Pick<FilmWalk, 'link' | 'late' | 'caller' | 'stepping'> & { readonly keptOnly: boolean; readonly session: BoundSession | null };

/** The same driver, with its model doors returned to the lease's tool loop. The base still has no doors. */
const walkWith = async (d: FilmDeps, at: FilmRun, go: (w: FilmWalk) => Promise<Result<Outcome, string>>): Promise<Result<Outcome, string>> => {
  const { session, keptOnly, ...walk } = at;
  const { once, cheap, zoom } = session === null ? d.doors : keptOnly ? NO_MODEL : { once: session.drive.once, cheap: session.drive.once, zoom: session.drive.zoom };
  const timed = <A extends readonly unknown[]>(door: (...a: A) => Promise<Result<string, string>>) => (...a: A): Promise<Result<string, string>> => inTime(at.late, err(LATE), () => door(...a));
  const work = (): Promise<Result<Outcome, string>> => go({ ...walk, once: timed(once), cheap: timed(cheap), zoom: zoom === null ? null : timed(zoom), ...(session === null ? {} : { policy: { ...session.permissions(at.late), ownCalls: () => true } }) });
  const ran = session === null ? ok(await work()) : await driveInSession(session.drive, work, (input) => inTime(at.late, err(LATE), () => session.turn(input, at.late)));
  return ran.ok ? ran.value : ran;
};

/** A walk filmed, whatever it walks — a page, or a terminal's page: every picture of the recorder's tab kept in
 *  `frames`, inside `WALK_MS` — the hands and the model doors all refuse past it, so the drive ends at once rather
 *  than holding the PR open — and the tab closed after. */
export const filmed = async (d: FilmDeps, at: { readonly frames: string; readonly keptOnly: boolean }, go: (w: FilmWalk) => Promise<Result<Outcome, string>>): Promise<Result<Walked, string>> => {
  const held = sessionFor(d);
  if (!held.ok) return held;
  const session = held.value;
  const link = d.link?.() ?? backendFor({ choose: null, profile: () => 'full-auto', present: false });
  if (link === null) return err('no browser is paired');
  const late = AbortSignal.timeout(WALK_MS);
  const rec = recorder(link, at.frames, late);
  let stopping: Promise<Reel> | null = null;
  const stopRecording = (): Promise<Reel> => stopping ??= rec.stop();
  const caller = callerOf();
  const stop = (): void => session?.drive.close(LATE);
  late.addEventListener('abort', stop, { once: true });
  try {
    const walked = await walkWith(d, { ...at, link: rec.link, late, caller, stepping: rec.mark, session }, go);
    const reel = await stopRecording();
    if (late.aborted) return err(`the walk took over ${String(WALK_MS / MS_PER_S)} s`);
    if (!walked.ok) return walked;
    const secret = secretIn([walked.value.line, ...(walked.value.said ?? [])].join(' '));
    if (secret !== null) return err(`the page shows ${secret} — a secret never goes in a video`);
    return ok({ usd: walked.value.cost.usd, done: walked.value.done, why: walked.value.why, reel });
  } finally {
    late.removeEventListener('abort', stop);
    try {
      await stopRecording();
    } finally {
      await link.ask({ type: 'close', caller });
    }
  }
};

type Side = { readonly ref: string; readonly name: string; readonly line: string; readonly dir: string; readonly ffmpeg: boolean; readonly port: number; /** Walked to use the change, or only to reach it. */ readonly use: boolean; /** What to show, and the words to name. */ readonly demo: Demo; /** The film's own flows (`filmFlows`). */ readonly flows: Flows; /** The base side: the branch side's kept steps and nothing else. */ readonly keptOnly: boolean };
type Shot = { readonly file: string; readonly usd: number; readonly done: boolean; readonly why: string; readonly end: string; /** Distinct pictures the walk left. */ readonly moves: number };

/** A web app's side: served from the checkout, walked in its tab, stopped. */
/** An app that exits before it answers is started once more on a port of its own (proof runs 13 and 15): both sides
 *  take turns on one port, and a dev server that insists on its port exits when the side before still holds it. */
const upOn = async (dir: string, app: WebApp, port: number): ReturnType<typeof startApp> => {
  const up = await startApp(dir, app, port);
  return up.ok || !up.error.startsWith(APP_EXITED) ? up : startApp(dir, app, await freePort());
};

const onPage = async (d: FilmDeps, dir: string, app: WebApp, at: Side & { readonly frames: string }): Promise<Result<Walked, string>> => {
  const up = await upOn(dir, app, at.port);
  if (!up.ok) return up;
  // Reached first, then used from the page it reached (`pr-walk.ts`): the clicks are planned on the page they are for.
  try {
    return await filmed(d, at, (w) => walkOn(goalsOn({ ...storeSeed(d.store, d.repo, Date.now()), ...w, flows: at.flows, ...(at.keptOnly ? { keptOnly: true } : {}), sites: null, workflows: null, profile: () => 'full-auto', mode: 'browse', card: () => Promise.resolve(true), question: () => Promise.resolve(''), log, caller: w.caller, link: () => w.link, ...w.policy }), at, up.value.url));
  } finally {
    await up.value.stop();
  }
};

/** What a film that stopped short says over its held end: where the code before parted from the branch side's
 *  steps, or where a walk that used the change stopped — the PR's own words beside its player (`followed`). */
const endingOf = (at: Pick<Side, 'keptOnly'>, w: Pick<Walked, 'done' | 'why'>): string => {
  if (w.done || w.why === '') return '';
  return at.keptOnly ? `the code before parts here: ${briefly(w.why.replace(TRIED, ''))}` : `the walk stopped here: ${briefly(w.why)}`;
};

/** The base side's doors: none. */
const refused = (): Promise<Result<string, string>> => Promise.resolve(err('the base side runs the branch side’s steps, with no model'));
const NO_MODEL: FilmDeps['doors'] = { once: refused, cheap: refused, zoom: null };

/** One side: its checkout, its app walked and recorded — a page, or a terminal's screen — and the checkout gone. */
const side = async (deps: FilmDeps, at: Side): Promise<Result<Shot, string>> => {
  // The base side runs kept steps: a model door it reached anyway — a press's look ahead — is refused, never paid.
  const d = at.keptOnly ? { ...deps, doors: NO_MODEL } : deps;
  const out = await checkoutAt(git, d.cwd, at.ref);
  if (!out.ok) return out;
  try {
    const dir = out.value.dir;
    const app = appOf(dir);
    if (app === null) return err(`${at.name}: ${NO_APP}`);
    const frames = join(at.dir, at.name);
    mkdirSync(frames, { recursive: true });
    const walked = app.kind === 'terminal' ? await filmed(d, { frames, keptOnly: at.keptOnly }, (w) => inTerminal(w, { store: d.store, repo: d.repo, dir, command: app.run, ...(app.build === undefined ? {} : { build: app.build }), line: at.line, use: at.use, demo: at.demo, flows: at.flows, keptOnly: at.keptOnly, caller: w.caller })) : await onPage(d, dir, app, { ...at, frames });
    if (!walked.ok) return err(`${at.name}: ${walked.error}`);
    const { usd, done, why, reel } = walked.value;
    const file = await encode(frames, reel, join(at.dir, at.name), { ffmpeg: at.ffmpeg, ending: endingOf(at, walked.value) });
    return file.ok ? ok({ file: file.value, usd, done, why, end: reel.end, moves: reel.stills.length }) : err(`${at.name}: ${file.error}`);
  } finally {
    await out.value.drop();
  }
};

/** A film that proves something: the branch side reached the change (the base side is the bug, and may not), and
 *  the two sides do not end on the same picture — a change that shows nothing gets no video. */
export const proves = (before: Shot, after: Shot): Result<void, string> => {
  if (!after.done) return err(notShown(after.why));
  return before.end !== '' && before.end === after.end ? err('before and after end on the same picture — the change shows nothing to film') : ok(undefined);
};

/** **The branch plans, the base follows** (the owner, 2026-10-05: "the pr video is still not the smartest part
 *  yet"). The base was walked first and planned there, on code that has no change to use: its walk hunted for a
 *  feature that is not there, paid the planner for it, and left the branch to plan a walk of its own — two films of
 *  two different walks, compared by their last pictures. Now the branch side plans, and every goal it ran to done is
 *  kept here, for this film alone — by its goal, whatever port either side's app came up on, never in the store,
 *  where a flow on `localhost:<a free port>` is no use to anyone after — and the base side runs those steps and
 *  nothing else (`DriveDeps.keptOnly`): the same clicks on the code before the change, with no model, stopping where
 *  that code cannot follow. `walked` is the branch side's steps, in the order they ran, for the PR to list. */
const FILM_SITE = 'film';
export const filmFlows = (): { readonly flows: Flows; readonly walked: () => readonly PlanStep[] } => {
  const kept = createFlows();
  const at = new Map<number, string>();
  const byGoal = new Map<string, readonly PlanStep[]>();
  const ours = <K extends { readonly origin: string }>(k: K): K => ({ ...k, origin: FILM_SITE });
  /** A kept address on the other side's app, said on this one's. */
  const moved = (steps: readonly PlanStep[], from: string, to: string): readonly PlanStep[] => (from === to ? steps : steps.map((x) => (x.step === 'navigate' && x.url.startsWith(from) ? { ...x, url: `${to}${x.url.slice(from.length)}` } : x)));
  return {
    flows: {
      get: (k) => {
        const row = kept.get(ours(k));
        return row === null ? null : { ...row, steps: moved(row.steps, at.get(row.id) ?? k.origin, k.origin) };
      },
      everywhere: (k) => kept.everywhere(ours(k)),
      onSite: (hands) => kept.onSite(hands, FILM_SITE),
      put: (k, flow) => {
        const id = kept.put(ours(k), flow);
        at.set(id, k.origin);
        if (!byGoal.has(k.goal)) byGoal.set(k.goal, flow.steps);
        return id;
      },
      ran: kept.ran,
      drop: kept.drop,
      module: kept.module,
    },
    walked: () => [...byGoal.values()].flat(),
  };
};

/** What a side says when its checkout has nothing to run — the one refusal a first PR's base always gives. */
const NO_APP = 'no app to run';

/** The film's sides: the before, or why it is not there — `''` when it is — the after, where a walk that used the
 *  change stopped short of the end — `''` when it did not — and the branch side's steps, which the base side ran. */
type Pair = { readonly before: Shot | null; readonly missing: string; readonly after: Shot; readonly stopped: string; readonly walked: readonly PlanStep[] };

/** **A walk that used the change and stopped late is still a film of it** (proof run 13): PR #5's walk typed a search,
 *  picked a role and paged, then stopped at step 12 on a header it named by the wrong role — and the reach-only
 *  retake threw all of it away. At this many distinct pictures the change was used on camera; the PR says where the
 *  walk stopped. */
const USED_MOVES = 4;
const usedShort = (s: Shot, w: { readonly use: boolean }): boolean => w.use && !s.done && s.moves >= USED_MOVES;

/** A walk's reason, as one short sentence in the PR: a validator's paragraph is the log's, not the reviewer's. Its
 *  trailing stops and blanks go from the first of them: tried from each, a run of them cost its square (row 41). */
const WHY_CHARS = 100;
const briefly = (why: string): string => {
  const first = (why.split(/(?<=[.!?])\s/u)[0] ?? why).replace(/(?<![.\s])[.\s]+$/u, '');
  return first.length <= WHY_CHARS ? first : `${first.slice(0, WHY_CHARS).replace(/(?<!\s)\s+\S*$/u, '')}…`;
};

/** Both sides on one port, the branch first — it plans, the base runs its steps — and the pair only where it proves
 *  the change; a branch side that could not show it is followed by no base walk nobody would see. **A base with no
 *  app yet** — the first PR of a new repo, whose base is an empty `main` (2026-09-25) — has no "before" to film, and
 *  **a base whose app would not start** is no reason to show nothing (proof run 13: "before: the app exited (1)" cost
 *  PR #2 its video): the "after" alone is the video, it still has to reach the change, and the PR says why the
 *  before is missing. */
type Sides = { readonly base: string; readonly branch: string; readonly line: string; readonly dir: string; readonly ffmpeg: boolean; readonly port: number; readonly use: boolean; readonly demo: Demo; readonly flows: Flows; readonly walked: () => readonly PlanStep[] };
const sides = async (d: FilmDeps, w: Sides): Promise<Result<Pair, string>> => {
  const at = { line: w.line, dir: w.dir, ffmpeg: w.ffmpeg, port: w.port, use: w.use, demo: w.demo, flows: w.flows };
  const after = await side(d, { ...at, ref: w.branch, name: 'after', keptOnly: false });
  if (!after.ok) return after;
  const stopped = usedShort(after.value, w) ? after.value.why : '';
  const judged = stopped === '' ? after.value : { ...after.value, done: true };
  if (!judged.done) return err(notShown(after.value.why));
  const walked = w.walked();
  const before = await side(d, { ...at, ref: w.base, name: 'before', keptOnly: true });
  if (!before.ok) return ok({ before: null, missing: before.error.endsWith(NO_APP) ? 'had no app to run yet' : `could not be filmed — ${before.error.replace(/^before: /u, '')}`, after: after.value, stopped, walked });
  const proved = proves(before.value, judged);
  return proved.ok ? ok({ before: before.value, missing: '', after: after.value, stopped, walked }) : proved;
};

/** Both sides used — and where the after side could not be used on camera, both again only reaching the change, with
 *  the line that says so: a page reached is not a feature shown. Each try in a folder of its own, so no picture of the
 *  first is linked into the second. */
const pairOf = async (d: FilmDeps, at: Omit<Sides, 'dir' | 'use' | 'flows' | 'walked'>, dir: string): Promise<{ readonly shots: Result<Pair, string>; readonly only: readonly string[] }> => {
  // One film's flows for both tries: the reach the first kept, the retake runs with no planner turn.
  const film = filmFlows();
  const used = await sides(d, { ...at, ...film, dir: join(dir, 'used'), use: true });
  if (used.ok) return { shots: used, only: used.value.stopped === '' ? [] : [`_Shows the change in use; the walk stopped: ${briefly(used.value.stopped)}._`] };
  if (!used.error.startsWith(NOT_SHOWN)) return { shots: used, only: [] };
  const why = used.error.slice(NOT_SHOWN.length).replace(/^ — /u, '');
  return { shots: await sides(d, { ...at, ...film, dir: join(dir, 'reached'), use: false }), only: [`_Shows where the change is; it could not be used on camera: ${briefly(why)}._`] };
};

/** **Where the change lives, by its address** (proof run 10, 2026-09-26): an Orders page nobody linked yet was a page
 *  the film's browser could not find — "no Orders link exists in this app's nav" — and two PRs went out with no video.
 *  The routes the change adds or links, read off its own diff, are handed to the walk: a page no link leads to is
 *  opened by its address. The blanks around a brace are read once (row 41): around a brace that was not there, they
 *  were traded between two runs, the square of them. */
const ROUTE = /\b(?:path|to|href)\s*[:=]\s*(?:\{\s*)?['"`](\/[\w\-/]{1,40})['"`]/gu;
const ROUTES_SHOWN = 5;
export const routesOf = (diff: string): readonly string[] =>
  [...new Set(diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).flatMap((l) => [...l.matchAll(ROUTE)].map((m) => m[1] ?? '')).filter((r) => r.length > 1))].slice(0, ROUTES_SHOWN);
/** The change's own diff, once: the routes it adds for the walk to open, and the words it puts on a screen. */
const diffOf = async (cwd: string, w: { readonly base: string; readonly branch: string }): Promise<string> => {
  const diff = await git(cwd, ['diff', '-U0', `${w.base}...${w.branch}`]);
  return diff.ok ? diff.value : '';
};
const withRoutes = (line: string, routes: readonly string[]): string => (routes.length === 0 ? line : `${line} — the change adds or links ${routes.join(', ')}: where no link on the page leads there, open the address itself`);

/** **What the base did with the branch's steps**, said beside its player: they ran through, or where it parted from
 *  them — the step it could not take, or the check that did not hold, and what the screen said — with a stop's own
 *  count of what it tried and how long left off. */
const TRIED = /\s—\stried .* in \d+ s$/u;
export const followed = (b: Pick<Shot, 'done' | 'why'>): string => (b.done || b.why === '' ? ' · the same steps' : ` · the same steps — the code before parts at: ${briefly(b.why.replace(TRIED, ''))}`);

/** **The steps filmed**, under the players: what a reviewer would click to check it by hand. A wait is the page's
 *  time, not a step anyone takes, and a step said twice running — the use checking what the reach just checked — is
 *  said once; an address is said by its path, since its port was the film's. Left out whole where one of them carries
 *  a secret. */
const STEPS_SHOWN = 12;
export const stepsBlock = (steps: readonly PlanStep[], o: { readonly onBase: boolean }): readonly string[] => {
  const shown = steps.filter((x) => x.step !== 'wait').map(stepShown).filter((x, i, all) => x !== all[i - 1]).slice(0, STEPS_SHOWN);
  if (shown.length === 0 || secretIn(shown.join(' ')) !== null) return [];
  const list = shown.map((x, i) => `${String(i + 1)}. \`${x.replaceAll('`', "'")}\``).join('\n');
  return [`<details><summary>The steps filmed${o.onBase ? ' — planned on the branch, run as they are on the base' : ''}</summary>`, list, '</details>'];
};

const named = (ref: string): string => (/^[0-9a-f]{40}$/u.test(ref) ? ref.slice(0, SHORT) : ref);
/** A player on a line of its own: `gh` turns the reference into one only when nothing else shares its paragraph. */
const shown = (file: string, label: string): string => (file.endsWith('.mp4') ? `![](${file})` : `![${label}](${file})`);

/** **Is there an app on the branch?** Asked of the owner's checkout first — cheap, and right once its `main` has the
 *  app — then of a throwaway checkout of the branch itself: the owner's checkout sat on an empty first commit on
 *  2026-09-25, and the answer read off it was "nothing to see" for a branch that was a whole dashboard. */
const appOnBranch = async (cwd: string, branch: string): Promise<boolean> => {
  if (appOf(cwd) !== null) return true;
  const out = await checkoutAt(git, cwd, branch);
  if (!out.ok) return false;
  try {
    return appOf(out.value.dir) !== null;
  } finally {
    await out.value.drop();
  }
};

export const filmer = (d: FilmDeps): Filmer => ({
  why: async (branch, base) => {
    const changed = await git(d.cwd, ['diff', '--name-only', `${base}...${branch}`]);
    if (!changed.ok || !changed.value.split('\n').some((p) => runs(p.trim()))) return 'nothing to see: the change touches only tests, docs or config';
    if (!(await appOnBranch(d.cwd, branch))) return 'nothing to see: this repo declares no app and ships no program or dev server';
    const version = await d.gh(d.cwd, ['--version']);
    if (!version.ok || !ghAttaches(version.value)) return 'update gh to attach videos (2.99 or later)';
    // Worded so a rule names it either way — "never attach videos", "don't attach a video".
    const allowed = await mayBriefy({ store: d.store }, 'attach', `a video — before/after videos — to the pull request for ${named(branch)}`);
    return allowed.ok ? '' : allowed.error;
  },
  take: async (w) => {
    const session = sessionFor(d);
    if (!session.ok) return session;
    const dir = await mkdtemp(join(tmpdir(), 'briefy-video-'));
    const drop = (): Promise<void> => rm(dir, { recursive: true, force: true });
    const ffmpeg = await hasFfmpeg();
    const diff = await diffOf(d.cwd, w);
    const demo = { shows: showsOf(taskRows(d.store).find((r) => r.id === w.id)?.brief ?? ''), ...shownWords(diff, runs) };
    const at = { ...w, line: withRoutes(w.line, routesOf(diff)), ffmpeg, port: await freePort(), demo };
    const { shots, only } = await pairOf({ ...d, ownCalls: () => session.value !== null }, at, dir);
    if (!shots.ok) {
      await drop();
      return shots;
    }
    const { before: b, missing, after: a, walked } = shots.value;
    const usd = `$${((b?.usd ?? 0) + a.usd).toFixed(USD_DECIMALS)}`;
    if (b === null) {
      const section = videoBlock(['### After', ...only, `**Before** — \`${named(w.base)}\` ${missing}`, `**After** — \`${named(w.branch)}\``, shown(a.file, 'After'), ...stepsBlock(walked, { onBase: false })]);
      return ok({ attach: ['--attach', a.file], section, line: `${ffmpeg ? 'after video' : 'after pictures (no ffmpeg here)'} — the base ${missing} · ${usd}`, drop });
    }
    const section = videoBlock(['### Before / after', ...only, `**Before** — \`${named(w.base)}\`${followed(b)}`, shown(b.file, 'Before'), `**After** — \`${named(w.branch)}\``, shown(a.file, 'After'), ...stepsBlock(walked, { onBase: true })]);
    return ok({ attach: ['--attach', b.file, '--attach', a.file], section, line: `${ffmpeg ? 'before/after video' : 'before/after pictures (no ffmpeg here)'} · ${usd}`, drop });
  },
});

/** One per repo, set by the boot that has a front: what `/pr`, full-auto and a fix's push film with — none while PR films are off (`on`). */
const filmers = new Map<string, { readonly film: Filmer; readonly on: () => boolean }>();
export const keepFilmer = (repo: string, film: Filmer, on: () => boolean = () => true): void => void filmers.set(repo, { film, on });
export const filmerFor = (repo: string): Filmer | null => (filmers.get(repo)?.on() === true ? filmers.get(repo)?.film ?? null : null);
