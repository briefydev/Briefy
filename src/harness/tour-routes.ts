// The first run's calls (task row 54): whether to offer the dry run and what this machine already has ready, then
// the dry run's start, its end, and "no thanks". Answered by the daemon itself: the dry run is a repo of its own,
// so no one attachment owns them.
import { homedir } from 'node:os';
import type { Config } from '../core/config.js';
import { placeSaid } from '../core/refuse-init.js';
import { attachParams } from '../core/rpc.js';
import { ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { Billing } from '../providers/types.js';
import { unchosenSaid } from '../providers/front.js';
import { NO_INSTALLED_CHAT, SIGN_IN_SHORT } from '../providers/logins.js';
import { detectJailBackend } from '../workers/jail.js';
import type { Booted } from './booted.js';
import { declaredChecks } from './checks.js';
import type { DryRun } from './dry-run.js';
import type { Handler } from './handlers.js';

/** What the card reads of the attachment a call came from: where it stands, which model answers there, and whether
 *  the plan login that runs its tasks is signed in. */
type Seen = Pick<Booted, 'repo' | 'folder'> & { readonly front: Pick<Booted['front'], 'list'>; readonly auth: Pick<Booted['auth'], 'sessionLogin'> };

export type TourDeps = {
  readonly dryRun: Pick<DryRun, 'start' | 'end'>;
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
  readonly store: Pick<Store, 'tasks'>;
  /** The attachment a call came from: what the welcome card reads its model and checks off. */
  readonly of: (repo: string) => Seen | null;
};

/** What the welcome card offers: the dry run, and what is already ready — or nothing, to anyone past their first run. */
type Offered = { readonly offer: boolean; readonly found: readonly string[] };

const BILLED: Readonly<Record<Billing, string>> = { plan: 'your plan sign-in', api: 'an API key', local: 'a local model' };

/** **No chat model is not "nothing signed in"** (first-run walk, 2026-11-16): CLIs to choose a chat from; with no CLI
 *  ready on its own login, why there is no chat and the two ways on; or, before anything has booted, nothing at all. */
const noChatLine = (b: Seen | null, fronts: readonly string[]): string => {
  if (fronts.length > 0) return unchosenSaid(fronts);
  return b !== null ? NO_INSTALLED_CHAT : `no model signed in yet — ${SIGN_IN_SHORT}; the dry run needs none`;
};

const modelLine = (b: Seen | null): string => {
  const fronts = b?.front.list() ?? [];
  const on = fronts.find((f) => f.selected);
  return on === undefined || on.id.startsWith('none:') ? noChatLine(b, fronts.map((f) => f.id)) : `${on.short === '' ? on.model : on.short} via ${BILLED[on.quota]} (/model changes it)`;
};

const sandboxLine = (): string => {
  const jail = detectJailBackend();
  if (!jail.ok) return 'no sandbox yet — `briefy doctor` says how to add one';
  return jail.value === 'off' ? 'sandbox off (BRIEFY_JAIL=off)' : `sandbox: ${jail.value}`;
};

const NOT_YET = 'not a git repo yet — your first task offers to make it one';

const checksLine = async (b: Seen | null): Promise<string> => {
  if (b === null) return NOT_YET;
  // **A place no project lives says what happens there** (task row 104; the review of 2026-11-29): home, a disk, one of
  // home's folders — work asked for there starts a project, so the card says so, never "open briefy somewhere else"; a
  // synced folder is never offered, as the offer itself would say.
  if (b.repo === '') return placeSaid(b.folder, homedir()) ?? NOT_YET;
  const declared = await declaredChecks(b.folder, '');
  return declared.checks.length === 0 ? declared.note : `checks: ${declared.checks.map((c) => c.name).join(' · ')}`;
};

/** A first run is one that has never been offered the card and has never run a task. An install with history —
 *  every install from before this card existed — is not shown it. */
const firstRun = (d: TourDeps): boolean => {
  const tasks = d.store.tasks();
  return d.config().onboarding.toured === '' && tasks.ok && tasks.value.length === 0;
};

const offered = async (d: TourDeps, params: unknown): Promise<Result<Offered, string>> => {
  if (!firstRun(d)) return ok({ offer: false, found: [] });
  const parsed = attachParams.safeParse(params);
  const b = d.of(parsed.success ? parsed.data.repo : '');
  return ok({ offer: true, found: [modelLine(b), sandboxLine(), await checksLine(b)] });
};

const toured = (d: Pick<TourDeps, 'config' | 'save'>, how: 'done' | 'skipped'): Promise<void> => d.save({ onboarding: { ...d.config().onboarding, toured: how } });

/** The four, by name: what `docs/sdk.md` lists and E59 holds the terminal to reaching. The table below is typed by
 *  this list, so a fifth cannot be answered without being named here. */
export const TOUR_METHODS = ['tour.offer', 'tour.start', 'tour.end', 'tour.skip'] as const;

export const tourRoutes = (d: TourDeps): ReadonlyMap<string, Handler> => {
  const table: Readonly<Record<(typeof TOUR_METHODS)[number], Handler>> = {
    'tour.offer': (params) => offered(d, params),
    'tour.start': () => d.dryRun.start(),
    'tour.end': async () => {
      await d.dryRun.end();
      return ok(true);
    },
    'tour.skip': async () => {
      await toured(d, 'skipped');
      return ok(true);
    },
  };
  return new Map<string, Handler>(TOUR_METHODS.map((m) => [m, table[m]]));
};

/** The dry run reached its merge: the card is never offered again. */
export const tourWatched = (d: Pick<TourDeps, 'config' | 'save'>): Promise<void> => toured(d, 'done');
