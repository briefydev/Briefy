// The daemon's wire format (R25): one JSON object per line. Requests carry an id; events carry none.
import { z } from 'zod';
import { keptWhen } from '../memory/kinds.js';
import { HOST, MEMORY } from './budgets.js';
import { DEFAULT_THEME } from './theme.js';
import { pickedSaid } from './card-words.js';
import { asTracking } from './vt-talk.js';
import { browserState, sentImage, tabContext } from '../browser/protocol.js';
import { heardLimitSchema, nativeUsageSchema } from './meter.js';
import { boardRow } from './board-row.js'; import { cliTaskSchema } from './chat-work.js';
import { waitingLine } from './events.js'; import { answerEffects, cardWords } from './card-effects.js';
import { eachOf, exactEnum, wireEnum } from './schema.js';
import { contextView, ownWorkView, rulesView, settingPatchSchema } from './setting.js';
import { MADE_TYPES } from './made.js';
import { updateShown } from './update-check.js';

/** `cid` (scale step 6c): the command's own id, the same however often it is sent — a call sent again under it runs
 *  once (`harness/once.ts`). `id` is the line's, numbered per connection. A daemon older than `cid` runs it as any call. */
const CID_CHARS = 128;
/** The commands a person gives that a client sends again, under the same `cid`, when its socket died under them
 *  (`engine/reconnect.ts holderOf`): each acts once, and a re-send of one that ran is answered what it said. A card's
 *  answer is not one: it has its own way back, held and sent again by the card's own id (`engine/card-close.ts`). A line
 *  to the chat is one: typed as Briefy restarted, it was dropped with "Disconnected" under it (2026-12-15). */
export const RESENT_METHODS: ReadonlySet<string> = new Set(['task.tell', 'task.pause', 'task.kill', 'task.resume', 'task.switch', 'task.merge', 'task.rename', 'task.into', 'task.dismiss', 'turn.run']);
export const request = z.object({ id: z.number(), method: z.string(), params: z.unknown().optional(), cid: z.string().min(1).max(CID_CHARS).optional() });
export type Request = z.infer<typeof request>;

const response = z.object({ id: z.number(), result: z.unknown().optional(), error: z.string().optional() });
export type Response = z.infer<typeof response>;

const notification = z.object({ method: z.literal('event'), params: z.unknown() });

export const inbound = z.union([response, notification]);

export const encode = (message: Request | Response | { method: 'event'; params: unknown }): string => `${JSON.stringify(message)}\n`;

/** The start of a dropped line: enough to read which call it answered. */
const CUT_CHARS = 64;
/** The id a line asked with or answers, read without parsing it: a line refused whole is still named by it. -1: none. */
export const idOf = (line: string): number => Number(/"id"\s*:\s*(\d+)/u.exec(line)?.[1] ?? -1);

/** What one chunk yielded: the complete lines in it, and whether the unfinished remainder grew past what a
 *  request may be — a line nobody ever ends. `cut`: how that line began, '' where none was dropped. */
export type Split = { readonly lines: readonly string[]; readonly overflowed: boolean; readonly cut: string };

/** Splits a byte stream into complete lines; the remainder waits for the next chunk, up to `HOST.lineChars`.
 *  Past that the remainder is not a request and is dropped: it was unbounded, so one connection that never sent
 *  a newline grew the shared daemon without limit and slowed every other client on it (R27, 2026-09-04). What is left
 *  of a dropped line goes with it, up to its newline: read as a line of its own it was garbage. */
export const lineSplitter = (max: number = HOST.lineChars): ((chunk: string) => Split) => {
  const { take, size, start, clear } = pieces();
  let dropping = false;
  return (chunk) => {
    const lines = take(chunk);
    if (dropping && lines.length > 0) {
      lines.shift();
      dropping = false;
    }
    const overflowed = !dropping && size() > max;
    const cut = overflowed ? start() : '';
    dropping ||= overflowed;
    if (dropping) clear();
    return { lines: lines.filter((l) => l !== ''), overflowed, cut };
  };
};

/** The unfinished line in the pieces it came in, joined once at its newline: joined at each piece, a long line cost its
 *  length squared where a socket hands over a few KB at a time. */
const pieces = (): { readonly take: (chunk: string) => string[]; readonly size: () => number; readonly start: () => string; readonly clear: () => void } => {
  let held: string[] = [];
  let size = 0;
  const hold = (rest: string): void => {
    held = [rest];
    size = rest.length;
  };
  return {
    take: (chunk) => {
      if (!chunk.includes('\n')) {
        held.push(chunk);
        size += chunk.length;
        return [];
      }
      const lines = [...held, chunk].join('').split('\n');
      hold(lines.pop() ?? '');
      return lines;
    },
    size: () => size,
    start: () => held.join('').slice(0, CUT_CHARS),
    clear: () => { hold(''); },
  };
};

/** `kind` bypasses the router's guess: the `+` dialog on the tab strip **is** a task, whatever a line like
 *  "why does the limiter drop" would otherwise be routed as (§5). Only `task` — every other kind is something
 *  the router decides better than a caller can. */
/** `context` (T10): "this tab" — the page the side panel's user is on and what they marked — put in this turn's
 *  state (`harness/front-state.ts`), never in the line: the transcript keeps the line as typed. */
/** `ref`: the client's own name for this line, so a socket that comes back can ask for its answer (`turn.join`)
 *  rather than send the line again (`ui/turn-wire.ts`). */
const TOOL_OWNER_CHARS = 32;
const toolOwner = z.string().min(TOOL_OWNER_CHARS);
/** How a daemon too old to know a method answers it (`harness/serve.ts`). */
export const UNKNOWN_METHOD = 'unknown method';
/** `turn.cancel`: the turn the person saw, by id (front-door E2). One that names none is refused, never taken as "whatever
 *  answers now": on 2026-10-27 ten such stops each took the line that had just begun. */
export const cancelParams = z.object({ turnId: z.string().min(1) });
/** What a stop that names no turn is answered: the client is older than its daemon, and runs again for the new one. */
export const STOP_NAMES_TURN = 'upgrade required: a stop names the turn it is for (turn.cancel {turnId}) — this client is older than briefy here; run briefy again for the new one';
export const turnParams = z.object({ input: z.string().min(1), kind: exactEnum(['task']).optional(), /** The client a line came by when it is not the person's own composer (front-door E2). */ via: exactEnum(['say', 'mcp', 'slack', 'telegram']).optional(), context: tabContext.optional(), door: exactEnum(['here', 'remote']).optional(), ref: z.string().min(1).optional(), toolOwner: toolOwner.optional(), /** Pictures sent with the line by a client with no disk here (a phone): kept and mentioned by `harness/sent-pictures.ts`, which holds the limits. */ images: z.array(sentImage).optional() });
export const joinParams = z.object({ ref: z.string().min(1) });
/** The initiating client supplies an opaque capability when opening its turn; only its bridge may list that
 *  turn's token or call its tools. Arguments reach the tool's own validator unchanged. */
