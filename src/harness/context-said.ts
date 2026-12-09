// `/context` (owner, 2026-10-01: the code-search gap): the MCP servers every headless worker searches the code
// with. Briefy keeps the list and hands it out at each spawn (`workers/context-servers.ts`); the index is the
// server's. Typed words only — a command with spaces in one argument is written in the config file by hand.
import { OWN_SERVER, type ContextServer } from '../workers/context-servers.js';

export type ContextDeps = { readonly servers: () => readonly ContextServer[]; readonly keep: (servers: ContextServer[]) => Promise<void> };

const USAGE = 'usage: /context add <name> <url | command…> · /context drop <name> — MCP servers every worker searches your code with';
const NAME = /^[A-Za-z0-9_-]+$/u;
const URL_ONLY = /^https?:\/\/\S+$/u;

const shown = (s: ContextServer): string => `${s.name} → ${s.url === '' ? s.command.join(' ') : s.url}`;

const added = async (d: ContextDeps, name: string, what: readonly string[]): Promise<string> => {
  if (!NAME.test(name) || name === OWN_SERVER) return `not a server name: ${name} — letters, digits, - and _, and not "${OWN_SERVER}"`;
  const url = what.length === 1 && URL_ONLY.test(what[0] ?? '') ? (what[0] ?? '') : '';
  const server: ContextServer = { name, command: url === '' ? [...what] : [], url };
  await d.keep([...d.servers().filter((s) => s.name !== name), server]);
  return `${shown(server)} · every worker started from now has it; a site it reaches for the first time asks on a card`;
};

export const contextSaid = async (d: ContextDeps, rest: readonly string[]): Promise<string> => {
  const [verb, name, ...what] = rest;
  if (verb === undefined) return d.servers().length === 0 ? `no context servers — workers search with their own tools\n${USAGE}` : d.servers().map(shown).join('\n');
  if (verb === 'drop' && name !== undefined) {
    const left = d.servers().filter((s) => s.name !== name);
    if (left.length === d.servers().length) return `no context server named ${name}`;
    await d.keep(left);
    return `${name} dropped · workers started from now go without it`;
  }
  return verb === 'add' && name !== undefined && what.length > 0 ? added(d, name, what) : USAGE;
};
