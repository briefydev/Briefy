// Which candidate is the front (R22): the user's choice if it is available, else Claude's strongest line by default
// (task row 95), else the fastest path E0 has measured. The order is data, dated; re-rank from E0, never by feel. A preference names a line
// by one of its models, and stands for the newest of that line its family offers (task row 63).
import type { Candidate } from './index.js';
import { COMPAT, discovered } from './catalog.js';
import type { AuthStatus } from './auth.js';
import { KEYS, keyRows, type KeySpec } from './keys.js';
import { calledOf, lineOf, rowsCalled } from './models.js';
import { offlineCandidate } from './offline.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { asAdapterId, runsNoWorker, splitIdentity } from '../workers/adapter.js';
import { frontPays, unavailableCliChats } from './index.js';
import { CHAT_ON_KEY, CHAT_UNCHOSEN, NO_INSTALLED_CHAT, PLAN_CHAT_SETUP } from './logins.js';
export { cliInstallation, planInstallation } from './cli-bins.js';
export { calledOf, rowsCalled } from './models.js';

type Preference = { readonly id: string; readonly reason: string };

/** Default order: Claude first (owner's choice), its strongest line first (the owner, 2026-10-08: "noone will use
 *  briefy chat if its not the smartest"), API paths before plan sessions (E0: sessions ≥ 1.5 s/turn). */
const PREFERENCE: readonly Preference[] = [
  { id: 'anthropic-api:claude-opus-5-5', reason: 'default: Claude over the API, its strongest line (task row 95)' },
  { id: 'anthropic-api:claude-sonnet-5', reason: 'Claude over the API, Sonnet (E0 pending: no key on 2026-08-26)' },
  { id: 'anthropic-api:claude-haiku-4-5', reason: 'Claude over the API, 4,096-token cache floor (E0 pending)' },
  // The line's newest, then its next newest: on 2026-10-08, Opus 5.5 and Opus 5.
  { id: 'claude-session:claude-opus-5-5', reason: 'default without a key: plan session, Opus 5.5 — the plan’s own default, the one its CLI runs (task row 95); one component written in 10.7 s against Opus 5’s 12.7 s (probe 2026-09-25)' },
  { id: 'claude-session:claude-sonnet-5', reason: 'plan session, Sonnet — the default where the plan offers no Opus: E0 2026-08-26 p50 1,478 ms' },
  { id: 'claude-session:claude-opus-5', reason: 'plan session, the stronger tier — slower than sonnet (E0 pending 2026-08-30)' },
  { id: 'claude-session:claude-fable-5', reason: 'plan session, the strongest tier — slowest (E0 pending 2026-08-30)' },
  { id: 'openai-api:gpt-5.6-luna', reason: 'raw API, effort none, auto-cached prefix (E0 pending)' },
  { id: 'openai-api:gpt-5-nano', reason: 'raw API, cheapest (E0 pending)' },
  { id: 'claude-session:claude-haiku-4-5', reason: 'plan session: E0 2026-08-26 p50 3,162 ms' },
  { id: 'codex-thread:', reason: 'Codex thread: E0 2026-08-26 p50 ≈ 6.2 s (boot per turn) — last resort' },
  { id: 'codex-native-thread:', reason: 'Briefy’s own native Codex login, explicitly enabled in Settings' },
  // Below every sign-in (D18: API key → plan session → Codex thread → local): what answers when nothing is
  // signed in, rather than the offline front. A local model or an endpoint of the developer's own is chosen
  // over a login only by `/use`.
  { id: 'ollama:', reason: 'a local model — nothing is signed in' },
  { id: 'openai-compat:', reason: 'an endpoint of yours — nothing is signed in' },
];

export type FrontChoice = { readonly candidate: Candidate; readonly reason: string };

/** What one preference takes of the candidates left: a family's every candidate where it names only the family
 *  (`codex-thread:`), else **the newest of the named model's line** in that family — when the vendor ships Sonnet 5.5,
 *  the Sonnet preference is it the day its sign-in lists it, with no edit here (task row 63). */
