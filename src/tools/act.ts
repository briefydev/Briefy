// The front's hands (tasks 2026-09-17 row 1, **act**): kill, pause, resume, drop, merge, open a PR, tell a
// worker something, move the dial, review a task, read a task's report, diff or trace. Every one is the typed
// slash command, run through the same handler the composer reaches (`ToolContext.command`), so what the model
// does and what you would have typed are one act with one answer (R7). The acceptance line the design gives:
// "kill 77, drop its branch, and tell me what 76 found" — three calls, one turn.
import { z } from 'zod';
import { PROFILES } from '../harness/modes.js';
import { notFromAPhone } from '../core/relay.js';
import { chatHelp, commandNamed } from '../core/commands.js';
import { gatesSome, keptNoOf, NO_KEPT_SAID } from '../core/declared-keep.js';
import { declaredChecks } from '../harness/checks.js';
import { git } from '../harness/landed.js';
import type { Result } from '../core/result.js';
import { defineTool, toolOk, type Permission, type Refused, type ToolContext } from './types.js';

/** The verbs, each the command it becomes. `merge`, `publish` and `race` keep the cards their commands raise — a dirty
 *  checkout, the repository made, the models a race spends on — and `pr` is outward, so it is a card on every dial (§13). */
const VERBS = ['kill', 'pause', 'resume', 'drop', 'merge', 'pr', 'publish', 'tell', 'mode', 'review', 'report', 'diff', 'trace', 'race', 'every', 'audit', 'show', 'undo', 'help', 'checks'] as const;
type Verb = (typeof VERBS)[number];

/** What each verb changes: nothing (a read), the board or a worker or your checkout (an act you asked for in
 *  your own line, so no second card), or the world outside this machine.
 *
 *  **The middle row is `yours`, not `read`**. The line that asks for a merge is the developer's own, and a card on top
 *  of it is a second ask — true of a typed line, and false of the turn the daemon wakes this session with when a task
 *  lands. Whether your branch lands in your tree cannot be a model's judgement. These verbs run uncarded on a
 *  line you typed, and on a turn nobody typed they are nobody's (`harness/dispatch.ts`) — except where the user has
 *  taken the full-auto switch for this repo, which is the one dial on which Briefy acts unasked at all. */
const PERMISSION: Readonly<Record<Verb, Permission>> = {
  report: 'read', diff: 'read', trace: 'read', audit: 'read', help: 'read',
  kill: 'yours', pause: 'yours', resume: 'yours', tell: 'yours', mode: 'yours', review: 'yours', merge: 'yours',
  // `/drop` throws work away: it deletes the branch on origin and closes the PR, so it asks first, as `pr` does.
  drop: 'outward',
  pr: 'outward',
  // Each asks on its command's own card, whoever sent the line (`publish-repo.ts`, `race.ts`): a card here would be a second.
  publish: 'ask',
  race: 'ask',
  // A line on a clock is set on its command's own card (`every.ts`), and each run is carded as that line is. Taking one
  // off asks nothing there, so the verb stays the user's line's.
  every: 'yours',
  // A window on the person's own screen (`harness/show-file.ts`): asked for in their line, and nobody's on a turn
  // nobody typed — news that lands at night opens no Finder.
  show: 'yours',
  // `^Z` in words: its one confirm is its own (`undone`), so no card goes on top of it.
  undo: 'yours',
  // It files a task that spends the plan, so it has the door filing work has (`delegate.ts`), typed turn or not.
  checks: 'read',
};

/** Verbs whose words are the whole command, with no task id before them. */
const WHOLE_TEXT: ReadonlySet<Verb> = new Set(['mode', 'publish', 'race', 'every', 'show', 'help', 'checks']);

/** The verbs that change files, or set a worker on to change them. */
const CHANGES: ReadonlySet<Verb> = new Set(['merge', 'resume', 'undo', 'race', 'checks']);

/** A verb whose argument is a task or goal id, checked before the command is asked for one. */
const ID = /^(?:g?\d+|all)$/u;
const TAKES_ID: ReadonlySet<Verb> = new Set(['kill', 'pause', 'resume', 'drop', 'merge', 'pr', 'tell', 'review', 'report', 'diff', 'trace']);

