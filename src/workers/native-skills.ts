// **The skills of a worker on the shared Codex server.** That server runs outside the jail, so its own list of skills
// stays off: it would read them from the worker's checkout itself, where a worker can plant a link. The thread is told
// of each skill instead, and opens it with its own jailed shell.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { headFields, headOf } from './front-matter.js';
import { wholeWritten } from './jail-written.js';

const words = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '');

/** One skill as its line of the list, or null, said in the log, where its file cannot be read or does not say when to use it. */
const lineOf = async (folder: string, name: string): Promise<string | null> => {
  const file = join(folder, name, 'SKILL.md');
  const text = await tryCatch(async () => (await wholeWritten(file)).toString('utf8'));
  const about = text.ok ? words(headFields(headOf(text.value))?.['description']) : '';
  if (about !== '') return `- ${name}: ${about} (file: ${file})`;
  log(`skills, in a native Codex worker: ${file} left out: ${text.ok ? 'it has no description' : text.error.message}`);
  return null;
};

const skillsIn = async (pack: string): Promise<readonly string[]> => {
  const folder = join(pack, 'skills');
  const found = await tryCatch(() => readdir(folder, { withFileTypes: true }));
  if (!found.ok) { log(`skills, in a native Codex worker: ${folder} left out: ${found.error.message}`); return []; }
  const names = found.value.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  return (await Promise.all(names.map((name) => lineOf(folder, name)))).filter((line) => line !== null);
};

/** What a new thread is told of the packs its repo declares (`packs.ts`), folders Briefy laid out itself; '' for none. */
export const packsSaid = async (packs: readonly string[]): Promise<string> => {
  const lines = (await Promise.all(packs.map(skillsIn))).flat();
  return lines.length === 0 ? '' : `## Skills\nEach skill is a file of instructions for one kind of task. When your task fits a skill's description, read its file whole before you start, and follow it. Paths in it are relative to its folder.\n${lines.join('\n')}`;
};