const takenBy = (pref: Preference, left: readonly Candidate[]): readonly Candidate[] => {
  const at = pref.id.indexOf(':') + 1;
  const mine = left.filter((c) => c.id.startsWith(pref.id.slice(0, at)));
  const model = pref.id.slice(at);
  if (model === '') return mine;
  const { line } = lineOf(model);
  const newest = mine.filter((c) => lineOf(c.model).line === line).sort((a, b) => lineOf(b.model).version - lineOf(a.model).version)[0];
  return newest === undefined ? [] : [newest];
};

/** Each candidate's place in the preference order, each preference taking from what the ones before it left — so two
 *  preferences of one line are its newest and its next newest. A candidate no preference takes has none. */
const placed = (available: readonly Candidate[]): ReadonlyMap<string, number> => {
  const at = new Map<string, number>();
  PREFERENCE.forEach((pref, i) => {
    for (const c of takenBy(pref, available.filter((x) => !at.has(x.id)))) at.set(c.id, i);
  });
  return at;
};

export const chooseFront = (available: readonly Candidate[], preferred: string | null = null): FrontChoice | null => {
  const chosen = available.find((c) => c.id === preferred);
  if (chosen) return { candidate: chosen, reason: 'chosen by the user' };
  if (preferred?.startsWith('codex-native-thread:') === true) return null;
  const at = placed(available);
  const first = rankCandidates(available, at)[0];
  const place = first === undefined ? undefined : at.get(first.id);
  return first === undefined || place === undefined ? null : { candidate: first, reason: PREFERENCE[place]?.reason ?? '' };
};

/** A remembered own-CLI choice is exact: no model ranking or other login replaces it. */
export const startingFront = (available: readonly Candidate[], preferred: string | null, o: { readonly keepChat?: string; readonly planLogin?: boolean; readonly planChat?: () => boolean } = {}): FrontChoice | null => {
  // The plan-chat switch belongs to a kept chat: the installed CLI's own chat needs none.
  const kept = o.keepChat === 'keep';
  const setup = kept && available.length === 0 && o.planLogin === true ? () => o.planChat?.() === true ? 'Choose a chat model in /settings models.' : PLAN_CHAT_SETUP : undefined;
  if (!kept) return { candidate: available.find((c) => c.id === preferred) ?? offlineCandidate(setup), reason: 'this repo’s CLI chat choice' };
  return chooseFront(available, preferred) ?? (available.length === 0 ? { candidate: offlineCandidate(setup), reason: 'no model is signed in' } : null);
};

type Selection = {
  readonly available: () => readonly Candidate[];
  readonly current: () => string;
  readonly keep: (id: string) => Promise<void>;
  readonly apply: (next: Candidate, reason: string) => Promise<void>;
  readonly cancelled?: () => boolean;
};

const choiceProblem = (o: Selection): string | null => (o.cancelled?.() === true ? 'Chat choice cancelled' : null);
const selectedReady = (selected: Result<string, string>): Result<void, string> => selected.ok ? ok(undefined) : selected;
/** /use and the turn's selector share this setter even when their options are spread into separate objects. */
const selections = new WeakMap<Selection['keep'], { readonly id: string; readonly done: Promise<Result<string, string>>; readonly durable: () => boolean }>();

/** What a name several rows carry is answered with: each row's id, which names it alone, and what pays for it.
 *  `pick`: the command that takes one of them. `paid`: the caller's own words, where a row needs more than its quota says. */
export const severalCalled = (word: string, rows: readonly (Pick<Candidate, 'id' | 'quota'> | { readonly id: string; readonly paid: string })[], pick = '/use <id>'): string =>
  `${String(rows.length)} models are called ${word}: ${rows.map((c) => `${c.id} (${'paid' in c ? c.paid : frontPays(c)})`).join(', ')} · ${pick} picks one`;

/** The id of the row a typed word names for a role that spawns, or the word itself where it names none. An adapter or its
 *  identity is that word, whatever a row is called. Rows that run no worker count too: a name one of them shares with a
 *  row on your key must not pick the key unasked. `pick`: the command that takes one id of several. */
export const rowNamed = (rows: readonly Pick<Candidate, 'id' | 'model' | 'short' | 'quota'>[], word: string, pick: string): Result<string, string> => {
  const named = asAdapterId(splitIdentity(word).adapter) !== null ? [] : rowsCalled(rows, word);
  return named.length > 1 ? err(severalCalled(word, named.map((c) => ({ id: c.id, paid: `${frontPays(c)}${runsNoWorker(c.id) ? ', chat only' : ''}` })), pick)) : ok(named[0]?.id ?? word);
};

