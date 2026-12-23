// The slash commands of the chat's own CLI: which typed line is one of them, and how `/help all` names them.
import { z } from 'zod';
import type { CommandChoice } from './command-options.js';
import { commandNamed, helpText, isHelpTopic, wasCut } from './commands.js';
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
/** The ones to show a person. One led by `__` is the CLI's own plumbing. */
const shownOf = (listed: readonly CliCommand[]): readonly CliCommand[] => listed.filter((c) => namesOf(c).length > 0 && !c.name.startsWith('__'));
const typedAs = (c: CliCommand): string => `/${c.name}${c.argumentHint === '' ? '' : ` ${c.argumentHint}`}`;
/** The CLI's commands under its name; '' where it listed none. */
const cliHelp = (cli: string, shown: readonly CliCommand[]): string =>
  (shown.length === 0 ? '' : ['', `Commands of ${cli}, which the chat passes to it as you type them (long descriptions are cut at …):`, ...shown.map((c) => `${typedAs(c)} — ${brief(c.description)}`)].map((line) => `\n${line}`).join(''));

/** Where a line came from. Only one typed at this machine's own composer runs a command of the CLI's. */
type By = { readonly kind: string; readonly door: string; readonly from?: string | undefined };
/** The CLI the chat is on now, and its list of commands where it has one. */
type OnCli = { readonly cli: string; readonly commands: (() => Promise<readonly CliCommand[]>) | undefined };
export type CliCommands = {
  readonly runs: (line: string, by: By) => Promise<boolean>;
  /** `/help <topic>`: Briefy's answer, with the CLI's commands after `all`, and one of them by its name. */
  readonly help: (topic: string) => Promise<string>;
  /** Its rows of the `/` menu: `value` is the name to type, `label` that name and what it takes. The CLI's name stands in
   *  brackets, for a row is cut at its last whole clause and must keep some of what the command does. */
  readonly menu: () => Promise<readonly CommandChoice[]>;
};
/** The commands of the chat's CLI, read each time they are asked for: the chat can be on another by then. */
export const cliCommands = (on: () => OnCli): CliCommands => {
  const listed = async (): Promise<readonly CliCommand[]> => { const said = await tryCatch(async () => await on().commands?.() ?? []); return said.ok ? said.value : []; };
  return {
    runs: async (line, by) => by.kind === 'chat' && by.door === 'here' && by.from === undefined && line.startsWith('/') && isCliCommand(line, await listed()),
    help: async (topic) => {
      if (topic !== 'all' && isHelpTopic(topic)) return helpText(topic);
      const shown = shownOf(await listed());
      if (topic === 'all') return `${helpText(topic)}${cliHelp(on().cli, shown)}`;
      const named = shown.find((c) => c.name === topic.replace(/^\//u, ''));
      return named === undefined ? helpText(topic) : `${typedAs(named)} — ${named.description}\nA command of ${on().cli}, which the chat passes to it as you type it.`;
    },
    menu: async () => shownOf(await listed()).map((c) => ({ value: `/${c.name}`, label: typedAs(c), description: `(${on().cli}) ${brief(c.description)}` })),
  };
};
