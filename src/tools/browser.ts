// The paired Chrome, as the front drives it (T4, T5, D2 "callers see goals, not clicks"): `read` a page as the
// user would see it — signed in as them, in the tab Briefy keeps in a window of its own — `do` a goal on a
// site, `check` a claim about one. Every answer is one line, a table at most, and findings (D12) — never a
// transcript of what was clicked. A read is a read (D6: a navigate for a read is allowed and logged); a goal is
// a write behind the dial, and the driver raises its own cards where D7 says. The backend is the daemon's pick
// (`browser/backend.ts`, T11): the paired extension, else a Chrome of Briefy's own; the planner speaks through
// the sealed door and the validator through the cheapest rung — the two doors every tool holds (`types.ts`).
import { z } from 'zod';
import { goalsFor as goalsOnBackend, type GoalDeps, type Goals } from '../browser/goals.js';
import type { Once } from '../harness/answerer.js';
import { olderSaid, type Connection } from '../browser/older.js';
import type { Page } from '../browser/read.js';
import { err, ok, type Result } from '../core/result.js';
import type { Outcome } from '../drive/drive.js';
import { captionOf } from '../drive/plan.js';
import { chatHands, handsSeed } from './hands.js';
import { saidOwnBrowser } from './own-browser.js';
import { tookInTurn, type TurnTook } from '../drive/turn-took.js';
import type { WorkerDrive } from '../drive/worker.js';
import { chatPictures } from '../workers/scratch.js';
import { defineTool, type ToolContext } from './types.js';
import { passOn, replyOf } from './whole-answer.js';

/** The words under a goal's row while its model plans or checks: those turns are most of a goal's time (25.1 of 28.1 s
 *  in one measured search), and its steps are said as they run (`drive/plan.ts captionOf`). */
const PLANNING = 'planning the next steps';
const CHECKING = 'checking the page';
const saying = (o: Once, said: string, tell: (text: string) => void): Once => (prompt, max, ms) => {
  tell(said);
  return o(prompt, max, ms);
};

/** A goal that says what it is doing as it goes, where its call has a row to say it under. */
const told = (seed: ReturnType<typeof handsSeed>, tell: ((text: string) => void) | undefined): ReturnType<typeof handsSeed> & Pick<GoalDeps, 'stepping'> => {
  if (tell === undefined) return seed;
  return { ...seed, once: saying(seed.once, PLANNING, tell), cheap: saying(seed.cheap, CHECKING, tell), stepping: (steps) => {
    const said = captionOf(steps);
    if (said !== '') tell(said);
  } };
};

/** The goals, on the front's own hands (`hands.ts`) and the backend the daemon picks for them (T11). */
/** The front's goals (T42): on the front's own tab, in its own lane — the tab a line's page is loaded in ahead. */
/** The front's own caller (T42): the tab its reads and goals run in. */
const FRONT_CALLER = 'front';

const goalsFor = (ctx: ToolContext, worker?: WorkerDrive, turn?: TurnTook, tooOld?: GoalDeps['tooOld']): Goals => goalsOnBackend({ ...(turn === undefined ? {} : { took: turn.add }), converse: worker?.converse, tooOld, inOwn: () => { saidOwnBrowser(ctx); }, ...told(handsSeed(ctx, worker), ctx.progress), caller: FRONT_CALLER, pictures: chatPictures() });

const ONE_OF = 'browser takes one of read, do or check';

