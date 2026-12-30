// The three calls a caller makes on the paired Chrome (T5, D2): `do(goal)`, `check(claim)`, `read(url)` — the
// front's tool, a raw worker's tool, a vendor worker's `briefy browser do`, and a run task's "test it" all come
// here, with what they hold: the link, the two model doors, the profile, the store's memory of a site, and who
// answers a card. A goal starts where it is told to, else at the first site the goal names; goals and reads take
// their turn on the one reader tab.
import type { Backend } from './backend.js';
import { GOAL } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import { err, ok, valuesOf, type Result } from '../core/result.js';
import { actedOn, type Acted } from '../drive/acted.js';
import { driveGoal, type Ask, type DriveDeps, type Outcome } from '../drive/drive.js';
import { flowsOn } from '../drive/flows.js';
import { talkGoal, type Conversing } from '../drive/goal.js';
import { originsIn } from '../drive/scope.js';
import type { Took } from '../drive/took.js';
import { endedSaid } from '../drive/unfinished.js';
import type { WorkerDrive } from '../drive/worker.js';
import type { LookStore } from '../memory/store-looks.js';
import { recallInContext, taskMemoryContext, type Store } from '../memory/store.js';
import type { Curator } from '../memory/curator.js';
import type { Zoom } from '../harness/answerer.js';
import { backendFor } from './backend.js';
import { ranAt, whereSaid } from './where-ran.js';
import type { EyeSeed } from './eye.js';
import { openTab, type Secrets } from './execute.js';
import { UNSENT, type Connection } from './older.js';
import { jobOn, UNTOLD, type JobTold } from './job.js';
import { keptPicture } from './pixels.js';
import type { PageCode } from './page-code.js';
import { forgetScreenshot, inTurn, keepScreenshot, landed, landedAt, readable, readPage, TURN_STOPPED, type Page } from './read.js';
import { replayOn } from './record-net.js';
import { BROWSER_GOAL, BROWSER_WORDS } from './words.js';

/** `show`: the person asked to watch it happen — the goal's tab comes to the front of their screen. `said`: the
 *  line they typed, which rules over the goal a model wrote from it (`drive.ts Ask`). */
type GoalOptions = { readonly show?: boolean; /** Read as the goal gets its turn on the tab: one called beside another hears what that one did. */ readonly earlier?: () => readonly Took[] } & Pick<Ask, 'said' | 'reads'>;
export type Goals = {
  readonly do: (goal: string, url?: string, o?: GoalOptions) => Promise<Result<Outcome, string>>;
  readonly check: (claim: string, url?: string) => Promise<Result<Outcome, string>>;
  readonly read: (url: string, from?: number) => Promise<Result<Page, string>>;
};

/** What a goal runs with: the driver's deps with the link read at the call — a process with none says so — and
 *  the mode of the task the goal serves, which decides its scope (D6). The replay (T8, rung B) is the link's. */