const appliedFront = async (o: Selection, next: Candidate, opts?: { readonly fresh?: boolean }): Promise<Result<string, string>> => {
  const same = next.id === o.current();
  if (same && opts?.fresh !== true) return ok(`Chat model: ${calledOf(next)}`);
  await o.apply(next, same ? 'signed in again' : 'chosen by the user');
  return ok(same ? `Chat model: ${calledOf(next)} · signed in again` : `Chat model is now ${calledOf(next)}`);
};

/** A choice made durable before its provider opens: kept as this repo's, and still wanted once the write landed. */
const durably = async (o: Selection, id: string): Promise<Result<void, string>> => {
  const kept = await tryCatch(() => o.keep(id));
  if (!kept.ok) return err(`could not remember this repo’s chat choice: ${kept.error.message}`);
  const problem = choiceProblem(o);
  return problem === null ? ok(undefined) : err(problem);
};

/** The existing /use and picker operation. An own-CLI choice must be durable before its provider opens. */
const selectingFront = async (o: Selection, next: Candidate, opts?: { readonly fresh?: boolean }): Promise<Result<string, string>> => {
  const id = next.id;
  const kept = await durably(o, id);
  if (!kept.ok) return kept;
  const offered = o.available().find((c) => c.id === id);
  if (offered === undefined) return err(`${id} is unavailable; your repo’s choice is unchanged. Choose another installed CLI with /use.`);
  const applied = await tryCatch(() => appliedFront(o, offered, opts));
  return applied.ok ? applied.value : err(applied.error.message);
};

/** A row picked by its name is answered with what pays for it, which the name alone does not say; one on a key always is. */
const pickedSaid = (said: Result<string, string>, next: Candidate, word: string): Result<string, string> =>
  said.ok && (next.id !== word || next.quota === 'api') ? ok(`${said.value} · paid by ${frontPays(next)}`) : said;

export const selectFront = (o: Selection, word: string, opts?: { readonly fresh?: boolean }): Promise<Result<string, string>> => {
  if (o.cancelled?.() === true) return Promise.resolve(err('Chat choice cancelled'));
  const [next, ...others] = rowsCalled(o.available(), word);
  if (next === undefined) return Promise.resolve(err(`No chat model named ${word}`));
  if (others.length > 0) return Promise.resolve(err(severalCalled(word, [next, ...others])));
  let durable = false;
  const done = selectingFront({ ...o, keep: async (chosen) => { await o.keep(chosen); durable = true; } }, next, opts).then((said) => pickedSaid(said, next, word));
  selections.set(o.keep, { id: next.id, done, durable: () => durable });
  return done;
};

/** The key a row runs on — the family before its colon is that key's — or undefined for every other row. */
const keyOfRow = (id: string): KeySpec | undefined => KEYS.find((k) => id.startsWith(`${k.family}:`));
const keyState = (spec: KeySpec): string => keyRows().find((r) => r.vendor === spec.vendor)?.state ?? 'none';

/** A row that is a model of your own beside the installed CLIs: on a key, on this machine, or on a server you added. */
const ownModel = (id: string): boolean => keyOfRow(id) !== undefined || id.startsWith('ollama:') || id.startsWith(`${COMPAT}:`);

/** **What a chat not chosen yet is told** (the welcome card, `briefy doctor`), by the rows offered: the first line asks
 *  which CLI answers — or, where models of your own are all there is, which of them. */
export const unchosenSaid = (offered: readonly string[]): string => (offered.every(ownModel) ? CHAT_ON_KEY : CHAT_UNCHOSEN);

/** Why a remembered row is not offered, and the way back to it: a key's own words where the row runs on one. */
const unavailableSaid = (id: string): string => {
  const spec = keyOfRow(id);
  if (spec === undefined) return `${id} is unavailable; your repo’s choice is unchanged. Choose another installed CLI with /use.`;
  const word = spec.words[0] ?? spec.vendor;
  const why = { off: `is off — /key ${word} on brings it back`, none: `is not kept here — /key ${word} opens a hidden box for one`, on: 'does not list that model now' }[keyState(spec)] ?? 'is not on';
  return `${id} is unavailable: your ${spec.name} ${why}. Your repo’s choice is unchanged; /use picks another.`;
};

