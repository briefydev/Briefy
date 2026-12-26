// **Your CLI's settings, as a worker takes them**: every one but those named here, each with why it stays out. The table
// is held to the keys the CLI publishes (the Agent SDK's `Settings`), so a key a later SDK adds is ruled on here before
// this file compiles; and a key it does not publish is not known to be safe, so it stays out and is said.
//
// A setting comes along where no value of it can start a program outside the jail, hold a key, answer a permission, turn
// Briefy's hooks or jail off, send the session elsewhere, or change the model and effort Briefy started it on. A switch
// comes at the value that turns something off alone (`SWITCHES`), and a few are Briefy's to set whatever yours say (`FORCED`).
import type { Settings } from '@anthropic-ai/claude-agent-sdk';
import { isObject } from '../core/schema.js';
import { WINDOW, windowGiven } from '../providers/context-size.js';

/** The keys the CLI publishes, less the index signature that stands for any other. */
type Published = keyof { [K in keyof Settings as string extends K ? never : number extends K ? never : K]: Settings[K] };

/** A key a worker reads as it is, and one Briefy reads itself: what of it comes, and what does not, is said where it is read. */
const COMES = 'comes', APART = 'apart';
const RUNS = 'it can name a program the CLI starts outside the sandbox';
const HOLDS = 'it can hold a key, or send the session’s sign-in elsewhere';
const ANSWERS = 'it can answer a permission for you';
const GUARDS = 'it can turn off the hooks or the sandbox Briefy holds a worker by';
const SENDS = 'it opens the session to, or sends it to, somewhere else';
const FETCHES = 'it names places to fetch plugins from; the ones you enabled come as they are installed';
const FEEDS = 'it can bring in skills, plugins or commands that Briefy has not checked';
const CHOSEN = 'Briefy chooses each worker’s model and effort';
const SERVERS = 'it would turn off the servers Briefy hands a worker with yours';
const HEARS = 'it starts a recorder and sends what it hears elsewhere';
const TURNS_ON = 'at this value it turns something on; only the value that turns it off comes';
const BRIEFY = 'Briefy sets this for its workers';
const ADMIN = 'the CLI takes it from an administrator alone';