export type GoalDeps = Omit<DriveDeps, 'open' | 'words' | 'replay'> & {
  readonly link: () => Backend | null;
  /** Opens the conversation a goal is held in; absent, the goal is planned as before. */
  readonly converse?: WorkerDrive['converse'] | undefined;
  /** Has such a conversation check its answer before it is given. */
  readonly checksAnswer?: true;
  /** Told that a goal to be held in a conversation did not begin, as its browser's extension is too old for one. */
  readonly tooOld?: ((from: Connection) => void) | undefined;
  /** Tells the user that a call ran in Briefy's own window. Absent, its answer says so each time. */
  readonly inOwn?: (() => void) | undefined;
  readonly mode: string;
  /** Who is asking (T42): the front, a task by its id, a replay — each on a tab of its own and in a lane of its
   *  own; '' for a caller with no name, who shares the nameless tab. */
  readonly caller?: string;
  /** Where the pictures this caller's goals take are kept: a folder it can read and no other caller can. */
  readonly pictures?: string;
  /** The caller's question with options: which browser, where Briefy is connected in two, asked of the person through
   *  their own channel — the front's question, a worker's ask. Absent for a caller with nobody to ask. */
  readonly choose?: (what: string, options: readonly string[]) => Promise<string>;
  /** The eye's cloud look (T6): the sealed door with a picture — null in a process with no front. */
  readonly zoom: Zoom | null;
  /** What the eye already found on this site, so it is never looked at twice — null with no store. */
  readonly looks: LookStore | null;
  /** The store's logins (T43): read by the hand that fills a `secret` step; null with no store. */
  readonly secrets?: Secrets | null;
  /** Somebody typed the line this call serves (`backend.ts Caller`): the own window is headed for them, on any dial. */
  readonly present?: boolean;
  /** The caller's stop (Esc, its turn over): a wait for the person's browser gives up on it. */
  readonly signal?: AbortSignal;
  /** Hears a goal's presses in words before each run that makes them, and '' once the goal is done (`drive/acted.ts`). */
  readonly pressed?: (said: string) => void;
  /** Told how a goal goes, whole each time (`job.ts`). */
  readonly job?: JobTold;
  /** Told what the goal waits for where that is not its own next step: code still running, a browser that went away. */
  readonly waiting?: ((said: string) => void) | undefined;
  /** How long the worker that drives the goal took to be ready, in ms: said on the goal's line. */
  readonly borrowedMs?: number | undefined;
};

const MS_PER_S = 1000;
const NO_LINK = 'browser: no link in this process';
/** The line the planner reads when the site's login is kept (T43). */
const LOGIN_KNOWN = 'login kept: the user\'s username and password for this site are kept by Briefy — type them as secrets ({"step":"type","ref":…,"secret":"username"} / "password"), never ask for them';

/** Where a goal starts: the URL it was given, else the first site it names, else the page the caller's tab was
 *  left on — "report the URL of this page" goes on from there. */
const startOf = (goal: string, url: string | undefined, caller: string): Result<string, string> => {
  const named = url ?? originsIn(goal)[0] ?? landedAt(caller);
  return named === undefined ? err('browser: say where to start — a URL with the goal, or a site named in it; nothing is open for this caller yet') : readable(named);
};

/** What the goal is asked with beside its words. */
const toldOf = ({ said, reads, earlier }: GoalOptions): Pick<Ask, 'said' | 'reads' | 'earlier'> => ({ ...(said === undefined ? {} : { said }), ...(reads === undefined ? {} : { reads }), ...(earlier === undefined ? {} : { earlier: earlier() }) });

const dollars = (rows: readonly { readonly costUsd: number }[]): number => rows.reduce((n, r) => n + r.costUsd, 0);

/** The logins kept sealed (T43): the hand reads one at the fill, and nothing above sees it; the planner is told a
 *  login is kept — a line among what is known of the site — and an ask for one is the daemon's. */
const loginSeed = (store: Pick<Store, 'loginOf' | 'loginOrigins'>): Required<Pick<GoalDeps, 'secrets' | 'login'>> => ({
  secrets: (origin) => store.loginOf(origin),
  login: (origin) => store.loginOrigins().includes(origin),
});

/** The host a site's facts are filed under: what the planner is told on that site recalls it (`memory`). */
const hostOf = (origin: string): string => (URL.canParse(origin) ? new URL(origin).host : origin);
/** The tag every learned site fact carries, beside its host's (`learnSeed`). */
const SITE_TAG = 'site';

/** What the store lends a goal: this repo's memories that name a site, for the planner (`GOAL.memoryLines` at
 *  most), the flows kept from goals done before (T8), the logins kept sealed (T43), and what the model calls
 *  have cost since `since` — the front's tool and the workers' goals alike. */