/** **Where a chat kept on a key's row goes when you switch that key off** — what `/key off` says of it, "every role on
 *  it is back on your plan": the same vendor's installed CLI (`keys.ts plan.installed`), on the same model where its
 *  rows are that CLI's own, else its own row. Never written, as `front-refit.ts` never writes its move: the repo's
 *  choice still names the key's row, so `/key on` brings the chat back to it.
 *
 *  **Only on your word.** A key that is simply not there — never kept, or your shell's variable absent this time — moves
 *  nothing: a company's key and your own plan can be two accounts, and the chat says why it has no model instead
 *  (`unavailableSaid`). `forgotten`: the key was here and you forgot it in this daemon's life (`front-refit.ts`), which
 *  `/key forget` says the same of. Undefined: no move. */
export const planTwin = (saved: string, available: readonly Candidate[], o: { readonly forgotten?: boolean } = {}): { readonly to: Candidate; readonly reason: string } | undefined => {
  const spec = keyOfRow(saved);
  if (spec === undefined) return undefined;
  const state = keyState(spec);
  if (state !== 'off' && !(state === 'none' && o.forgotten === true)) return undefined;
  const { family, models } = spec.plan.installed;
  const same = models ? available.find((c) => c.id === `${family}:${saved.slice(saved.indexOf(':') + 1)}`) : undefined;
  const to = same ?? available.find((c) => c.id === `${family}:cli`);
  return to === undefined ? undefined : { to, reason: `your ${spec.name} is ${state === 'off' ? 'off' : 'forgotten'} — its installed CLI answers on that CLI’s own login` };
};
/** Whether the chat stands on that CLI already: where a move off a key's row left it, it stays — worked out again each
 *  turn, a model its sign-in stopped listing reopened the chat on another row and its thread began again. */
const onTwin = (saved: string, current: string): boolean => {
  const spec = keyOfRow(saved);
  return spec !== undefined && current.startsWith(`${spec.plan.installed.family}:`);
};

type Asked = { readonly others: boolean; readonly noCli: boolean; /** The model you chose before, offered first. */ readonly before?: Candidate | undefined };
/** The words of the card that asks what chats: its question, and what it says of the rows it does not list. */
const asked = (rows: readonly Candidate[], said: Asked): { readonly asks: string; readonly more: string } => {
  const more = said.others ? '\nYour other models are in /model.' : '';
  if (!said.noCli && said.before === undefined) return { asks: 'Which installed CLI should provide chat for this repo?', more };
  const bills = rows.some((c) => keyOfRow(c.id) !== undefined) ? ' A model on your API key bills that key.' : '';
  const before = said.before === undefined ? '' : ` ${said.before.short} is the one you chose before.`;
  return { asks: `${said.noCli ? 'No installed CLI can chat here. ' : ''}Which model should provide chat for this repo?${before}${bills}`, more: said.noCli ? '' : more };
};
/** A row's option on the card: its short name, or its id where another row shares that name. */
const labelOf = (c: Candidate, rows: readonly Candidate[]): string => (rows.some((r) => r !== c && r.short === c.short) ? c.id : c.short);

type ChatConsent = {
  readonly answer: () => string;
  readonly save: (answer: 'keep' | 'move') => Promise<void>;
  readonly legacy: () => readonly Candidate[];
  /** A plan login is here and its chat inside Briefy is switched off: one more way a kept chat gets a model back. */
  readonly planOff?: () => boolean;
};
const chatConsents = new WeakMap<ChatConsent['save'], Promise<Result<string, string>>>();
const KEEP_CHAT = 'Keep today’s chat';
const MOVE_CHAT = 'Move to an installed CLI';
/** **The answer can be said again** (2026-11-28): `/settings chat keep|move` (`harness/settings-said.ts chatSaid`). The
 *  card asked once and "remembered", and nothing changed it after — and each answer has a dead end the other word
 *  leads out of, which is said there: a kept chat whose model is gone, and a move with no CLI to move to. */