export const frontToolsParams = z.discriminatedUnion('action', [
  z.object({ repo: z.string().optional(), action: z.literal('list'), owner: toolOwner.optional() }).strict(),
  z.object({ repo: z.string().optional(), action: z.literal('call'), owner: toolOwner.optional(), turn: z.string().min(1), name: z.string().min(1), input: z.unknown(), /** The caller reads `{value, news}`. */ news: z.literal(true).optional() }).strict(),
]);
export const frontToolsResult = z.object({
  tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) })),
  turn: z.string().nullable(),
  mcpResults: z.literal(true).optional(),
  /** A call that asks for `news` gets `{value, news}`; an older daemon refuses the word. */ news: z.literal(true).optional(),
});
export type FrontToolsCall = Omit<Extract<z.infer<typeof frontToolsParams>, { action: 'call' }>, 'repo' | 'news'>;
/** What `turn.join` answers for a ref its daemon never took, or let go: a daemon started since, or a line never read. */
export const LINE_UNKNOWN = 'no line by that name here — the daemon that took it has gone since, or never read it';
/** Those of a line's tasks a wait is on, where they are several (`harness/turn-filed.ts`). */
const severalTasks = z.array(z.string()).optional();
/** What `turn.run` answers: the reply, and the tasks this turn filed or resumed, said by the daemon (row 41) — a line
 *  that waited behind another heard that line's `task.created` on its own stream. Absent from a daemon older than that. */
export const turnResult = z.object({ text: z.string().default(''), filed: z.array(z.string()).optional(), goal: z.string().optional(), tasks: severalTasks });
/** A named line as `action.get` and `action.list` answer it (front-door E1): its words, when it was taken, where it is —
 *  `taken` while it is answered still, `answered`, `refused` (its answer was a refusal), `cut` (a Briefy that took it
 *  stopped before it answered) — what it answered, and the tasks it filed or resumed. */
export const requestRow = z.object({ ref: z.string(), input: z.string(), at: z.number(), phase: wireEnum(['taken', 'answered', 'refused', 'cut']), answer: z.string(), filed: z.array(z.string()), goal: z.string().optional(), tasks: severalTasks });
export type RequestRow = z.infer<typeof requestRow>;
/** A card, by the id it was asked with: what `question.why` reads, and what `question.answer` answers. */
export const cardParams = z.object({ questionId: z.string() });
/** `via` and `door`: where the answer was given, as a line says it (`turnParams`). `picked`: every answer to a card that takes
 *  `several`, the options picked and any words of the person's own; `answer` is then made from them here, whatever was sent beside them.
 *  Its presence says that the sender can send several: without it, one option is told on as the only one that could be sent.
 *  `signed`: a registered phone's signature. */
export const answerParams = cardParams.extend({ answer: z.string(), picked: z.array(z.string().min(1)).min(1).optional(), via: turnParams.shape.via, door: turnParams.shape.door, signed: z.object({ keyId: z.string(), sig: z.string() }).optional() })
  .transform((p) => (p.picked === undefined ? p : { ...p, answer: pickedSaid(p.picked) }));
export const rulesParams = z.object({ dir: z.string().min(1) });

const pendingQuestion = z.object({ questionId: z.string(), /** When it was raised; absent from an older daemon. */ at: z.number().optional(), text: z.string(), options: z.array(z.string()), several: z.literal(true).optional(), /** The folder it is about, as an attachment is keyed (`core/same-path.ts folderKey`); absent on the machine's own card, and from an older daemon. */ repo: z.string().optional(), input: z.unknown().optional(), taskId: z.string().optional(), goalId: z.string().optional(), /** The chat's call it asks for: a card about another folder is still that chat's. */ callId: z.string().optional(), /** The chat's turn it was raised in. */ turnId: z.string().optional(), /** Raised by a command the chat's CLI began on its own while a line of the user's waits: the card is not that line's. */ cliOwn: z.literal(true).optional(), kind: wireEnum(['permission', 'question', 'plan']).optional().catch(undefined), /** The words are a password (T43): a card restored after a reattach still takes them as dots — the asker always kept the mark, and this schema dropped it. */ secret: z.literal(true).optional(), /** Only the terminal at this machine answers it: every other door says so, and offers no answer. */ here: z.literal(true).optional(), /** What each answer costs, keyed by the answer: a card restored after a reattach says the same thing it said when it was raised. */ consequences: z.record(z.string(), z.string()).optional(), outcomes: z.record(z.string(), z.string()).optional(), effects: answerEffects.optional(), /** A permission's own facts, so a card restored after a reattach still says what it costs and still offers `v` and `e` (R29). */ detail: z.object({ who: z.string(), run: z.string(), reach: z.string(), reversible: z.boolean(), why: z.string().optional() }).optional(), cardWords: cardWords.optional() });
/** Where a repo stands with full-auto (part E item 3, split 3), as `status` says it on attach and `shadow.changed`
 *  says it after: the dial dialog's rate and whether the switch may be taken. */
const shadowStatus = z.object({ state: exactEnum(['off', 'shadow', 'live']).catch('off'), line: z.string().default(''), mayConfirm: z.boolean().default(false), /** The position was last moved from another client: work with no sandbox reads it as `core/profile.ts ownDial` does. */ elsewhere: z.literal(true).optional() });
/** What the cockpit keeps of its edges (T20): the sidebar's columns, the dock's rows, the diff pane's columns. One
 *  shape for the config file, `cockpit.sizes` (which writes it) and `status` (which answers it), so no reader
 *  can want a field the writer never sends (R29). A field left out is that edge at its default. */
/** A split tree as the cockpit keeps it (`ui/screens/cockpit-panes.ts Node`): a pane by id, or a division of
 *  the rectangle between two children — which way, the first child's share, and the two. The wire's own copy of
 *  the shape, so a daemon never reaches into the client's screens for a type. */