export const storeSeed = (store: Pick<Store, 'events' | 'task' | 'recall' | 'usage' | 'flowOf' | 'keepFlow' | 'flowRan' | 'retireFlow' | 'setFlowModule' | 'flowsOf' | 'flowsOfGoal' | 'looksOf' | 'keepLook' | 'loginOf' | 'loginOrigins'>, repo: string, since: number): Pick<GoalDeps, 'spent' | 'flows' | 'looks' | 'secrets' | 'login'> & { /** The presses kept for a task's goals, oldest first. */ readonly actedOf: (taskId: string) => readonly Extract<Stamped, { readonly type: 'task.acted' }>[]; readonly memory: (origin: string, taskId?: string) => readonly string[] } => ({
  flows: flowsOn(store),
  looks: store,
  ...loginSeed(store),
  memory: (origin, taskId) => {
    const context = taskMemoryContext(store, repo, taskId);
    const hits = recallInContext(store, origin, GOAL.memoryLines, context);
    // A fact learned on a site is that site's alone: the recall matches words, and every host shares a `com`.
    const known = hits.filter((m) => !m.tags.includes(SITE_TAG) || m.tags.includes(hostOf(origin))).map((m) => m.text);
    return store.loginOrigins().includes(origin) ? [LOGIN_KNOWN, ...known] : known;
  },
  actedOf: (taskId) => valuesOf(store.events(taskId, Number.MAX_SAFE_INTEGER, ['task.acted'])).filter((e) => e.type === 'task.acted'),
  spent: () => {
    const rows = store.usage({ since });
    return rows.ok ? dollars(rows.value) : 0;
  },
});

/** A site's lasting limit, learned by the planner (site memory, task row 10): filed by the curator as a project fact
 *  that names the site's host, so a later goal there reads it. Briefy's own inference: it lapses unless a later goal
 *  proves it again, and /memory lists it and forgets it. */
export const learnSeed = (curator: Pick<Curator, 'propose'>): Required<Pick<GoalDeps, 'learn'>> => ({
  learn: (origin, fact) => {
    const host = hostOf(origin);
    curator.propose({ text: `${host}: ${fact}`, kind: 'project', tags: [SITE_TAG, host], source: `goal:${host}`, provenance: 'curator', confidence: GOAL.learnedConfidence });
  },
});

/** The goals on the backend the daemon picks for this caller (T11): its question and its dial decide which Chrome. */
export const goalsFor = (seed: Omit<GoalDeps, 'link'>): Goals => goalsOn({ ...seed, link: () => backendFor({ choose: seed.choose ?? null, profile: seed.profile, present: seed.present === true, waiting: (said) => { seed.log(`browser: ${said}`); seed.waiting?.(said); }, ...(seed.signal === undefined ? {} : { signal: seed.signal }) }) });

