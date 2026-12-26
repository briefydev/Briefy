// What the settings dialog reads off the daemon: every setting the client does not already hold, for the folder it is
// attached to, in one answer; and the same reading as text for a client with no dialogs (`/settings` on the phone).
//
// **Answered from memory** (`config.ts heldConfig`): every write from this process goes through `writeConfig`, which keeps
// the memory as the file it wrote, and the file is read again only when another process or a person changed it.
//
// **Never a secret**: a door is `connected` because a token is kept for it (`hasDoor`, which does not open it), a login
// is its site's name, and a relay is `set up`.
import { OWN_EFFORT } from './effort.js';
import { heldConfig, publishingIn, unreadFields } from '../core/config.js';
import { paths } from '../core/paths.js';
import { folderKey, repoKey } from '../core/same-path.js';
import { marksOf } from '../core/theme.js';
import type { SettingsView } from '../core/rpc.js';
import type { SecretStore } from '../memory/store-secrets.js';
import { DEFAULT_FRESH } from '../core/prefer.js';
import { settingIn } from '../core/setting.js';
import type { TaskControls } from '../tools/types.js';
import { contextNow } from '../workers/context-size.js';
import { detectJailBackend } from '../workers/jail.js';
import { everyLease } from '../workers/egress-link.js';
import { phonesKept } from '../core/phones-kept.js'; import { holdsPlan } from '../providers/chatgpt-plan.js';
import { keyRows } from '../providers/keys.js';
import { nativeUsage } from '../providers/native-control.js';
import { nativeLoginCommand } from './native-settings.js';
import { LINEAR_DOOR } from './linear.js';
import { coauthorOut } from './credit.js';
import { SLACK_BOT } from '../clients/slack.js';
import { buildStamp, runningVersion } from './install.js';
import type { FleetStatus } from './limits.js';
import { BOOT_AT } from '../core/boot.js';

export type ViewDeps = {
  /** The folder the attachment stands for: what the per-folder fields are keyed by, as their writers key them. */
  readonly cwd: string;
  readonly store: Pick<SecretStore, 'doorOf' | 'hasDoor' | 'loginOrigins'>;
  readonly tasks: Pick<TaskControls, 'effort' | 'reviewMode' | 'suggestMode' | 'roomClis'>;
  readonly fleet: () => FleetStatus;
  /** The repo the attachment serves, '' for a folder git has never seen: where a rule can be kept for this folder alone. */
  readonly repo?: string;
  /** Whether the client that asks is the user's own terminal on this machine. */
  readonly setsOwnWork?: boolean;
  /** The CLI this chat runs its commands in as the user whatever the switch says (`providers asYouIn`). */
  readonly chat: string;
  /** Briefy's own config unless a test names another. */
  readonly config?: string;
};

/** Where a setting holds, as the dialog says it: this repo, or every repo. */
const whereOf = (h: { readonly here: boolean }): 'here' | 'everywhere' => (h.here ? 'here' : 'everywhere');
const RULE_KINDS = ['fresh', 'coauthor', 'into', 'way'] as const;

/** Your settings that set how Briefy works, each with where it holds (`core/setting.ts`). */
const rulesOf = async (repo: string | undefined): Promise<SettingsView['rules']> => ({
  fresh: settingIn('fresh', repo ?? '')?.value ?? DEFAULT_FRESH,
  here: repo !== '',
  held: RULE_KINDS.flatMap((kind) => {
    const h = settingIn(kind, repo ?? '');
    return h === null ? [] : [{ kind, value: h.value, where: whereOf(h) }];
  }),
  coauthorOut: (await coauthorOut(repo ?? '')) ?? undefined,
});

/** The jail backend, asked once: it cannot change under a running daemon, and on Linux the question is a spawn. */
let jail: string | null = null;
const jailWord = (): string => (jail ??= ((r) => (r.ok ? r.value : 'none'))(detectJailBackend()));

export const readSettings = async (d: ViewDeps): Promise<SettingsView> => {
  const config = await heldConfig(d.config ?? paths.config);
  const folder = repoKey(d.cwd), { limits, holds } = d.fleet().view;
  return {
    effort: d.tasks.effort() ?? OWN_EFFORT,
    review: d.tasks.reviewMode(),
    suggest: d.tasks.suggestMode(),
    prReviews: config.prReviews.includes(folder), publishing: publishingIn(config, folderKey(d.cwd, d.repo ?? '')) ?? 'ask',
    planChat: config.planChat,
    fast: config.fastMode,
    marks: marksOf(config.marks),
    limits: { goalUsd: limits.goalUsd, dayUsd: limits.dayUsd, workers: limits.workers, here: limits.here, holds },
    browser: config.browser.always,
    learn: { idle: config.learn.idle, decisions: config.learn.decisions },
    linear: { connected: d.store.hasDoor(LINEAR_DOOR), team: config.linearTeams[folder] ?? '' },
    slack: { connected: d.store.hasDoor(SLACK_BOT), paired: config.slack.user !== '' },
    relay: config.relay.url !== '', off: config.off,
    context: config.context.map((c) => c.name),
    endpoints: config.endpoints.map((e) => e.name),
    logins: [...d.store.loginOrigins()],
    maskedLogins: everyLease().length,
    chatgpt: holdsPlan(d.store),
    nativeCodex: { ...config.nativeCodex, command: await nativeLoginCommand(), usage: await nativeUsage() },
    keys: [...keyRows()], phones: phonesKept(d.store).map(({ keyId, name, at }) => ({ keyId, name, at })),
    rules: await rulesOf(d.repo), ownWork: { held: settingIn('ownWork', d.repo ?? ''), sets: d.setsOwnWork === true, chat: d.chat }, contextSize: await contextNow(),
    drives: ((await d.tasks.roomClis?.()) ?? []).map((c) => ({ name: c.name ?? c.id, login: c.login ?? 'ready', ...(c.signIn?.plan === undefined ? {} : { plan: c.signIn.plan }) })),
    about: { version: runningVersion() ?? '', build: buildStamp(), bootAt: BOOT_AT, home: paths.home, jail: jailWord(), latest: config.update.latest, checkedAt: config.update.checkedAt, checks: config.update.check, auto: config.update.auto, skipped: [...unreadFields(config)] },
  };
};
