// **The repo the line asked for, made when it matters** (proof run 8, 2026-09-26). The owner's line said "create a new
// private GitHub repo … one pull request per feature"; the chat answered that it would publish "right after the scaffold
// task completes" — and never did: every finished task was held as "part of goal g1, which merges as one", no PR, no
// video — and the goal's line, the chat's own rewrite, no longer said "GitHub" at all. What the owner asked for is not
// left to a model's memory, nor to its rewrite: a goal whose owner's line asks for GitHub, in a folder
// GitHub does not have yet, is offered a repo on a card when its first task finishes — on every dial, full-auto too,
// since a repo leaves the machine — and only a yes makes it, through `/publish`. Unanswered or refused, nothing is made
// and the finished goal is held off main (`waits`); the repo made, by the card or a typed `/publish`, it is judged again.
// Repository creation never releases a goal's tasks: they wait for its judged goal PR. Asked once per goal: a "no" is
// the owner's word, read back from the card's own kept events after a restart, which asks an unanswered one again.
import { basename } from 'node:path';
import { goalWasDropped, type EventBus } from '../core/events.js';
import { git } from '../core/git-output.js';
import { ok, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { goalIn, type GoalRow, type Store } from '../memory/store.js';
import { NOT_TAKEN } from '../memory/goal-completion.js';
import { cardId, NO_CLIENT, ownAnswer, type Asker } from './ask.js';
import { workNamed } from './review-name.js';

const CREATE = 'create it';
const NOT_NOW = 'not now';

/** What a finished goal's hold says while it waits for its repo: kept in the goal's summary, so a later daemon that
 *  finds the repo made judges the goal again (`dispose-goal.ts`). */
export const REPO_WAIT = 'waiting for the repo';

/** The summary a goal reported, without its wait for a repo: a pull request opens only on the summary its completion was
 *  kept with (`goal-completion.ts`). Null: it has none. */
export const withoutRepoWait = (summary: string): string | null => {
  const at = summary.indexOf(`${NOT_TAKEN}${REPO_WAIT}`);
  return at < 0 ? null : summary.slice(0, at).replace(/ · $/u, '');
};

/** The folder's origin, '' where it has none; a read that failed is neither. */
export const originOf = async (cwd: string): Promise<Result<string, string>> => {
  const read = await git(cwd, ['config', '--default', '', '--get', 'remote.origin.url']);
  return read.ok ? ok(read.value.trim()) : read;
};

/** One repo made at a time in a folder: `gh` sets the origin before it pushes, so a landing waits for the push too. */
export const whilePublishing = <T>(cwd: string, work: () => Promise<T>): Promise<T> => oneAtATime(`publish:${cwd}`, work);

/** Who is told when a folder's repo is made — by the card's yes or a typed `/publish`, both through `publishRepo`. */
const heard = new Map<string, Set<() => void>>();
export const onPublished = (cwd: string, tell: () => void): (() => void) => {
  const tells = heard.get(cwd) ?? new Set();
  heard.set(cwd, tells.add(tell));
  return () => { tells.delete(tell); };
};
export const nowPublished = (cwd: string): void => {
  for (const tell of heard.get(cwd) ?? []) tell();
};

const GITHUB = /\bgithub\b/iu;
const ASKS = /\b(?:repo|repository|pull requests?|PRs?)\b/iu;
const NAMED = /\b(?:repo|repository)\s+(?:named|called)\s+[“"'`]?([\w.-]*[\w-])/iu;
const PUBLIC = /\bpublic\s+(?:github\s+)?(?:repo|repository)\b/iu;

/** The line asks for its work on GitHub: a repo there, or pull requests. */
export const githubAsked = (line: string): boolean => GITHUB.test(line) && ASKS.test(line);

type Words = readonly [string, string];
/** The words `/publish` takes, from the line: the name it gave, else the folder's; public only where it says so. */
export const publishWords = (line: string, cwd: string): Words => [NAMED.exec(line)?.[1] ?? basename(cwd), PUBLIC.test(line) ? 'public' : 'private'];

type Deps = {
  readonly store: Pick<Store, 'goals' | 'goal' | 'task' | 'tasks' | 'recent' | 'updateGoal'>;
  readonly bus: Pick<EventBus, 'subscribe'>;
  readonly cwd: string;
  readonly repo: string;
  readonly asker: Pick<Asker, 'ask'>;
  /** Where work goes here: `none`, no origin yet; `github`, a GitHub origin no rule shuts; `unread`, git could not say;
   *  `other`, none of this module's — another host, a merge queue, a rule against the push. */
  readonly origin: () => Promise<'none' | 'github' | 'unread' | 'other'>;
  /** A kept "never ask me": no card goes up. */
  readonly quiet: () => boolean;
  /** The owner's rule that refuses the push, or null. Under one no repo is offered and nothing waits for one. */
  readonly refused: (words: Words) => string | null;
  readonly publish: (words: Words) => Promise<Result<string, string>>;
  readonly say: (line: string) => void;
};
type Wanted = { readonly title: string; readonly words: Words };

export type RepoOffers = {
  /** Legacy callback: offer the repo where the goal asked, but always refuse individual goal-task publication. */
  readonly perTask: (goalId: string) => Promise<boolean>;
  /** Why this goal may not land yet, or null where it waits for no repo to be made. */
  readonly waits: (goalId: string) => Promise<string | null>;
  /** …or may not land here, though it cannot reach GitHub: its repo stands and `gh` is offline or signed out. */
  readonly unreached: (goalId: string) => Promise<string | null>;
  /** The wait is over: it comes off the goal's summary, right before the landing that needs the summary as reported. */
  readonly lift: (goalId: string) => void;
  readonly stop: () => void;
};

const OVER: ReadonlySet<string> = new Set(['merged', 'dropped']);
const later = (words: Words): string => `/publish ${words.join(' ')}`;
/** The owner's own words first, as the goal was filed with them (`store-goals.ts owner`), then the chat's line. */
const askOf = (goal: GoalRow): string | undefined => [goal.owner, goal.line].find(githubAsked);
const raisedFor = (goalId: string): string => `repo-${goalId}-`;

export const repoOffers = (d: Deps): RepoOffers => {
  /** Every goal offered since this start, and what takes its card down. */
  const asked = new Map<string, AbortController>();
  /** …and those whose card was answered: the hold then names only `/publish`. */
  const answered = new Set<string>();
  /** Goals told once why no card went up. */
  const told = new Set<string>();

  const asking = (goalId: string): Wanted | null => {
    const goal = goalIn(d.store, goalId);
    const line = goal === undefined || OVER.has(goal.state) ? undefined : askOf(goal);
    return goal === undefined || line === undefined ? null : { title: workNamed(goalId, goal.line, d.store), words: publishWords(line, d.cwd) };
  };
  const wantedBy = async (goalId: string): Promise<Wanted | null> => {
    const w = asking(goalId);
    return w !== null && (await d.origin()) === 'none' ? w : null;
  };
  /** The kept answers of this goal's cards: a person's, other than a yes, stands past a restart. */
  const declined = (goalId: string): boolean => {
    const read = d.store.recent(['question.answered'], Number.MAX_SAFE_INTEGER);
    return read.ok && read.value.some((e) => e.type === 'question.answered' && e.questionId.startsWith(raisedFor(goalId)) && ownAnswer(e.answer) && e.answer !== CREATE);
  };
  /** Exactly what the card said: the owner's words may have grown while it was up, and a yes to a private repo is no yes
   *  to a public one. The goal may be gone, or the folder published, since it was raised. */
  const make = async (goalId: string, { title, words }: Wanted): Promise<void> => {
    if ((await wantedBy(goalId)) === null) {
      d.say(`${title} no longer waits for a new repo — none was made`);
      return;
    }
    const made = await d.publish(words);
    d.say(made.ok ? `${made.value} — ${title} asked for GitHub; its tasks wait for its pull request` : `${title} asked for GitHub and the repo was not made: ${made.error}`);
  };
  /** The card, without the disposition waiting on it: a yes makes the repo; any other answer makes nothing and says how
   *  to make it later. With nobody there to answer (the last client left), it waits for the next one. */
  const offer = async (goalId: string, w: Wanted, signal: AbortSignal): Promise<void> => {
    const [name, visibility] = w.words;
    const answer = await d.asker.ask(`${w.title} asked for GitHub: make a new ${visibility} GitHub repo ${name} of this folder and push this branch as its first?`, [CREATE, NOT_NOW], {
      id: cardId('repo', goalId),
      goalId,
      signal,
      kind: 'question',
      kept: true,
      consequences: { [CREATE]: `makes the ${visibility} repo ${name} on GitHub and pushes this branch`, [NOT_NOW]: `nothing is made — ${later(w.words)} makes it later, or /merge ${goalId} lands the finished work here` },
    });
    if (answer === NO_CLIENT) return offer(goalId, w, signal);
    // Taken down: the repo was made another way, the goal is over, or this Briefy is stopping.
    if (!ownAnswer(answer)) return;
    answered.add(goalId);
    if (answer === CREATE) return make(goalId, w);
    d.say(`${w.title} asked for GitHub and no repo was made — ${later(w.words)} makes it, or /merge ${goalId} lands the finished work here; its tasks wait`);
  };
  let stopped = false;
  const offered = (goalId: string, w: Wanted): void => {
    if (stopped || asked.has(goalId) || answered.has(goalId)) return;
    const rule = d.refused(w.words);
    const uncarded = rule !== null ? `the repo was not made: your rule refuses it: ${rule}` : d.quiet() ? `no repo was made: you said never to ask — ${later(w.words)} makes it, or /merge ${goalId} lands the finished work here` : null;
    if (uncarded !== null) {
      if (!told.has(goalId)) d.say(`${w.title} asked for GitHub and ${uncarded}`);
      told.add(goalId);
      return;
    }
    if (declined(goalId)) {
      answered.add(goalId);
      return;
    }
    const card = new AbortController();
    asked.set(goalId, card);
    d.say(`${w.title} asked for GitHub — a card asks before a ${w.words[1]} repo ${w.words[0]} is made; its tasks wait`);
    void offer(goalId, w, card.signal).catch((e: unknown) => { d.say(`${w.title} asked for GitHub and the repo was not made: ${e instanceof Error ? e.message : String(e)}`); });
  };
  const perTask = async (goalId: string): Promise<boolean> => {
    const w = await wantedBy(goalId);
    if (w !== null) offered(goalId, w);
    return false;
  };
  /** A card does not outlive the daemon, the words that raised it do: each still unanswered is asked again at the start,
   *  on every dial — so an update need not wait on one (`kept`). */
  const reoffer = async (): Promise<void> => {
    const goals = d.store.goals();
    const open = (goals.ok ? goals.value : []).filter((g) => g.repo === d.repo && !OVER.has(g.state) && askOf(g) !== undefined);
    if (open.length === 0) return;
    const raised = d.store.recent(['question.asked'], Number.MAX_SAFE_INTEGER);
    const before = (raised.ok ? raised.value : []).flatMap((e) => (e.type === 'question.asked' ? [e.questionId] : []));
    for (const g of open) if (before.some((id) => id.startsWith(raisedFor(g.id)))) await perTask(g.id);
  };
  const heardPublished = onPublished(d.cwd, () => { for (const card of asked.values()) card.abort(); });
  const unsubscribe = d.bus.subscribe((e) => {
    if (e.type === 'goal.merged' || goalWasDropped(e)) asked.get(e.goalId)?.abort();
  });
  void reoffer().catch((e: unknown) => { d.say(`a repo card left by the last start could not be asked again: ${e instanceof Error ? e.message : String(e)}`); });
  return {
    perTask,
    waits: async (goalId) => {
      const w = asking(goalId) === null ? null : await whilePublishing(d.cwd, () => wantedBy(goalId));
      if (w === null || d.refused(w.words) !== null) return null;
      offered(goalId, w);
      const card = asked.has(goalId) && !answered.has(goalId) ? ' card — or' : ' —';
      return `${REPO_WAIT}${card} ${later(w.words)} makes it, or /merge ${goalId} lands it here`;
    },
    unreached: async (goalId) => {
      const w = asking(goalId);
      if (w === null) return null;
      const at = await d.origin();
      return at === 'github' || at === 'unread' ? `${REPO_WAIT} on GitHub: it cannot be reached, or gh is signed out — ${later(w.words)} tries again, or /merge ${goalId} lands it here` : null;
    },
    lift: (goalId) => {
      const summary = withoutRepoWait(goalIn(d.store, goalId)?.summary ?? '');
      if (summary !== null) d.store.updateGoal(goalId, { summary });
    },
    stop: () => {
      stopped = true;
      heardPublished();
      unsubscribe();
      for (const card of asked.values()) card.abort();
    },
  };
};
