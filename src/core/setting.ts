// The settings the dialog and `/budget` keep: the co-author line, how and where work merges, where a new rule is kept,
// the worker counts and the two spend ceilings. They are keys in `config.json` `prefer`, by project: '' holds for
// every project, a repo's path for that repo alone, and a repo's own wins there. They are read as keys, never as
// sentences.
import { z } from 'zod';
import { MERGE_WAYS } from './prefer.js';

const fields = {
  coauthor: z.enum(['on', 'off']),
  way: z.enum(MERGE_WAYS),
  into: z.string().min(1),
  fresh: z.enum(['here', 'everywhere']),
  workers: z.number().int().min(1),
  here: z.number().int().min(1),
  goalUsd: z.number().positive(),
  dayUsd: z.number().positive(),
  /** Whether the user's own work runs in the sandbox, as all other work does. Not in the patch below: no client sets it. */
  ownWork: z.enum(['sandbox', 'open']),
};
const settingSchema = z.object(fields).partial();
export const settingsSchema = z.record(z.string(), settingSchema);

type Setting = z.infer<typeof settingSchema>;
export type SettingName = keyof Setting;
export type Settings = Readonly<Record<string, Setting>>;
/** A change to one scope's settings: a value sets it, null takes it back to Briefy's default. */
export const settingPatchSchema = z.object({
  coauthor: fields.coauthor.nullable(), way: fields.way.nullable(), into: fields.into.nullable(), fresh: fields.fresh.nullable(),
  workers: fields.workers.nullable(), here: fields.here.nullable(), goalUsd: fields.goalUsd.nullable(), dayUsd: fields.dayUsd.nullable(),
}).partial();
export type SettingPatch = z.infer<typeof settingPatchSchema>;

/** The scope that holds for every project. */
export const EVERY = '';

/** The daemon reads its settings in many places that hold no config of their own, so the one copy is kept here: told
 *  at boot and after each write (`config.ts keepSetting`), and read without a file read. */
let book: Settings = {};
export const holdSettings = (settings: Settings): void => {
  book = settings;
};

/** A setting in force for `repo`, and whether it is that repo's own; null where none is kept. */
export type HeldSetting<K extends SettingName> = { readonly value: NonNullable<Setting[K]>; readonly here: boolean };
export const settingIn = <K extends SettingName>(name: K, repo: string): HeldSetting<K> | null => {
  const own = repo === EVERY ? undefined : book[repo]?.[name];
  if (own !== undefined) return { value: own, here: true };
  const every = book[EVERY]?.[name];
  return every === undefined ? null : { value: every, here: false };
};

/** The worker counts kept for `repo`: the daemon's own, and this repo's. */
export const countsSet = (repo: string): { readonly workers?: number; readonly here?: number } => {
  const workers = settingIn('workers', EVERY)?.value, here = settingIn('here', repo)?.value;
  return { ...(workers === undefined ? {} : { workers }), ...(here === undefined ? {} : { here }) };
};

/** `settings` with `patch` applied to `scope`, or as they were where the patch is no setting; a scope left with
 *  nothing is dropped. */
export const patched = (settings: Settings, scope: string, patch: SettingPatch): Settings => {
  const next = settingSchema.safeParse(Object.fromEntries(Object.entries({ ...settings[scope], ...patch }).filter(([, value]) => value !== null && value !== undefined)));
  if (!next.success) return settings;
  const rest = Object.fromEntries(Object.entries(settings).filter(([key]) => key !== scope));
  return Object.keys(next.data).length === 0 ? rest : { ...rest, [scope]: next.data };
};
