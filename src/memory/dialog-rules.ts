// Rules kept while Briefy still enforced them, set right once per home. The settings dialog kept its choices as rules,
// in lines it wrote itself: each such row moves to its setting key (`core/setting.ts`) and is forgotten. A spend line you
// said in the chat moves too, since it held money. A row moves only when its text is a line the dialog generated, word
// for word, and a spend line only lowers the limit in force: a higher one stays a rule and is named with the command
// that sets it. A row read off a repo's files never moves. Every other rule stays a rule, and the rules that held an act
// before are named once, with the commands that hold those acts now.
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { keepSetting, readConfig } from '../core/config.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { paths, writeWhole } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { EVERY, patched, settingPatchSchema, type SettingPatch, type Settings } from '../core/setting.js';
import type { Memory, Store } from './store.js';

/** The source of a row the settings dialog kept, and what opens the source of one the chat kept in a turn of yours. */
const DIALOG = 'settings';
const TURN = 'turn:';
const AMOUNT = String.raw`\$(\d+(?:\.\d*)?|\.\d+)`;
const HERE = '( in this project)?';

type Line = readonly [RegExp, (n: string) => SettingPatch];

/** The dialog's spend lines, and the limit each set. */
const SPEND_LINES: readonly Line[] = [
  [new RegExp(`^spend up to ${AMOUNT} per planned work$`, 'u'), (n) => ({ goalUsd: Number(n) })],
  [new RegExp(`^spend up to ${AMOUNT} a day$`, 'u'), (n) => ({ dayUsd: Number(n) })],
];

/** Every other line the dialog wrote, and the setting it set. */
const DIALOG_LINES: readonly Line[] = [
  [new RegExp(`^never add co-author lines${HERE}$`, 'u'), () => ({ coauthor: 'off' })],
  [new RegExp(`^allow co-author lines${HERE}$`, 'u'), () => ({ coauthor: 'on' })],
  [new RegExp(`^always squash merges${HERE}$`, 'u'), () => ({ way: 'squash' })],
  [new RegExp(`^always use merge commits${HERE}$`, 'u'), () => ({ way: 'merge' })],
  [new RegExp(`^always rebase merges${HERE}$`, 'u'), () => ({ way: 'rebase' })],
  [/^always merge into (\S+) in this project$/u, (n) => ({ into: n })],
  [/^new rules apply to this project$/u, () => ({ fresh: 'here' })],
  [/^new rules apply to every project$/u, () => ({ fresh: 'everywhere' })],
  [/^run at most (\d+) workers in this project$/u, (n) => ({ here: Number(n) })],
  [/^run at most (\d+) workers globally$/u, (n) => ({ workers: Number(n) })],
];

/** The targets a rule compiled to that held an act; `advice` and its older word `pinned` held none. */
const HELD_AN_ACT: ReadonlySet<string> = new Set(['check', 'jail', 'judge', 'hook', 'ask', 'answer', 'permit']);

/** The mark that this home was told, so the rules are named once. */
const MARK = 'rules-told';

/** The commands that hold, as settings, what rules once held. */
const NOW_HELD_BY = 'spend limits are /budget <usd> and /budget day <usd>, /github local keeps pushes on this machine, and the rest of what Briefy does is in /settings';

/** Rules as a notice names them: each in quotes, as it was kept. */
const named = (rules: readonly Pick<Memory, 'text'>[]): string => rules.map((m) => `“${m.text}”`).join(', ');

const patchOf = (lines: readonly Line[], text: string): SettingPatch | null => {
  for (const [line, patch] of lines) {
    const m = line.exec(text);
    if (m !== null) return patch(m[1] ?? '');
  }
  return null;
};

/** The lines a row may move by: all of the dialog's for a row it kept, the spend lines for one the chat kept in your
 *  turn, and none for any other row: a line read off a repo's files or written by a worker is never a setting. */
const linesFor = (row: Memory): readonly Line[] => {
  if (row.source === DIALOG) return [...SPEND_LINES, ...DIALOG_LINES];
  return row.provenance === 'user' && row.source.startsWith(TURN) ? SPEND_LINES : [];
};

/** The two spend limits, and what each is where no setting is kept: the day's is the config's or the default, a
 *  goal's is the default (`harness/limits.ts`, `harness/floors.ts`). */
const SPEND = ['dayUsd', 'goalUsd'] as const;
type Unset = Readonly<Record<(typeof SPEND)[number], number>>;

/** A spend line asks for more than the limit in force for its scope. Only your own `/budget` raises a limit. */
const raises = (patch: SettingPatch, scope: string, held: { readonly settings: Settings; readonly unset: Unset }): boolean =>
  SPEND.some((name) => (patch[name] ?? 0) > (held.settings[scope]?.[name] ?? held.settings[EVERY]?.[name] ?? held.unset[name]));

/** What the move does: the settings its rows set, the rows that set them, and the spend rows left as rules for asking
 *  more than the limit in force. */
type Move = { readonly settings: Settings; readonly moved: readonly Memory[]; readonly raising: readonly Memory[] };

