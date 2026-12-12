// The front's hands (tasks 2026-09-17 row 1, **act**): kill, pause, resume, drop, merge, open a PR, tell a
// worker something, move the dial, review a task, read a task's report, diff or trace. Every one is the typed
// slash command, run through the same handler the composer reaches (`ToolContext.command`), so what the model
// does and what you would have typed are one act with one answer (R7). The acceptance line the design gives:
// "kill 77, drop its branch, and tell me what 76 found" — three calls, one turn.
import { z } from 'zod';
import { PROFILES } from '../harness/modes.js';
import { publishArgs } from '../harness/publish-repo.js';
import { notFromAPhone } from '../core/relay.js';
import type { Result } from '../core/result.js';
import { defineTool, toolOk, type Permission, type ToolContext } from './types.js';

/** The verbs, each the command it becomes. `merge` and `pr` keep the cards their commands already raise — a dirty
 *  checkout, a standing rule about merging — and `pr` is outward, so it is a card on every dial (§13). */
const VERBS = ['kill', 'pause', 'resume', 'drop', 'merge', 'pr', 'publish', 'tell', 'mode', 'review', 'report', 'diff', 'trace', 'race', 'every', 'audit', 'show', 'undo'] as const;
type Verb = (typeof VERBS)[number];

/** What each verb changes: nothing (a read), the board or a worker or your checkout (an act you asked for in
 *  your own line, so no second card), or the world outside this machine.
 *
 *  **The middle row is `yours`, not `read`** (2026-09-22 row 1). It was written as `read` because the line that
 *  asks for a merge is the developer's own and a card on top of it is a second ask — true of a typed line, and
 *  false of the turn the daemon wakes this session with when a task lands. On one of those the front read
 *  "#4 done … /merge 4 lands it" and landed four files on the developer's `main` under `auto-edits`, having
 *  asked nobody; on the identical event for #1 the same model had offered instead. Whether your branch lands in
 *  your tree cannot be a model's judgement. These verbs still run uncarded on a line you typed, and on a turn
 *  nobody typed they are nobody's (`harness/dispatch.ts`) — except where the owner has taken the full-auto
 *  switch for this repo, which is the one dial on which Briefy acts unasked at all. */
const PERMISSION: Readonly<Record<Verb, Permission>> = {
  report: 'read', diff: 'read', trace: 'read', audit: 'read',
  kill: 'yours', pause: 'yours', resume: 'yours', tell: 'yours', mode: 'yours', review: 'yours', merge: 'yours',
  // `/drop` throws work away: it deletes the branch on origin and closes the PR, so it asks first, as `pr` does.
  drop: 'outward',
  pr: 'outward',
  publish: 'outward',
  // A race is work the owner's line asked for, run as tasks are: no card on top of the line (`race.ts`).
  race: 'yours',
  // A line on a clock is the owner's line, filed later through the same door: each run is carded as that line is.
  every: 'yours',
  // A window on the person's own screen (`harness/show-file.ts`): asked for in their line, and nobody's on a turn
  // nobody typed — news that lands at night opens no Finder.
  show: 'yours',
  // `^Z` in words (the owner, 2026-11-30): its one confirm is its own (`undone`), so no card goes on top of it.
  undo: 'yours',
};

/** Verbs whose words are the whole command, with no task id before them. */
const WHOLE_TEXT: ReadonlySet<Verb> = new Set(['mode', 'publish', 'race', 'every', 'show']);

/** A verb whose argument is a task or goal id, checked before the command is asked for one. */
const ID = /^(?:g?\d+|all)$/u;
const TAKES_ID: ReadonlySet<Verb> = new Set(['kill', 'pause', 'resume', 'drop', 'merge', 'pr', 'tell', 'review', 'report', 'diff', 'trace']);