type PaneTree = { readonly pane: string } | { readonly dir: 'beside' | 'under'; readonly at: number; readonly a: PaneTree; readonly b: PaneTree };
const paneTree: z.ZodType<PaneTree> = z.lazy(() => z.union([z.object({ pane: z.string().min(1) }), z.object({ dir: exactEnum(['beside', 'under']), at: z.number().min(0).max(1), a: paneTree, b: paneTree })]));
export const cockpitSizes = z.object({
  sidebar: z.number().int().positive().optional(),
  dock: z.number().int().positive().optional(),
  diff: z.number().int().positive().optional(),
  /** The first tab's splits and their shares (T20): the layout the cockpit opens on after a restart is the one
   *  you last shaped there. Absent, or a lone pane, is the default. */
  tree: paneTree.optional(),
  /** The tabs on your own agents, in strip order (task row 65): each agent's task and the label its tab wears. */
  agents: z.array(z.object({ task: z.string().min(1), label: z.string().min(1) })).optional(),
});
export type CockpitSizes = z.infer<typeof cockpitSizes>;
/** One model the chat was on, and what its calls used: `sent` read anew, `cached` read from the cache (null where a call did
 *  not say), `untold`: calls that did not report all their tokens. `costUsd`: what they were billed. `listUsd`: what the
 *  same tokens cost at the model's API price, null with no price or an unknown count; an estimate, never billed money. `mine`: for lines sent, not for Briefy itself. */
const chatModelRow = z.object({ path: z.string(), model: z.string(), mine: z.boolean(), calls: z.number(), untold: z.number(), sent: z.number(), cached: z.number().nullable(), output: z.number(), costUsd: z.number(), listUsd: z.number().nullable() });
export type ChatModelRow = Readonly<z.infer<typeof chatModelRow>>;
/** `all`: every call, not the newest alone. */
export const chatUsageParams = z.object({ all: z.boolean().optional() });
/** `chat.usage`: this folder's chat since it started; `rows` is null where its calls are not kept apart (no repository).
 *  `newest`: how many calls were counted, where older ones were left out. */
export const chatUsageResult = z.object({ rows: z.array(chatModelRow).nullable(), newest: z.number().nullable() });
export type ChatUsageResult = z.infer<typeof chatUsageResult>;
export const statusResult = z.object({ build: z.string().optional(), /** The money billed in the last 24 hours, null where the ledger could not be read, and its ceiling; absent from an older daemon. */ day: z.object({ spentUsd: z.number().nonnegative().nullable(), ceilingUsd: z.number().positive() }).optional(), candidate: z.string(), prefixHash: z.string(), busy: z.boolean(), /** When this daemon's process started: a turn begun before it is one a stop cut short, and one begun since is another attachment's to finish (2026-09-26). 0 from an older daemon. */ bootAt: z.number().default(0), /** The chat CLI's background work as it stands (`chat.work`); none from an older daemon. */ work: z.array(cliTaskSchema).default([]), pending: eachOf(pendingQuestion), /** The lines waiting for the conversation's turn (front-door E2); none from an older daemon. */ waiting: eachOf(waitingLine).default([]), quota: z.record(z.string(), z.unknown()).default({}), card: z.string().default(''), adapters: z.array(z.string()).default([]), /** The adapters whose workers run on a real terminal (M17 17.2): `a` on one of their tasks takes raw keys. */ terminals: z.array(z.string()).default([]), /** The theme every client paints in (M17 17.0); a word, read by `themeOf`. */ theme: z.string().default(DEFAULT_THEME), /** The daemon's relay answers (M14): the floor's strip says `phone ✓` (17.3). */ relay: z.boolean().default(false), /** A phone watches through it now. */ phone: z.boolean().default(false), /** This repo's effort dial (`effort.ts`: low, medium, high), so a phone shows the level it would turn. Absent on an older daemon. */ effort: z.string().optional(), /** Read on attach: before this the dialog waited on an event to learn a repo was in shadow, and could not confirm until one came (R20 pass 6, filed). */ shadow: shadowStatus.default({ state: 'off', line: '', mayConfirm: false }), /** The cockpit's edges as this folder last kept them (T20); absent on a daemon that never kept any. */ sizes: cockpitSizes.optional().catch(undefined), /** The paired Chrome (T3): the sidebar's `browser` row on attach, `browser.changed` after. Absent on a daemon that has no link — an eval's, or one older than the row — and then no row is drawn. */ browser: browserState.optional(), /** This repo's goals done and waiting on your merge (`goal-report.ts readyGoals`): the board's needs-you rows on attach, however long ago `goal.done` was said. None from an older daemon. */ ready: z.array(z.object({ goalId: z.string(), line: z.string() })).default([]), /** Every goal of this repo by its ask (`goal-report.ts goalAsks`): what a goal and its own steps are titled by, however long ago it was planned. None from an older daemon. */ asks: z.array(z.object({ goalId: z.string(), line: z.string() })).default([]), /** Where this copy's update stands: the status line's pill, null for none or from an older daemon. */ update: updateShown.nullable().catch(null) });
export type StatusResult = z.infer<typeof statusResult>;
/** What `browser.pair` answers (T33): the human line — the state, or the one load step. `browser.key` answers the
 *  host with `protocol.ts fromHost`; `clients/browser-host.ts` reads it there. */
export const pairingResult = z.string();
export const frontParams = z.object({ id: z.string().min(1), fresh: z.boolean().optional(), /** Briefy selects it, not the user. */ unasked: z.boolean().optional(), /** In its turn behind the lines already sent, so that it ends no answer. */ queued: z.boolean().optional() });
/** `priced`: in the R23 table; a row a sign-in offers beyond it says "price unknown" on an API key (2026-09-16).
 *  `local`: a model on this machine, $0 (D18) — a client older than the word reads the row as unknown, not as paid. */
const frontOption = z.object({ id: z.string(), model: z.string(), mark: z.string().default(''), short: z.string().default(''), /** What tells it from another row of the same name. */ apart: z.string().optional(), quota: exactEnum(['plan', 'api', 'local']), priced: z.boolean().default(true), selected: z.boolean(), /** A row for the roles that run tasks, never for the chat: `sign-in` until the plan it runs on is signed in to (`providers/task-rows.ts`). */ taskOnly: exactEnum(['ready', 'sign-in']).optional(), /** What pays for it, by name (task row 125). */ paid: z.string().optional(), /** Default connection whose allowance this front shares with its CLI rooms. */ allowanceAdapter: z.string().optional(), /** That plan's windows as the chat's CLI last said them; absent before it says one, and from an older daemon. */ heard: eachOf(heardLimitSchema).optional(), /** Public installed-CLI facts; null means unknown, absence means an older daemon or a legacy row. */ login: z.object({ signedIn: z.boolean().nullable(), billing: exactEnum(['plan', 'api']).nullable(), plan: z.string().nullable() }).optional(), /** A model server's window as it says it: Ollama's as it will serve the model, a server of yours (`/model add`) as its own doors say; null where the server names none, absent for any other row. */ window: z.number().nullable().optional() });
/** One role's row: what answers it, which rule decided, and the picker row that stands for it ('' = none).
 *  `said`: the reason as every surface says it (`harness/roles.ts reasonOf`); absent from an older daemon. */