const RULED: Readonly<Record<Published, string>> = {
  $schema: APART, hooks: APART, permissions: APART, enabledPlugins: APART,
  enableAllProjectMcpServers: APART, enabledMcpjsonServers: APART, disabledMcpjsonServers: APART,

  apiKeyHelper: RUNS, proxyAuthHelper: RUNS, awsCredentialExport: RUNS, awsAuthRefresh: RUNS, gcpAuthRefresh: RUNS,
  otelHeadersHelper: RUNS, processWrapper: RUNS, fileSuggestion: RUNS, spellcheck: RUNS, defaultShell: RUNS,
  sshConfigs: RUNS, sshHostCommands: RUNS,
  env: HOLDS, pluginConfigs: HOLDS, forceLoginMethod: HOLDS, forceLoginGatewayUrl: HOLDS,
  sandbox: ANSWERS, autoMode: ANSWERS, useAutoModeDuringPlan: ANSWERS, skipDangerousModePermissionPrompt: ANSWERS,
  skipAutoPermissionPrompt: ANSWERS, skipWebFetchPreflight: ANSWERS, askUserQuestionTimeout: ANSWERS,
  disableAllHooks: GUARDS, allowedHttpHookUrls: GUARDS, httpHookAllowedEnvVars: GUARDS, disableSkillShellExecution: FEEDS,
  syncClaudeAiSkills: FEEDS, syncClaudeAiPlugins: FEEDS, disableCommandPluginSources: FEEDS,
  remote: SENDS, remoteControlAtStartup: SENDS, crossSessionInbound: SENDS, autoUploadSessions: SENDS,
  inputNeededNotifEnabled: SENDS, agentPushNotifEnabled: SENDS,
  extraKnownMarketplaces: FETCHES, additionalMarketplaces: FETCHES,

  agent: BRIEFY, statusLine: BRIEFY, subagentStatusLine: BRIEFY, worktree: BRIEFY, plansDirectory: BRIEFY,
  autoMemoryEnabled: BRIEFY, autoMemoryDirectory: BRIEFY, autoDreamEnabled: BRIEFY, cleanupPeriodDays: BRIEFY,
  desktopSessionCleanupPeriodDays: BRIEFY, promptCacheTtl: BRIEFY, subagentPromptCacheTtl: BRIEFY, modelPricing: BRIEFY,
  fastMode: BRIEFY, fastModePerSessionOptIn: BRIEFY, ultracode: BRIEFY, enableWorkflows: BRIEFY,
  workflowSizeGuideline: BRIEFY, workflowKeywordTriggerEnabled: BRIEFY, teammateMode: BRIEFY, daemonColdStart: BRIEFY,
  autoContinueAtUsageLimit: BRIEFY, defaultView: BRIEFY, autoUpdatesChannel: BRIEFY, minimumVersion: BRIEFY,

  policyHelper: ADMIN, wslInheritsWindowsSettings: ADMIN, attributionProjectPolicy: ADMIN, managedMcpServers: ADMIN,
  allowManagedHooksOnly: ADMIN, allowManagedPermissionRulesOnly: ADMIN, allowManagedMcpServersOnly: ADMIN,
  allowAllClaudeAiMcps: ADMIN, allowClaudeInChromeWithManagedMcp: ADMIN, strictPluginOnlyCustomization: ADMIN,
  prependPlugins: ADMIN, appendPlugins: ADMIN, strictKnownMarketplaces: ADMIN, allowedMarketplaces: ADMIN,
  blockedMarketplaces: ADMIN, disableSideloadFlags: ADMIN, pluginTrustMessage: ADMIN, forceLoginOrgUUID: ADMIN,
  gatewayInternalNetworks: ADMIN, parentSettingsBehavior: ADMIN, managedSourcesBehavior: ADMIN, allowedProviders: ADMIN,
  forceRemoteSettingsRefresh: ADMIN, requiredMinimumVersion: ADMIN, requiredMaximumVersion: ADMIN, channelsEnabled: ADMIN,
  allowedChannelPlugins: ADMIN, claudeMd: ADMIN, disableWindowsBashCommandSplit: ADMIN,
  pluginSuggestionMarketplaces: ADMIN, disableReplyCheck: ADMIN,

  fallbackModel: CHOSEN, availableModels: CHOSEN, enforceAvailableModels: CHOSEN, availableModelsMatch: CHOSEN, deniedModels: CHOSEN,
  modelOverrides: CHOSEN, modelPicker: CHOSEN, modelSettings: CHOSEN, advisorModel: CHOSEN, maxEffortLevel: CHOSEN,
  alwaysThinkingEnabled: CHOSEN, switchModelsOnFlag: CHOSEN,
  allowedMcpServers: SERVERS,
  voice: HEARS, voiceEnabled: HEARS,

  // Your default model and effort, which the ones Briefy starts a worker on outrank.
  model: COMES, effortLevel: COMES, showThinkingSummaries: COMES,
  outputStyle: COMES, language: COMES, attribution: COMES, attributionProject: COMES, includeCoAuthoredBy: COMES,
  includeGitInstructions: COMES, claudeMdExcludes: COMES, respectGitignore: COMES,
  skillListingMaxDescChars: COMES, skillListingBudgetFraction: COMES, skillOverrides: COMES, disableBundledSkills: COMES,
  deniedMcpServers: COMES, disableClaudeAiConnectors: COMES,
  disableAgentView: COMES, disableRemoteControl: COMES, disableWorkflows: COMES, disableArtifact: COMES,
  enableArtifact: COMES, disableAutoMode: COMES, disableDeepLinkRegistration: COMES, isolatePeerMachines: COMES, dialogExpiry: COMES,
  bashEditDiffEnabled: COMES, bashOutputMaxChars: COMES, taskOutputMaxChars: COMES, respondToBashCommands: COMES,
  autoCompactEnabled: COMES, autoCompactWindow: COMES, precomputeCompactionEnabled: COMES, idleCompaction: COMES,
  fileCheckpointingEnabled: COMES, todoFeatureEnabled: COMES, showClearContextOnPlanAccept: COMES, promptSuggestionEnabled: COMES,
  theme: COMES, editorMode: COMES, keybindingFlavor: COMES, vimInsertModeRemaps: COMES, tui: COMES, viewMode: COMES, verbose: COMES,
  prUrlTemplate: COMES, footerLinksRegexes: COMES, companyAnnouncements: COMES, feedbackSurveyRate: COMES, feedbackDrafts: COMES,
  spinnerTipsEnabled: COMES, spinnerVerbs: COMES, spinnerTipsOverride: COMES, syntaxHighlightingDisabled: COMES, maxProseWidth: COMES,
  terminalTitleFromRename: COMES, emojiCompletionEnabled: COMES, prefersReducedMotion: COMES,
  timeFormat: COMES, timeZone: COMES, preferredNotifChannel: COMES, autoScrollEnabled: COMES, wheelScrollAccelerationEnabled: COMES,
  showTurnDuration: COMES, showMessageTimestamps: COMES, terminalProgressBarEnabled: COMES,
};
/** The switches that come at one value alone: the one that turns the thing off, or asks before it. */
const SWITCHES: ReadonlyMap<string, unknown> = new Map<Published, unknown>([
  ['disableAgentView', true], ['disableRemoteControl', true], ['disableWorkflows', true], ['disableArtifact', true],
  ['disableClaudeAiConnectors', true], ['disableBundledSkills', true], ['isolatePeerMachines', true],
  ['disableAutoMode', 'disable'], ['disableDeepLinkRegistration', 'disable'],
  ['enableArtifact', false], ['bashEditDiffEnabled', false], ['precomputeCompactionEnabled', false],
]);
/** What Briefy sets whatever yours say: no command in a skill's text runs past Briefy's gate, and the CLI brings in
 *  nothing of its own beside what was checked here. */
