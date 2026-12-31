// The first run's calls: whether to offer the dry run and what is ready, then its start, its end and "no thanks".
// The daemon answers them: the dry run is a repo of its own, so no one attachment owns them.
import { homedir } from 'node:os';
import type { Config } from '../core/config.js';
import { placeSaid } from '../core/refuse-init.js';
import { attachParams } from '../core/rpc.js';
import { ok, valueOr, type Result } from '../core/result.js';
import { ownWorkOpens } from '../core/setting.js';
import type { Store } from '../memory/store.js';
import type { Billing } from '../providers/types.js';
import { unchosenSaid } from '../providers/front.js';
import { SIGN_IN_SHORT } from '../providers/logins.js';
import { detectJailBackend } from '../workers/jail.js'; import { splitIdentity } from '../workers/adapter.js';
import type { Booted } from './booted.js';
import { declaredChecks } from './checks.js'; import { collapses, LOST_BY, modelSaid, YOURS, type RoleRow } from './roles.js';
import type { DryRun } from './dry-run.js';
import type { Handler } from './handlers.js';

/** What the card reads of the attachment a call came from: where it stands, which model answers there, and whether
 *  the plan login that runs its tasks is signed in. */
type Seen = Pick<Booted, 'repo' | 'folder'> & { readonly front: Pick<Booted['front'], 'list'>; readonly auth: Pick<Booted['auth'], 'sessionLogin'>; readonly tasks: Pick<Booted['tasks'], 'roles' | 'reviewMode'> };

export type TourDeps = {
  readonly dryRun: Pick<DryRun, 'start' | 'end'>;
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
  readonly store: Pick<Store, 'tasks'>;
  /** The attachment a call came from: what the welcome card reads its model and checks off. */
  readonly of: (repo: string) => Seen | null;
};

/** What the welcome card offers: the dry run, and what is already ready — or nothing, to anyone past their first run. */
type Offered = { readonly offer: boolean; readonly found: readonly string[]; readonly review: string };

// The card's own short words, so it all fits an 80x24 pane; `briefy doctor` and the first task say them in full.
const NO_CHAT_YET = 'no chat model yet — `briefy doctor` says the ways to add one; the dry run needs none';
const NO_CHECKS_YET = 'no checks declared yet — /checks ci has your agent declare them';

const BILLED: Readonly<Record<Billing, string>> = { plan: 'your plan sign-in', api: 'an API key', local: 'a local model' };

/** No chat is not "nothing signed in": the CLIs to choose from, else that none is ready, or before boot nothing. */
const noChatLine = (b: Seen | null, fronts: readonly string[]): string => {
  if (fronts.length > 0) return unchosenSaid(fronts);
  return b !== null ? NO_CHAT_YET : `no model signed in yet — ${SIGN_IN_SHORT}; the dry run needs none`;
};

const modelLine = (b: Seen | null): string => {
  const fronts = b?.front.list() ?? [];
  const on = fronts.find((f) => f.selected);
  return on === undefined || on.id.startsWith('none:') ? noChatLine(b, fronts.map((f) => f.id)) : `${on.short === '' ? on.model : on.short} via ${BILLED[on.quota]} (/model changes it)`;
};

/** Who reads the work, off the role table: nothing where no row names a reviewer that answers, never a guess. */
const reviewLine = (rows: readonly RoleRow[]): string => {
  const row = rows.find((r) => r.role === 'reviewer'), worker = rows.find((r) => r.role === 'worker')?.model ?? '';
  if (row === undefined || row.model === '' || LOST_BY.has(row.by)) return '';
  if (collapses(rows).includes('reviewer')) return 'one model here, so it reviews its own work';
  const apart = splitIdentity(row.model).adapter !== splitIdentity(worker).adapter ? `, another vendor's model${YOURS.has(row.by) ? ', as you chose' : ''}` : '';
  return `work reviewed by ${modelSaid(row)}${apart}`;
};
const sandboxLine = (repo: string): string => {
  const jail = detectJailBackend();
  if (!jail.ok) return 'no sandbox yet — `briefy doctor` says how to add one';
  return jail.value === 'off' ? 'sandbox off (BRIEFY_JAIL=off)' : `sandbox: ${jail.value}${ownWorkOpens(repo) ? ', for all work but your own' : ''}`;
};

const NOT_YET = 'not a git repo yet — your first task makes it one';

const checksLine = async (b: Seen | null): Promise<string> => {
  if (b === null) return NOT_YET;
  // Where no project lives (home, a disk, one of home's folders), the card says what the offer itself would say.
  if (b.repo === '') return placeSaid(b.folder, homedir()) ?? NOT_YET;
  const declared = await declaredChecks(b.folder, '');
  if (declared.source === 'none') return NO_CHECKS_YET;
  return declared.checks.length === 0 ? declared.note : `checks: ${declared.checks.map((c) => c.name).join(' · ')}`;
};

/** A first run has never been offered the card and never run a task: an install with history is not shown it. */
const firstRun = (d: TourDeps): boolean => d.config().onboarding.toured === '' && valueOr(d.store.tasks(), [undefined]).length === 0;

const offered = async (d: TourDeps, params: unknown): Promise<Result<Offered, string>> => {
  if (!firstRun(d)) return ok({ offer: false, found: [], review: '' });
  const parsed = attachParams.safeParse(params);
  const b = d.of(parsed.success ? parsed.data.repo : '');
  return ok({ offer: true, found: [modelLine(b), sandboxLine(b?.repo ?? ''), await checksLine(b)], review: b === null ? '' : b.tasks.reviewMode() === 'off' ? 'review off (/review on)' : reviewLine(b.tasks.roles()) });
};

const toured = (d: Pick<TourDeps, 'config' | 'save'>, how: 'done' | 'skipped'): Promise<void> => d.save({ onboarding: { ...d.config().onboarding, toured: how } });

/** What `docs/sdk.md` lists; the table below is typed by it, so none is answered without being named here. */
export const TOUR_METHODS = ['tour.offer', 'tour.start', 'tour.end', 'tour.skip'] as const;

export const tourRoutes = (d: TourDeps): ReadonlyMap<string, Handler> => {
  const table: Readonly<Record<(typeof TOUR_METHODS)[number], Handler>> = {
    'tour.offer': (params) => offered(d, params),
    'tour.start': () => d.dryRun.start(),
    'tour.end': () => d.dryRun.end().then(() => ok(true)),
    'tour.skip': () => toured(d, 'skipped').then(() => ok(true)),
  };
  return new Map<string, Handler>(TOUR_METHODS.map((m) => [m, table[m]]));
};

/** The dry run reached its merge: the card is never offered again. */
export const tourWatched = (d: Pick<TourDeps, 'config' | 'save'>): Promise<void> => toured(d, 'done');
