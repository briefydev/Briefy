// Which commands of the coding CLIs themselves publish, or are billed by their vendor, told by a command's own words as each CLI's source or manual names
// them. A command that starts work a model decides, such as a review it may post, is not here.
import { basename } from 'node:path';
import { MARKED_CLI } from '../workers/adapter.js';

/** `commits`: a push whose commits Briefy cannot read for secrets. `posts`: anything else others read, by a command that may
 *  run a model as well. `bills`: work its
 *  vendor's own page says can be billed. */
export type CliAct = 'commits' | 'posts' | 'bills' | 'posts and bills';
type Told = (rest: readonly string[]) => CliAct | null;

/** What a yes-or-no flag was set to, each time it is named. */
const saidOf = (rest: readonly string[], flag: string): readonly boolean[] => rest.flatMap((w, i) => {
  if (w === `--${flag}`) return [rest[i + 1] !== 'false'];
  if (w === `--no-${flag}`) return [false];
  return w.startsWith(`--${flag}=`) ? [w === `--${flag}=true`] : [];
});
/** A flag named twice with different answers is neither on nor off, so what keeps a command from publishing does not count. */
const isOn = (rest: readonly string[], flag: string): boolean => { const said = saidOf(rest, flag); return said.length > 0 && said.every((on) => on); };
const isOff = (rest: readonly string[], flag: string): boolean => { const said = saidOf(rest, flag); return said.length > 0 && said.every((on) => !on); };

/** One that publishes counts where it is on at least once. */
const mayBeOn = (rest: readonly string[], flag: string): boolean => saidOf(rest, flag).includes(true);

/** The words from the subcommand on: past the flags before it, each with the word it may take as its value. */
const fromVerb = (rest: readonly string[], verbs: ReadonlyMap<string, Told>): readonly string[] => {
  let at = 0;
  while (rest[at]?.startsWith('-') === true) {
    at += 1;
    const next = rest[at];
    if (next !== undefined && !next.startsWith('-') && !verbs.has(next)) at += 1;
  }
  return rest.slice(at);
};
/** The answer of the subcommand a command names; one that is not listed publishes nothing Briefy knows of. */
const oneOf = (listed: Readonly<Record<string, Told>>): Told => {
  const verbs = new Map(Object.entries(listed));
  return (rest) => {
    const [verb = '', ...then] = fromVerb(rest, verbs);
    return verbs.get(verb)?.(then) ?? null;
  };
};

const posts: Told = () => 'posts';
const postsUnlessOff: Told = (rest) => (isOff(rest, 'post') ? null : 'posts');
const QWEN = oneOf({
  'autofix-pr': oneOf({ push: () => 'commits', 'round-finish': (rest) => (isOn(rest, 'skip-push') ? postsUnlessOff(rest) : 'commits'), reply: postsUnlessOff }),
  review: oneOf({ submit: (rest) => (isOn(rest, 'dry-run') ? null : 'posts'), 'publish-assets': posts }),
});
/** Its GitHub agent pushes with plain git, which is read for secrets as any push is. */
const GITHUB_AGENT = oneOf({ run: posts });
/** Kilo's commands and OpenCode's, whose newest versions share no run any more. */
const OPENCODE = oneOf({ github: GITHUB_AGENT, run: (rest) => (mayBeOn(rest, 'share') ? 'posts' : null) });
/** Its cloud review is posted from the user's account with `--post`, unless `--no-post` is there too. */
const MARKED = oneOf({ ultrareview: (rest) => (isOn(rest, 'post') ? 'posts and bills' : 'bills') });
/** Posts, but for the uses named: each its first words, or '' for none. */
const postsBut = (...quiet: readonly string[]): Told => (said) => {
  const words = said.join(' ').trim().replaceAll(/\s+/gu, ' ');
  return quiet.some((use) => words === use || (use !== '' && words.startsWith(`${use} `))) ? null : 'posts';
};
/** Copilot's commands of a session, as its command reference has them: named are the uses that only show something, keep
 *  it on this machine or end it. */
const share = postsBut('', 'off', 'link off', 'file', 'html', 'research');
const COPILOT_SESSION: ReadonlyMap<string, Told> = new Map([
  ['/delegate', posts], ['/share', share], ['/export', share],
  ['/remote', postsBut('', 'off')], ['/pr', postsBut('', 'view')], ['/collect-debug-logs', postsBut('', 'file')],
]);
const COPILOT: Told = (rest) => COPILOT_SESSION.get(rest[0] ?? '')?.(rest.slice(1)) ?? (mayBeOn(rest, 'share-gist') ? 'posts' : null);

/** Each program by its name, and by the package a runner such as `npx` starts it from. */
const PROGRAMS: ReadonlyMap<string, Told> = new Map(Object.entries({
  qwen: QWEN, '@qwen-code/qwen-code': QWEN,
  kilo: OPENCODE, kilocode: OPENCODE, '@kilocode/cli': OPENCODE,
  opencode: OPENCODE, 'opencode-ai': OPENCODE,
  copilot: COPILOT, '@github/copilot': COPILOT,
  [MARKED_CLI.program]: MARKED, [MARKED_CLI.pkg]: MARKED,
}));
/** A package's name without the version asked for: `@scope/name@1.2.3`. */
const unversioned = (name: string): string => { const at = name.lastIndexOf('@'); return at > 0 ? name.slice(0, at) : name; };

const actOf: Told = ([program = '', ...rest]) => {
  const told = PROGRAMS.get(unversioned(program)) ?? PROGRAMS.get(basename(program.replace(/^\\/u, '')));
  return told?.(rest) ?? null;
};
/** What the coding CLI a program's words run does by its own command: every word is tried as the program, since a wrapper
 *  can stand before it. */
export const cliActs = (run: readonly string[]): readonly CliAct[] => run.flatMap((_w, i) => actOf(run.slice(i)) ?? []);
