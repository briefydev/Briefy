// The list of front candidates this machine can run right now (R22): keys and logins, never assumptions.
import { anthropicProvider } from './anthropic.js';
import { acpCandidates } from './acp.js';
import { cursorCli } from './cursor-cli.js';
import { cachedOllamaModels, endpointsNow, keysOf, ollamaV1, type AuthStatus, type Endpoint } from './auth.js';
import type { ModelServer } from './local-window.js';
import { endpointServer, ollamaServer } from './server-window.js';
import { wholeHarness } from './claude-own.js';
import { claudeBinaryCandidates, claudeChatProvider } from './claude-chat.js';
import type { FrontTools } from './mcp-rpc.js';
import { codexThreadProvider } from './codex-thread.js';
import { codexChat } from './codex-chat.js';
import { codexModels } from './codex-models.js';
import type { HeardLimit } from '../core/meter.js';
import { nativeChat, nativeSignIn } from './native-chat.js';
import { nativeProblem } from './native-control.js';
import { COMPAT, compatFamily, discovered, mergeModels, offered } from './catalog.js';
import { capabilityOf, costUsd, isModelId, MODELS, modelIds, ownCodexChat, searchesOnly, shortOf, type Known } from './models.js';
import { sessionPlanNow, keyNow, keyRows, paidByKey, planNow } from './keys.js';
import type { CliLogin } from './claude-status.js';
import { cliRowOf } from '../ui/screens/model-words.js';
import { ANY_ONE, CHAT_WAYS, NO_CHAT, NO_INSTALLED_CHAT } from './logins.js';
import { faulted } from '../core/fault.js';
import type { Result } from '../core/result.js';
import type { RoomOnlyId } from '../workers/adapter.js';
import { planSaid } from './plan-limits.js';
import { offlineCandidate } from './offline.js';
import { OPENAI_URL, openaiProvider } from './openai.js';
import type { Billing, CliTurnOptions, Dispatch, Effort, Launch, ManagedTool, OpenedOn, OwnDoor, Provider, Usage } from './types.js';

export type Candidate = {
  readonly id: string;
  readonly model: string;
  /** One glyph for the model's family, so a client can mark a row without knowing a vendor's name (R18). */
  readonly mark: string;
  /** The model with its family prefix dropped — what a row and the status bar print. */
  readonly short: string;
  /** `short` is its CLI's own name for the model, which an answer says too, in place of the id. */
  readonly named?: true;
  /** What tells it from another row of the same name. */
  readonly apart?: string;
  readonly effort: Effort;
  /** From the R23 table; null when the path hides the model's cache semantics (plan sessions). */
  readonly cacheMinTokens: number | null;
  /** plan: $0 within the login's window · api: priced per token from the R23 table · local: a model on this
   *  machine, $0 (D18). */
  readonly quota: Billing;
  /** Priced — by the R23 table, or on a key by the fetched price list (task row 63) — **and served by its vendor**.
   *  False for a model nothing has priced, for every local model, and for every model an endpoint of the developer's
   *  own serves — even one whose name the table knows, because that server's price is not the vendor's. Still
   *  pickable; on a key the picker says "price unknown" beside it rather than inventing a number, and `/models` says
   *  `cost: ?`. */
  readonly priced: boolean;
  /** The vendor's own login, for the client to hand the terminal to when this login has lapsed (S5 card). */
  readonly signIn?: { readonly command: string; readonly args: readonly string[] };
  /** Lazy: plan sessions spawn a CLI on construction, so only selected candidates may open. */
  readonly open: (on?: OpenedOn) => Provider;
  /** The chat whose turns each name their model: rows with one word are that chat's models, and a pick among them goes on in
   *  its conversation and its process. */
  readonly chat?: string;
  /** Whose saved conversations it takes up: rows with one word share them. Only a path opened with `OpenedOn` saves its
   *  own, so a question asked on a fresh connection leaves none in your CLI's list. */
  readonly saves?: string;
  /** The same model on a session that holds **no tool of any kind** — none of ours and none of the vendor's —
   *  built that way rather than asked per call, because a session path takes its tools at creation and a
   *  request's `tools: []` never reached it (R20 pass 6, B7: a worker's question was put to a session that
   *  could read any file on the machine and start a task). **What every aside is put to, and the only thing** —
   *  a plan, a spec, a worker's question (27.1 row 1.50). Null where the path cannot build one, and then the
   *  aside is refused rather than opened on `open`. The codex CLI turns its tools off only by config, so its
   *  sealed thread reads what to turn off from the CLI itself — every feature it has on, and every MCP server
   *  the person's config names (`codex-sealed.ts`, 2026-09-24); null had put a codex supervisor's planner out. */
  readonly sealed: (() => Provider) | null;
  /** The door a pick's check asks through, where `open` answers only inside a turn (`answers.ts`). */
  readonly proof?: () => Provider;
};

