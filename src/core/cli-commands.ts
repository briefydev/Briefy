// The slash commands of the chat's own CLI: which typed line is one of them, and how `/help all` names them.
import { z } from 'zod';
import { commandNamed, wasCut } from './commands.js';
import { tryCatch } from './result.js';

/** A command as its CLI lists it at its start: no slash in `name`, and `aliases` are other names for it. */
const command = z.object({ name: z.string(), aliases: z.array(z.string()).optional(), argumentHint: z.string(), description: z.string() });
export type CliCommand = z.infer<typeof command>;
/** The commands in the CLI's answer to its start; none where it says them in another shape. */
export const commandsListed = (answer: unknown): readonly CliCommand[] => z.object({ commands: z.array(command) }).safeParse(answer).data?.commands ?? [];

/** Briefy's own by that name. `/clear` is one no client sends on: the CLI's would empty a conversation Briefy still holds. */
const isOurs = (name: string): boolean => name === 'clear' || commandNamed(`/${name}`) !== null || wasCut(`/${name}`);
/** The names a line reaches a command by; none where it is Briefy's by its first name. */
const namesOf = (c: CliCommand): readonly string[] => (isOurs(c.name) ? [] : [c.name, ...(c.aliases ?? [])].filter((name) => !isOurs(name)));

/** Whether a line is a command of the chat's CLI: its first word is a name the CLI listed, and none of Briefy's. */
const isCliCommand = (line: string, listed: readonly CliCommand[]): boolean => {
  const [first = ''] = line.split(/\s/u);
  return first.startsWith('/') && listed.some((c) => namesOf(c).includes(first.slice(1)));
};

/** A skill's description is written for its model, a paragraph long: its start says which one it is. */
const SAID_CHARS = 90;
const brief = (text: string): string => (text.length <= SAID_CHARS ? text : `${text.slice(0, SAID_CHARS).trimEnd()}…`);
/** The CLI's commands under its name; '' where it listed none. One led by `__` is the CLI's own plumbing. */
const cliHelp = (cli: string, listed: readonly CliCommand[]): string => {
  const shown = listed.filter((c) => namesOf(c).length > 0 && !c.name.startsWith('__'));
  return shown.length === 0 ? '' : [`Commands of ${cli}, which the chat passes to it as you type them (long descriptions are cut at …):`, ...shown.map((c) => `/${c.name}${c.argumentHint === '' ? '' : ` ${c.argumentHint}`} — ${brief(c.description)}`)].join('\n');
};

/** Where a line came from. Only one typed at this machine's own composer runs a command of the CLI's. */
type By = { readonly kind: string; readonly door: string; readonly from?: string | undefined };
/** The commands of the CLI the chat is on now, `read` each time they are asked for: it waits for the CLI's start. */
type CliCommands = { readonly runs: (line: string, by: By) => Promise<boolean>; readonly help: (cli: string) => Promise<string> };
export const cliCommands = (read: () => (() => Promise<readonly CliCommand[]>) | undefined): CliCommands => {
  const listed = async (): Promise<readonly CliCommand[]> => { const said = await tryCatch(async () => await read()?.() ?? []); return said.ok ? said.value : []; };
  return {
    runs: async (line, by) => by.kind === 'chat' && by.door === 'here' && by.from === undefined && line.startsWith('/') && isCliCommand(line, await listed()),
    help: async (cli) => cliHelp(cli, await listed()),
  };
};
