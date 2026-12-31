// The `/` command menu and the `@` mention list as pure models (R11): what is typed → what is offered → what
// a Tab or Enter puts on the line. One-typo tolerance like the router's, aliases, hidden names by full match.
// Which files and which commands come first is `complete.ts`'s (T19 row 3): this file says what matches.
import type { CommandChoice } from '../core/command-options.js';
import { CLI_WORD, COMMANDS, MENU_COMMANDS, requiredArgs, type Command } from '../core/commands.js';
import { guidedCommand } from './command-spec.js';
import { withinOneEdit } from '../core/tokens.js';
import type { Command as UiCommand } from './keymap.js';

/** `group` is the heading this item belongs under, when the list is long enough to want headings (2.1c iii).
 *  Absent on the corpora that are not commands: a file list has no groups. */
export type MenuItem = { readonly label: string; readonly hint: string; readonly help: string; readonly insert: string; readonly group?: string; readonly commands?: readonly UiCommand[] };

/** What has risen above the composer: the command menu, the Deck, a file list mid-mention, or the history search. */
export type Popup =
  | { readonly kind: 'menu'; readonly items: readonly MenuItem[]; readonly index: number }
  | { readonly kind: 'deck'; readonly items: readonly MenuItem[]; readonly index: number }
  /** `+ add a folder` (31.2a): the same list, saying what it is a list of. */
  | { readonly kind: 'folders'; readonly items: readonly MenuItem[]; readonly index: number }
  | { readonly kind: 'files'; readonly items: readonly string[]; readonly index: number }
  /** `typed`: its first row is the line being typed, which Enter runs until the arrows leave it (`!`, never `^R`). */
  | { readonly kind: 'history'; readonly items: readonly string[]; readonly index: number; readonly query: string; readonly typed?: true }
  | { readonly kind: 'emoji'; readonly items: readonly MenuItem[]; readonly index: number }
  | null;

/** The history that matches, newest first — what `^R` walks and what `!` completes from. */
export const historyItems = (history: readonly string[], query: string, limit: number): readonly string[] =>
  [...history].reverse().filter((h) => h.toLowerCase().includes(query.toLowerCase())).slice(0, limit);

const MENTION_CHROME = 2;
// `/status` used to be an alias for `/board`, from before it was a command of its own. An alias that shadows a
// real command is worse than no alias: the menu offered `/board` to someone who typed `/status` (R27 session).
const ALIASES: Readonly<Record<string, string>> = { '/quit': '/exit', '/q': '/exit', '/h': '/help' };
/** The ones the **client** answers itself (`derive.ts ownLine`, and `/tour` in `engine/tour.ts`), so they are in no
 *  daemon registry and have to be written here. They are two of the twenty-five the menu lists: leaving and clearing the room are things you do
 *  from this list as much as merging is. `/quit` stays an alias rather than a row — it is gone as a command
 *  (pass 4 §1), and a name the menu completes to `/exit` is a softer landing than a refusal. */
const CLIENT_OWN: readonly Command[] = [
  { name: '/exit', args: '', takes: [[]], help: 'Leave Briefy', more: 'Your tasks keep running in the background.', group: 'system' },
  { name: '/clear', args: '', takes: [[]], help: 'Start a new conversation', more: 'The chat starts fresh. Tasks, the board and memory stay.', group: 'system' },
  { name: '/chats', args: '', takes: [[]], help: 'Go back to an earlier conversation in this folder', more: 'Lists the chats, newest first. Enter goes on with one, and the one you leave is kept.', group: 'system' },
  { name: '/motion', args: '', takes: [[]], help: 'Turn motion off or on', more: 'The shimmer, the star and the flashes.', group: 'system' },
  { name: '/details', args: '', takes: [[]], help: 'Open or close every fold of a worker pane', more: 'Ctrl+O does the same.', group: 'system' },
  { name: '/tour', args: '', takes: [[]], help: 'Run the free dry run again', more: 'One whole task on a throwaway repo.', group: 'system' },
];

