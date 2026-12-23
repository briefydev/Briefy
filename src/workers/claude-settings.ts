// **Your CLI's settings, as a worker takes them**: every one but those named here, each with why it stays out. The table
// is held to the keys the CLI publishes (the Agent SDK's `Settings`), so a key a later SDK adds is ruled on here before
// this file compiles; and a key it does not publish is not known to be safe, so it stays out and is said.
//
// A setting comes along where no value of it can start a program outside the jail, hold a key, answer a permission, turn
// Briefy's hooks or jail off, or send the session elsewhere. One that only narrows what the CLI may do comes along too.
import type { Settings } from '@anthropic-ai/claude-agent-sdk';
import { isObject } from '../core/schema.js';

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
  disableAllHooks: GUARDS, allowedHttpHookUrls: GUARDS, httpHookAllowedEnvVars: GUARDS, disableSkillShellExecution: GUARDS,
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

  model: COMES, fallbackModel: COMES, availableModels: COMES, enforceAvailableModels: COMES, availableModelsMatch: COMES,
  deniedModels: COMES, modelOverrides: COMES, modelPicker: COMES, modelSettings: COMES, advisorModel: COMES,
  effortLevel: COMES, maxEffortLevel: COMES, alwaysThinkingEnabled: COMES, showThinkingSummaries: COMES, switchModelsOnFlag: COMES,
  outputStyle: COMES, language: COMES, attribution: COMES, attributionProject: COMES, includeCoAuthoredBy: COMES,
  includeGitInstructions: COMES, claudeMdExcludes: COMES, respectGitignore: COMES,
  skillListingMaxDescChars: COMES, skillListingBudgetFraction: COMES, skillOverrides: COMES, disableBundledSkills: COMES,
  syncClaudeAiSkills: COMES, syncClaudeAiPlugins: COMES, disableCommandPluginSources: COMES, pluginSuggestionMarketplaces: COMES,
  allowedMcpServers: COMES, deniedMcpServers: COMES, disableClaudeAiConnectors: COMES,
  disableReplyCheck: COMES, disableAgentView: COMES, disableRemoteControl: COMES, disableWorkflows: COMES, disableArtifact: COMES,
  enableArtifact: COMES, disableAutoMode: COMES, disableDeepLinkRegistration: COMES, isolatePeerMachines: COMES, dialogExpiry: COMES,
  bashEditDiffEnabled: COMES, bashOutputMaxChars: COMES, taskOutputMaxChars: COMES, respondToBashCommands: COMES,
  autoCompactEnabled: COMES, autoCompactWindow: COMES, precomputeCompactionEnabled: COMES, idleCompaction: COMES,
  fileCheckpointingEnabled: COMES, todoFeatureEnabled: COMES, showClearContextOnPlanAccept: COMES, promptSuggestionEnabled: COMES,
  theme: COMES, editorMode: COMES, keybindingFlavor: COMES, vimInsertModeRemaps: COMES, tui: COMES, viewMode: COMES, verbose: COMES,
  prUrlTemplate: COMES, footerLinksRegexes: COMES, companyAnnouncements: COMES, feedbackSurveyRate: COMES, feedbackDrafts: COMES,
  spinnerTipsEnabled: COMES, spinnerVerbs: COMES, spinnerTipsOverride: COMES, syntaxHighlightingDisabled: COMES, maxProseWidth: COMES,
  terminalTitleFromRename: COMES, emojiCompletionEnabled: COMES, voice: COMES, voiceEnabled: COMES, prefersReducedMotion: COMES,
  timeFormat: COMES, timeZone: COMES, preferredNotifChannel: COMES, autoScrollEnabled: COMES, wheelScrollAccelerationEnabled: COMES,
  showTurnDuration: COMES, showMessageTimestamps: COMES, terminalProgressBarEnabled: COMES,
};
const rulings: ReadonlyMap<string, string> = new Map(Object.entries(RULED));
const UNKNOWN = 'Briefy does not know what it does';
const rulingOn = (key: string): string => rulings.get(key) ?? UNKNOWN;

/** The rules of yours that only narrow what a worker may do. */
const NARROWS: ReadonlySet<string> = new Set(['deny', 'ask']);

/** Your settings as a worker reads them, less your hooks (`own-programs.ts`): the ones that come, your deny and ask rules,
 *  and no command a skill's text would run past Briefy's gate. */
export const settingsCarried = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({
  ...Object.fromEntries(Object.entries(own).filter(([key]) => rulingOn(key) === COMES)),
  disableSkillShellExecution: true,
  permissions: isObject(own['permissions']) ? Object.fromEntries(Object.entries(own['permissions']).filter(([key]) => NARROWS.has(key))) : {},
});

/** A line for each reason a setting of yours stays out, naming every one it holds back. */
export const settingsLeftOut = (own: Readonly<Record<string, unknown>>): readonly string[] => {
  const permissions = isObject(own['permissions']) ? Object.keys(own['permissions']).filter((key) => !NARROWS.has(key)).map((key) => [`permissions.${key}`, ANSWERS] as const) : [];
  const out = [...Object.keys(own).map((key) => [key, rulingOn(key)] as const).filter(([, why]) => why !== COMES && why !== APART), ...permissions];
  return [...new Set(out.map(([, why]) => why))].map((why) => `your settings ${out.filter(([, w]) => w === why).map(([key]) => key).join(', ')} left out: ${why}`);
};