/** The old lines read as settings over what is `held` now, oldest first so the newest wins. */
const dialogSettings = (store: Pick<Store, 'byKind'>, held: { readonly settings: Settings; readonly unset: Unset }): Move => {
  const rows = store.byKind('rule');
  let [settings, now]: readonly [Settings, Settings] = [{}, held.settings];
  const moved: Memory[] = [], raising: Memory[] = [];
  for (const row of rows.ok ? [...rows.value].sort((a, b) => a.at - b.at) : []) {
    const patch = patchOf(linesFor(row), row.text), scope = row.repo ?? EVERY;
    if (patch === null || !settingPatchSchema.safeParse(patch).success) continue;
    if (raises(patch, scope, { settings: now, unset: held.unset })) { raising.push(row); continue; }
    [settings, now] = [patched(settings, scope, patch), patched(now, scope, patch)];
    moved.push(row);
  }
  return { settings, moved, raising };
};

/** The mark that this home's old rules were moved, so no rule's words are read at a later start. Under its date it
 *  holds what the move has still to say. */
const MOVED = 'rules-moved';

/** What the move did, in words; null where it moved nothing and left nothing. */
const movedLine = ({ moved, raising }: Move): string | null => {
  const said = [
    moved.length === 0 ? '' : `Moved once from your rules to settings: ${named(moved)} · /settings shows them`,
    raising.length === 0 ? '' : `Not moved, and still only told as a rule: ${named(raising)} · it asks for more than the limit in force, and only /budget <usd> or /budget day <usd> raises one`,
  ].filter((line) => line !== '');
  return said.length === 0 ? null : `${said.join('. ')}.`;
};

/** **Once per home**: the old lines moved to their settings, the rows that moved forgotten, and the home marked with
 *  what is to be said of it. A home already marked reads no rule. One it could not finish is tried at the next start. */
export const moveDialogRules = async (store: Pick<Store, 'byKind' | 'deleteMemory'>, o: { readonly home: string; readonly config?: string }): Promise<Result<void, string>> => {
  const mark = join(o.home, MOVED), config = o.config ?? paths.config;
  if ((await tryCatch(() => access(mark))).ok) return ok(undefined);
  const file = await readConfig(config);
  const move = dialogSettings(store, { settings: file.prefer, unset: { dayUsd: file.limits.dayUsd ?? DEFAULT_LIMITS.dayUsd, goalUsd: DEFAULT_LIMITS.goalUsd } });
  for (const [scope, patch] of Object.entries(move.settings)) {
    const kept = await keepSetting(scope, patch, config);
    if (!kept.ok) return kept;
  }
  for (const row of move.moved) store.deleteMemory(row.id);
  const marked = await tryCatch(() => writeWhole(mark, `${new Date().toISOString()}\n${movedLine(move) ?? ''}`));
  return marked.ok ? ok(undefined) : err(marked.error.message);
};

/** The move at the daemon's boot: rows it could not move stay rules, said here, and move at the next start. */
export const moveDialogRulesAtBoot = async (store: Pick<Store, 'byKind' | 'deleteMemory'>): Promise<void> => {
  const moved = await moveDialogRules(store, { home: paths.home });
  if (!moved.ok) process.stderr.write(`the settings dialog's old rules were not moved to settings: ${moved.error}\n`);
};

/** **What the move did, said once** (`daemon.ts`): the words kept under the mark's date, taken off it as they are said. */
export const sayMovedOnce = async (o: { readonly home: string }): Promise<string | null> => {
  const mark = join(o.home, MOVED);
  const kept = await tryCatch(() => readFile(mark, 'utf8'));
  const [date = '', ...said] = kept.ok ? kept.value.split('\n') : [];
  const line = said.join('\n').trim();
  if (line === '') return null;
  const cleared = await tryCatch(() => writeWhole(mark, `${date}\n`));
  return cleared.ok ? line : `${line} This is said again at the next start: ${cleared.error.message}`;
};

/** The rules to name, and whether the store kept what they compiled to. */
type Told = { readonly rules: readonly Memory[]; readonly known: boolean };

/** The rules to name: those whose stored target held an act, or every rule where the store holds no target for any. */
const toldRules = (store: Pick<Store, 'byKind' | 'targetsBefore'>): Result<Told, Error> => {
  const rules = store.byKind('rule');
  if (!rules.ok) return rules;
  const targets = store.targetsBefore();
  if (!targets.ok) return targets;
  const known = rules.value.some((m) => targets.value.has(m.id));
  return ok({ rules: known ? rules.value.filter((m) => HELD_AN_ACT.has(targets.value.get(m.id) ?? '')) : rules.value, known });
};

const toldLine = ({ rules, known }: Told): string =>
  `${known ? 'These rules held an act before and are now only told to workers and the chat' : 'Your rules are now told to workers and the chat, and nothing enforces them'}: ${named(rules)} · ${NOW_HELD_BY}.`;

/** **Once per home, at boot, after the move**: the words that name each rule that held an act before, or null where
 *  none did or this home was told before. A store it cannot read is said, and tried again at the next start. */
export const sayRulesToldOnce = async (o: { readonly home: string; readonly store: Pick<Store, 'byKind' | 'targetsBefore'> }): Promise<string | null> => {
  const mark = join(o.home, MARK);
  if ((await tryCatch(() => access(mark))).ok) return null;
  const told = toldRules(o.store);
  if (!told.ok) return `Your kept rules could not be read (${told.error.message}): rules are now told to workers and the chat, and nothing enforces them · ${NOW_HELD_BY}.`;
  const marked = await tryCatch(() => writeFile(mark, `${new Date().toISOString()}\n`));
  const line = told.value.rules.length === 0 ? null : toldLine(told.value);
  return line === null || marked.ok ? line : `${line} This is said again at the next start: ${marked.error.message}`;
};