// The fifth walk, 2026-11-29: the owner wrote why a held task could go on in a plain line; the chat resumed it in its own
// words, the door refused them as Briefy's, and the chat said "send /resume 15 yourself". The door stays shut to Briefy's
// words (`retry-limits.ts resumeVerdict`); the owner's go through where the chat passes them as typed (`tell-card.ts ownWords`).
const HELP = [
  'kill/pause/resume a task (id, or all; resume text: what holds now, when its brief was wrong; for a task that waits for the user’s word, the words of their line exactly as they typed them, never yours) · drop a task (branch, PR, checkout) · merge a done task',
  '· pr pushes a done task or goal, opens its pull request with a before/after video of the running app where the repo has one, and on full-auto merges it once its checks are green — you film it yourself, never a worker',
  '· publish creates this folder’s GitHub repository (text: the name the user gave or the folder’s, and public if asked; private otherwise) and pushes the branch — when the user asks for a repo on GitHub',
  'tell says words to a running worker (id + text), or keeps them on a running goal (g3) as the owner\'s word for its later tasks · mode moves the dial (' + PROFILES.join('/') + '); to full-auto it only puts it there: the user switches it on · review reviews a task now',
  '· race (text: the work) runs it on every worker model here at once and ships the best by evidence — when the user asks for the best attempt, a race, or several models on one task',
  '· every (text: "<when> <the work>", when = night, hour, week, day 06:30 or a weekday with a time; text "" lists them) files the work at that time as if typed — when the user asks for something regularly or on a schedule',
  'report/diff/trace read one task: its full report (changes, decisions, findings, lessons); its diff; its last events.',
  '· audit runs this repo’s own dependency audit (no id) and lists its known vulnerabilities — when the user asks about vulnerable, outdated or insecure dependencies.',
  // The owner, 2026-11-29: the chat ran `open -R` in its jailed shell, read exit 0 and said Finder was open. Nothing was.
  // That nothing sees the window is said by the act's own answer, when it runs (`show-file.ts SEEN`).
  '· show (text: a path inside this project folder, or "" for the folder itself) shows it in the user’s file manager — with no card, the way to put a file on their screen.',
  '· undo (no id or text) takes back the newest step, as ^Z does, not /undo; say what its answer says.',
].join(' ');

/** Read as `/publish` reads it (`publishArgs`): the name, and its visibility beside it — the card said "admin-dashboard-7
 *  private" as a name when the model put the word in the text (proof run 7, 2026-09-26). */
const publishAsked = (text: string): string => {
  const asked = publishArgs(text.split(/\s+/u));
  return `create the ${asked?.visibility ?? 'private'} GitHub repository ${asked === null ? 'named after this folder' : `“${asked.name}”`} on your account and push this folder to it?`;
};

/** **The owner's line already said it** (row 12, proof run 20): "create a new private GitHub repo named
 *  admin-dashboard-20" was typed, and the card asked it again. The line names this publish when it says GitHub and
 *  repo, holds the name as a word of its own, and says public exactly when the act would make a public one. */
const publishNamed = (text: string, line: string): boolean => {
  const asked = publishArgs(text.split(/\s+/u));
  if (asked === null) return false;
  // A word's closing marks go from the first of them: tried from each, a word of 20k stops cost its square (row 41).
  const words = new Set(line.toLowerCase().split(/\s+/u).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, '').replace(/(?<![^\p{L}\p{N}])[^\p{L}\p{N}]+$/u, '')));
  const repo = words.has('repo') || words.has('repository');
  return repo && words.has('github') && words.has(asked.name.toLowerCase()) && words.has('public') === (asked.visibility === 'public');
};

