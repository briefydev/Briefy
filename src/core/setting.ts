// The settings the dialog and `/budget` keep: the co-author line, how and where work merges, where a new rule is kept,
// the worker counts and the two spend ceilings. They are keys in `config.json` `prefer`, by project: '' holds for
// every project, a repo's path for that repo alone, and a repo's own wins there. They are read as keys, never as
// sentences.
import { z } from 'zod';
import { MERGE_WAYS } from './prefer.js';
import { eachOf, exactEnum, wireEnum } from './schema.js';

const OWN_WORK = ['sandbox', 'open'] as const;
const LARGE = 200_000, SMALL = 100_000;
/** The sizes, in tokens, a CLI can be told to compact a conversation at. */
export const CONTEXT_SIZES = [LARGE, SMALL] as const;
const fields = {
  coauthor: z.enum(['on', 'off']),
  way: z.enum(MERGE_WAYS),
  into: z.string().min(1),
  fresh: z.enum(['here', 'everywhere']),
  workers: z.number().int().min(1),
  here: z.number().int().min(1),
  goalUsd: z.number().positive(),
  dayUsd: z.number().positive(),
  /** Read for every project alone (`contextSize`). */
  contextSize: z.literal(CONTEXT_SIZES),
  /** Whether the user's own work runs in the sandbox, as all other work does. Not in the patch below: only the user's own
   *  terminal at this machine sets it (`own-work.ts`). */
  ownWork: z.enum(OWN_WORK),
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
  contextSize: fields.contextSize.nullable(),
}).partial();
export type SettingPatch = z.infer<typeof settingPatchSchema>;
/** What the daemon itself may keep: the patch a client sends, and the setting no client's patch carries. */
export type SettingChange = SettingPatch & { readonly ownWork?: Setting['ownWork'] | null };

/** `ownwork.set`: where the user's own work runs, in this project or in every one; null takes it back to the default. No
 *  client's patch carries it. */
export const ownWorkParams = z.object({ own: fields.ownWork.nullable(), here: z.boolean().default(false) });
export type OwnWorkSet = Readonly<z.infer<typeof ownWorkParams>>;

/** What `ownwork.get` answers: the setting as the daemon holds it for `repo`, null where none is set. */
export const ownWorkHeld = z.object({ value: wireEnum(OWN_WORK), here: z.boolean() }).nullable();
export type OwnWorkHeld = z.output<typeof ownWorkHeld>;

/** The settings reply's part for the rules: where a new rule holds, each setting in force with where it holds, and whether
 *  this folder can keep a rule for itself (a folder git has never seen keeps every rule everywhere). */
export const rulesView = z
  .object({
    fresh: exactEnum(['here', 'everywhere']).catch('everywhere'),
    held: eachOf(z.object({ kind: exactEnum(['fresh', 'coauthor', 'into', 'way']), value: z.string(), where: exactEnum(['here', 'everywhere']) })),
    here: z.boolean().default(true),
    /** What in this project's `.briefy.json` keeps Briefy's co-author line out while the setting allows it. */
    coauthorOut: exactEnum(['attribution', 'identity']).optional().catch(undefined),
  })
  .default({ fresh: 'everywhere', held: [], here: true });
/** Its part for the user's own work (`own-work.ts`): as `held`, whether this client `sets` it, and the CLI this `chat` runs its
 *  commands in as the user whatever is set, or ''. */
export const ownWorkView = z.object({ held: ownWorkHeld, sets: z.boolean(), chat: z.string().default('') }).default({ held: null, sets: false, chat: '' });

/** Its part for the context size: the size set, null for the CLI's own, and what of the user's own `wins` over it, or ''. */
export const contextView = z.object({ tokens: z.number().nullable(), wins: z.string().default('') }).default({ tokens: null, wins: '' });
export type ContextView = z.output<typeof contextView>;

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
export const settingIn = <K extends SettingName>(name: K, repo: string, settings: Settings = book): HeldSetting<K> | null => {
  const own = repo === EVERY ? undefined : settings[repo]?.[name];
  if (own !== undefined) return { value: own, here: true };
  const every = settings[EVERY]?.[name];
  return every === undefined ? null : { value: every, here: false };
};

/** Whether the user's own work runs with no sandbox in `repo`, the chat's lines and their tasks alike: the one reader of
 *  `ownWork`. It does where none is set. */
export const ownWorkOpens = (repo: string): boolean => settingIn('ownWork', repo)?.value !== 'sandbox';

/** Whether setting `scope` to `own` takes the sandbox off what runs in it now. */
export const ownWorkLoosens = (scope: string, own: Setting['ownWork'] | null): boolean => !ownWorkOpens(scope) && (own === null ? scope === EVERY || ownWorkOpens(EVERY) : own === 'open');

/** Each project that keeps its own `ownWork`, which one set for every project does not change. */
export const ownWorkKept = (): readonly { readonly repo: string; readonly value: NonNullable<Setting['ownWork']> }[] =>
  Object.entries(book).flatMap(([repo, { ownWork }]) => (repo === EVERY || ownWork === undefined ? [] : [{ repo, value: ownWork }]));

/** Holds a change before it is in the file: the running daemon follows it whether or not it can be saved. */
export const holdChange = (scope: string, change: SettingChange): void => { holdSettings(patched(book, scope, change)); };

/** Strictest first; undefined is none kept. */
const STRICTEST = ['sandbox', undefined, 'open'] as const;
/** Holds what the file says once a change is saved. Of `ownWork` it holds, for each scope, the stricter of the file's and
 *  the one held: a change that could not be saved, or whose save waits for its turn, still holds. */
export const holdSaved = (saved: Settings): void => {
  const held = book, scopes = new Set([...Object.keys(saved), ...Object.keys(held)]);
  const stricter = (scope: string): Setting['ownWork'] => STRICTEST.find((own) => own === saved[scope]?.ownWork || own === held[scope]?.ownWork);
  holdSettings([...scopes].reduce((next, scope) => patched(next, scope, { ownWork: stricter(scope) ?? null }), saved));
};

/** The size, in tokens, the user set for a CLI to compact a conversation at; undefined leaves it to the CLI. */
export const contextSize = (): number | undefined => settingIn('contextSize', EVERY)?.value;
const THOUSAND = 1000;
/** A size as the settings say it. */
export const sizeSaid = (tokens: number | null): string => (tokens === null ? 'CLI’s own' : `${String(tokens / THOUSAND)}k`);

/** The worker counts kept for `repo`: the daemon's own, and this repo's. */
export const countsSet = (repo: string): { readonly workers?: number; readonly here?: number } => {
  const workers = settingIn('workers', EVERY)?.value, here = settingIn('here', repo)?.value;
  return { ...(workers === undefined ? {} : { workers }), ...(here === undefined ? {} : { here }) };
};

/** `settings` with `patch` applied to `scope`, or as they were where the patch is no setting; a scope left with
 *  nothing is dropped. */
export const patched = (settings: Settings, scope: string, patch: SettingChange): Settings => {
  const next = settingSchema.safeParse(Object.fromEntries(Object.entries({ ...settings[scope], ...patch }).filter(([, value]) => value !== null && value !== undefined)));
  if (!next.success) return settings;
  const rest = Object.fromEntries(Object.entries(settings).filter(([key]) => key !== scope));
  return Object.keys(next.data).length === 0 ? rest : { ...rest, [scope]: next.data };
};
