// `/settings` and `/marks` as the daemon answers them (2026-10-01). On the cockpit `/settings` opens the dialog and
// never reaches here (`ui/derive.ts HELD`); this is the same reading for a client that has no dialogs — the phone,
// the relay, a script — so "what are my settings?" has an answer wherever it is asked. `/marks` is the one setting
// the client used to hold alone: it is kept in the config now, like the theme beside it, and every client paints it.
import { featureSaid, featuresSaid, readConfig, writeConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { basename } from 'node:path';
import { asMarks, MARKS, marksOf } from '../core/theme.js';
import type { SettingsView } from '../core/rpc.js';
import type { TaskControls } from '../tools/types.js';
import { readSettings, type ViewDeps } from './settings-view.js';
import { fastWordOf } from './effort.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { ChatChoice } from './choices.js';
import { PLAN_CHAT_NAME } from '../providers/logins.js';
import type { Front, FrontOptions } from './front.js';

const usd = (n: number): string => `$${String(n)}`;
const listed = (names: readonly string[]): string => (names.length === 0 ? 'none' : names.join(', '));
const named = (folder: string): string => (basename(folder) === '' ? folder : basename(folder));

const onOff = (v: SettingsView, pick: (v: SettingsView) => boolean): string => (pick(v) ? 'on' : 'off');
const linearSaid = (v: SettingsView): string => (v.linear.connected ? `connected${v.linear.team === '' ? '' : `, team ${v.linear.team}`}` : 'not connected');
const slackSaid = (v: SettingsView): string => (v.slack.connected ? (v.slack.paired ? 'paired' : 'connected') : 'not connected');

/** Your rules that set how Briefy works (task row 93), in the rules tab's words: what each is with no rule saying otherwise. */
const ruleOf = (v: SettingsView, kind: SettingsView['rules']['held'][number]['kind']): string | undefined => v.rules.held.find((h) => h.kind === kind)?.value;
const rulesSaid = (v: SettingsView): string =>
  `rules · new rules ${v.rules.fresh === 'here' && v.rules.here ? 'stay in their project' : 'hold everywhere'} · co-author line ${ruleOf(v, 'coauthor') ?? 'off'} · merge into ${ruleOf(v, 'into') ?? 'your checkout’s branch'} · work lands ${ruleOf(v, 'way') ?? 'squashed, planned work by merge commit'}`;

/** The groups a line each, in the dialog's own order and words: work, rules, limits, look, browser, doors, about. */
type Now = { readonly folder: string; readonly mode: string; readonly theme: string };
const LINES: readonly ((v: SettingsView, now: Now) => string)[] = [
  (_v, now) => `settings for ${named(now.folder)}`,
  (v, now) => `work · mode ${now.mode} · effort ${v.effort} · review finished work ${v.review} · write tests first ${v.tests} · next-line guess ${v.suggest} · review PRs here ${onOff(v, (x) => x.prReviews)} · fast mode ${fastWordOf(v.fast)}`,
  rulesSaid,
  (v) => `models · ${PLAN_CHAT_NAME} ${onOff(v, (x) => x.planChat)} · /settings plan-chat on|off`,
  (v) => `limits · ${usd(v.limits.goalUsd)} per planned work · ${usd(v.limits.dayUsd)} a day · ${String(v.limits.workers)} tasks at once`,
  (v, now) => `look · theme ${now.theme} · marks ${v.marks}`,
  (v) => `browser · ${v.browser === '' ? 'automatic: the extension, else your open Chrome, else Briefy’s own' : `always ${v.browser}`} · learn sites ${onOff(v, (x) => x.learn.idle)} · keep plans ${onOff(v, (x) => x.learn.decisions)} · local eye ${onOff(v, (x) => x.eye)}`,
  (v) => `connections · Linear ${linearSaid(v)} · Slack ${slackSaid(v)} · phone ${v.relay ? 'set up' : 'not set up'} · code search: ${listed(v.context)} · site logins: ${listed(v.logins)} · ChatGPT plan: ${v.chatgpt ? 'connected' : 'not connected'} · API keys: ${listed((v.keys ?? []).filter((k) => k.state !== 'none').map((k) => `${k.name} ${k.state}`))} · agent keys in use: ${String(v.maskedLogins)}`,
  (v) => `about · Briefy ${v.about.version === '' ? 'from source' : v.about.version} · sandbox ${v.about.jail} · ${v.about.home}`,
  () => 'in the terminal, ^A s or ≡ settings at the foot of the sidebar opens them as a dialog',
];

export const settingsText = (v: SettingsView, now: Now): string => LINES.map((line) => line(v, now)).join('\n');

/** `/settings` for a client with no dialogs: the view, as text. */
const settingsSaid = async (d: ViewDeps, now: { readonly mode: string; readonly theme: string }): Promise<string> => `${settingsText(await readSettings(d), { ...now, folder: d.cwd })}\n${await featuresSaid(d.config)}`;

/** The settings row and text clients use this same durable switch. */
export const planChatSaid = async (plan: ChatChoice['plan'], rest: readonly string[]): Promise<Result<string, string>> => {
  const [word] = rest;
  if (rest.length !== 1 || (word !== 'on' && word !== 'off')) return err('usage: /settings plan-chat on|off');
  if (plan === undefined) return err(`${PLAN_CHAT_NAME} setting is unavailable`);
  const kept = await tryCatch(() => plan.save(word === 'on'));
  return kept.ok ? ok(`${PLAN_CHAT_NAME} ${word}`) : err(`${PLAN_CHAT_NAME} not kept — ${kept.error.message}`);
};

/** **The keep-or-move card's answer, said again** (2026-11-28): `/settings chat keep|move`, and bare, what it is now.
 *  The card asked once, "Briefy remembers this answer", and nothing changed it after: `keep` hid the installed CLIs
 *  for good and `move` the chat you had. It is the card's own two words, kept by its own setter, and your next line
 *  acts on it (`providers/front.ts cliChoice`). With own calls off the card is never asked and the word decides
 *  nothing, which is said rather than kept.
 *
 *  **`keep` names the model and who is billed before it is kept, and keeps nothing where there is no such chat.** The
 *  card is drawn only for a chat that exists; the typed word is anyone's, and on a machine with a key it would have
 *  moved a chat that was never on that key onto it, under a sentence that named neither. */
const CHAT_USAGE = 'usage: /settings chat keep|move';
const CHAT_NOW: Readonly<Record<string, string>> = { keep: 'kept on your API or ChatGPT model', move: 'on an installed CLI' };
const BILLED: Readonly<Record<Kept['quota'], string>> = { api: 'billed to your API key', plan: 'on your plan', local: 'on this machine, billed to nobody' };
const NOTHING_KEPT = 'nothing to keep: no API key or ChatGPT plan model is signed in here · /key adds a key';
const MOVE_SAID = 'chat moves to an installed CLI, from your next line: the one this project chose, or it asks which · /settings chat keep goes back';
type Kept = NonNullable<ReturnType<Front['keeps']>>;
const keepSaid = (kept: Kept): string => `chat goes to ${kept.model}, ${BILLED[kept.quota]}, from your next line · /settings chat move goes to an installed CLI`;
const chatWord = (rest: readonly string[]): Result<'' | 'keep' | 'move', string> => {
  const [word = ''] = rest;
  return rest.length <= 1 && (word === '' || word === 'keep' || word === 'move') ? ok(word) : err(CHAT_USAGE);
};
/** The word kept, and what it means from the next line: for `keep`, the model and who is billed. */
const wordKept = async (chat: Pick<ChatChoice, 'save'>, said: 'keep' | 'move', keeps: Front['keeps']): Promise<Result<string, string>> => {
  const lands = said === 'keep' ? keeps() : null;
  if (said === 'keep' && lands === null) return err(NOTHING_KEPT);
  const kept = await tryCatch(() => chat.save(said));
  if (!kept.ok) return err(`chat choice not kept — ${kept.error.message}`);
  return ok(lands === null ? MOVE_SAID : keepSaid(lands));
};
export const chatSaid = async (chat: Pick<ChatChoice, 'answer' | 'save'> | undefined, rest: readonly string[], at: { readonly ownCalls: boolean; readonly keeps: Front['keeps'] }): Promise<Result<string, string>> => {
  const word = chatWord(rest);
  if (!word.ok) return word;
  if (chat === undefined) return err('the chat choice is unavailable here');
  if (!at.ownCalls) return ok('no effect while own calls are off here: /model chooses the chat');
  if (word.value === '') return ok(`chat ${CHAT_NOW[chat.answer()] ?? 'as each project chose'} · /settings chat keep|move`);
  return wordKept(chat, word.value, at.keeps);
};

const SWITCHES = ['plan-chat', 'chat'];
export const settingsCommand = async (o: FrontOptions, front: Pick<Front, 'list' | 'keeps'>, rest: readonly string[]): Promise<string | Result<string, string>> => {
  if (!SWITCHES.includes(rest[0] ?? '')) return (await featureSaid(rest)) ?? settingsSaid({ cwd: o.cwd, repo: o.repo, store: o.store, tasks: o.tasks, fleet: o.fleet }, { mode: o.tasks.profile(), theme: o.theme() });
  const saved = rest[0] === 'chat' ? await chatSaid(o.chat, rest.slice(1), { ownCalls: o.tasks.ownCalls(), keeps: front.keeps }) : await planChatSaid(o.chat?.plan, rest.slice(1));
  // Either word changes which models the chat lists: every client's picker is told to read them again.
  if (saved.ok) o.bus.emit({ type: 'models.discovered', models: front.list().length, asked: new Date().toISOString() });
  return saved;
};

/** `/own-calls [on|off]`, for this folder. On by default (`config.ts OWN_CALLS_DEFAULT`, the owner's decision 1,
 *  2026-11-16); on uses the existing code rules for permissions, unanswered worker questions, failed-check recourse and
 *  review depth without a model call. Off is the old way, kept as the way out until it is deleted after the launch gate. */
const OWN_CALLS_SAID = { on: 'own calls in workers on here, the default — Briefy’s code rules decide permissions, unanswered worker questions, failed-check recourse and review depth without a model call; unsettled permissions ask you or park', off: 'own calls in workers off here — Briefy’s own separate calls, the old way, kept until it is removed · /own-calls on goes back to the default' };
export const ownCallsSaid = async (d: Pick<TaskControls, 'ownCalls' | 'setOwnCalls'>, rest: readonly string[]): Promise<Result<string, string>> => {
  const [said = ''] = rest;
  if (said === '') return ok(OWN_CALLS_SAID[d.ownCalls() ? 'on' : 'off']);
  if (said !== 'on' && said !== 'off') return err(`no such word: ${said} · /own-calls on|off`);
  await d.setOwnCalls(said);
  return ok(OWN_CALLS_SAID[said]);
};

/** `/marks [dots|symbols]`: kept in the config, and every client paints it from there (`settings.changed`). */
export const marksSaid = async (rest: readonly string[], config = paths.config): Promise<Result<string, string>> => {
  const [said = ''] = rest;
  if (said === '') return ok(`marks ${marksOf((await readConfig(config)).marks)} · ${MARKS.join(' · ')}`);
  const wanted = asMarks(said);
  if (wanted === null) return err(`no such marks: ${said} · ${MARKS.join(' · ')}`);
  const saved = await writeConfig(config, { marks: wanted });
  return saved.ok ? ok(`marks ${wanted}`) : err(`marks: not kept — ${saved.error}`);
};