const CHAT_WORD = '/settings chat keep|move';
/** Its last clause is the step a card offers (`harness/fault.ts`): the one that needs nothing more of you. The plan-chat
 *  switch is named where it is a way too, as the no-model stand-in named it here before this refusal took its place. */
const keptChatGone = (at: { readonly planOff: boolean }): string =>
  `The chat you kept has no model signed in now — /key adds an API key${at.planOff ? ', or /settings plan-chat on chats on your plan inside Briefy' : ''}; /settings chat move chats on an installed CLI`;
const MOVE_BACK = '/settings chat keep goes back to your API or ChatGPT chat.';
/** A chat that moving would lose: one the list of installed CLIs does not offer. A key's own rows stand in that list
 *  (`index.ts candidates`), so the keep-or-move card is not the question for one: the chat you chose on a key is kept
 *  (`keyChat`), and any other first line asks which row answers (`askWhich`). */
const keepableChat = (candidate: Candidate | undefined, offered: readonly Candidate[]): boolean =>
  candidate !== undefined && (candidate.quota === 'api' || candidate.id.startsWith('codex-thread:')) && !offered.some((c) => c.id === candidate.id);

/** One asking card, on the existing front selector; its answer is kept by the existing role settings.
 *  `chat` supplies the live global keep/move answer and today's candidates separately from exact CLI rows.
 *  Its setter must reject failed writes and keep the same identity across repos, so they share a pending card.
 *  The startup caller owns config, listing and which rows /use offers. */