// The user may write in a plain line why a held task can go on. The door stays shut to Briefy's own words; the user's
// go through where the chat passes them as typed (`tell-card.ts ownWords`).
const HELP = [
  'kill/pause/resume a task (id, or all; resume text: what holds now, when its brief was wrong; for a task that waits for the user’s word, each line of theirs whole, exactly as they typed them, never yours) · drop a task (branch, PR, checkout) · merge a done task',
  '· pr pushes a done task or goal and opens its pull request',
  '· publish creates this folder’s GitHub repository (text: the user’s name for it or the folder’s; public only if asked) and pushes the branch — when the user asks for a repo on GitHub ·',
  'tell says words to a running worker (id + text), or keeps them on a running goal (g3) as the owner\'s word for its later tasks · mode moves the dial (' + PROFILES.join('/') + '); to full-auto it only puts it there: the user switches it on · review reviews a task now',
  '· race (text: the work) runs it on every worker model at once and ships the best — when the user asks for the best attempt, a race or several models on one task',
  '· every (text: "<when> <the work>", when = night, hour, week, day 06:30 or a weekday with a time; "" lists them) files the work at that time — when the user asks for something on a schedule',
  'report/diff/trace read one task’s report, diff or last events.',
  '· audit (no id) lists this repo’s known vulnerable dependencies — when the user asks about insecure or outdated ones.',
  // `open -R` in the chat's jailed shell exits 0 and opens nothing. That nothing sees the window is said by the act's
  // own answer, when it runs (`show-file.ts SEEN`).
  '· show (text: a path in this project, or "" for the folder) shows it in the user’s file manager — with no card, the way to put a file on their screen.',
  '· undo (no id or text) takes back the newest step, as ^Z does (not /undo) — only when the user asks to take something back; say what its answer says.',
  '· checks (text: ci) files the task that declares the checks this repo’s CI runs — when asked.',
  '· help (text: a command name, or "" for all) reads what a command does and whether you may run it — when unsure what one does, or before saying none exists.',
].join(' ');

/** The card's words for the verbs that raise one: what leaves the machine, and a checkout going for good. */
const askedOf = (input: { readonly verb: Verb; readonly id: string; readonly text: string }): string => {
  const id = input.id.trim().replace(/^#/u, '');
  const text = input.text.trim();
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

/** A verb refused to the chat: the value (`Refused`), and the words every caller is given. */
type ActRefused = Refused & { readonly said: string };

/** The user's no to first checks stands over the chat's `/checks ci`: the chat cannot tell a change of mind from its own
 *  reading of a line, so only the user's typed `/checks ci` lifts it. A no git could not read is not taken as none. */
const checksRefused = async (repo: string): Promise<ActRefused | null> => {
  if (repo === '' || gatesSome(await declaredChecks(repo, 'HEAD'))) return null;
  const no = await keptNoOf((args) => git(repo, args));
  if (no === 'none') return null;
  const said = no === 'no' ? `${NO_KEPT_SAID} — only the user’s own /checks ci, typed at their terminal, does that` : 'could not read whether the user kept this project without checks, so nothing was filed: the user can type /checks ci';
  return { act: 'checks', id: 'ci', said };
};

/** Why the chat may not run this verb, or null: its row in the table does not open it, or opens other forms of it
 *  (`core/commands.ts chat`, `chatArgs`), or the project's own answer refuses it. */
const refusedOf = async (input: { readonly verb: Verb; readonly text: string }, ctx: Pick<ToolContext, 'repo'>): Promise<ActRefused | null> => {
  const row = commandNamed(`/${input.verb}`), words = input.text.trim();
  if (row?.chat !== 'runs') return { act: input.verb, id: '', said: `/${input.verb} is not open to you: the user types it` };
  if (row.chatArgs !== undefined && !row.chatArgs.includes(words)) return { act: input.verb, id: words, said: `${[`/${input.verb}`, words].filter((w) => w !== '').join(' ')} is not open to you: you may run ${row.chatArgs.map((w) => `${row.name} ${w}`).join(' or ')}, and the user types every other form` };
  return input.verb === 'checks' ? checksRefused(ctx.repo) : null;
};

/** **"Undo that"**: the daemon's own `^Z` — the newest thing it can take back and its answer — never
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
  schema: z.object({ verb: z.enum(VERBS), id: z.string().default('').describe('the task or goal id (77, g3) or all — not taken by mode, publish, race, every, audit, show, undo, help or checks'), text: z.string().default('').describe('the words for tell, race and every, the dial for mode, the path for show, a command name for help, ci for checks') }),
  permission: 'read',
  cost: 'free',
  // Its answer to the question this turn was given is the turn's own words, no act: a card would ask the person what the chat was asked first.
  permissionOf: (input, place) => (input.verb === 'tell' && place?.answering?.(input.id.trim().replace(/^#/u, '')) === true ? 'read' : PERMISSION[input.verb]),
  asked: (input) => askedOf(input),
  changes: (input) => CHANGES.has(input.verb),
  recovers: (input) => (input.verb === 'resume' ? input.id.trim().replace(/^#/u, '') : null),
  handler: async (input, ctx) => {
    if (input.verb === 'undo') return undone(input, ctx);
    if (input.verb === 'help') return toolOk(chatHelp(input.text));
    const refused = await refusedOf(input, ctx);
    if (refused !== null) return toolOk(refused.said);
    const id = input.id.trim().replace(/^#/u, '');
    if (TAKES_ID.has(input.verb) && !ID.test(id)) return toolOk(`${input.verb} needs a task or goal id — the board lists them`);
    const line = WHOLE_TEXT.has(input.verb) ? `/${input.verb} ${input.text.trim()}` : `/${input.verb} ${id}${input.text.trim() === '' ? '' : ` ${input.text.trim()}`}`;
    // A verb with no id or text (audit) would leave a trailing space; the command reads the same trimmed.
    // A refusal is the call's error (walk 7: `⏺ Merged g1` drawn over "goal g1 did not merge — it conflicts").
    return ctx.command(line.trim());
  },
});