/** Whether code the goal started may go on in its page, known once its tab is open: a stop ends the goal, never the page's own work. */
type Coding = { runs: PageCode['runs'] };
const GOES_ON = 'the code Briefy started may go on in the page';
export const goalsOn = (d: GoalDeps): Goals => {
  // The driver's clock starts after opening and the first look. Keep that clock intact;
  // this boundary counts the entire browser request, including its queue and failures.
  const borrowed = d.borrowedMs === undefined ? '' : ` · worker borrowed after ${(d.borrowedMs / MS_PER_S).toFixed(1)} s`;
  const measured = async <T extends Page | Outcome>(kind: 'read' | 'do' | 'check', run: (acted: Acted, code: Coding) => Promise<Result<T, string>>): Promise<Result<T, string>> => {
    const code: Coding = { runs: () => false }, acted = actedOn(d.pressed), halted = (): Result<T, string> => err([TURN_STOPPED, code.runs() ? GOES_ON : '', acted.said()].filter((x) => x !== '').join(' · '));
    const began = performance.now();
    let status = 'failed';
    try {
      const result = await run(acted, code);
      if (d.signal?.aborted === true) return halted();
      if (result.ok) status = 'done' in result.value && !result.value.done ? 'not done' : 'done';
      if (status === 'done') acted.over();
      return result;
    } catch (cause) {
      if (d.signal?.aborted === true) return halted();
      throw cause;
    } finally {
      d.log(`browser: ${kind} request ${status} · ${String(Math.round(performance.now() - began))} ms total${borrowed}`);
    }
  };
  /** What every tab this caller opens builds its eye from (T6): the worker's own look and what it already knows. A
   *  seed with no eye still hands back the names a look found before — those cost nothing. */
  // A goal's own conversation can take a picture, so nobody else is asked what an unnamed element is.
  const seed: EyeSeed = { zoom: d.converse === undefined ? d.zoom : null, store: d.looks, log: d.log };
  const drive = (kind: 'do' | 'check', goal: string, url: string | undefined, { acted, code, ...o }: GoalOptions & Pick<DriveDeps, 'acted'> & { readonly code: Coding }): Promise<Result<Outcome, string>> => {
    const link = d.link();
    if (link === null) return Promise.resolve(err(NO_LINK));
    const caller = d.caller ?? '';
    const start = startOf(goal, url, caller);
    if (!start.ok) return Promise.resolve(start);
    const job = jobOn(d.job ?? UNTOLD, { start: start.value, theirs: () => (link.where?.() ?? '') === '' });
    let keep: ReturnType<typeof keepScreenshot> | undefined;
    const open: Conversing['open'] = (url) => job.open(async () => {
      const tab = await openTab(link, url, { seed, caller, pictures: d.pictures, secrets: d.secrets ?? null, log: d.log, waiting: d.waiting, signal: d.signal, ...(o.show === true ? { show: true } : {}) });
      if (tab.ok) code.runs = tab.value.code.runs;
      if (d.signal?.aborted === true) {
        if (tab.ok) tab.value.close();
        return err(TURN_STOPPED);
      }
      if (tab.ok) keep?.(tab.value.screenshot);
      return tab;
    });
    const ended = (o: Outcome): Outcome => {
      landed(caller, o.at ?? '');
      return whereSaid(ranAt(link, d.inOwn), endedSaid(o));
    };
    return inTurn(caller, async () => {
      // Asked as the goal gets its turn: another browser may have been brought to the front while it waited.
      const older = d.converse === undefined ? ok(null) : await link.older?.() ?? ok(null);
      if (!older.ok) return older;
      if (older.value !== null) {
        d.log(`browser: the extension in ${older.value.browser === '' ? 'this browser' : older.value.browser} is older, so the goal is planned the earlier way`);
        d.tooOld?.(older.value);
        return err(UNSENT);
      }
      forgetScreenshot(caller);
      keep = keepScreenshot(caller);
      const deps = { ...d, card: job.asking(d.card), question: job.asking(d.question), cheap: job.checking(d.cheap), ...(acted === undefined ? {} : { acted }), open, words: BROWSER_WORDS };
      const ask = { goal, start: start.value, kind, mode: d.mode, ...toldOf(o) };
      const { converse } = d;
      const driven = converse === undefined ? driveGoal({ ...deps, replay: replayOn(link, start.value) }, ask) : talkGoal({ ...deps, converse: () => converse(BROWSER_GOAL), image: keptPicture }, ask);
      return driven.then((r) => {
        const halted = d.signal?.aborted === true;
        job.ended(r, halted);
        return halted ? err(TURN_STOPPED) : r.ok ? ok(ended(r.value)) : r;
      });
    }, d.signal);
  };
  return {
    do: (goal, url, o) => measured('do', (acted, code) => drive('do', goal, url, { ...o, acted, code })),
    check: (claim, url) => measured('check', (acted, code) => drive('check', claim, url, { acted, code })),
    read: (url, from) => measured('read', () => {
      const link = d.link();
      if (link === null) return Promise.resolve(err(NO_LINK));
      const at = readable(url);
      if (!at.ok) return Promise.resolve(at);
      // Where it was read, on the page itself: the front said "your Chrome isn't signed in" of Briefy's own headless
      // window, because nothing on a read said whose browser it was (2026-09-23 23:28).
      return readPage(link, at.value, { signal: d.signal, ...(d.caller === undefined ? {} : { caller: d.caller }), screenshots: true, from }).then((r) => {
        const where = r.ok ? ranAt(link, d.inOwn) : '';
        return r.ok && where !== '' ? ok({ ...r.value, where }) : r;
      });
    }),
  };
};
