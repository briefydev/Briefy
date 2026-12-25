// What a Codex session's home holds beside its config. With no sandbox it links to what the user keeps in their own Codex
// folder, so what Codex saves there in the session is saved for them; their sign-in is not among it.
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, sep } from 'node:path';
import { tryCatch } from '../core/result.js';
import { codexHome } from '../providers/login-homes.js';
import { CONFIG, configAt, tableOf, VARIABLES, type Table } from './codex-own.js';
import { inEither, isThere, linked, unlinked } from './own-links.js';
import { memorySeeded } from './own-memory.js';
import type { OwnStart } from './own-start.js';
import { writeMade } from './room-home.js';

/** Codex keeps what it allows for good in this folder, and makes it on the first yes. */
const RULES = 'rules';
/** What Codex reads beside its config, by its name in a Codex home. */
const BESIDE: readonly string[] = ['agents', 'plugins', 'prompts', RULES, 'themes'];
const SKILLS = 'skills';
/** The skills a Codex brings itself, which each home has its own of. */
const BROUGHT = '.system';
/** Codex's memory folders, one for each version of its memory. */
const MEMORIES: readonly string[] = ['memories', 'memories_v2'];
/** Never linked, whatever a config names. */
const APART: ReadonlySet<string> = new Set([CONFIG, 'auth.json', '.credentials.json', VARIABLES, 'hooks.json', 'sessions', SKILLS, ...MEMORIES]);

/** The files a config names from the folder it lies in, each by its first folder there. */
const namedBeside = (config: Table): readonly string[] => {
  const agents = Object.values(tableOf(config['agents'])).map((agent) => tableOf(agent)['config_file']);
  return [config['model_catalog_json'], config['model_instructions_file'], config['experimental_compact_prompt_file'], ...agents]
    .filter((path) => typeof path === 'string').filter((path) => !isAbsolute(path) && !path.startsWith('~'))
    .map((path) => normalize(path).split(sep)[0] ?? '').filter((name) => name !== '' && name !== '.' && name !== '..');
};

const LEARNT = 'what Codex learns in this session stays with this tab: its memory here is a copy of yours';
/** Says that a home holds a copy of the user's memory. */
const COPIED = 'briefy-memory-copied';
/** **The user's memory as this session has it: a copy.** It is Codex's one memory for all their repositories. Codex keeps the
 *  record behind these files in its state database, which the session does not share, so with a link a consolidation in the
 *  session would remove the user's own summaries. A folder the session has already stays. */
const memoryCopied = async (from: string, home: string): Promise<readonly string[]> => {
  const left: string[] = [];
  for (const name of MEMORIES) if (!await isThere(join(home, name))) left.push(...await memorySeeded(join(from, name), join(home, name)));
  if ((await Promise.all(MEMORIES.map((name) => isThere(join(home, name))))).includes(true)) writeMade(join(home, COPIED), '');
  const on = tableOf((await configAt(join(from, CONFIG)))['features'])['memories'] === true;
  return on ? [...left, LEARNT] : left;
};
const NOT_KEPT = 'what Codex learned in this tab before it moved to the sandbox was not kept: its copy of your memory could not be set aside and was removed. Your own memory is as it was';
/** That copy moved out of the home, which a sandboxed session reads. It lies where the tab's other homes do, and goes with them.
 *  One that cannot be moved is removed; a start that could still read it fails. */
const memoryOut = async (home: string): Promise<readonly string[]> => {
  if (!await isThere(join(home, COPIED))) return [];
  const out = `${home}~memory-${String(Date.now())}`, made = await tryCatch(() => mkdir(out));
  let kept = true;
  for (const at of MEMORIES.map((name) => join(home, name))) {
    if (!await isThere(at)) continue;
    if (made.ok && (await tryCatch(() => rename(at, join(out, basename(at))))).ok) continue;
    kept = false;
    const gone = await tryCatch(() => rm(at, { recursive: true, force: true }));
    if (!gone.ok) throw new Error(`the copy of your Codex memory in ${at} can be neither moved nor removed, and the sandbox would read it: ${gone.error.message}`);
  }
  await rm(join(home, COPIED), { force: true });
  return kept ? [] : [NOT_KEPT];
};

/** **A session's home made ready beside its config**: with no sandbox it links to what the user keeps in theirs, and in the
 *  sandbox it links to nothing and holds nothing of their memory. Answers what is left out, moved or not kept. */
export const codexBeside = async (home: string, own: OwnStart | undefined): Promise<readonly string[]> => {
  const skills = join(home, SKILLS);
  await unlinked(home);
  await unlinked(skills);
  if (own === undefined) return memoryOut(home);
  const from = codexHome(), wanted = new Set([...BESIDE, ...namedBeside(await configAt(join(from, CONFIG)))]);
  await mkdir(skills, { recursive: true });
  const ruled = await tryCatch(() => mkdir(join(from, RULES), { recursive: true }));
  const said = [...own.said, ...(ruled.ok ? [] : [`a command you allow for good in this tab is not kept in your own Codex: ${ruled.error.message}`]), ...await memoryCopied(from, home)];
  for (const name of await inEither(from, home)) if (wanted.has(name) && !APART.has(name)) said.push(...await linked('Codex', { from, to: home }, name));
  for (const name of await inEither(join(from, SKILLS), skills)) if (name !== BROUGHT) said.push(...await linked('Codex', { from: join(from, SKILLS), to: skills }, name));
  return said;
};