export const cliChoice = (o: Selection & {
  readonly saved: () => string | undefined;
  readonly preferred: () => string | null;
  readonly ready: () => Promise<void>;
  readonly ask: (text: string, options: readonly string[]) => Promise<string>;
  readonly select: (id: string) => Promise<Result<string, string>>;
  readonly chat?: ChatConsent;
  /** A model lent to the chat for a while, by its row's id, or null (`key-door.ts lend`). */
  readonly lent?: () => string | null;
}): (() => Promise<Result<void, string>>) => {
  let pending: Promise<Result<void, string>> | null = null;
  let answered: Result<string, string> | null = null;
  // No CLI can chat here: why, and each CLI by its own cause. An installed, signed-in Claude Code CLI is offered as a
  // row of its own (`claude-chat.ts claudeBinaryCandidates`), so this is reached only where none is found.
  const noChat = async (): Promise<string> => `${NO_INSTALLED_CHAT}.\n${await unavailableCliChats()}${o.chat?.answer() === 'move' && o.chat.legacy().length > 0 ? `\n${MOVE_BACK}` : ''}`;
  const select = async (id: string): Promise<Result<string, string>> => {
    const selected = await tryCatch(() => o.select(id));
    return selected.ok ? selected.value : err(selected.error.message);
  };
  const apply = async (next: Candidate, reason: string): Promise<Result<void, string>> => {
    const applied = await tryCatch(() => o.apply(next, reason));
    return applied.ok ? ok(undefined) : err(applied.error.message);
  };
  const restore = async (): Promise<Result<void, string>> => {
    const legacy = startingFront(o.chat?.legacy() ?? o.available(), o.preferred(), { keepChat: 'keep' });
    if (legacy === null) return err('no front available: no API key, no plan login (R22)');
    if (legacy.candidate.id === o.current()) return ok(undefined);
    return apply(legacy.candidate, legacy.reason);
  };
  /** `keep`, where there is a chat to keep; where its model is gone, the way out rather than "no model is signed in". */
  const kept = (): Promise<Result<void, string>> => ((o.chat?.legacy() ?? o.available()).length === 0 ? Promise.resolve(err(keptChatGone({ planOff: o.chat?.planOff?.() === true }))) : restore());
  const settledSelection = async (saved: string): Promise<Result<void, string>> => {
    const pending = selections.get(o.keep);
    if (pending?.id === saved) {
      const prior = await pending.done;
      if (!prior.ok && !pending.durable()) return prior;
    }
    const problem = choiceProblem(o);
    return problem === null ? ok(undefined) : err(problem);
  };
  const remembered = async (saved: string): Promise<Result<void, string>> => {
    if (o.current() !== saved && answered !== null && !answered.ok) return answered;
    const settled = await settledSelection(saved);
    if (!settled.ok) return settled;
    const next = o.available().find((c) => c.id === saved);
    if (next === undefined) {
      if (onTwin(saved, o.current())) return ok(undefined);
      const twin = planTwin(saved, o.available());
      return twin === undefined ? err(unavailableSaid(saved)) : apply(twin.to, twin.reason);
    }
    if (o.current() === saved) return ok(undefined);
    return apply(next, 'this repo’s CLI chat choice');
  };
  const askConsent = async (chat: ChatConsent): Promise<Result<string, string>> => {
    const answer = await o.ask(`Keep today’s API or ChatGPT chat, or move chat to your installed CLI? Briefy remembers this answer; ${CHAT_WORD} changes it.`, [KEEP_CHAT, MOVE_CHAT]);
    if (answer !== KEEP_CHAT && answer !== MOVE_CHAT) return err('Chat choice cancelled');
    const word = answer === KEEP_CHAT ? 'keep' : 'move';
    const kept = await tryCatch(() => chat.save(word));
    if (!kept.ok) return err(`could not remember your chat choice: ${kept.error.message}`);
    return ok(word);
  };
  const consent = async (): Promise<Result<string, string>> => {
    const chat = o.chat;
    if (chat === undefined) return ok('');
    const shared = chatConsents.get(chat.save);
    if (shared !== undefined) return shared;
    const word = chat.answer();
    if (word === 'keep' || word === 'move') return ok(word);
    if (o.saved() !== undefined || !keepableChat(chooseFront(chat.legacy(), o.preferred())?.candidate, o.available())) return ok('');
    const question = tryCatch(() => askConsent(chat)).then((result) => result.ok ? result.value : err(result.error.message)).finally(() => {
      // Cancellation or a failed write asks again next turn: liveConfig publishes an answer only once it is on disk.
      chatConsents.delete(chat.save);
    });
    chatConsents.set(chat.save, question);
    return question;
  };
  /** The model of your own you chose before — on a key, this machine or a server of yours — offered first on a new
   *  folder's card, never started unasked. Not after `move`, and never a model only lent to the chat (`key-door.ts lend`). */
  const chosenBefore = (available: readonly Candidate[]): Candidate | undefined => {
    const before = o.chat?.answer() === 'move' || o.lent?.() === o.preferred() ? null : o.preferred();
    return before === null ? undefined : available.find((c) => c.id === before && ownModel(c.id));
  };
  /** The card that asks what chats. Of the CLIs alone where one is here: a key lists many models, and one of them can
   *  share its short name with a CLI's row — your own models are said to be in `/model`, where each stands under its
   *  heading. Where your own models are all there is, of them, and the card says what a key's model bills. */
  const askWhich = async (rows: readonly Candidate[], said: Asked): Promise<Result<void, string>> => {
    const clis = rows;
    const { asks, more } = asked(rows, said);
    const answer = await o.ask(`${asks}\n${await unavailableCliChats(said.noCli ? [] : clis.filter((c) => !ownModel(c.id)).map((c) => c.id))}${more}`, clis.map((c) => labelOf(c, clis)));
    // `keep` said while this card stood (`/settings chat keep` runs at once): the pick would be written as the kept
    // chat's own choice, over the one it had. The line is sent again, and acts on the word.
    const problem = choiceProblem(o) ?? (o.chat?.answer() === 'keep' ? 'Your chat choice changed while choosing; send your line again.' : null);
    if (problem !== null) return err(problem);
    const id = clis.find((c) => labelOf(c, clis) === answer || c.id === answer)?.id ?? answer;
    const selected = await select(id);
    if (selected.ok && choiceProblem(o) === null) answered = selected;
    return selectedReady(selected);
  };
  const pick = async (): Promise<Result<void, string>> => {
    const saved = o.saved();
    if (saved !== undefined) return remembered(saved);
    if (answered !== null) return selectedReady(answered);
    const available = o.available();
    if (available.length === 0) return err(await noChat());
    const clis = available.filter((c) => !ownModel(c.id));
    const rows = clis.length > 0 ? clis : available;
    const before = chosenBefore(available);
    return askWhich(before === undefined ? rows : [before, ...rows.filter((c) => c !== before)], { others: clis.length < available.length, noCli: clis.length === 0, before });
  };
  const interrupted = (): Promise<Result<void, string>> | null => {
    return o.cancelled?.() === true ? Promise.resolve(err('Chat choice cancelled')) : null;
  };
  const run = async (): Promise<Result<void, string>> => {
    const before = interrupted();
    if (before !== null) return before;
    const answer = await consent();
    if (!answer.ok) return answer;
    const problem = choiceProblem(o);
    if (problem !== null) return err(problem);
    if (answer.value === 'keep') return interrupted() ?? kept();
    await o.ready();
    return interrupted() ?? pick();
  };
  return () => {
    pending ??= tryCatch(run).then((result) => result.ok ? result.value : err(result.error.message)).finally(() => { pending = null; });
    return pending;
  };
};

