import { screenOfView } from '../ui/screens/opened.js';
import { asRole, SHOWN_ROLES } from '../core/roles.js';
import { selectOperation, commandForm, lineOf, operationOf, type CommandAction, type CommandChoice, type CommandField, type CommandForm, type CommandSpec } from '../ui/command-form.js';
import { workerOfTab } from '../ui/cockpit-tree.js';
import { taskChoices } from './command-choices.js';
import { operationFor, previewName, readingCommand, settingsTarget, specFor } from '../ui/command-spec.js';
import { knownIn } from '../ui/derive.js';
import { TABS } from '../ui/settings-rows.js';
import { barRow, rowsOf, shown, thirdLine, type SettingRow, type SettingsInput } from '../ui/settings-model.js';
import { SETTINGS_OPEN } from '../ui/settings-keys.js';
import { unpickable } from '../ui/modal-stack.js';
import type { Session } from './session.js';
import { answerText, readCommand, readText } from './command-read.js';
import { settingsIn } from '../ui/screens/settings-dialog.js';
import { commandFailed, currentForm, editCommand, refreshCommand, submitCommand, type CommandDeps } from './command-run.js';

/** **A command typed on a task's own tab is about that task** (the first-time walk, 2026-11-28: `/done` on the agent's
 *  tab still opened a form asking which task). Its operation's task field takes the task in front (`workerOfTab`) where
 *  that field lists it — an agent for `/done`, a queued task for `/first` — and the form goes on to its next field; the
 *  Briefy tab names no task, and the selection there is viewing, never addressing, so nothing is chosen for you. */
const inFront = (s: Session, f: CommandForm): CommandForm => {
  const field = operationOf(f)?.fields[0];
  const taskId = workerOfTab(s.state().ui.cockpit);
  const listed = field?.key !== 'task' ? [] : taskChoices(s, field.source ?? 'task', f.spec.name);
  const choice = taskId === null ? onlyReady(field, listed) : listed.find((c) => c.value === taskId);
  return choice === undefined ? f : { ...f, at: 1, values: { ...f.values, task: choice.value }, known: { ...f.known, task: [choice] } };
};
/** **One finished task is the one a bare `/merge` means** (walk 7): it goes straight to that task's merge card, which
 *  still asks before anything lands. Several are a pick of those alone. */
const onlyReady = (field: CommandField | undefined, listed: readonly CommandChoice[]): CommandChoice | undefined => (field?.source === 'ready' && listed.length === 1 ? listed[0] : undefined);
/** A bare `/merge` with nothing finished opens no form whose search would take the next chat lines: the line goes on
 *  to the daemon, which says what is waiting. */
const nothingReady = (s: Session, spec: CommandSpec): boolean => spec.operations.length === 1 && spec.operations[0]?.fields[0]?.source === 'ready' && taskChoices(s, 'ready', spec.name).length === 0;
/** A command's own form, opened — unless it would list nothing (`nothingReady`), when the line goes on as typed. */
const openSpec = (s: Session, spec: CommandSpec, changed: () => void, run: CommandDeps | undefined): boolean => {
  if (nothingReady(s, spec)) return false;
  const index = workerOfTab(s.state().ui.cockpit) === null ? undefined : spec.onTask;
  open(s, spec, changed, { ...(index === undefined ? {} : { index }), ...(run === undefined ? {} : { run }) });
  return true;
};
/** Nothing left for the form to ask once the task is chosen: every other field is optional. */
const settledBy = (f: CommandForm): boolean => (f.values['task'] ?? '') !== '' && (operationOf(f)?.fields.slice(1) ?? []).every((x) => x.optional === true);

let nextForm = 0;
/** A form the task in front settled goes straight on: a plain command as the line it makes, as if typed with its id
 *  (`/done 18`); one with a preview, a confirmation, a reading or a hand-off as its Enter would (`submitCommand`), so a
 *  stop or a merge still asks before it acts. */