/** The card's words for the verbs that raise one: what leaves the machine, and a checkout going for good. */
const askedOf = (input: { readonly verb: Verb; readonly id: string; readonly text: string }): string => {
  const id = input.id.trim().replace(/^#/u, '');
  const text = input.text.trim();
  if (input.verb === 'publish') return publishAsked(text);
  // Asked before origin is read: a folder or another host gets the push alone (`pr-open.ts pushOnly`), so no GitHub is promised.
  if (input.verb === 'pr') return `push #${id}’s branch to origin, and open its pull request where origin is on GitHub?`;
  if (input.verb === 'drop') return `throw #${id} away — stop it, close its PR, delete its branch and checkout?`;
  if (input.verb === 'resume') return `resume #${id} ${text === '' ? 'from its checkpoint' : `with this settled: ${text}`}?`;
  return `${input.verb} ${id}${text === '' ? '' : ` ${text}`}`.trim();
};

/** What the chat's one confirm says (`undone`): the key's own words where it has them, else what goes back, asked. */
const confirmOf = (u: { readonly says: string; readonly confirm: string }): string => (u.confirm === '' ? `${u.says.charAt(0).toUpperCase()}${u.says.slice(1)}?` : u.confirm);

/** Why the chat's undo took nothing back before it began, or null where it may go on. */
const notUndone = (input: { readonly id: string; readonly text: string }, ctx: Pick<ToolContext, 'turnKind' | 'turnDoor'>): string | null => {
  if (input.id.trim() !== '' || input.text.trim() !== '') return 'undo takes no id or text: it takes back the newest step, as ^Z does — a room’s turns go back with /undo <task> [n], typed by the user';
  // Whatever the dial: news nobody typed asked for nothing, and full-auto was never a yes to taking a step back.
  if (ctx.turnKind === 'event') return 'undo is not yours to run: nobody typed this turn — report the news, and that ^Z takes the newest step back';
  return ctx.turnDoor === 'remote' ? notFromAPhone('undo') : null;
};

/** **"Undo that"** (the owner, 2026-11-30): the daemon's own `^Z` — the newest thing it can take back and its answer — never
 *  a second undo. The log picks the step, not the user's words, so **every** undo here is one confirm on this turn naming
 *  it, asked in place of the key's (Esc takes it down); a phone's turn takes nothing back, as a phone's `^Z` cannot. */
const undone = async (input: { readonly id: string; readonly text: string }, ctx: ToolContext): Promise<Result<string, string>> => {
  const refused = notUndone(input, ctx);
  if (refused !== null) return toolOk(refused);
  if (ctx.undo === undefined) return toolOk('nothing here can take that back — ^Z in the window can');
  return ctx.undo(async (u) => ['y', 'allow'].includes(await ctx.ask(confirmOf(u), ['y', 'n'], { kind: 'question' })));
};

export const act = defineTool({
  name: 'act',
  description: `Do one of your own acts, exactly as the slash command would: ${HELP} Use it the moment the user asks for any of these. Several acts in one reply are several calls. NOT for: drop, kill or resume on tasks the line did not name — "clean this up" is not "drop the failed tasks"; ask_user names the choice, and dropped work is gone for good.`,
  schema: z.object({ verb: z.enum(VERBS), id: z.string().default('').describe('the task or goal id (77, g3) or all — required for every verb but mode, audit, show and undo'), text: z.string().default('').describe('the words for tell, the dial for mode, the path for show') }),
  permission: 'read',
  cost: 'free',
  permissionOf: (input) => PERMISSION[input.verb],
  asked: (input) => askedOf(input),
  named: (input, line) => input.verb === 'publish' && publishNamed(input.text, line),
  recovers: (input) => (input.verb === 'resume' ? input.id.trim().replace(/^#/u, '') : null),
  handler: async (input, ctx) => {
    if (input.verb === 'undo') return undone(input, ctx);
    const id = input.id.trim().replace(/^#/u, '');
    if (TAKES_ID.has(input.verb) && !ID.test(id)) return toolOk(`${input.verb} needs a task or goal id — the board lists them`);
    const line = WHOLE_TEXT.has(input.verb) ? `/${input.verb} ${input.text.trim()}` : `/${input.verb} ${id}${input.text.trim() === '' ? '' : ` ${input.text.trim()}`}`;
    // A verb with no id or text (audit) would leave a trailing space; the command reads the same trimmed.
    // A refusal is the call's error (walk 7: `⏺ Merged g1` drawn over "goal g1 did not merge — it conflicts").
    return ctx.command(line.trim());
  },
});
