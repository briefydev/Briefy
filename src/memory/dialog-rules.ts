// The settings dialog once kept its choices as rules, in lines it wrote itself. Each such row moves once to its setting
// key (`core/setting.ts`) and is forgotten. A row is moved only when the dialog kept it (source `settings`) and its text
// is one the dialog generated, word for word; every other rule stays a rule.
import { keepSetting } from '../core/config.js';
import { EVERY, patched, settingPatchSchema, type SettingPatch, type Settings } from '../core/setting.js';
import type { Store } from './store.js';

const DIALOG = 'settings';
const AMOUNT = String.raw`\$(\d+(?:\.\d*)?|\.\d+)`;
const HERE = '( in this project)?';

/** Each line the dialog wrote, and the setting it set. */
const LINES: readonly (readonly [RegExp, (n: string) => SettingPatch])[] = [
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
  [new RegExp(`^spend up to ${AMOUNT} per planned work$`, 'u'), (n) => ({ goalUsd: Number(n) })],
  [new RegExp(`^spend up to ${AMOUNT} a day$`, 'u'), (n) => ({ dayUsd: Number(n) })],
];

const patchOf = (text: string): SettingPatch | null => {
  for (const [line, patch] of LINES) {
    const m = line.exec(text);
    if (m !== null) return patch(m[1] ?? '');
  }
  return null;
};

/** The settings the dialog's own rows set, oldest first so the newest wins, and the rows that set them. */
export const dialogSettings = (store: Pick<Store, 'byKind'>): { readonly settings: Settings; readonly ids: readonly number[] } => {
  const rows = store.byKind('rule');
  let settings: Settings = {};
  const ids: number[] = [];
  for (const row of rows.ok ? [...rows.value].sort((a, b) => a.at - b.at) : []) {
    const patch = row.source === DIALOG ? patchOf(row.text) : null;
    if (patch === null || !settingPatchSchema.safeParse(patch).success) continue;
    settings = patched(settings, row.repo ?? EVERY, patch);
    ids.push(row.id);
  }
  return { settings, ids };
};

/** Move the dialog's rows to their settings, over what the file already says, and forget them once kept. */
export const moveDialogRules = async (store: Pick<Store, 'byKind' | 'deleteMemory'>, path?: string): Promise<void> => {
  const { settings, ids } = dialogSettings(store);
  for (const [scope, patch] of Object.entries(settings)) {
    const kept = await keepSetting(scope, patch, path);
    if (!kept.ok) return;
  }
  for (const id of ids) store.deleteMemory(id);
};