const roleRow = z.object({ role: z.string(), model: z.string(), by: z.string(), why: z.string(), front: z.string(), said: z.string().optional() });
/** Your own API key as every surface says it (task row 109, `providers/keys.ts`): its name, whether it is on, and where it comes
 *  from — your shell or Briefy's sealed store. Never the key, nor any part of it. */
const keyRow = z.object({ vendor: z.string(), name: z.string(), state: exactEnum(['none', 'on', 'off']), source: exactEnum(['', 'env', 'sealed']), /** On, and refused by its vendor at the last ask of its model list: the picker offers a new paste. Absent from an older daemon. */ refused: z.boolean().optional(), perk: z.string().optional(), /** What Briefy billed it since the 1st of this month (task row 125). */ spentUsd: z.number().optional() });
export const frontListResult = z.object({ notice: z.string().optional(), chosen: z.boolean(), fronts: eachOf(frontOption), roles: z.array(roleRow).default([]), nativeUsage: nativeUsageSchema.nullable().optional(), /** Each key, for the picker's own rows (task row 109): a vendor with none offers one. Absent from an older daemon. */ keys: eachOf(keyRow).optional(), /** Whether a task filed here now has a worker to run on: what the new-task box reads to know Briefy can take one (`ui/capsule.ts briefyReady`). Absent with no pool, and from an older daemon. */ tasks: z.boolean().optional(), /** Each agent's name, mark and what pays for it (task row 125): what the sidebar says under it. */ workers: z.array(z.object({ id: z.string(), name: z.string(), mark: z.string(), paid: z.string() })).optional() });
export const roleParams = z.object({ role: z.string().min(1), id: z.string().default('') });
export type FrontListResult = z.infer<typeof frontListResult>;
/** `task.switch` (row 50): the adapter, and — each absent for unchanged — the model, the effort ('' is the dial's again)
 *  and a line the task is told with it. */
const switchParams = z.object({ taskId: z.string().min(1), adapter: z.string().min(1), model: z.string().optional(), effort: z.string().optional(), note: z.string().optional() });
export type SwitchTo = Omit<z.infer<typeof switchParams>, 'taskId'>;
/** `task.switch` as a client asks it (task row 113): `hands` where it can run a CLI's sign-in for you — it is then answered
 *  the login the CLI waits on, as `task.room` answers it — and a key typed in the switch form's field. */
export const switchAsk = switchParams.extend({ hands: z.boolean().optional(), key: z.string().optional() });
/** `task.rename` (task row 113): your name for a task from its own box; '' gives back its number. */
export const renameParams = z.object({ taskId: z.string().min(1), name: z.string() });
/** The branch a task lands on, from its own box (task row 123). */
export const intoParams = z.object({ taskId: z.string().min(1), branch: z.string() });
export const taskParams = z.object({ taskId: z.string().min(1) });
/** `task.session`: an agent's conversation after the `after`th entry its phone already has (`workers/room-session.ts`). */
export const sessionParams = taskParams.extend({ after: z.number().int().nonnegative().optional() });
/** `task.screen`: `tail` keeps only the screen's last rows — what a phone shows of a room's live terminal, without its
 *  whole scrollback on every read (`harness/screen.ts screenTail`). */
const SCREEN_TAIL_MAX = 400;
export const screenParams = taskParams.extend({ tail: z.number().int().min(1).max(SCREEN_TAIL_MAX).optional() });
/** `task.room` (rooms P1b): the CLI as you type its name at your own shell; empty is the first that can host a room. */
export const roomParams = z.object({ cli: z.string().default(''), model: z.string().optional(), effort: z.string().optional(), prompt: z.string().optional(), key: z.string().optional(), hands: z.boolean().optional() });
/** `room.bring`: a room opened on a copy of a conversation of yours (`workers/own-chats.ts`). A call of its own, so the
 *  relay's list, which holds `task.room`, never lets a phone pick one. */
export const bringParams = roomParams.extend({ chat: z.string().min(1) });
/** The `+` form's pick for a room (2026-10-01): its first prompt, and the model and effort it starts at — absent is
 *  the CLI's own. */
export type RoomPick = { /** The conversation of yours it opens on a copy of. */ readonly chat?: string | undefined; readonly model?: string | undefined; readonly effort?: string | undefined; readonly prompt?: string | undefined; /** A key typed in the form's hidden field, kept for every room of the CLI (`/room login`'s store). */ readonly key?: string | undefined; /** The client can hand its terminal to a CLI's own login, and runs it itself (sign in on the fly); without it the daemon signs in from a card. */ readonly hands?: boolean | undefined };
/** A CLI's own login command (sign in on the fly, 2026-10-05): run as you, through the terminal handover; `headless` its
 *  arguments where no browser on that machine can take the sign-in's callback; `plan` where it is Briefy's OK on a plan of
 *  yours, not the CLI's own login (task row 111). */
const loginProgram = z.object({ command: z.string().min(1), args: z.array(z.string()), headless: z.array(z.string()).optional(), plan: z.string().optional() });
/** Where a CLI's rooms stand on a login (`room-login.ts RoomWay`): absent is ready; `signs-in` runs `signIn` first; `key`
 *  takes the key `asks` names, in the form. */
const roomWayFields = { login: exactEnum(['signs-in', 'key']).optional(), signIn: loginProgram.optional(), asks: z.string().optional(), make: z.string().optional(), note: z.string().optional() };
/** `task.room`'s answer where the room waits on a login (`room-login.ts roomGate`): nothing opened yet — with the CLI's
 *  adapter, as the form's offers name it, and its name as the screen says it. */
export const roomWaits = z.object({ login: exactEnum(['signs-in', 'key']), signIn: loginProgram.optional(), asks: z.string().optional(), id: z.string(), name: z.string() });
export type RoomWaits = z.infer<typeof roomWaits>;
/** `room.clis`: what the `+` form offers — each CLI a room opens on here, and the models it can start on with the
 *  efforts each takes; its name and mark as the form shows it, and why it cannot open here where it cannot (task
 *  row 64). Absent from an older daemon: the form says the id, unmarked. */
export const roomClisResult = eachOf(z.object({ id: z.string(), models: z.array(z.object({ model: z.string(), efforts: z.array(z.string()) })).default([]), name: z.string().optional(), mark: z.string().optional(), warm: z.literal(true).optional(), unavailable: z.string().optional(), ...roomWayFields }));
export type RoomClis = z.infer<typeof roomClisResult>;
/** Its answer: the room's task, what the room says as it opens where its CLI will ask you to sign in, and its CLI's
 *  mark, which its tab wears (task row 64). */
