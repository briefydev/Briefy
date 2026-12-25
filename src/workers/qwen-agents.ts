// Which program runs the calls of an agent that Qwen hands work to. One that runs through another CLI makes its calls where
// Qwen's hooks do not reach, so a session with no sandbox asks the user before it hands work to one. Read as Qwen 0.31.1
// loads them, at each call: an agent's file may be written while the session runs.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { isObject } from '../core/schema.js';
import { headFields } from './front-matter.js';
import { namesIn } from './own-links.js';
import { objectIn, textIn } from './room-home.js';
import type { HandOver } from './session-calls.js';
import { fieldOf } from './tool-calls.js';

const TOOL = 'agent';
/** Who the work goes to where a call names nobody. */
const DEFAULT = 'general-purpose';
/** The conversation itself, continued: no file defines it. */
const FORK = 'fork';
/** Qwen's own agents, and whether another CLI runs each. */
const BUILT_IN: ReadonlyMap<string, boolean> = new Map([[DEFAULT, false], ['explore', false], ['statusline-setup', false], ['review-agent', false], ['claude-code', true], ['codex', true]]);
const LINK = '.qwen-extension-install.json';

const within = async (folder: string): Promise<readonly string[]> => (await namesIn(folder)).map((name) => join(folder, name));
const withinEach = async (folders: readonly string[]): Promise<readonly string[]> => (await Promise.all(folders.map(within))).flat();
/** An extension's own folder, or the one it is a link to. */
const sourceOf = (folder: string): string => {
  const { type, source } = objectIn(join(folder, LINK));
  return type === 'link' && typeof source === 'string' && source !== '' ? source : folder;
};
/** The folders that hold agents: the projects', the user's, and those of each extension and each version of one. */
const agentFolders = async (user: string, projects: readonly string[]): Promise<readonly string[]> => {
  const extensions = [...await within(join(user, 'extensions')), ...await withinEach(await within(join(user, 'extension-versions')))];
  return [...projects, user, ...extensions.map(sourceOf)].map((folder) => join(folder, 'agents'));
};

const MARK = '---\n';
/** An agent's head as Qwen cuts it: up to a line that is the mark alone. */
const headIn = (file: string): string | null => {
  const text = (textIn(file) ?? '').replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  const end = text.startsWith(MARK) ? text.indexOf(`\n${MARK}`, MARK.length - 1) : -1;
  return end < 0 ? null : text.slice(MARK.length, end + 1);
};
/** Whether another CLI runs the agent `name` that this file defines; null where the file defines another. A head that does
 *  not parse here and holds the name counts as run by another. */
const outsideBy = (file: string, name: string): boolean | null => {
  const head = headIn(file), fields = head === null ? {} : headFields(head);
  if (fields === null) return head?.toLowerCase().includes(name) === true ? true : null;
  return typeof fields['name'] === 'string' && fields['name'].toLowerCase() === name ? 'executor' in fields : null;
};
/** Whether another CLI runs an agent, by any file that defines it, else as Qwen has it built in; undefined where neither says.
 *  `by`: a digest of what defines it. */
const runsOutside = async (name: string, folders: readonly string[]): Promise<{ readonly outside: boolean | undefined; readonly by: string }> => {
  const said = (await withinEach(folders)).filter((file) => file.endsWith('.md')).flatMap((file) => { const outside = outsideBy(file, name); return outside === null ? [] : [{ outside, text: textIn(file) }]; });
  const by = createHash('sha256').update(JSON.stringify(said.map(({ text }) => text).sort())).digest('hex');
  return { by, outside: said.length === 0 ? BUILT_IN.get(name) : said.some(({ outside }) => outside) };
};

const UNSEEN = 'ask you before a publish, a read of a secret or a deletion of your files';
/** Where a call hands work to an agent whose calls Briefy cannot see, or may not: why, and what works without it. */
export const handOver = async (tool: string, input: unknown, { user, projects }: { readonly user: string; readonly projects: readonly string[] }): Promise<HandOver | null> => {
  if (tool !== TOOL || !isObject(input)) return null;
  const given = fieldOf(input, 'subagent_type') ?? DEFAULT, name = given.toLowerCase();
  if (name === FORK) return null;
  const { outside, by } = await runsOutside(name, await agentFolders(user, projects));
  if (outside === false) return null;
  return outside === true
    ? { agent: given, by, why: `Qwen runs its agent ${given} through another CLI, and Briefy cannot see what that CLI does there, so it cannot ${UNSEEN}`, instead: 'Open that CLI in a tab of its own, or use this agent from a Qwen tab in the sandbox.' }
    : { agent: given, by, why: `Briefy found no agent ${given} and cannot tell whether another CLI would run it, where Briefy could not ${UNSEEN}`, instead: 'Use an agent that has a file or that Qwen runs itself, or use this one from a Qwen tab in the sandbox.' };
};