export type CandidateContext = CliTurnOptions & {
  readonly prefix: string;
  /** …as one of the chat's two sessions opens on it, where they are not told the same. */
  readonly prefixFor?: (launch: Launch) => string;
  readonly cwd: string;
  readonly tools: readonly ManagedTool[];
  readonly dispatch: Dispatch;
  /** The one global opt-in for integrated Claude plan chat; absent means off. Workers and rooms do not read it. */
  readonly planChat?: () => boolean;
  readonly cliBin?: () => string | null;
  readonly planBin?: () => string | null;
  /** The existing front's turn-token boundary, also used by persistent CLI-hosted MCP callbacks. */
  readonly frontTools?: FrontTools;
  readonly acpBin?: (front: string) => string | null;
  /** The door the model's own harness reaches Briefy through (task row 99): where it is given, the chat runs in its
   *  maker's whole harness on a path that has one. */
  readonly own?: OwnDoor;
};

/** The Codex model the dated list names (R23, verified 2026-09-02): the row until the login's catalog has answered,
 *  which then lists itself (`catalog.ts offered`). */
const CODEX_MODELS: readonly string[] = ['gpt-5.6-luna'];

/** The models a Claude plan sign-in can name (R23: dated options, verified 2026-08-30 against the vendor's
 *  model list — the plan path hides pricing and cache, so the priced table stays API-only; a model the plan
 *  does not carry fails its first turn and the login card says so). The rows only until the login has said what it
 *  offers; then its own list, in its own order, is the picker (`catalog.ts offered`, task row 58). */
const SESSION_MODELS: readonly string[] = ['claude-sonnet-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-fable-5', 'claude-haiku-4-5'];

const CLAUDE_MARK = '✳';
const OPENAI_MARK = '⬢';
/** A model on this machine, and a server of the developer's own: neither is a vendor, so neither wears one's glyph. */
const LOCAL_MARK = '⌂';
const COMPAT_MARK = '⬡';
/** A CLI you drive that is neither vendor's: the command you type for it, unmarked by any family. */
const OTHER_MARK = '◇';

/** How a CLI you drive is named on screen (task row 64): its maker's name for it and the glyph its models wear in the
 *  picker — said here because the screen may not spell either (R18), so both travel to it as data. `warm`: its mark
 *  wears the theme's warm hue. Any other CLI is the command you type for it. */
export type CliFace = { readonly name: string; readonly mark: string; readonly warm?: true };
/** The other CLIs by their products' own names (task row 107): `gemini`, `copilot` and `cursor` stood in lowercase beside
 *  Claude Code and Codex, the command where every other answer had a name. The command you type is `ROOM_WORDS`'. */
const NAMED: Readonly<Record<RoomOnlyId, string>> = { gemini: 'Gemini', copilot: 'Copilot', cursor: 'Cursor', opencode: 'OpenCode', amp: 'Amp', aider: 'Aider', kilo: 'Kilo Code', pi: 'Pi', droid: 'Droid', qwen: 'Qwen Code', kimi: 'Kimi', grok: 'Grok', crush: 'Crush', goose: 'Goose' };
const FACES: Readonly<Record<string, CliFace>> = { 'claude-code': { name: 'Claude Code', mark: CLAUDE_MARK, warm: true }, 'claude-code-key': { name: 'Claude Code', mark: CLAUDE_MARK, warm: true }, codex: { name: 'Codex', mark: OPENAI_MARK }, ...Object.fromEntries(Object.entries(NAMED).map(([id, name]) => [id, { name, mark: OTHER_MARK }])) };
export const cliFace = (id: string): CliFace => FACES[id === 'codex-native' ? 'codex' : id] ?? { name: id, mark: OTHER_MARK };
/** The CLI a chat runs its commands in as the user whatever the switch for their own work says, by its name, or '' where that covers it. */
export const asYouIn = (candidate: string): string => {
  if (ownCodexChat(candidate)) return `the installed ${cliFace('codex').name} CLI`;
  const [family, cli = ''] = candidate.split(':');
  return family === 'acp' ? cliFace(cli).name : '';
};