const goOn = (s: Session, run: CommandDeps, f: CommandForm, changed: () => void): void => {
  const op = operationOf(f);
  if (op?.handoff === undefined && op?.read !== true && previewName(f) === null) {
    s.patch({ commandForm: null });
    run.runLine(lineOf(f));
    return;
  }
  void submitCommand(s, run, f).catch((error: unknown) => { commandFailed(s, f, error); }).finally(changed);
};
/** `run`: where a form the task in front settles goes on by itself (`goOn`). */
const open = (s: Session, spec: CommandSpec, changed: () => void, o: { readonly index?: number; readonly run?: CommandDeps } = {}): void => {
  const made = commandForm(spec, ++nextForm);
  const form = inFront(s, o.index === undefined ? made : selectOperation(made, o.index));
  s.patch({ commandForm: form, screen: null, surface: null, modalScroll: 0, deck: false });
  if (o.run !== undefined && settledBy(form)) { goOn(s, o.run, form, changed); return; }
  void refreshCommand(s, form).catch((error: unknown) => { commandFailed(s, form, error); }).finally(changed);
  if (spec.status === undefined) return;
  const seq = s.state().attached_seq;
  void s.props.client.call('turn.run', { input: spec.status }).then((r) => {
    const at = currentForm(s, form, seq);
    if (at !== null && at.operation === form.operation) s.patch({ commandForm: { ...at, message: r.ok ? answerText(r.value) : r.error, bad: !r.ok } });
  }).catch((error: unknown) => { commandFailed(s, form, error); }).finally(changed);
};
const openSettings = (s: Session, setting: string): void => {
  const tab = TABS.findIndex((t) => rowsOf(t).some((r) => r.id === setting));
  s.patch({ settings: { ...SETTINGS_OPEN, tab: Math.max(0, tab), row: Math.max(0, rowsOf(TABS[tab]).filter(shown(settingsIn(s.frame()))).findIndex((r) => r.id === setting)) }, modalScroll: 0 });
};
/** The picker only with a model to pick, as `/model` and `rolePicker` open it: an empty one is drawn nowhere and still
 *  holds Esc. Without one the line goes on as typed, to the daemon's own answer, or into the follow-ups while a turn
 *  runs. Opened regardless (2026-11-16), `/models` typed during an answer vanished and Esc no longer dropped a follow-up. */
const picked = (s: Session, patch: Parameters<Session['patch']>[0]): boolean => {
  if (unpickable(s.state().extra.fronts) !== null) return false;
  s.patch(patch);
  return true;
};
/** Why `/role supervisor` opens no picker: there is none to choose for, and the old sentence named a command that is
 *  then refused (`role-command.ts`, 2026-11-28). */