export const roomOpened = z.object({ taskId: z.string().min(1), signIn: z.string().default(''), mark: z.string().default('') });
/** `transcript.tail`: what a reconnecting client replays — the conversation and the task milestones, never the
 *  per-second stream. The store packs a finished answer's words along this same stream (`store-events.ts`). And every
 *  event a task's record of what it made is read off (`core/made.ts`): a save said overnight is there in the morning. */
export const REPLAYED_EVENTS: readonly string[] = [...new Set(['turn.started', 'turn.steered', 'turn.delta', 'turn.done', 'turn.error', 'tool.called', 'tool.result', 'task.created', 'task.compiled', 'task.started', 'task.verifying', 'task.done', 'task.failed', 'task.paused', 'task.resumed', 'task.verified', 'task.alert', 'task.answered', 'task.told', 'task.reviewed', 'task.review-accepted', 'task.merged', 'merge.red', 'task.dismissed', 'task.renamed', 'worker.rotated', 'worker.ended', 'goal.planning', 'goal.planned', 'goal.approved', 'goal.resumed', 'goal.dropped', 'goal.landed', 'goal.merged', 'goal.checking', 'goal.done', 'goal.owner', 'memory.written', 'memory.dropped', 'memory.disputed', 'question.asked', 'question.answered', 'permission.request', 'permission.decision', 'repo.renewed', ...MADE_TYPES])];
/** `task.timeline`: the events a worker's pane is drawn from (`live-worker.ts seenOf`) — its calls, what they gave
 *  back, what it said, its checks — read back from the store for a pane the client was not there to fill. */
export const TIMELINE_EVENTS: readonly string[] = ['worker.tool', 'worker.result', 'worker.text', 'worker.unmodeled', 'task.progress'];
/** Its params: the newest page, or the page just older than the seq `before` — a pane scrolled past the top of the
 *  rows it keeps asks for the page above them (2026-10-22). */
export const timelineParams = z.object({ taskId: z.string().min(1), before: z.number().int().positive().optional() });
/** The trace keeps its existing page size; Checks asks only for verdicts and pages back to the first run. */
export const TASK_EVENT_LIMIT = 300;
export const taskEventsParams = timelineParams.extend({ types: z.array(z.string().min(1)).nonempty().optional() });
/** `task.hunks`: the pane's list and first files, one file's hunks (`file`), or every hunk (`all`, the review pane). */
export const hunksParams = z.object({ taskId: z.string().min(1), file: z.string().min(1).optional(), all: z.boolean().optional() });
/** `/why`, as data: what the S3 screen draws (M12.3). */
/** Bounded on the wire, both of them: `ftsQuery` no longer wedges the daemon on a paste (store-memories.ts),
 *  but an unbounded `memory.restore` still wrote a 13 MB row that `memory.list` hands back and every client
 *  then tries to draw. A fact is one line, and the sentence a refusal gives says so (bugs.md open 3, 2026-09-05). */
export const whyParams = z.object({ query: z.string().min(1).max(MEMORY.textMax) });
export const tellParams = z.object({ taskId: z.string().min(1), text: z.string().min(1) });
/** The floor's live pane sizes the worker's terminal (17.3): what the vendor's rectangle becomes. */
const SIZE_MIN = { cols: 20, rows: 5 };
const SIZE_MAX = { cols: 400, rows: 200 };
export const resizeParams = z.object({ taskId: z.string().min(1), cols: z.number().int().min(SIZE_MIN.cols).max(SIZE_MAX.cols), rows: z.number().int().min(SIZE_MIN.rows).max(SIZE_MAX.rows) });
/** Raw keys into a worker's terminal (M17 17.2): every byte is a keystroke, control bytes included. `data` is the bytes
 *  as base64, written to the program unchanged; `bytes` is text, written as UTF-8. One of the two. */
export const keysParams = z.object({ taskId: z.string().min(1), data: z.base64().min(1).optional(), bytes: z.string().min(1).optional() }).refine((p) => (p.data === undefined) !== (p.bytes === undefined));
export type KeysParams = z.infer<typeof keysParams>;
/** Keys for a program as the wire carries them: text as UTF-8, bytes as they are. */
export const keysCall = (taskId: string, keys: string | Uint8Array): KeysParams => ({ taskId, data: Buffer.from(keys).toString('base64') });
/** The bytes a `task.keys` carries. */
export const keysIn = (p: KeysParams): Uint8Array => (p.data === undefined ? Buffer.from(p.bytes ?? '') : Buffer.from(p.data, 'base64'));
/** A worker's terminal as data (M17 17.2, 17.3): the rows as runs of text with the vendor's own paint — the floor
 *  draws them as they are — the rectangle, the cursor, and the last line said (the rail's tail). Every attribute
 *  the worker's terminal set travels: a pane that dropped the background or the weight would be a paraphrase. */
const run = z.object({
  t: z.string(),
  fg: z.string().default(''),
  bg: z.string().default(''),
  bold: z.boolean().default(false),
  dim: z.boolean().default(false),
  italic: z.boolean().default(false),
  underline: z.boolean().default(false),
  inverse: z.boolean().default(false),
  blink: z.boolean().default(false),
});
/** The text a program asked its terminal to copy (OSC 52), counted so a client copies each one once. `dropped`: the
 *  characters of a copy too long to hold, whose text is not sent. */
const copied = z.object({ seq: z.number(), text: z.string(), dropped: z.number().optional() });
/** A picture the program drew (`vt-pictures.ts`): its top row counted from the first row that ever left the screen,
 *  its cell and box, its pixels, and its PNG — in a frame only where the client may not have it yet — or why it is held
 *  without one. */