const FORCED: Readonly<Record<string, unknown>> = {
  disableSkillShellExecution: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false, disableCommandPluginSources: true,
} satisfies Partial<Record<Published, unknown>>;
/** A job answered from its own text reads none of your settings, so its flag settings say this. */
export const NO_SYNC = { syncClaudeAiSkills: false, syncClaudeAiPlugins: false } as const;
const rulings: ReadonlyMap<string, string> = new Map(Object.entries(RULED));
const UNKNOWN = 'Briefy does not know what it does';
/** The CLI's own sandbox, and what its auto mode is told: taken whole by a worker with no sandbox of Briefy's, where the
 *  CLI's own check decides each call as the person set it up. */
export type Open = { readonly open: boolean };
const BOXED: Open = { open: false };
const OPENS: ReadonlySet<string> = new Set<Published>(['sandbox', 'autoMode']);
/** The size each model's conversation is compacted at, as the user's own `modelSettings` set it: all of them that comes, since
 *  Briefy chooses the effort. */
export const windowsIn = (models: unknown): Readonly<Record<string, Readonly<Record<string, unknown>>>> =>
  Object.fromEntries(Object.entries(isObject(models) ? models : {}).flatMap(([model, set]) => {
    const size = isObject(set) ? set[WINDOW] : undefined;
    return typeof size === 'number' || size === 'auto' ? [[model, { [WINDOW]: size }]] : [];
  }));
const windowsAlone = (models: unknown): boolean => {
  const taken = windowsIn(models);
  return isObject(models) && Object.entries(models).every(([model, set]) => model in taken && isObject(set) && Object.keys(set).length === 1);
};
/** A setting that stays out, named: of one that comes in part, what came. */
const outNamed = (key: string, value: unknown): string => (key === 'modelSettings' && Object.keys(windowsIn(value)).length > 0 ? `${key} but its ${WINDOW}` : key);
const rulingOn = (key: string, value: unknown, { open }: Open): string => {
  if (open && OPENS.has(key)) return COMES;
  if (key === 'modelSettings' && windowsAlone(value)) return APART;
  if (key in FORCED && value === FORCED[key]) return APART;
  return SWITCHES.has(key) && value !== SWITCHES.get(key) ? TURNS_ON : rulings.get(key) ?? UNKNOWN;
};

/** The rules of yours that only narrow what a worker may do. */
const NARROWS: ReadonlySet<string> = new Set(['deny', 'ask']);
/** …and, with no sandbox of Briefy's, the ones that allow. */
const ruleTaken = (key: string, { open }: Open): boolean => NARROWS.has(key) || (open && key === 'allow');