/** **Who runs, and on what** (task row 125): each agent as the sidebar names it — its name, its mark, and what pays for its
 *  work — said as data, since the screen may not spell a vendor (R18). Briefy's own workers are named Briefy, wearing the
 *  mark of the key they run on. Where what pays is not Briefy's to know — a CLI on a login of its own — it says nothing. */
export type WorkerFace = CliFace & { readonly id: string; readonly paid: string };
const PLAN_WORDS: Readonly<Record<string, string>> = { max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise' };
/** Your API key, as an agent's line says it: the sidebar is 26 columns, and `✳ Claude Code · API key` was cut to `API ke`
 *  (task row 126). The cards and the picker, which have the room, say `API key`. */
const KEY_WORD = 'key';
const OWN: Readonly<Record<string, CliFace & { readonly paid: string }>> = {
  'raw-anthropic': { name: 'Briefy', mark: CLAUDE_MARK, paid: KEY_WORD },
  'raw-openai': { name: 'Briefy', mark: OPENAI_MARK, paid: KEY_WORD },
  'raw-ollama': { name: 'Briefy', mark: LOCAL_MARK, paid: 'this machine' },
};
const paidOf = (id: string): string => {
  if (id === 'claude-code') return PLAN_WORDS[sessionPlanNow() ?? ''] ?? '';
  if (id === 'claude-code-key') return KEY_WORD;
  if (id === 'codex-native') return 'ChatGPT';
  if (id === 'codex') return planNow() ? 'ChatGPT' : keyNow('openai') === null ? '' : KEY_WORD;
  return '';
};
/** **What pays for a worker's task, in a sentence's words** — what the board the chat reads says beside each task: from
 *  `$0.00` on a key worker mid-turn alone, the chat would say it "runs on your plan login". `your API key`, `your Max
 *  plan`, `this machine`; '' where it is not Briefy's to know. */
export const paysFor = (adapter: string): string => inWords(OWN[adapter]?.paid ?? paidOf(adapter));
export const YOUR_KEY = 'your API key';
/** A key or token kept for one CLI's agents (`/drive login`): not every one is an API key. */
export const AGENTS_KEY = 'the key you gave its agents';
const API_WORD = 'API key', PLAN_WORD = 'plan', UNREPORTED = 'billing not reported';
/** The short word a face or a picker row wears for what pays, in a sentence's words. */
const inWords = (paid: string): string => {
  if (paid === KEY_WORD || paid === API_WORD) return YOUR_KEY;
  if (paid === PLAN_WORD) return 'your plan';
  return paid === '' || paid === 'this machine' || paid === UNREPORTED ? paid : `your ${paid} plan`;
};
/** What pays, beside one of several choices: said also where it is not known. */
export const paidSaid = (pays = ''): string => (pays === '' ? 'what pays is not known here' : pays);
/** The end of a choice's answer where what it runs on bills your key; nothing for a plan or a local model. */
export const keyNote = (pays = ''): string => (pays === YOUR_KEY || pays === AGENTS_KEY ? ` · paid by ${pays}` : '');
export const workerKeyNote = (identity = ''): string => keyNote(paysFor(identity.split(':', 1)[0] ?? ''));
/** What pays for a chat model (task row 125): your plan by its name, your key, or this machine; read from `login`, the
 *  sign-in of the CLI it runs on, where one was read, so a CLI signed in with a key is not called a plan, and one whose
 *  sign-in does not say how it pays is called neither. */
export const frontPaid = (c: { readonly id: string; readonly quota: Billing }, login?: Pick<CliLogin, 'billing'>): string => {
  if (paidByKey({ quota: c.quota, login })) return API_WORD;
  if (c.quota === 'local') return 'this machine';
  if (login !== undefined && login.billing !== 'plan') return UNREPORTED;
  if (c.id.startsWith('claude-session:')) return PLAN_WORDS[sessionPlanNow() ?? ''] ?? 'plan';
  return /^(?:codex-thread|codex-native-thread):/u.test(c.id) ? 'ChatGPT' : PLAN_WORD;
};
/** What pays for a chat model in the words `paysFor` uses, by the sign-in of the CLI it runs on where one was read.
 *  `frontPaid`'s own stay: a phone's pick is checked by them. */
export const frontPays = (c: Parameters<typeof frontPaid>[0], login?: Pick<CliLogin, 'billing'>): string => inWords(frontPaid(c, login));
/** The sign-ins of the installed CLIs as last read, kept by row. */
export type SignIns = Readonly<Record<string, CliLogin>>;
/** A row's sign-in in such a reading: its own, or that of the installed CLI it runs on. */
export const signInOf = (logins: SignIns | undefined, id: string): CliLogin | undefined => logins?.[id] ?? logins?.[cliRowOf(id)];

const PLAN_FRONTS: Readonly<Record<string, string>> = { 'claude-session:': 'claude-code', 'claude-binary:': 'claude-code', 'codex-thread:': 'codex' };
/** These fronts use the same default connection as their CLI rooms. Per-room keys stay separate. */
export const frontAllowance = (c: { readonly id: string; readonly quota: Billing }): { readonly allowanceAdapter?: string; readonly heard?: readonly HeardLimit[] } => {
  if (c.quota !== 'plan') return {};
  // The installed CLI's rows and the plan session run on the one login its workers do.
  const allowanceAdapter = Object.entries(PLAN_FRONTS).find(([front]) => c.id.startsWith(front))?.[1];
  if (allowanceAdapter === undefined) return {};
  const heard = planSaid(allowanceAdapter);
  return { allowanceAdapter, ...(heard.length === 0 ? {} : { heard }) };
};

export const workerFaces = (): readonly WorkerFace[] => [
  ...Object.entries(FACES).map(([id, face]) => ({ id, ...face, paid: paidOf(id) })),
  { id: 'codex-native', ...cliFace('codex-native'), paid: 'ChatGPT' },
  ...Object.entries(OWN).map(([id, face]) => ({ id, ...face })),
];
/** Your own API keys as every surface says them (task row 109): from here, beside the CLIs' own names. */
export { keyRows, loginsBehind } from './keys.js';
export { keyGate, keysIn } from './key-in-line.js';

/** The placeholder a server that wants no key is sent: the SDK refuses an empty string. */
const NO_KEY = 'none';

/** What the R23 table says of a model, or nothing: a discovered model runs on the path's defaults. A plan path is read
 *  off the table alone — its CLI maps an effort its own way (thinking off where the API refuses it) — and a key's off
 *  whatever priced it (`capabilityOf`), whose effort is its API's. */
const tabled = (model: string, known: Known | null = isModelId(model) ? MODELS[model] : null): { readonly effort: Effort; readonly cacheMinTokens: number | null; readonly priced: boolean } => ({
  effort: known?.fastestEffort ?? 'none',
  cacheMinTokens: known?.cacheMinTokens ?? null,
  priced: known !== null,
});

const raw = (family: 'openai-api' | 'anthropic-api', mark: string, open: () => Provider, ids: readonly string[]): Candidate[] =>
  offered(ids, family, { datedFirst: true }).map((model) => ({
    id: `${family}:${model}`,
    model,
    mark,
    short: shortOf(model),
    ...tabled(model, capabilityOf(model)),
    quota: 'api',
    open,
    // A raw API holds nothing between calls: the tools are the request's, and an empty list sends none.
    sealed: open,
  }));

/** Whether the chat's session thinks as its CLI does by default (task row 95): every model but one the table says takes
 *  no effort — the plan's Haiku 4.5, which, let think, spent a minute and 11,616 tokens on a one-line count and got it
 *  wrong (2026-10-08). */
const thinksInChat = (model: string): boolean => !(isModelId(model) && MODELS[model].fastestEffort === null);

const sessionCandidates = (ctx: CandidateContext): Candidate[] =>
  offered(SESSION_MODELS, 'claude-session').map((model) => {
    const known = tabled(model);
    // Explicit plan-chat opt-in only (2026-11-08): the installed binary keeps its login and receives this chat's
    // prompts and MCP tools. Opt-in is the user's saved choice, not vendor permission. No sealed door is exposed.
    const open = (on?: OpenedOn): Provider => claudeChatProvider({ ...(on === undefined ? {} : { on }), model, effort: known.effort, ...(thinksInChat(model) ? { thinks: true } : {}), ...ctx, frontTools: undefined, ...(ctx.own === undefined ? {} : { harness: wholeHarness(ctx.own, ctx.prefix, ctx.cwd) }) });
    return { id: `claude-session:${model}`, model, mark: CLAUDE_MARK, short: shortOf(model), ...known, quota: 'plan', signIn: { command: 'claude', args: ['auth', 'login'] }, open, saves: 'claude', sealed: null };
  });

/** The row of the login's own default where its config names no model. */
const UNNAMED = 'default';

/** The model a codex row answers on, for the reasoning it is asked for (task row 63 review): its own name — or, for the
 *  login's own default its config names nowhere, the CLI's own first choice: its catalog's first row. */
export const answersOnOf = (label: string, configured: string | null): string => (configured === null && label === UNNAMED ? (discovered('codex-thread')[0] ?? label) : label);

/** The login's catalog (the dated model until it has answered), then the login's own default where the catalog does
 *  not carry it. The default is spawned without a `model` — the CLI's config decides — so a row that *is* the
 *  default hands over null. */
const codexCandidates = (auth: AuthStatus, ctx: CandidateContext): Candidate[] => {
  const own = auth.codexModel ?? UNNAMED;
  return mergeModels(offered(CODEX_MODELS, 'codex-thread'), [own]).map((label) => {
    const model = label === own ? null : label;
    // The front's tools, served to the thread (`mcp-http.ts`): the codex front had none — no browser, no board, no act.
    const answersOn = answersOnOf(label, auth.codexModel);
    const open = (): Provider => codexThreadProvider({ model, answersOn, prefix: ctx.prefix, cwd: ctx.cwd, tools: ctx.tools, dispatch: ctx.dispatch, ...(ctx.own === undefined ? {} : { own: ctx.own }) });
    // Sealed (B7): the CLI's own tools and the person's MCP servers off by config, read-only — the planner's door.
    const sealed = (): Provider => codexThreadProvider({ model, answersOn, prefix: ctx.prefix, cwd: ctx.cwd, sealed: true });
    // A scripted login (evals) is no login: its turns answer as no model does, never through the real codex — kept as
    // the front, every typed line would run it: a person's own tokens on a local eval, a codex with no login waiting on
    // CI (E91).
    const scripted = auth.scripted === true;
    return { id: `codex-thread:${label}`, model: label, mark: OPENAI_MARK, short: label, ...tabled(label), quota: 'plan', signIn: { command: 'codex', args: ['login'] }, open: scripted ? offlineCandidate().open : open, sealed: scripted ? null : sealed };
  });
};

/** Separate identities keep sharing-cap refusals and API billing choices off the explicit native login.
 *  Unresolvable homes offer no native choices and show their exact error on the fix card and unavailable list. */
const nativeCandidates = (signIn: NonNullable<AuthStatus['nativeCodex']>, ctx: CandidateContext): Candidate[] => {
  if (!signIn.ok) { nativeProblem(signIn.error); return []; }
  return offered(CODEX_MODELS, 'codex-native-thread').map((model) => ({
    id: `codex-native-thread:${model}`, model, mark: OPENAI_MARK, short: `${model} · own login`, ...tabled(model), quota: 'plan', signIn: signIn.value,
    open: () => nativeChat({ model, answersOn: model, ...ctx }),
    sealed: () => nativeChat({ model, answersOn: model, prefix: ctx.prefix, cwd: ctx.cwd, sealed: true }),
  }));
};

/** Only built connections are selectable. */
export const OWN_CLI_CHAT = 'codex-native-thread:cli';
/** Why a Codex row that runs tasks (`task-rows.ts`) is refused as the chat's pick, sent by a client that lists it there;
 *  null for any other word. A chat kept on the signed-in models offers them itself: a missing one is a name nobody offers. */
export const tasksOnly = (word: string, offered: readonly Pick<Candidate, 'id'>[]): string | null =>
  !word.startsWith('codex-thread:') || !offered.some((c) => c.id === OWN_CLI_CHAT) || offered.some((c) => c.id.startsWith('codex-thread:'))
    ? null
    : 'This Codex row runs tasks. Choose it for the worker or the reviewer; the chat runs on the installed Codex row.';

/** The CLIs that chat over ACP once installed, and every other that opens in a tab alone: it has no chat connection. */
const ACP_CHATS: readonly string[] = ['cursor', 'copilot'], TAB_ONLY = Object.keys(NAMED).filter((id) => !ACP_CHATS.includes(id));
const named = (ids: readonly string[]): string => ids.map((id) => cliFace(id).name).join(', ');
/** **What a line is answered with where nothing can chat**: that one model is needed and each way to one, then each CLI that
 *  is here and not ready by its own cause, and the rest by name. `more`: what the caller adds. */
export const noChatSaid = async (more: readonly string[]): Promise<Result<never, string>> => {
  const [signIn, { instead }] = await Promise.all([nativeSignIn({ create: false }), cursorCli()]);
  const said = [
    ...CHAT_WAYS, ...keyRows().filter((r) => r.state === 'off').map((r) => `· your ${r.name} is switched off: \`/key on\``),
    ...(signIn.ok ? [] : [`Codex · own login: ${signIn.error}`]), ...(instead === null ? [] : [instead('chat')]),
    `More CLIs that chat here once installed: ${named(ACP_CHATS.filter((id) => id !== 'cursor' || instead === null))}`,
    `Open in a tab with /drive, no chat yet: ${named(TAB_ONLY)}`, ...more,
  ].join('\n');
  return faulted(`${NO_INSTALLED_CHAT}\n${said}`, { fault: { what: NO_CHAT, why: `${ANY_ONE}\n${said}`, next: 'Then send your line again', fix: null, whole: true } });
};

/** Each CLI that could chat here and why it does not: offered rows are named as available, the rest by their cause. */
export const unavailableCliChats = async (installed: readonly string[] = []): Promise<string> => {
  const [signIn, cursor] = await Promise.all([nativeSignIn({ create: false }), cursorCli()]), missing = 'unavailable: CLI not installed', { instead } = cursor;
  return [
    ...(signIn.ok ? [] : [`Codex · own login — unavailable: ${signIn.error}`]),
    `Claude Code — ${installed.includes('claude-binary:cli') ? 'available: installed CLI · your plan' : missing}`,
    ...ACP_CHATS.map((id) => `${cliFace(id).name} — ${installed.includes(`acp:${id}`) ? 'available: installed CLI · your plan' : id === 'cursor' && instead !== null ? `unavailable: ${instead('chat')}` : missing}`),
    ...TAB_ONLY.map((id) => `${cliFace(id).name} — unavailable: chat connection not built`),
  ].join('\n');
};

/** The installed CLI's default model, and a row for each model it listed, on its login, on the existing app-server and dynamic tool connection.
 *  No private profile, catalog assumption, credential reader or forwarder participates in this path. */
const ownCliCandidates = (ctx: CandidateContext): Candidate[] => {
  const bin = ctx.cliBin?.() ?? null;
  if (bin === null) return [];
  const row = (at: Pick<Candidate, 'id' | 'model' | 'short'>): Candidate => ({
    ...at, mark: OPENAI_MARK, chat: OWN_CLI_CHAT, effort: 'none', cacheMinTokens: null, quota: 'plan', priced: false, signIn: { command: 'codex', args: ['login'] },
    sealed: null, saves: 'codex', ...codexChat(ctx, bin),
  });
  return [
    row({ id: OWN_CLI_CHAT, model: 'default', short: `${cliFace('codex').name} · installed CLI` }),
    ...codexModels().map((model) => row({ id: `${OWN_CLI_CHAT}:${model}`, model, short: model })),
  ];
};

/** What the price table cannot speak for (D18): a local model, and a model an endpoint of the developer's own
 *  serves. Effort and cache stay the path's defaults; the row is unpriced whatever its name, because the table's
 *  prices are the vendor's. A raw API holds nothing between calls, so the sealed session is the open one. */
const unpriced = (id: string, model: string, mark: string, o: { readonly short: string; readonly quota: Billing; readonly open: () => Provider }): Candidate => ({ id, model, mark, short: o.short, effort: 'none', cacheMinTokens: null, quota: o.quota, priced: false, open: o.open, sealed: o.open });

/** A chat on `model` of a model server, its window asked as the chat opens: the first answer has the room that leaves it,
 *  and nobody waits on the asking, which loads no model. */
const servedChat = (at: { readonly key: string; readonly url: string; readonly server: ModelServer }, model: string): Provider =>
  ({ ...openaiProvider(at.key, at.url, at.server), warm: () => { void at.server.windowOf(model, true); } });

/** Every tag Ollama has pulled, as detected — never a default the machine may not have (A7): `ollama:<tag>`, $0,
 *  on the same `/v1` root the local worker opens, the window on the bar the one Ollama says it runs the model at.
 *  The probe's live list first (A8: a model pulled while the daemon runs is a row on the next look), the boot's
 *  when the probe has nothing to say — the local worker's own rule, because an empty list is a timed-out probe,
 *  not an emptied machine. */
const localCandidates = (auth: AuthStatus): Candidate[] => {
  const live = cachedOllamaModels();
  return (live.length === 0 ? auth.ollamaModels : live).map((model) => unpriced(`ollama:${model}`, model, LOCAL_MARK, { short: model, quota: 'local', open: () => servedChat({ key: NO_KEY, url: ollamaV1(), server: ollamaServer }, model) }));
};

/** Every model an endpoint of the developer's own last listed (`discover.ts`, through the catalog):
 *  `openai-compat:<name>:<model>`, metered by someone — the row says `cost: ?` (D18). The endpoints are read
 *  live rather than off `auth`: `/model add` names one while the daemon runs. The window is the one the server says
 *  (`server-window.ts`). */
const endpointCandidates = (endpoints: readonly Endpoint[]): Candidate[] =>
  endpoints.flatMap((e) => discovered(compatFamily(e.name)).map((model) => unpriced(`${COMPAT}:${e.name}:${model}`, model, COMPAT_MARK, { short: `${model} @ ${e.name}`, quota: 'api', open: () => servedChat({ key: e.key, url: e.url, server: endpointServer(e) }, model) })));

/** USD for one call on this candidate: 0 on a plan login and a local model, the dated table's price — or the fetched
 *  list's (task row 63) — on a priced API row, and null where nothing here can know it: an endpoint of the developer's
 *  own, a model the key offers that neither has met (D18). Never a vendor's price for a model served from somewhere else. */
export const spentOn = (c: Pick<Candidate, 'model' | 'quota' | 'priced'>, u: Usage): number | null => (c.quota !== 'api' ? 0 : c.priced ? costUsd(c.model, u) : searchesOnly(u));

/** **Your own API keys' models** (task row 109), read live on the daemon's own logins: a key kept or switched off is a
 *  row here on the next look. The same rows whichever way the chat is listed. */
const keyCandidates = (auth: AuthStatus): Candidate[] => {
  const { responsesKey, messagesKey } = keysOf(auth);
  return [
    ...(responsesKey === null ? [] : raw('openai-api', OPENAI_MARK, () => openaiProvider(responsesKey, OPENAI_URL), modelIds('openai'))),
    ...(messagesKey === null ? [] : raw('anthropic-api', CLAUDE_MARK, () => anthropicProvider(messagesKey), modelIds('anthropic'))),
  ];
};

/** **With own calls on: your installed CLIs, and the models of each API key you keep on**. A list of the CLIs alone
 *  would give a key that is on no row anywhere — the picker offers only a key you lack — and `/key` says of it "its
 *  models are the api key rows in /model". A key is yours to choose as a CLI is:
 *  its rows stand last, under their own heading (`front.ts listCandidates`), and a chat or a task is on one only by your
 *  word — a pick, the first line's card, or the chat you chose before (`front.ts chosenBefore`).
 *
 *  **And what else is yours: a local model, and a model server you added**. Without a row, `/model add` would name one
 *  `/use` does not know, and a machine with a local model alone would be told nothing can chat. */
export const candidates = (auth: AuthStatus, ctx: CandidateContext): Candidate[] =>
  auth.scripted === true ? [] : [...ownCliCandidates(ctx), ...acpCandidates(ctx), ...claudeBinaryCandidates(ctx), ...(auth.nativeCodex === undefined ? [] : nativeCandidates(auth.nativeCodex, ctx)), ...keyCandidates(auth), ...localCandidates(auth), ...endpointCandidates(endpointsNow())];

/** The rows a kept chat (`/settings chat keep`) chooses from. Listing remains lazy; compare exact row IDs, since
 *  installed destinations may share a legacy family. */
export const legacyCandidates = (auth: AuthStatus, ctx: CandidateContext): Candidate[] => {
  const out: Candidate[] = [];
  const { codexLogin } = keysOf(auth);
  out.push(...keyCandidates(auth));
  if (auth.sessionLogin && ctx.planChat?.() === true) out.push(...sessionCandidates(ctx));
  if (codexLogin) out.push(...codexCandidates(auth, ctx));
  if (auth.nativeCodex !== undefined && auth.scripted !== true) out.push(...nativeCandidates(auth.nativeCodex, ctx));
  out.push(...localCandidates(auth), ...endpointCandidates(endpointsNow()));
  return out;
};