export const browser = defineTool({
  name: 'browser',
  alwaysLoaded: true,
  description:
    'The user’s own browser through your extension, signed in as they are. read: a URL — the page’s words without its own nav, header, footer and sidebars, tables among them, a part at a time: each part says its lines (`from`, `total`) and `next`, the `from` that reads on, and `links`, addresses by line; to report what a page or feed says (“read my feed”), read it and answer from its words. do: a goal on ONE site (“log in and open billing”, “open my feed and read the top 3 posts”) in the user’s own words — add no detail they did not say (a field, a project, a status) and no fallback they did not ask for (never “if it cannot be edited, delete it”: that is theirs to choose, on a card), with url where to start: a URL the user gave or a result returned, else the home of a site the user named — never a path guessed, and never a site guessed from a name (else the first site the goal names, else the page this browser was last left on) — a job across two sites is two goals, the second told what the first found; answers one line, whether it was done, findings, `said`: the screen’s words where it ended, to answer from, `at`: the URL it ended on, `pictures`: the files of the page pictures it took (absent: none taken), and `note`: the planner’s own words; never the steps. whole: true only when this one goal is everything the user asked for: once it is reached, its answer is shown to them as your reply, and you are not asked again; a question the page answers counts too, and Briefy adds the page’s address; leave it out when they asked for more, for a report, a table, a comparison, a picture, or your judgement, and whenever in doubt. reads: true for a goal that only looks (“report what the basket says”): it presses nothing that changes, removes or pays. show: true when the user asked to watch or be shown it in their browser. check: a claim about a page (“the pricing page lists three plans”) — holds or does not, with why. A result is already checked on the page: answer from it, and send no other goal to look again unless the user asked for that. A result that says where it ran did not run in the user’s browser or with their logins: never call it that, and say where only when it explains what is missing. Use it for docs, dashboards, issues, the app a task runs, anything the user could open in a tab; never guess what a page says or does — a thing one page lacks is not proof it is gone when another run saw it: say what each saw — and never answer from an earlier turn — not a page, not a failure, not a sign-in wall: call it again every time it is asked. NOT for: this repo’s code (delegate) · what the repo’s own files say (read them) · the phone (device).',
  schema: z.object({ read: z.string().min(1).optional().describe('the URL to read (http or https; a bare host is taken as https)'), do: z.string().min(1).optional().describe('the goal to reach'), check: z.string().min(1).optional().describe('the claim to check'), url: z.string().min(1).optional().describe('where a goal or a check starts'), from: z.number().int().positive().optional().describe('read: the line to read from, a part’s `next`'), whole: z.boolean().optional().describe('do: the goal is all the user asked for, so its answer is the reply'), reads: z.boolean().optional().describe('the goal only looks: nothing on the page is changed'), show: z.boolean().optional().describe('the user asked to watch: the goal runs in front of them') }),
  permission: 'write',
  permissionOf: (input) => (input.read !== undefined ? 'read' : 'write'),
  cost: 'llm',
  handler: async (input, ctx): Promise<Result<Page | Outcome, string>> => {
    const goals = goalsFor(ctx);
    const named = [input.read, input.do, input.check].filter((v) => v !== undefined).length;
    if (named !== 1) return err(ONE_OF);
    if (input.read !== undefined) return goals.read(input.read, input.from);
    const turn = tookInTurn(ctx), before = turn.all().length;
    passOn(ctx, null);
    const from: Connection[] = [];
    const drive = (talks?: true): Promise<Result<Outcome, string>> => chatHands(ctx, (worker) => {
      const driven = goalsFor(ctx, worker, turn, (older) => { from.push(older); });
      return input.do === undefined ? driven.check(input.check ?? '', input.url) : driven.do(input.do, input.url, { show: input.show === true, earlier: turn.all, ...(input.reads === true ? { reads: true as const } : {}), ...(ctx.turnLine === undefined || ctx.turnLine === '' ? {} : { said: ctx.turnLine }) });
    }, talks);
    const held = await drive(true), [older] = from;
    // Nothing ran: a conversation has nobody who plans the earlier way, and a browse worker does.
    if (older === undefined) {
      if (input.whole === true && input.do !== undefined && held.ok) passOn(ctx, replyOf(held.value, turn.all().slice(before)));
      return held;
    }
    const planned = await drive();
    return planned.ok ? ok(olderSaid(older, planned.value)) : planned;
  },
});