/** Where a candidate's family first stands in the preference order: its id up to and with the colon. */
const familyRank = (c: Candidate): number => {
  const own = c.id.slice(0, c.id.indexOf(':') + 1);
  // An installed CLI's models stand where its plan's own would: no preference names them, and they sank under every other.
  const family = own === 'claude-binary:' ? 'claude-session:' : own;
  const i = PREFERENCE.findIndex((p) => p.id.startsWith(family));
  return i < 0 ? PREFERENCE.length : i;
};

/** The picker's order (task row 58): the families in preference order, each in its own sign-in's order. Ranked
 *  model by model, a model no dated preference names — every one a vendor adds — sank under every other family
 *  (the owner's opus-4-8 sat below the gpt rows). The sort is stable, so the order inside a family is the list's. */
export const listCandidates = (available: readonly Candidate[]): readonly Candidate[] => [...available].sort((a, b) => PAID_FIRST[a.quota] - PAID_FIRST[b.quota] || cliRank(a) - cliRank(b) || familyRank(a) - familyRank(b));

/** **Your installed CLIs stand together, above the models of a plan** (2026-11-23): no preference names their rows, so
 *  Claude Code's sank to the foot of the list, under two CLIs whose sign-in was unknown and apart from Codex's — the
 *  owner, signed in on a max plan: "why cant i see claude, i already have claude". Claude first, as in `PREFERENCE`. */
const INSTALLED_CLIS: readonly string[] = ['claude-binary:cli', 'codex-native-thread:cli'];
const cliRank = (c: Candidate): number => {
  const i = INSTALLED_CLIS.indexOf(c.id);
  if (i >= 0) return i;
  const [family, , model] = c.id.split(':');
  return family === 'acp' && model === undefined ? INSTALLED_CLIS.length : INSTALLED_CLIS.length + 1;
};

/** **How you pay, first** (task row 125): your plans, then this machine, then your API keys — the picker heads each group
 *  once (`ui/screens/picker-rows.ts`) and the keys you can add close the last. Inside a group, the families' order. */
const PAID_FIRST: Readonly<Record<Candidate['quota'], number>> = { plan: 0, local: 1, api: 2 };

/** Every candidate in preference order, model by model: what a fallback takes the first of (`front-session.ts`). */
export const rankCandidates = (available: readonly Candidate[], at: ReadonlyMap<string, number> = placed(available)): readonly Candidate[] => {
  const rank = (c: Candidate): number => at.get(c.id) ?? PREFERENCE.length;
  return [...available].sort((a, b) => rank(a) - rank(b));
};

/** A discovered catalog is not a login. Explain missing native rows without enabling or changing a route. **Nothing
 *  where Codex is already a row** (first-time walk, 2026-11-28): the installed CLI's own row stood as choice 2 while
 *  the card above it said "Codex detected · native login is off in this instance" — a first day's question with no
 *  answer on the screen. Where Codex is not offered at all, it says so in plain words, with the one step. */
export const nativePickerNotice = (auth: AuthStatus, o: { readonly enabled: boolean }, fronts: readonly { readonly id: string }[]): string => {
  if (fronts.some((f) => f.id.startsWith('codex-native-thread:'))) return '';
  if (auth.nativeCodex?.ok === false) return auth.nativeCodex.error;
  if (o.enabled) return 'Native Codex is enabled. Restart Briefy after setup to load its models; /codex-login shows setup.';
  return discovered('codex-thread').length === 0 ? '' : 'Codex is installed but not offered here: its own login is off for this Briefy. /codex-login native shows how to turn it on, then restart Briefy.';
};