const picture = z.object({ id: z.number(), at: z.number(), col: z.number(), cols: z.number(), rows: z.number(), width: z.number(), height: z.number(), png: z.string().optional(), held: z.string().optional() });
export type ScreenPicture = z.infer<typeof picture>;
export const screenResult = z.object({
  rows: z.array(z.array(run)),
  size: z.object({ cols: z.number(), rows: z.number() }),
  cursor: z.object({ row: z.number(), col: z.number(), visible: z.boolean() }),
  last: z.string(),
  /** How many rows have **ever** scrolled off the top. Past the scrollback cap `rows.length` stops moving while the worker keeps printing, so this is the only number a scrolled-back pane can be anchored to (§8). */
  retired: z.number().default(0),
  /** What the program told its terminal (task row 7, `vt-talk.ts`): its window title; the mouse reports it asked for, which the pane sends it while the keys are its own; the text it last asked to be copied, counted, so a client copies each one once. Defaulted, so an older daemon's screen still reads. */
  title: z.string().default(''),
  mouse: z.object({ tracking: z.number().transform(asTracking), sgr: z.boolean() }).default({ tracking: 0, sgr: false }),
  clip: copied.nullable().default(null),
  /** How the program wants its keys (rooms task row 2, `vt-keys.ts`): the keyboard flags in force, a paste
   *  bracketed (2004), its focus reported (1004). What the pane encodes a key, a paste and a focus change by. */
  keys: z.object({ flags: z.number(), paste: z.boolean(), focus: z.boolean() }).default({ flags: 0, paste: false, focus: false }),
  pictures: z.array(picture).default([]),
  /** Which terminal these rows are of, at which revision, and how many of them are its scrollback: what the next
   *  `task.frame` asks from (rooms P1a). Absent on a screen fetched whole, which the next frame then replaces. */
  at: z.object({ screen: z.string(), rev: z.number(), kept: z.number() }).optional(),
});
export type ScreenRun = z.infer<typeof run>;
export type ScreenView = z.infer<typeof screenResult>;
/** What a client already holds of a worker's terminal (rooms P1a, task row 1): its revision, the rows it has seen
 *  retire and the copy it has — so the daemon answers with what changed and keeps nothing per client. Null asks
 *  for the whole screen. */
export const frameParams = z.object({ taskId: z.string().min(1), since: z.object({ screen: z.string(), rev: z.number().int(), retired: z.number().int(), clip: z.number().int() }).nullable().default(null) });
export type FrameSince = NonNullable<z.infer<typeof frameParams>['since']>;
/** A worker's terminal as what changed since `since`: the grid rows that differ, by index; the rows that newly
 *  scrolled off, oldest first — or all it keeps, or none while it floods — and how many the terminal keeps; the
 *  copy only when it is a new one. `whole` is
 *  every row, when the client had nothing to build on — a new terminal, a new size, or no `since` at all. */
export const frameResult = screenResult.omit({ rows: true, clip: true, at: true }).extend({
  screen: z.string(),
  rev: z.number(),
  whole: z.boolean(),
  kept: z.number(),
  history: z.array(z.array(run)),
  /** The scrollback was held back while the terminal floods: ask again once it calms. */
  behind: z.boolean().default(false),
  rows: z.array(z.tuple([z.number().int(), z.array(run)])),
  clip: copied.nullable().optional(),
});
export type FrameView = z.infer<typeof frameResult>;
export type FrameWire = z.input<typeof frameResult>;
const TAIL_MAX = 2000;
const TAIL_DEFAULT = 400;
export const tailParams = z.object({ limit: z.number().int().positive().max(TAIL_MAX).default(TAIL_DEFAULT) });
export const profileParams = z.object({ profile: exactEnum(['manual', 'auto-edits', 'full-auto', 'plan']) });
export const boardResult = eachOf(boardRow);
export type BoardRow = z.infer<typeof boardRow>;
/** One canonical saved worker report, read separately from the board rows. */
export const boardReportParams = z.object({ id: z.string().min(1) });
export const boardReportResult = z.string().nullable();
/** **A page of the board** (g52): at most `limit` rows after the row `after` names, the last page's `next`. A call
 *  naming neither is answered the whole board as an array, as every client that asks so always was. */
export const boardPageParams = z.object({ limit: z.number().int().positive().optional(), after: z.string().optional() });
export const boardPage = z.object({ rows: boardResult, next: z.string().nullable() });
/** A resume (scale step 6b): what changed after the newest a client holds — the conversation after its event's `seq`,
 *  the rows written after its time. `limit` bounds the events: past it the answer says `more`, and the client reads
 *  the room afresh, as it did before resumes. */
export const transcriptSinceParams = z.object({ seq: z.number().nonnegative(), limit: z.number().int().positive().max(TAIL_MAX).default(TAIL_DEFAULT) });
export const transcriptSince = z.object({ events: z.array(z.unknown()), more: z.boolean() });
export const boardSinceParams = z.object({ at: z.number().int().nonnegative() });
export const boardSince = z.object({ rows: boardResult, ids: z.array(z.string()) });

/** `/checks` as a surface: what the repo declares, what briefy detects, and the worker weight it asks for. Both
 *  halves at once — the declaration alone cannot say whether it is missing something (pass 4 §2). */
/** An "always" a card was answered with, as the memory modal's own section lists it (pass 4 §1). */
export const grantsResult = z.array(z.object({ id: z.number(), tool: z.string(), target: z.string(), state: z.string(), used: z.number() }));
export const grantParams = z.object({ id: z.number().int().positive() });

/** `goal.recheck`: the goal whose own checks run again — whether it is one, and failed, the runner says (`goal-stack.ts`). */
export const goalParams = z.object({ goalId: z.string().min(1) });
/** `plan.file`: the plan of the goal on screen, or of the first one waiting. */
export const planFileParams = goalParams.partial().default({});
export const goalStatusResult = z.object({ id: z.string(), state: z.string(), text: z.string(), branch: z.string(), card: pendingQuestion.nullable() }).nullable();
export const pinParams = z.object({ target: z.string().min(1), adapter: z.string().default('') });
/** `again`: run a fresh review over one already on record. Without it the record is read and nothing is spent
 *  (row 2) — so a client that does not know the word cannot buy a second review by accident. */
export const reviewParams = z.object({ taskId: z.string().min(1), again: z.boolean().default(false) });
/** One hunk of a task's change, numbered as the review pane shows it (§12 phase 4). */
/** A hunk is named by what it is, never by where it was in a list that changes under you (R20 review). */
export const hunkParams = z.object({ taskId: z.string().min(1), file: z.string().min(1), lines: z.array(z.string()) });
/** A finding, disagreed with: which one, and why (pass 4 §1 — `x` in the review pane). A finding *is* named by
 *  its place, unlike a hunk: the list is the task's own and it is written once, by the review that produced it.
 *  The reason is required by the handler and not by the schema, so an empty one comes back as the sentence that
 *  says why rather than as a parse error nobody can act on. */
export const dismissParams = z.object({ taskId: z.string().min(1), at: z.number().int().positive(), why: z.string().default('') });
/** Every call may name the repo it is about; a client sends the one it attached to (A8). */
/** `adopt`: an explicit act of adding a folder — `/repo add`, the picker — which is what brings an archived repo
 *  back. A boot, a reconnect or a click on a row that is already there un-archives nothing: a freshen reconnect
 *  and `briefy` started in the folder are byte-identical to the attach a removed repo has to survive (E7, 2026-09-15). */