/** What the menu offers: the commands that asked to be listed, and the client's own two. The eight typed-only
 *  names (`menu: false`) are reachable by typing one in full — `nameItems`' exact branch reads the whole
 *  registry — which is what "typed, off the menu" means and is why they are not simply gone from here. */
const LISTED: readonly Command[] = [...MENU_COMMANDS, ...CLIENT_OWN];

// A command is left open only when it *needs* an argument. `[usd]` is optional, so `/budget` runs on Enter and
// `/switch <task> <adapter>` waits — deciding on `args !== ''` left every optional-argument command unrunnable
// from the menu (R27 session).
const itemOf = (c: Command): MenuItem => ({ label: c.name, hint: c.args, help: c.help, group: c.group, insert: requiredArgs(c).length === 0 || guidedCommand(c.name) ? c.name : `${c.name} ` });

/** A command of the chat's own CLI (`core/cli-commands.ts menu`). Its CLI writes what it takes for people to read: one that
 *  takes nothing, or only what stands in brackets, runs as picked, and any other waits on the line for its words. */
const ownItem = (c: CommandChoice): MenuItem => {
  const hint = c.label.slice(c.value.length).trim();
  return { label: c.value, hint, help: c.description ?? '', insert: hint === '' || hint.startsWith('[') ? c.value : `${c.value} ` };
};

/** The words a token may stand for that are ids, not literals: a corpus the daemon owns, never offered cold. */
const DYNAMIC: ReadonlySet<string> = new Set(['task', 'repo', 'goal', 'memory', 'words', 'id', 'usd', 'kind', 'line', 'message', 'session', 'n', 'why', 'adapter', 'grant', 'write', 'name', 'path']);

/** `[manual|auto-edits|full-auto|plan]` is a corpus, not a hint (§4a P3): after the name, the menu offers the
 *  next legal token. Words that stand for ids stay out — offering an illegal argument is worse than none. */
const literalWords = (args: string): readonly string[] => {
  const group = /[<[](?<![<[][^>\]]*?[<[])([^>\]]+)[>\]]/u.exec(args)?.[1] ?? '';
  const words = group.split('|').map((w) => w.trim());
  return words.length > 1 ? words.filter((w) => !DYNAMIC.has(w)) : [];
};

const wordItems = (draft: string): readonly MenuItem[] => {
  const [name = '', ...rest] = draft.trimStart().split(/\s+/u);
  const command = COMMANDS.find((c) => c.name === name);
  if (command === undefined) return [];
  const typed = rest.join(' ');
  return literalWords(command.args)
    .filter((w) => w.startsWith(typed) && w !== typed)
    .map((w) => ({ label: w, hint: '', help: command.help, insert: `${name} ${w}` }));
};

/** Once a command is complete, the menu stops offering names and starts saying what the command still needs:
 *  the space used to close the popup exactly when the argument hint became useful (R27 session). */
const usageItem = (draft: string, own: readonly CommandChoice[]): readonly MenuItem[] => {
  const [name = ''] = draft.split(' ');
  const command = COMMANDS.find((c) => c.name === name && c.args !== '');
  if (command !== undefined) return [{ label: command.name, hint: command.args, help: command.help, insert: draft }];
  // Whether it has all it takes is the CLI's to say, so Enter sends it as it stands.
  return own.filter((c) => draft.startsWith(`${c.value} `)).map(ownItem).filter((i) => i.hint !== '').map((i) => ({ ...i, insert: draft.trimEnd() }));
};

/** The row a menu that matches nothing still shows. **Typing after `/` narrows the list; it never closes it**
 *  (§6, §A3). An empty list meant the dialog vanished mid-word — one character that matched nothing (`/ `, or
 *  any pair of letters no command begins with) and the menu was gone, which reads exactly like the key having
 *  broken it. It carries the draft as its `insert`, so ⏎ still submits what you actually typed and the router
 *  gives its own answer for it. */