const NO_SUPERVISOR = 'There is no supervisor here: workers and code rules do that work. /role worker and /role reviewer choose their models.';
const openModel = (s: Session, name: string): boolean => {
  if (name === '/models' || name === '/use') return picked(s, { picking: true, pick: -1, pickFor: 0 });
  const word = /^\/role\s+(\w+)$/u.exec(name)?.[1];
  const role = word === undefined ? null : asRole(word);
  if (role === null) return false;
  const index = SHOWN_ROLES.indexOf(role);
  if (index >= 0) return picked(s, { commandForm: null, picking: true, pick: -1, pickFor: index });
  readText(s, 'Role unavailable', NO_SUPERVISOR);
  return true;
};
/** A command's form with its first field chosen already, on the next one. */
const openAt = (s: Session, spec: CommandSpec, changed: () => void, first: Readonly<Record<string, CommandChoice>>): CommandForm | null => {
  open(s, spec, changed);
  const f = s.state().ui.commandForm ?? null;
  if (f === null) return null;
  const at = { ...f, at: 1, values: Object.fromEntries(Object.entries(first).map(([key, c]) => [key, c.value])), known: Object.fromEntries(Object.entries(first).map(([key, c]) => [key, [c]])) };
  s.patch({ commandForm: at });
  return at;
};
const partialTask = (s: Session, name: string, changed: () => void): boolean => {
  const match = /^(\/(?:switch|rename|tell|into))\s+#?(\S+)$/u.exec(name);
  const spec = specFor(match?.[1] ?? '');
  if (spec === null) return false;
  const task = Object.values(s.state().tree.tasks).find((t) => t.taskId === match?.[2] || t.name === match?.[2]);
  if (task === undefined) return false;
  openAt(s, spec, changed, { task: { value: task.taskId, label: `#${task.taskId} · ${task.name || task.brief}`, description: task.state } });
  return true;
};
/** `/drive <cli> resume`: your conversations with that CLI, listed at once. */
const chatsOf = (s: Session, name: string, changed: () => void): boolean => {
  const cli = /^\/drive\s+(\S+)\s+resume$/u.exec(name)?.[1];
  const spec = cli === undefined ? null : specFor('/drive resume');
  if (cli === undefined || spec === null) return false;
  const f = openAt(s, spec, changed, { cli: { value: cli, label: cli } });
  if (f !== null) void editCommand(s, f, 1).catch((error: unknown) => { commandFailed(s, f, error); }).finally(changed);
  return true;
};
export const openCommandFlow = (s: Session, line: string, changed: () => void = () => undefined, run?: CommandDeps): boolean => {
  const name = line.trim().replace(/^\/room(?=\s|$)/u, '/drive');
  const setting = settingsTarget[name];
  if (setting !== undefined) { openSettings(s, setting); return true; }
  if (openModel(s, name) || partialTask(s, name, changed) || chatsOf(s, name, changed)) return true;
  const spec = specFor(name);
  if (spec !== null) return openSpec(s, spec, changed, run);
  const operation = operationFor(name);
  if (operation !== null) { open(s, operation.spec, changed, { index: operation.index, ...(run === undefined ? {} : { run }) }); return true; }
  if (readingCommand(name, knownIn({ rows: Object.values(s.state().tree.tasks), fronts: s.state().extra.fronts }))) { readCommand(s, name, changed); return true; }
  return false;
};
/** `?` on a row: every choice and what it does — the one in force marked, the default said — when a change applies,
 *  and the edge the three lines under the list leave out. */
const settingMore = (row: SettingRow, input: SettingsInput): string => {
  const value = row.kind === 'choice'
    ? row.choices.map((x) => `${x.word === row.current(input) ? '● ' : '  '}${row.means(x.word, input)}${x.word === row.standard ? ' (default)' : ''}`).join('\n')
    : row.more(input);
  const more = typeof row.details === 'function' ? row.details(input) : row.details ?? '';
  return [value, thirdLine(row, input), more].filter((p) => p !== '').join('\n\n');
};
const details = (s: Session): void => {
  const at = s.state().ui.settings;
  if (at === null) return;
  const input = settingsIn(s.frame());
  const row = barRow(TABS, at, input);
  if (row === null) return;
  const message = at.said?.row === row.id ? at.said.text : '';
  readText(s, `Settings · ${row.name}`, [row.help, settingMore(row, input), message].filter(Boolean).join('\n\n'));
};
const readView = (s: Session): void => {
  const view = s.state().ui.screen;
  if (view === null) return;
  // The reading tab is where the long form is read: the report's every usage line, not the face's one row (walk 3).
  const text = screenOfView(view, undefined, undefined, { full: true }).rows.map((row) => row.cells.map((cell) => cell.text).join('')).join('\n');
  readText(s, view.kind === 'report' ? `Report #${view.report.id}` : view.kind, text);
};
export const commandAction = (s: Session, d: CommandDeps, action: CommandAction): void => {
  if (action.kind === 'details') { details(s); return; }
  if (action.kind === 'read-view') { readView(s); return; }
  const f = s.state().ui.commandForm ?? null;
  if (f === null || f.busy) return;
  const index = action.index ?? f.at;
  if (action.kind === 'choose') {
    const next = inFront(s, selectOperation(f, index));
    s.patch({ commandForm: next, modalScroll: 0 });
    void refreshCommand(s, next).catch((error: unknown) => { commandFailed(s, next, error); }).finally(d.changed);
    return;
  }
  const work = action.kind === 'edit' ? editCommand(s, f, index) : action.kind === 'refresh' ? refreshCommand(s, f) : submitCommand(s, d, f);
  void work.catch((error: unknown) => { commandFailed(s, f, error); }).finally(d.changed);
};