export const attachParams = z.object({ cwd: z.string().default(''), repo: z.string().default(''), adopt: z.boolean().default(false), /** The folder named and no other: a line from a shell or a program, whose folder you may have removed. */ here: z.boolean().default(false) });
/** `folder` is the attachment's **key** (§4b): the repo where there is one, the folder itself where git has
 *  never seen it. Every later call carries it as `repo`, which is what routes the connection — for a git folder
 *  the two are the same string, and for a bare one it is the difference between one attachment per daemon and
 *  one per folder. */
export const attachedResult = z.object({ repo: z.string(), folder: z.string().default(''), /** One line for the corner about what joining this folder meant: born a repo, or in the room with no git yet. Empty for a repo that was already one — nothing happened worth saying. */ note: z.string().default(''), candidate: z.string(), adapters: z.array(z.string()), terminals: z.array(z.string()).default([]) });
export const memoryParams = z.object({ kind: z.string().default('') });
/** `repo.read`: one file of the repo, bounded, for the files screen's preview (13.8). */
export const readParams = z.object({ path: z.string().min(1) });
export const previewResult = z.object({ path: z.string(), bytes: z.number(), text: z.string(), lines: z.number(), truncated: z.boolean(), image: z.object({ width: z.number(), height: z.number(), base64: z.string() }).nullable() });
export type PreviewResult = z.infer<typeof previewResult>;
/** `task.image`: one picture from a task's checkout, or one a phone sent with a line, made small enough to cross the
 *  relay in one sealed message (`harness/task-image.ts`). */
export const imageParams = z.object({ taskId: z.string().min(1), path: z.string().min(1) });
/** The most base64 characters one picture carries: past it the Mac makes the picture smaller, or refuses it. */
export const TASK_IMAGE_CHARS = 200_000;
export const taskImageResult = z.object({ path: z.string(), mediaType: wireEnum(['image/jpeg', 'image/png']), width: z.number(), height: z.number(), /** The file's own size on disk, before it was made smaller. */ bytes: z.number(), base64: z.string().max(TASK_IMAGE_CHARS) });
export type TaskImage = z.infer<typeof taskImageResult>;
/** `project.roots` and `project.create`: a project started from the phone. A caller never names a path: it picks a
 *  place by the id this Mac listed, and the Mac makes the folder there (`harness/project-create.ts`). */
export type ProjectRootWire = { readonly id: string; readonly label: string; /** This Mac takes `files` with `project.create`. */ readonly files: true };
const projectFile = z.object({ path: z.string(), text: z.string() });
export type ProjectFile = Readonly<z.infer<typeof projectFile>>;
/** `files` (2026-11-24): what the first commit holds; the limits and the paths are `harness/start-files.ts`'s to hold. */
export const projectCreateParams = z.object({ name: z.string(), root: z.string().min(1), files: z.array(projectFile).readonly().optional() });
export type ProjectCreate = Readonly<z.infer<typeof projectCreateParams>>;
export type ProjectCreated = { readonly repo: string; readonly name: string };
/** `repos.list`: every repo this daemon has run a task for **whose folder is still there**, with its columns
 *  counted (13.8). A folder that is gone is not a place you can go, so it is not a row (§P4); `/repo` lists
 *  those under their own heading. */
const repoSummary = z.object({ repo: z.string(), name: z.string(), attached: z.boolean(), tasks: z.number(), counts: z.record(z.string(), z.number()), /** The branch its checkout is on: the rail's second line for a repo row (31.2). Empty when HEAD is detached or unreadable. */ branch: z.string().default(''), /** The folder the repo sits in, home-shortened (`~/Desktop`) — what the second line adds when two repos share a name (§P4). */ parent: z.string().default(''), /** What git makes of the folder (§4b): a repo with commits, one `git init` has made and nothing committed in, or one git has never seen. The row's second line says each in its own words rather than calling all three `no git`. */ git: wireEnum(['repo', 'unborn', 'none', 'unknown']).default('repo'), /** Whether the repo has a remote named origin: read for an attached repo, absent for any other and from an older daemon. */ origin: z.boolean().optional(), /** How the folder's own process is, where it runs in one (`harness/repo-hosts.ts`): `failed` once it stopped past its restarts. Absent for a folder the daemon runs itself. */ host: wireEnum(['starting', 'up', 'restarting', 'failed', 'stopped']).optional() });
export const reposResult = z.array(repoSummary);
/** `daemon.held`: each task holding a worker or a program on this daemon now — what a stop would cut (`harness/held-work.ts`).
 *  `since`: when its worker took it, where the runner knows. */
const heldTask = z.object({ id: z.string(), repo: z.string(), doing: z.string(), since: z.number().optional() });
export type HeldTask = z.infer<typeof heldTask>;
/** A held task's `doing` for a review, which only reads (`held-work.ts`, `stop-note.ts`). */
export const REVIEWING = 'reviewing';
export const heldResult = z.array(heldTask);
/** `prs.list` (the board, 2026-09-24): the pull requests this repo's work opened, as the watch keeps them — the
 *  state it last read, and the fix it has in flight. What the watch remembers to stay quiet (`seen`, `tries`)
 *  stays in the daemon. */
const REVIEW_DECISIONS = ['', 'APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'] as const;
const MERGEABILITIES = ['MERGEABLE', 'CONFLICTING', 'UNKNOWN'] as const;
/** The watch's last successful read. Missing means unread, not zero checks or zero comments. Page limits are
 *  explicit so a busy PR never claims that a partial list is complete. The board's details read this same object. */
export const prFacts = z.object({
  checks: z.array(z.object({ name: z.string().min(1), state: wireEnum(['pass', 'fail', 'pending']), url: z.string() })).readonly(),
  reviewDecision: wireEnum(REVIEW_DECISIONS),
  unresolvedComments: z.array(z.object({ thread: z.string(), body: z.string(), author: z.string(), path: z.string(), url: z.string() })).readonly(),
  mergeability: wireEnum(MERGEABILITIES),
  mergeStateStatus: z.string(),
  checksTruncated: z.boolean(),
  commentsTruncated: z.boolean(),
});
export type PrFacts = z.infer<typeof prFacts>;
/** The same facts as the daemon takes them from GitHub: it tells on only words it knows, so one it does not is refused
 *  there, never passed on as a word of a newer build. */
