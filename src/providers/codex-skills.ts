// **The skills of the Codex you installed, in its chat**: the ones it lists for the chat's folder, as commands of the `/`
// menu, and a line that names one. Codex takes a skill by its path from what the thread itself has loaded.
import { z } from 'zod';
import type { CliCommand } from '../core/cli-commands.js';
import type { AppServer } from './codex-app.js';

const skill = z.object({
  name: z.string().min(1), description: z.string(), shortDescription: z.string().nullish(), path: z.string().min(1),
  scope: z.string(), enabled: z.boolean(), pluginId: z.string().nullish(),
});
type Skill = z.infer<typeof skill>;
const listing = z.object({ data: z.array(z.object({ skills: z.array(skill) })) });

/** The enabled ones, one to a name, as Codex orders them. The chat's threads have plugins off, so a plugin's is left out. */
const skillsIn = async (server: AppServer, cwd: string): Promise<readonly Skill[]> => {
  const read = await server.call('skills/list', { cwds: [cwd] }), said = listing.safeParse(read.ok ? read.value : undefined).data;
  const on = (said?.data ?? []).flatMap((folder) => folder.skills).filter((s) => s.enabled && typeof s.pluginId !== 'string');
  return on.filter((s, i) => on.findIndex((other) => other.name === s.name) === i);
};

const FROM: Readonly<Record<string, string>> = { user: 'your skill', repo: 'this project’s skill', system: 'Codex’s own skill', admin: 'your administrator’s skill' };
export const skillCommands = async (server: AppServer, cwd: string): Promise<readonly CliCommand[]> =>
  (await skillsIn(server, cwd)).map((s) => ({ name: s.name, argumentHint: '', description: `${FROM[s.scope] ?? s.scope}: ${s.shortDescription ?? s.description}` }));

/** A line as its turn takes it: the text, and the items that go with it. */
export type Said = { readonly text: string; readonly items: readonly unknown[] };
/** `/name rest` as Codex's own terminal sends it, where Codex lists a skill of that name; any other line as it is. */
export const skillLine = async (server: AppServer, cwd: string, line: string): Promise<Said> => {
  const [first = ''] = line.split(/\s/u);
  const named = first.startsWith('/') ? (await skillsIn(server, cwd)).find((s) => s.name === first.slice(1)) : undefined;
  return named === undefined ? { text: line, items: [] } : { text: `$${line.slice(1)}`, items: [{ type: 'skill', name: named.name, path: named.path }] };
};
