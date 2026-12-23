// **The skills of a worker on the shared Codex server.** That server runs outside the jail, so its own list of skills
// stays off: it would read them from the worker's checkout itself, where a worker can plant a link. The thread is told
// of each skill instead, and opens it with its own jailed shell.
import { join } from 'node:path';
import { log } from '../core/log.js';
import { yourSkillFiles } from './codex-skills.js';
import { headFields, headOf } from './front-matter.js';
import { skillFiles, type Laying, type SkillFile } from './skill-links.js';

const words = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '');
const lineOf = ({ name, file, text }: SkillFile): string | null => {
  const about = words(headFields(headOf(text))?.['description']);
  return about === '' ? null : `- ${name}: ${about} (file: ${file})`;
};

/** What a new thread is told of the packs its repo declares (`packs.ts`) and of your own Codex skills, each a file its
 *  jail reads (`reads`); '' for none. What stays out is said in the log. */
export const skillsSaid = async (packs: readonly string[], o: { readonly reads: Laying['reads']; readonly from?: string }): Promise<string> => {
  const found = await Promise.all([skillFiles(packs.map((dir) => ({ root: join(dir, 'skills'), whose: 'the pack skill' })), o.reads), yourSkillFiles(o.reads, o.from)]);
  const files = found.flatMap((f) => f.files), lines = files.map(lineOf).filter((line) => line !== null);
  const silent = files.filter((f) => lineOf(f) === null).map((f) => `${f.file} left out: it has no description`);
  for (const line of [...found.flatMap((f) => f.out), ...silent]) log(`skills, in a native Codex worker: ${line}`);
  return lines.length === 0 ? '' : `## Skills\nEach skill is a file of instructions for one kind of task. When your task fits a skill's description, read its file whole before you start, and follow it. Paths in it are relative to its folder.\n${lines.join('\n')}`;
};
