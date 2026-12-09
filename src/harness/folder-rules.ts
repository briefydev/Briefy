// **A rule that is one plain sentence about one folder** — "never touch the legacy folder", README's own example. Its
// object was read as the words "the legacy folder", which no path holds, so it refused nothing. Such a rule now also
// refuses a file tool's write at or under that folder of the project it is kept for, and the jail guards the folder from
// commands. Any other sentence is the judge's alone, and so is every read and every shell line.
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { paths } from '../core/paths.js';
import { whereSaid } from '../core/words.js';
import type { Store } from '../memory/store.js';
import { cliHomes } from '../providers/login-homes.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import { pathFrom } from '../workers/task-constraints.js';
import { writtenBy } from '../workers/tool-calls.js';
import { compileStanding, rulingOn, spendOverride } from './judge.js';
import type { Forbid } from './never.js';

const NAME = String.raw`([\w.@-]+(?:/[\w.@-]+)*)`;
/** The whole rule, or it is not read here: the act, and one folder in one of three spellings. */
const SENTENCE = new RegExp(String.raw`^(?:please )?(?:never|do not|don['’]?t) (?:touch|edit|modify) (?:the ${NAME}/? (?:folder|directory)|(?:the )?(?:folder|directory) ${NAME}/?|(?:the )?${NAME}/)(?: please)?$`, 'iu');
/** Words that stand where a name does and name the project itself, or none. */
const NO_NAME: ReadonlySet<string> = new Set(['whole', 'entire', 'same', 'other', 'current', 'working', 'project', 'repo', 'root', 'parent', 'and', 'or', 'but', 'except', 'outside', 'unless', 'instead', 'only', 'please']);

/** The folder a rule's text is about, or null. Nothing that leaves the project, nor git's own store. */
export const folderOf = (text: string): string | null => {
  const m = SENTENCE.exec(whereSaid(text).line.replace(/[.!]$/u, '').replace(/\s+/gu, ' ').trim());
  const name = m?.[1] ?? m?.[2] ?? m?.[3] ?? '';
  const odd = NO_NAME.has(name.toLowerCase()) || name.toLowerCase().split('/').some((part) => part === '.' || part === '..' || part === '.git');
  return name === '' || odd ? null : name;
};

type FolderRule = { readonly id: number; readonly text: string; readonly folder: string };
/** The rules kept for this project alone: one kept everywhere, or where no project is known, is the judge's. */
const rulesIn = (store: Pick<Store, 'byKind'>, repo: string): readonly FolderRule[] => {
  const rows = repo === '' ? null : store.byKind('rule', repo);
  if (rows?.ok !== true) return [];
  return rows.value.flatMap((m) => {
    const folder = m.repo === repo ? folderOf(m.text) : null;
    return folder === null ? [] : [{ id: m.id, text: m.text, folder }];
  });
};

/** At or under the folder, case-blind as the judge's own matchers are. */
const at = (folder: string, rel: string | null): boolean => rel !== null && `${rel}/`.toLowerCase().startsWith(`${folder}/`.toLowerCase());

/** A worker's never-rules on folders, behind the judge's: a write by a file tool, by its path from the worker's own
 *  checkout as written and as the disk has it. A call the judge matches is the judge's, so an override is spent once. */
export const folderRules = (store: Store, repo: string, root: string, taskOf?: () => string | null): Forbid => (tool, input) => {
  const written = writtenBy(tool, input);
  const rules = written === null ? [] : rulesIn(store, repo);
  if (written === null || rules.length === 0) return null;
  const full = resolve(root, written);
  const places = [pathFrom(resolve(root), full), pathFrom(onDiskSoFar(root), onDiskSoFar(full))];
  const hit = rules.find((r) => places.some((rel) => at(r.folder, rel)) && rulingOn(compileStanding([r]), { tool, input }).kind === 'allow');
  return hit !== undefined && spendOverride(store, { kind: 'deny', rule: hit.text, id: hit.id }, { tool, input }, taskOf?.()).kind === 'deny' ? hit.text : null;
};

/** A folder the jail may hold: below the checkout, in no git store, and holding neither your home, Briefy's nor a CLI's. */
const holdable = (root: string, path: string): boolean => {
  const place = onDiskSoFar(path);
  const rel = pathFrom(onDiskSoFar(root), place);
  if (rel === null || rel === '' || rel.toLowerCase().split('/').includes('.git')) return false;
  return ![homedir(), paths.home, ...cliHomes()].some((home) => pathFrom(place, onDiskSoFar(home)) !== null);
};

/** The folders those rules name, for the jail to keep from every write (`never.ts neverGuards` for the spelled paths). */
export const folderGuards = (store: Pick<Store, 'byKind'>, repo: string, root: string): readonly string[] => rulesIn(store, repo).map((r) => join(root, r.folder)).filter((p) => holdable(root, p));