export const prFactsRead = prFacts.extend({ reviewDecision: exactEnum(REVIEW_DECISIONS), mergeability: exactEnum(MERGEABILITIES) });
const prWire = z.object({ workId: z.string(), number: z.number(), url: z.string(), base: z.string(), branch: z.string(), state: z.string(), fixing: z.string(), facts: prFacts.optional(), readError: z.string().optional() });
export const prsResult = z.array(prWire);
export type PrWire = z.infer<typeof prWire>;
/** `folders.list`: what `+ add a folder` offers — git repos beside the ones the daemon has, then the rest (31.2a). */
const folder = z.object({ path: z.string(), name: z.string(), repo: z.boolean(), added: z.boolean() });
export const foldersResult = z.array(folder);
export type FolderWire = z.infer<typeof folder>;
export type RepoSummaryWire = z.infer<typeof repoSummary>;
/** Putting a forgotten memory back: the words it said and the kind it was (§12 phase 4). */
export const restoreParams = z.object({ text: z.string().min(1).max(MEMORY.textMax), kind: z.string().default(''), here: z.boolean().default(false), owner: z.literal(true).optional(), kept: keptWhen.optional(), source: z.string().default('undo') });
export const forgetParams = z.object({ id: z.number().int().positive() });

/** The one repo a call is about, by its path — `repo.restore`, which `^Z` reaches after a project has left (E7).
 *  `path`, never `repo`: the wire routes a call to an attachment by `params.repo` (`serve.ts repoOf`), so a call
 *  *about* a repo other than the one you are in was routed to an attachment that does not exist and answered
 *  "no repo attached at …" (found by driving it, R27). */
export const repoPathParams = z.object({ path: z.string().min(1), /** Where its chat began before leaving cleared it (task row 104): `repo.left`'s own `chat`, back. */ chat: z.number().optional() });
/** `^Z` after a set-aside (`renew.ts`): the folder, and the key its old rows were filed under. */
export const renewUndoParams = z.object({ path: z.string().min(1), previous: z.string().min(1) });

/** What `settings.get` answers (the settings dialog, 2026-10-01): every setting the client cannot read off state it
 *  already holds — the dial, the theme, the models and the paired browser it has — for the folder it is attached to.
 *  Words rather than enums, as the config keeps them: a word this build does not know reads as the default.
 *
 *  **Never a secret** (the security floor): a door is `connected` or not, a login is its site's name, and no token,
 *  key or password is ever in this answer — the store hands those to the door that dials with them and nobody else. */
export const settingsView = z.object({
  effort: z.string(),
  review: z.string(),
  /** The `/suggest` word (task row 96); a daemon that predates it says nothing, which reads as the default. */
  suggest: z.string().default('on'),
  /** Whether Briefy reviews every pull request opened in this folder (`/review prs on`). */
  prReviews: z.boolean(),
  /** This folder's `/github` word, or `ask` where none is kept: the one-time card asks before the first push. */
  publishing: z.string().default('ask'),
  /** Integrated plan chat, off unless enabled or retained from a saved plan chat choice. */
  planChat: z.boolean().default(false),
  /** The one answer to the fast-mode card: '' while never asked, `yes`, `no`. */
  fast: z.string(),
  marks: z.string(),
  /** The ceilings as they stand — defaults, the config, your settings, the repo's `.briefy.json` — and how many workers
   *  this machine will actually hold of the ones asked for. */
  limits: z.object({ goalUsd: z.number(), dayUsd: z.number(), workers: z.number(), here: z.number(), holds: z.number() }),
  /** The browser door kept by `/browser always`: '' while a card asks each time. */
  browser: z.string(),
  learn: z.object({ idle: z.boolean(), decisions: z.boolean() }),
  linear: z.object({ connected: z.boolean(), team: z.string() }),
  slack: z.object({ connected: z.boolean(), paired: z.boolean() }),
  /** A relay is written in the config; whether it answers is the client's `relay` already. */
  relay: z.boolean(),
  context: z.array(z.string()),
  /** The OpenAI-compatible servers of your own (`/model add`), by name. */
  endpoints: z.array(z.string()),
  logins: z.array(z.string()),
  /** Agents holding a stand-in for a key Briefy holds right now (`/drive keys`): a count, never a value. */
  maskedLogins: z.number().default(0),
  /** Briefy holds a ChatGPT plan (task row 106, `providers/chatgpt-plan.ts`) — asked without opening it; `/chatgpt` says whose. */
  chatgpt: z.boolean().default(false),
  /** The features switched off (`/settings phone|files|issues off`, `config.ts featureOn`). */
  off: z.array(z.string()).default([]),
  nativeCodex: z.object({ enabled: z.boolean(), stopAt: z.number().nullable(), noticeChoice: z.string(), command: z.string(), usage: nativeUsageSchema.nullable() }).optional(),
  /** Your own API keys (task row 109): name, on or off, and where each comes from — never a key. Absent from an older daemon. */
  keys: eachOf(keyRow).optional(),
  /** The phones that may answer cards of work that runs as the user. Absent from an older daemon. */
  phones: z.array(z.object({ keyId: z.string(), name: z.string(), at: z.number() })).optional(),
  /** **Your settings that set how Briefy works** (`core/setting.ts`): the rules in force, and where the user's own work runs.
   *  A daemon that predates either says nothing, which reads as no rule and the default. */
  rules: rulesView,
  ownWork: ownWorkView,
  /** An older daemon says nothing, which reads as the CLI's own. */
  contextSize: contextView,
  /** Each CLI you can drive here, by name, and where it stands on a login (sign in on the fly): information only — the
   *  `+` form signs it in as it opens. */
  drives: eachOf(z.object({ name: z.string(), login: exactEnum(['ready', 'signs-in', 'key']), plan: z.string().optional() })).default([]),
  about: z.object({ version: z.string(), build: z.string(), bootAt: z.number(), home: z.string(), jail: z.string(), latest: z.string(), checkedAt: z.number().default(0), checks: z.boolean(), /** `update.auto`: a found release installs itself. */ auto: z.boolean().default(true), /** The config file's fields that could not be read, each at its default (`config.ts unreadFields`). */ skipped: z.array(z.string()).default([]) }),
});
export type SettingsView = z.infer<typeof settingsView>;
/** `settings.set`: one settings line, run as the command it is and never as a turn, or a change to the settings the
 *  dialog keeps, for this project or every project (`harness/settings-handlers.ts`). */
export const settingsSetParams = z.union([z.object({ line: z.string().min(1) }), /** The project's effort, null for the CLI's own, set without the fast-mode question. */ z.object({ effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable() }), z.object({ setting: settingPatchSchema, here: z.boolean().default(false) })]);
export type SettingsKeep = z.input<typeof settingsSetParams>;

/** `tour.offer` (task row 54): whether the welcome card goes up — to a first run only — and what this machine
 *  already has ready, one phrase each. */
export const tourOffered = z.object({ offer: z.boolean(), found: z.array(z.string()), /** Who reads the work, said after the model where the pane has room; '' where nothing names one. */ review: z.string().default('') });
/** `tour.start`: the dry run's repo, which the client moves into, and its one task. */
export const tourStarted = z.object({ folder: z.string(), taskId: z.string() });