/** A path rule from the folder its settings are kept in, and what a path means as a pattern. */
const FROM_FOLDER = /^(Read|Edit)\(\/(?!\/)/u, PATTERN = /[\\*?[\]]/gu;
/** A rule as it reads from any settings: a path that starts at `folder` is said from the disk's root. */
const rootedIn = (folder: string) => (rule: string): string => rule.replace(FROM_FOLDER, (_whole, tool: string) => `${tool}(/${folder.replace(PATTERN, String.raw`\$&`)}/`);
/** Your `permissions`, each path rule in them said as `rootedIn` says it. */
export const permissionsFrom = (permissions: unknown, folder: string): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Object.entries(isObject(permissions) ? permissions : {}).map(([key, value]) => [key, Array.isArray(value) ? value.map((rule: unknown) => (typeof rule === 'string' ? rootedIn(folder)(rule) : rule)) : value]));

const textsIn = (list: unknown): readonly string[] => (Array.isArray(list) ? list.filter((rule): rule is string => typeof rule === 'string') : []);
/** The permission rules of one settings file. */
export type Rules = { readonly deny: readonly string[]; readonly ask: readonly string[]; readonly allow: readonly string[] };
export const NO_RULES: Rules = { deny: [], ask: [], allow: [] };
export const rulesIn = (settings: Readonly<Record<string, unknown>>, folder: string): Rules => {
  const permissions = permissionsFrom(settings['permissions'], folder), rules = (key: string): readonly string[] => textsIn(permissions[key]);
  return { deny: rules('deny'), ask: rules('ask'), allow: rules('allow') };
};
const LIFTS = /^(Read|Edit)\(!/u;
/** The two in one list. A pattern that lifts others lifts those before it in the same list, and in the CLI's own files never
 *  one of another file: so the repository's come first, and one of the user's that would lift them stays out. One that lifts
 *  what is allowed stays: it can only narrow. */
export const joinedRules = (repo: Rules, own: Rules): Rules | undefined => {
  const beside = (theirs: readonly string[], yours: readonly string[]): readonly string[] => [...theirs, ...yours.filter((rule) => theirs.length === 0 || !LIFTS.test(rule))];
  const deny = beside(repo.deny, own.deny), ask = beside(repo.ask, own.ask), allow = [...repo.allow, ...own.allow];
  return deny.length + ask.length + allow.length === 0 ? undefined : { deny, ask, allow };
};

/** Your settings as a worker reads them, less your hooks (`own-programs.ts`): the ones that come, your deny and ask rules,
 *  and what Briefy sets itself. `open`: for a worker with no sandbox; `folder`: where your settings are
 *  kept, so a path rule holds for the paths it does there. */
export const settingsCarried = (own: Readonly<Record<string, unknown>>, open: Open, folder: string): Readonly<Record<string, unknown>> => ({
  ...Object.fromEntries(Object.entries(own).filter(([key, value]) => rulingOn(key, value, open) === COMES)),
  // In one file a model's own size wins over the one for all.
  ...windowGiven(), ...(Object.keys(windowsIn(own['modelSettings'])).length === 0 ? {} : { modelSettings: windowsIn(own['modelSettings']) }),
  ...FORCED,
  permissions: Object.fromEntries(Object.entries(permissionsFrom(own['permissions'], folder)).filter(([key]) => ruleTaken(key, open))),
});

/** A line for each reason a setting of yours stays out, naming every one it holds back. */
export const settingsLeftOut = (own: Readonly<Record<string, unknown>>, open = BOXED): readonly string[] => {
  const permissions = isObject(own['permissions']) ? Object.keys(own['permissions']).filter((key) => !ruleTaken(key, open)).map((key) => [`permissions.${key}`, ANSWERS] as const) : [];
  const out = [...Object.entries(own).map(([key, value]) => [outNamed(key, value), rulingOn(key, value, open)] as const).filter(([, why]) => why !== COMES && why !== APART), ...permissions];
  return [...new Set(out.map(([, why]) => why))].map((why) => `your settings ${out.filter(([, w]) => w === why).map(([key]) => key).join(', ')} left out: ${why}`);
};
