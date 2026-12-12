// What the settings dialog reads off the daemon (2026-10-01, the owner: "show all briefy settings … extremely helpful,
// no confusion at all"): every setting this client does not already hold, for the folder it is attached to, in one
// answer — and the same reading as text for a client with no dialogs (`/settings` on the phone).
//
// **Answered from memory** (`config.ts heldConfig`): every write to the file from this process — `/review prs`,
// `/linear team`, `/marks`, each from its own module — goes through `writeConfig`, which keeps the memory as the file
// it wrote. So the dialog shows the change it is about to show, and opening it only stats the file: it is read again
// when another process (`briefy pair`, `briefy relay`) or a person changed it.
//
// **Never a secret** (the security floor): a door is `connected` because a token is kept for it (`hasDoor`, which does
// not open it), a login is its site's name, and a relay is `set up` — no token, key or password crosses this line.
import { heldConfig, publishingIn, unreadFields } from '../core/config.js';
import { paths } from '../core/paths.js';
import { folderKey, repoKey } from '../core/same-path.js';
import { marksOf } from '../core/theme.js';
import type { SettingsView } from '../core/rpc.js';
import type { SecretStore } from '../memory/store-secrets.js';
import type { Store } from '../memory/store.js';
import { preferencesFor, type Held, type Preferences } from '../memory/preferences.js';
import { DEFAULT_FRESH } from '../core/prefer.js';
import { DECLARATION } from './checks.js';
import type { TaskControls } from '../tools/types.js';
import { detectJailBackend } from '../workers/jail.js';
import { everyLease } from '../workers/egress-link.js';
import { holdsPlan } from '../providers/chatgpt-plan.js';
import { keyRows } from '../providers/keys.js';
import { nativeUsage } from '../providers/native-control.js';
import { nativeLoginCommand } from './native-settings.js';
import { LINEAR_DOOR } from './linear.js';
import { SLACK_BOT } from '../clients/slack.js';
import { buildStamp, runningVersion } from './install.js';
import type { FleetStatus } from './limits.js';
import { BOOT_AT } from './up-marks.js';

export type ViewDeps = {
  /** The folder the attachment stands for: what the per-folder fields are keyed by, as their writers key them. */
  readonly cwd: string;
  readonly store: Pick<SecretStore, 'hasDoor' | 'loginOrigins'> & Pick<Store, 'byKind'>;
  readonly tasks: Pick<TaskControls, 'effort' | 'reviewMode' | 'testsMode' | 'suggestMode' | 'ownCalls' | 'roomClis'>;
  readonly fleet: () => FleetStatus;
  /** The repo the attachment serves, '' for a folder git has never seen: where a rule can be kept for this folder alone. */
  readonly repo?: string;
  /** Briefy's own config unless a test names another. */
  readonly config?: string;
};

/** Where a preference holds, as the dialog says it: the team's file, this repo, or every repo (task row 93). */
const whereOf = (h: Held<unknown>): 'here' | 'everywhere' | 'team' => (h.source === DECLARATION ? 'team' : h.repo === null ? 'everywhere' : 'here');
const RULE_KINDS = ['fresh', 'coauthor', 'into', 'way'] as const;

/** Your rules that set how Briefy works, each with the rule that says it (`memory/preferences.ts`). */
const rulesOf = (p: Preferences, repo: string | undefined): SettingsView['rules'] => ({
  fresh: p.fresh?.value ?? DEFAULT_FRESH,
  here: repo !== '',
  held: RULE_KINDS.flatMap((kind) => {
    const h = p[kind];
    return h === null ? [] : [{ kind, value: h.value, id: h.id, where: whereOf(h) }];
  }),
});

/** The jail backend, asked once: it cannot change under a running daemon, and on Linux the question is a spawn. */
let jail: string | null = null;
const jailWord = (): string => (jail ??= ((r) => (r.ok ? r.value : 'none'))(detectJailBackend()));

export const readSettings = async (d: ViewDeps): Promise<SettingsView> => {
  const config = await heldConfig(d.config ?? paths.config);
  const folder = repoKey(d.cwd);
  const { limits, holds } = d.fleet().view;
  return {
    effort: d.tasks.effort(),
    review: d.tasks.reviewMode(),
    tests: d.tasks.testsMode(),
    suggest: d.tasks.suggestMode(),
    prReviews: config.prReviews.includes(folder), publishing: publishingIn(config, folderKey(d.cwd, d.repo ?? '')) ?? 'ask',
    ownCallsInWorkers: d.tasks.ownCalls(),
    planChat: config.planChat,
    fast: config.fastMode,
    marks: marksOf(config.marks),
    limits: { goalUsd: limits.goalUsd, dayUsd: limits.dayUsd, workers: limits.workers, here: limits.here, holds },
    browser: config.browser.always,
    learn: { idle: config.learn.idle, decisions: config.learn.decisions },
    eye: config.eye.local,
    linear: { connected: d.store.hasDoor(LINEAR_DOOR), team: config.linearTeams[folder] ?? '' },
    slack: { connected: d.store.hasDoor(SLACK_BOT), paired: config.slack.user !== '' },
    relay: config.relay.url !== '', off: config.off,
    context: config.context.map((c) => c.name),
    endpoints: config.endpoints.map((e) => e.name),
    logins: [...d.store.loginOrigins()],
    maskedLogins: everyLease().length,
    chatgpt: holdsPlan(d.store),
    nativeCodex: { ...config.nativeCodex, command: await nativeLoginCommand(), usage: await nativeUsage() },
    keys: [...keyRows()],
    rules: rulesOf(preferencesFor(d.store, d.repo ?? ''), d.repo),
    drives: ((await d.tasks.roomClis?.()) ?? []).map((c) => ({ name: c.name ?? c.id, login: c.login ?? 'ready', ...(c.signIn?.plan === undefined ? {} : { plan: c.signIn.plan }) })),
    about: { version: runningVersion() ?? '', build: buildStamp(), bootAt: BOOT_AT, home: paths.home, jail: jailWord(), latest: config.update.latest, checkedAt: config.update.checkedAt, checks: config.update.check, auto: config.update.auto, skipped: [...unreadFields(config)] },
  };
};
