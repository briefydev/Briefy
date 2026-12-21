// Rules kept while Briefy still enforced them, set right once. The settings dialog kept its choices as rules, in lines
// it wrote itself: each such row moves to its setting key (`core/setting.ts`) and is forgotten. A spend line moves
// whatever its source, since a limit typed in the chat held money too; every other line moves only where the dialog kept
// it. A row moves only when its text is a line the dialog generated, word for word; every other rule stays a rule, and
// the rules that held an act before are named once, with the commands that hold those acts now.
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { keepSetting } from '../core/config.js';
import { ok, tryCatch, type Result } from '../core/result.js';
import { EVERY, patched, settingPatchSchema, type SettingPatch, type Settings } from '../core/setting.js';
import type { Memory, Store } from './store.js';

const DIALOG = 'settings';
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

const patchOf = (lines: readonly Line[], text: string): SettingPatch | null => {
  for (const [line, patch] of lines) {
    const m = line.exec(text);
    if (m !== null) return patch(m[1] ?? '');
  }
  return null;
};

const rowPatch = (row: Memory): SettingPatch | null => patchOf(SPEND_LINES, row.text) ?? (row.source === DIALOG ? patchOf(DIALOG_LINES, row.text) : null);

/** The settings the dialog's own lines set, oldest first so the newest wins, and the rows that set them. */
export const dialogSettings = (store: Pick<Store, 'byKind'>): { readonly settings: Settings; readonly ids: readonly number[] } => {
  const rows = store.byKind('rule');
  let settings: Settings = {};
  const ids: number[] = [];
  for (const row of rows.ok ? [...rows.value].sort((a, b) => a.at - b.at) : []) {
    const patch = rowPatch(row);
    if (patch === null || !settingPatchSchema.safeParse(patch).success) continue;
    settings = patched(settings, row.repo ?? EVERY, patch);
    ids.push(row.id);
  }
  return { settings, ids };
};

/** Move the dialog's lines to their settings, over what the file already says, and forget the rows once kept. */
export const moveDialogRules = async (store: Pick<Store, 'byKind' | 'deleteMemory'>, path?: string): Promise<Result<void, string>> => {
  const { settings, ids } = dialogSettings(store);
  for (const [scope, patch] of Object.entries(settings)) {
    const kept = await keepSetting(scope, patch, path);
    if (!kept.ok) return kept;
  }
  for (const id of ids) store.deleteMemory(id);
  return ok(undefined);
};

/** The move at the daemon's boot: rows it could not move stay rules, said here, and move at the next start. */
export const moveDialogRulesAtBoot = async (store: Pick<Store, 'byKind' | 'deleteMemory'>): Promise<void> => {
  const moved = await moveDialogRules(store);
  if (!moved.ok) process.stderr.write(`the settings dialog's old rules were not moved to settings: ${moved.error}\n`);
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
  `${known ? 'These rules held an act before and are now only told to workers and the chat' : 'Your rules are now told to workers and the chat, and nothing enforces them'}: ${rules.map((m) => `“${m.text}”`).join(', ')} · ${NOW_HELD_BY}.`;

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
