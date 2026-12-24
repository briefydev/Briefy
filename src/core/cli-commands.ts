// The slash commands of the chat's own CLI: which typed line is one of them, and how `/help all` names them.
import { z } from 'zod';
import type { CommandChoice } from './command-options.js';
import { CLI_WORD, commandNamed, helpText, isHelpTopic, isKept, wasCut } from './commands.js';
import { typedHere } from './relay.js';
import { tryCatch } from './result.js';

/** A command as its CLI lists it at its start: no slash in `name`, and `aliases` are other names for it. */
const command = z.object({ name: z.string(), aliases: z.array(z.string()).optional(), argumentHint: z.string(), description: z.string() });
export type CliCommand = z.infer<typeof command>;
const listing = z.object({ commands: z.array(command) });
/** The commands a message of the CLI's lists whole; null where it says them in another shape. */
export const commandsIn = (said: unknown): readonly CliCommand[] | null => listing.safeParse(said).data?.commands ?? null;
/** The commands in the CLI's answer to its start; none where it says them in another shape. */
export const commandsListed = (answer: unknown): readonly CliCommand[] => commandsIn(answer) ?? [];

const namesOf = (c: CliCommand): readonly string[] => [c.name, ...(c.aliases ?? [])];
const isOurs = (name: string): boolean => commandNamed(`/${name}`) !== null || wasCut(`/${name}`);

/** The line as the CLI takes it, where its first word is a name the CLI listed; null for any other line. */
const passed = (line: string, listed: readonly CliCommand[]): string | null => {
  const [first = ''] = line.split(/\s/u);
  return first.startsWith('/') && listed.some((c) => namesOf(c).includes(first.slice(1)) && !namesOf(c).some(isKept)) ? line : null;
};
const cliLine = (line: string, listed: readonly CliCommand[]): string | null => {
  const asked = line.startsWith(`${CLI_WORD} `) ? passed(`/${line.slice(CLI_WORD.length).trimStart()}`, listed) : null;
  return asked ?? (isOurs(line.split(/\s/u)[0]?.slice(1) ?? '') ? null : passed(line, listed));
};

/** A skill's description is written for its model, a paragraph long: its start says which one it is. */
const SAID_CHARS = 90;
const brief = (text: string): string => (text.length <= SAID_CHARS ? text : `${text.slice(0, SAID_CHARS).trimEnd()}…`);
/** The ones to show a person. One led by `__` is the CLI's own plumbing. */
const shownOf = (listed: readonly CliCommand[]): readonly CliCommand[] => listed.filter((c) => passed(`/${c.name}`, listed) !== null && !c.name.startsWith('__'));
const typedName = (c: CliCommand): string => (isOurs(c.name) ? `${CLI_WORD} ${c.name}` : `/${c.name}`);
const typedAs = (c: CliCommand): string => `${typedName(c)}${c.argumentHint === '' ? '' : ` ${c.argumentHint}`}`;
/** The CLI's commands under its name; '' where it listed none. */
const cliHelp = (cli: string, shown: readonly CliCommand[]): string =>
  (shown.length === 0 ? '' : ['', `Commands of ${cli}, which the chat passes to it as you type them (long descriptions are cut at …):`, ...shown.map((c) => `${typedAs(c)} — ${brief(c.description)}`)].map((line) => `\n${line}`).join(''));

/** Where a line came from. Only one typed at this machine's own composer runs a command of the CLI's. */
type By = { readonly kind: string; readonly door: string; readonly from?: string | undefined };
/** The CLI the chat is on now, and its list of commands where it has one. */
type OnCli = { readonly cli: string; readonly commands: (() => Promise<readonly CliCommand[]>) | undefined };
export type CliCommands = {
  /** The line to send the CLI alone, where it is one of its commands; null where it is not. */
  readonly line: (line: string, by: By) => Promise<string | null>;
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
    line: async (line, by) => (by.kind === 'chat' && typedHere({ door: by.door, from: by.from }) && line.startsWith('/') ? cliLine(line, await listed()) : null),
    help: async (topic) => {
      if (topic !== 'all' && isHelpTopic(topic)) return helpText(topic);
      const shown = shownOf(await listed());
      if (topic === 'all') return `${helpText(topic)}${cliHelp(on().cli, shown)}`;
      const named = shown.find((c) => [typedName(c), typedName(c).slice(1)].includes(topic));
      return named === undefined ? helpText(topic) : `${typedAs(named)} — ${named.description}\nA command of ${on().cli}, which the chat passes to it as you type it.`;
    },
    menu: async () => shownOf(await listed()).map((c) => ({ value: typedName(c), label: typedAs(c), description: `(${on().cli}) ${brief(c.description)}` })),
  };
};