const nothingMatches = (draft: string, help = 'keep typing, or esc to close'): MenuItem => ({ label: `no command matches ${draft}`, hint: '', help, insert: draft });

/** One letter begins a word in nearly every help, so a search starts at two. */
const SHORTEST_WORD = 2;

/** The commands whose help has a word beginning with what was typed after `/`: the developer drive (2026-12-10)
 *  typed `/cli`, found `/clear` alone, and never met `/drive`, the command that starts a CLI. They follow the row
 *  that says no name matches, so ⏎ still sends what you typed and never runs a command only its help named. */
const described = (typed: string): readonly Command[] => {
  const word = typed.slice(1).toLowerCase();
  return word.length < SHORTEST_WORD ? [] : LISTED.filter((c) => `${c.help} ${c.more ?? ''}`.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => w.length >= word.length && w.startsWith(word)));
};

/** The names that match what has been typed: the exact one, else every prefix, else the near misses, then the
 *  commands whose help says the word. */
const nameItems = (draft: string, o: { readonly bare: boolean; readonly own: readonly CommandChoice[] }): readonly MenuItem[] => {
  const { bare, own } = o;
  const typed = bare ? '/' : (ALIASES[draft] ?? draft);
  const exact = [...COMMANDS, ...CLIENT_OWN].filter((c) => c.name === typed);
  const second = own.filter((c) => !bare && c.value.startsWith(`${CLI_WORD} `) && `/${c.value.slice(CLI_WORD.length + 1)}`.startsWith(typed)).map(ownItem);
  if (exact.length > 0 && !bare) return [...exact.map(itemOf), ...second.filter((i) => i.label === `${CLI_WORD} ${typed.slice(1)}`)];
  const named = own.filter((c) => c.value === typed);
  if (named.length > 0) return named.map((c) => ({ ...ownItem(c), insert: c.value }));
  const prefix = [...LISTED.filter((c) => c.name.startsWith(typed)).map(itemOf), ...own.filter((c) => c.value.startsWith(typed)).map(ownItem), ...second];
  if (prefix.length > 0) return prefix;
  const near = LISTED.filter((c) => withinOneEdit(c.name.slice(0, typed.length), typed));
  const said = described(typed).filter((c) => !near.includes(c)).map(itemOf);
  if (near.length > 0) return [...near.map(itemOf), ...said];
  return [nothingMatches(draft, said.length === 0 ? undefined : '↓ the commands below say it in their help'), ...said];
};

export const slashItems = (draft: string, own: readonly CommandChoice[] = []): readonly MenuItem[] => {
  if (!draft.startsWith('/') || draft.includes('\n')) return [];
  // `/` and nothing but spaces is still the bare menu: a space narrows nothing, so it may not close anything.
  const bare = draft.trimEnd() === '/';
  const typing = draft.startsWith(`${CLI_WORD} `) ? own.filter((c) => c.value.startsWith(draft)) : [];
  if (typing.length > 0) return typing.map((c) => (c.value === draft ? { ...ownItem(c), insert: draft } : ownItem(c)));
  return draft.includes(' ') && !bare ? [...wordItems(draft), ...usageItem(draft, own)] : nameItems(draft, { bare, own });
};

/** The `@` token under the cursor, or null. `@5` is a task mention and never a file query. */
export const mentionAt = (text: string, cursor: number): { readonly start: number; readonly query: string } | null => {
  const before = text.slice(0, cursor);
  const m = /(?:^|\s)@([\w./-]*)$/u.exec(before);
  if (!m) return null;
  const start = before.length - (m[1] ?? '').length - 1;
  return /^\d+$/u.test(m[1] ?? '') ? null : { start, query: m[1] ?? '' };
};

/** Replace the token at `start` with `path` (and a trailing space). */
export const applyMention = (text: string, start: number, cursor: number, path: string): { readonly text: string; readonly cursor: number } => {
  const next = `${text.slice(0, start)}@${path} ${text.slice(cursor)}`;
  return { text: next, cursor: start + path.length + MENTION_CHROME };
};
