// Every number a gate compares against lives here (R8), named after the rule it enforces.
import { approxTokens } from './tokens.js';

export const LATENCY = {
  overheadMs: 30, // R1: keypress → request sent
  ttftP50Ms: 500, // R1: first token on screen, median
  ttftP95Ms: 900, // R1: first token on screen, tail
  turnTimeoutMs: 90_000, // one model round with no human in the loop
  managedRoundTimeoutMs: 600_000, // a managed loop waits for permission cards inside the stream
} as const;

export const FRONT = {
  ackMaxTokens: 60, // R14: a task acknowledgement is at most this long
  toolCallMaxTokens: 900, // room for a delegate brief in one tool call, and for the reply after it (task row 95)
  askMaxOptions: 4, // R11: one key per option
  replyMaxTokens: 900, // R14: a chat reply is field-budgeted, never an essay — room for R24's twelve whole lines (task row 95)
  maxToolRounds: 5, // a front that needs more tool rounds than this is doing a worker's job
  historyTurns: 12, // rolling window rebuilt from state each turn (§3.2)
  // A thread the vendor keeps (a session, a thread) is restarted once it holds this much — 60 % of the 200k window
  // a worker rotates at (`WORKER.checkpointRatio`), the drive's front read 140k after ~20 turns (T67 row 3).
  threadTokens: 120_000,
  recapTurns: 6, // of the conversation carried into the restarted thread, newest, each whole
  // What a restarted thread is handed, at most: the whole open ledger first, then the newest turns whole, newest first
  // while they fit — 300 characters a side kept six turns and lost the rest (the owner, 2026-10-17). A fifteenth of
  // `threadTokens`: six R24 answers and their lines are ~4k, a ledger of 50 open items ~3k.
  carryTokens: 8_000,
  newsLines: 6, // of the daemon's news the state carries, newest: an event turn is not in the thread (T67 row 2)
  bareWords: 3, // an event answer this short is a command, not a sentence (T67 row 1)
  reviewHoldMs: 600_000, // a task's done news waits this long for its review to land with it (`front-wake.ts reviewing`)
  // A line sent while another turn answers waits its turn, first come first served (row 41: ten `briefy say` at
  // once came back nine refusals). A person queues a few, the phone, the panel and an agent's `say` add theirs; past
  // this many waiting the lines are a script in a loop, each a paid turn, so the next is refused and said instead.
  linesWaiting: 16,
} as const;

/** Goals (A1): one shallow planner call, one card, then git and the verifier do the rest. */
export const PLAN = {
  maxTasks: 8, // a plan longer than this is a backlog, not a plan you can read on one card
  // The planner's only call: a schema, never prose. 900 held a plan of lines; task row 62 (2026-10-04) asks each task for
  // its `files` too. The owner's largest plan (g4, 6 tasks) is ~2,360 chars of schema, ~670 tokens at 3.5 chars a token;
  // g10's file lists add ~80-100 chars a task, and paths tokenize nearer 3 — past 900 on g4 alone. Where the call has
  // no room to reason (no thinking, or effort none: the providers' own `room`) this is the hard cap, and an answer cut
  // inside its JSON is no plan at all: 8 tasks at g4's size with files is ~1,150. S200 (2026-10-17) asks each task to
  // carry the goal's findings and quotes word for word, ~250-300 tokens a task: 8 of them with files is ~3,500.
  maxOutputTokens: 4000,
  attempts: 2, // one repair round when the answer is not the schema, then the deterministic fallback
  predecessorChars: 400, handoffChars: 1200, handoffFiles: 12, // a clipped task line; what a dependent is handed of each predecessor (summary + decisions: #4868's were ~800 chars, lost at 400; then its commit and up to 12 paths): <=7 x ~1.7k chars, ~3.4k tokens worst
  boardLines: 6, // running tasks the planner is shown, so it does not plan work that is already moving
} as const;

/** The review loop: one fix round on the newest tip, then what stands is a note and the work goes on. */
export const REVIEW = {
  fixRounds: 3, verdicts: 2, // fix rounds counted across the whole chain, including reviews and fixes of earlier fixes; the verdicts a task gets before what stands is a note — the review and the read of its one fix, on every dial (`review-rounds.ts note`)
  findingsShown: 12, // findings a verdict event carries; a fix brief carries every blocker whole (S41)
  claimChars: 300, // longest claim quoted onto a row or an event
  oneCallChars: 48_000, // of the diff a one-call review reads (~12k tokens); past it the tail is cut and said so
  oneCallTokens: 1500, // the findings list, never an essay
  oneCallFileChars: 32_000, // of the touched files, whole, a one-call review reads beside the diff (~8k tokens)
} as const;

/** R14 brief caps in tokens: rules and card are cached; every segment is knapsacked, never truncated mid-item. */
export const BRIEF = {
  rules: 1500,
  card: 2000,
  taskRules: 800,
  feedback: 800,
  siblings: 300,
  handoff: 1500,
  profile: 300,
  total: 8000,
} as const;

/** The supervisor's expansion of one task line into a spec (M17 E1, the PhD brief §4). One call on the cheapest
 *  role rung, then one coverage pass — under a thousand tokens of model output per task, once, against the ten
 *  re-explanations it replaces. The caps are the spec's, not a footnote: a compiler that is allowed to write an
 *  essay is the bloated rules file the field measured being ignored. */
export const SPEC = {
  maxOutputTokens: 600, // the expansion itself
  coverageTokens: 200, // "what would a diligent engineer still leave out?"
  coverageLines: 3, // acceptance lines that pass may add, at most
  questions: 3, // what the repo, the card and memory cannot settle — asked once, in one card, before the task
  // The existing test lines that pin what a line changes, handed to the expansion (`spec-pins.ts`): the branch
  // naming line of 2026-09-26 overturned one its words never named (`branch.test.ts`, 32 such lines, ~900 tokens).
  pinLines: 40, pinTokens: 1_000,
  answeredTokens: 400, // re-deriving the Accept, Omission and Interface lines with what the developer answered
  answeredLines: 2, // lines that re-derivation may add to a list, at most — an answer settles, it does not widen
  omissions: 6, // omission lines carried into the brief, ranked: feedback, then this repo's lessons, then the template
  lineChars: 200, // longest acceptance clause kept from a model's answer
  // Acceptance lines a spec keeps by the judge's size, the developer's own always kept first (play-test 2026-09-30:
  // a two-line fix got ten lines, so eleven tests and 77 lines of them). Each line is a test the tester must write.
  acceptLines: { trivial: 3, small: 5, large: 12 },
} as const;

/** The supervisor's ladder (M17 E6): cheapest rung first, **one budgeted attempt each**, then a park with a
 *  default rather than an unbounded retry. Three model rungs and then the default — the shape every other
 *  escalation in this system already has, and the one an answerer that is unsure needs so that "unsure" costs
 *  one more call and not a loop. A repair round on the *same* model is what this replaces: a model that did not
 *  answer with the schema is more likely to do it again than a stronger one is to fail. */
export const LADDER = { rungs: 3 } as const; // model rungs a climb may burn, however many candidates the machine has

/** The arbiter (the owner's fix 3, 2026-09-16): one judge, one call, at three gates — a spec filed, a report the
 *  verifier refused, a task done. Off every hot path: nothing is held open while it thinks, so it may take longer
 *  than the answerer's five seconds and still costs one call of about a thousand tokens in, a word and a sentence
 *  out. A gate whose only answer is settled by code asks nothing (`harness/arbiter.ts`). */
export const ARBITER = {
  outputTokens: 160, // the schema: a word and one sentence, never an essay
  ms: 20_000, // one call; past it the code's own default stands, which is what the gate did before there was a judge
  tailLines: 20, // of a failed check's output, the last ones the judge reads
  reportChars: 800, // of the report — summary, decisions, open questions — the judge reads
  decisionsShown: 8, // decisions briefy made for the task, newest, when a refusal is judged
} as const;

/** What one aside's own message may carry (`harness/aside-input.ts`), in approximate tokens. Task #445's probe
 *  (2026-10-16) put the same aside to fresh Codex threads: ~8.7k tokens came back cached every time — the session's
 *  prefix — and 10–15k per aside was fresh, the call's own message. The aim is at most 5k fresh and 80% of the input
 *  cached (`freshTokens`, `hitRate`); each kind gets a budget under that, and an input over its budget is an error,
 *  never cut to fit. answerer: the question, its options, the brief, the trace and what memory recalled · judge: the
 *  owner's line and the one call · arbiter: the line, the failing tails, the report and the decisions · spec: the
 *  line, the mode and the card, sent whole · planner: the goal, the board, the repo map and the card.
 *  Goal completion has its own capped base plus room per task: compact proof first, raw evidence cut explicitly. */
export const ASIDE_INPUT = { freshTokens: 5000, hitRate: 0.8, answerer: 4000, judge: 2000, arbiter: 4000, spec: 5000, planner: 5000, goal: { base: 5000, perTask: 1000, cap: 32_000 } } as const;

/** Stable rules and context get their measured room, and so do the goal's own words — its line, an investigation it
 *  carries (S249), and the owner's — sent whole however long; the other changing inputs keep the fixed allowance.
 *  g166 (2026-10-28): a 5,294-token brief was over the allowance on its own, and its /resume could never plan it.
 *  The shared goal cap bounds the whole input; the assembler refuses overflow intact. */
export const plannerInputBudget = (stable: string, own = ''): number => Math.min(ASIDE_INPUT.goal.cap, approxTokens(stable) + ASIDE_INPUT.planner + approxTokens(own));

/** Workers (R15, §7): rotate before the window fills; a warm spare per adapter hides the boot. */
export const WORKER = {
  // Every jailed worker — and the checks the verifier runs in its checkout — starts this many steps below the
  // daemon and the client on the scheduler. A worker running a repo's own `tsc` and test suite on every core is
  // what held an idle client's loop 194 ms on this machine (E91, 2026-09-16); the owner reads that as "sometimes
  // it's stopped". `nice(1)`'s scale, 0–19; ten leaves the worker most of an idle machine and none of a busy one.
  niceness: 10,
  checkpointRatio: 0.6, // of the adapter's window: checkpoint → handoff → fresh session, never compaction
  // …and never more than this, whatever window the vendor claims. A ratio alone measures nothing: 60% of a
  // claimed 1M window is 600k re-sent on every tool call. A **dated fact** (R23), not a law — one author's
  // 287,748 traced calls (2026-08) put a 200k window at 94% of what any window ever reaches, coverage per unit
  // of cost peaking at 240k, while the part of a context a model actually uses stays flat at ~8k however large
  // it grows; one vendor API's own server-side compaction sits at 150k and the other CLI's at ~244k. Those
  // traces are one person's, on the previous model generation: re-measure per family. The gate proves the
  // mechanism, never this number.
  checkpointTokens: 200_000,
  // Where an adapter reports no context at all (the other CLI totals a whole turn, never the request's window),
  // tool calls inside one leg stand in for it. Dated with the rest (R23): a production agent's ~50 calls a
  // task, against the one rotation rule any orchestrator ships — 20 turns to a worker session.
  checkpointTools: 50,
  poolSize: 1, // warm spares per adapter, for the whole daemon: they sit in the one repo that last had a task (P15)
  idleSpareMs: 600_000, // 10 min: a warm repo with no task this long gives its spares back, so idle costs no process
  weighAfterMs: 15_000, // a spare's resident memory is read this long after it spawns — past the slower CLI's boot
  reclaimAfterDays: 7, // a goal merged or dropped this long ago gives back its checkout and its tasks'; branches stay
  maxTurns: 80, // agentic turns before a worker must report
  turnTimeoutMs: 900_000, // a worker turn silent this long, with no tool or card running, goes on in a fresh session
  // **A headless worker's shell call runs this long before the first CLI moves it to the background** (task row 62,
  // 2026-10-04). The CLI's own clock is 120 s — read off the bundled 2.1.282 and 2.1.289 binaries: 120000, overridden by
  // `BASH_DEFAULT_TIMEOUT_MS`, and the most a call may ask for stays max(600 s, this). Past it a call that may go to
  // the background does ("did not complete within its 120s timeout and was moved to the background"), and the worker
  // spends turns polling for an output it would have had. On the bench's big repos (`~/.bb`) 55 of 1,709 shell calls
  // went there that way, every one a test, typecheck or lint run; on the owner's 99 worker sessions none did, and the
  // 23 that went on purpose were servers the task asked to keep running — so the background itself stays on, for
  // those. A call still running holds the turn's silence clock above; rooms are the developer's CLI, on its own clock.
  bashTimeoutMs: 300_000,
  firstEventMs: 300_000, // when a quiet turn is first looked at: a vendor wait or retry is said on the row from here
  // (harness/silence.ts turnWatch), and the session goes on fresh only at `turnTimeoutMs` of silence.
  askTimeoutMs: 600_000, // a card nobody answers parks the task instead of freezing it (pain 7)
  // A worker waiting on a card or a question this long gives its process back: it checkpoints, exits, and is resumed
  // on the same session when the answer comes (P15). Past the seconds a developer at the screen takes to answer,
  // well inside `askTimeoutMs` so an unanswered card still refuses itself on the clock it always had. A live wait
  // held one ~234 MB client; the park freed it in 2 s and the resume read the prompt cache (measured 2026-09-13).
  parkAfterMs: 120_000,
  parkExitMs: 10_000, // a parked client that has not exited by then is killed: it took 2 s (measured 2026-09-13)
  scrollbackRows: 400, // rows kept above a worker's terminal, so the floor's live pane can be scrolled back
  // (31.5). A VT grid holds no retired rows, so without this `total === shown` and the pane's `back` was dead:
  // the bar never appeared and the wheel moved nothing. Found by driving it (R27, 2026-09-04).
  // A pane read back from the store (`task.timeline`, 2026-09-25): enough of the newest events to fill those rows —
  // a call is two events and three rows, a note often one row per event — never the whole ledger. The longest task
  // on the owner's store had 467 (230 KB); `kept` retires whatever is over the rows.
  timelineEvents: 1000,
  siblingsShown: 8, // sibling tasks named in a brief
  estimateWindowTokens: 200_000, // the window an estimate's share is measured against when dollars are unknown
  relayedTextChars: 4000, // a worker's prose on its way to the transcript: capped and de-noised like a tool result (pain 16)
  sentenceChars: 400, // prose with no full stop in it this long is said as it stands (core/sentences.ts)
  // What a call gave back, as the pane draws it (T18 row 2): the last lines of a command's output ride the
  // result event — five show under the call, the rest open on a press — each cut to a row's worth of text.
  resultLines: 20,
  resultLineChars: 160,
} as const;

/** How full a worker's context may get before Briefy hands the task to a fresh session: the ratio of the window
 *  it is really on, and never more than the ceiling. 120k on a 200k model — what the ratio alone already did —
 *  and 200k on a million-token one, where the ratio alone said 600k. One owner for the comparison (R7): the
 *  runner pushes on it mid-leg and decides on it again at the checkpoint, and the two may never disagree. */
/** A bench arm's rotation point (E162, task row 32 lever 3): `BRIEFY_CHECKPOINT_TOKENS` stands in for
 *  `checkpointTokens`, so 200k can be measured against a lower one on the same tasks. Unset outside a bench run. */
const rotateAt = (n = Number(process.env['BRIEFY_CHECKPOINT_TOKENS'])): number => (Number.isFinite(n) && n > 0 ? n : WORKER.checkpointTokens);
/** **Rotation, switched off for a bench arm** (plan S8, a removal test): `BRIEFY_CHECKPOINT_TOKENS=off` hands no task
 *  to a fresh session for its context — no ceiling, and no tool-count stand-in (`watch.ts`). The vendor CLI's own
 *  handling of a full window is what that arm measures. Unset outside a bench run. */
export const rotationOff = (): boolean => process.env['BRIEFY_CHECKPOINT_TOKENS'] === 'off';
/** Off, a ceiling no context reaches, kept a JSON number: a kept session's row saves it (`reopen.ts`). */
export const checkpointLimit = (window: number): number => (rotationOff() ? Number.MAX_SAFE_INTEGER : Math.min(WORKER.checkpointRatio * window, rotateAt()));

/** A worker's real terminal (M17 17.2, plan.md 7.8 D3): the vendor CLI on Bun's pty at a fixed size in the jail. */
export const PTY = {
  cols: 78, // the floor's live pane at the page's 160 columns, less the cell the vendor's line sits in (L1): fixed, so a screen is the same on every client; a narrower pane clips its right edge, a wider one leaves a margin
  rows: 40, // a 44-row terminal's pane; a shorter pane shows the bottom rows, where the vendor's prompt is
  frameGapMs: 16, // a screen is shown on its first byte, and then at most once a 60 Hz frame (rooms P1a): herdr's own floor
  // The room engine (rooms P1a, task row 3): a terminal's interpreter reads on a thread of its own, in slices, so
  // what it is asked waits at most one; and the daemon stops reading a program its thread has fallen this far behind.
  sliceMs: 4, // one slice of reading before the thread answers what it was asked (the rooms reference's R3)
  pieceChars: 4096, // a slice is read in pieces this long: a whole 64 KB chunk was 40 ms of reading on its own
  behindChars: 100_000, // unread by the thread past this, the program is not read (VS Code's HighWatermarkChars)
  caughtUpChars: 5_000, // and it is read again once the thread is back under this (VS Code's LowWatermarkChars)
  readyQuietMs: 300, // after the vendor's session starts, its screen must stop moving this long before the brief is typed
  bootMs: 30_000, // a vendor that has not started its session by then never will (the login lapsed, the binary is missing)
  hookPollMs: 250, // the daemon's own sweep of the hooks directory, behind fs.watch, so a lost event costs at most this
  logPollMs: 200, // how often the vendor's session log is read for the turn's tokens
  effortTailBytes: 262_144, // a resumed room reads its session's last effort from this much of the log's end
  killGraceMs: 2000, // SIGTERM to the process group, then SIGKILL
  hookSlackS: 60, // the vendor's own hook timeout: a card's wait, plus this
  hookPlainS: 30, // a hook that answers nothing (a stop, a notification) is written and done
  roomPollS: '0.01', // a room's hook looks for its answer this often: the daemon answers at once, so each event pays about one look, not a card's 50 ms
  roomHookS: 5, // a room's hook the daemon has not answered by then is let go: the CLI carries on, never held long by a busy daemon
  draftQuietMs: 250, // a room's screen still this long before a draft is typed: a CLI redraws its prompt after its turn's last hook (Linux typed into that redraw, 2026-09-30)
  draftWaitMs: 3000, // …and a screen that never goes still takes the draft after this long all the same
  maskTokenMs: 60_000, // a masked room's forwarder reads your login's current token at most this often (`login-mask.ts`)
  openingMs: 60_000, // a room answers its CLI's opening screen (Codex's "Folder access") only this long after it opens (`room-opening.ts`)
  openingRetryMs: 300, // …and looks again this long after its answer, typing it again while the screen is still there: Codex drops a key typed as the screen first draws (3 of 4 opens; 8 of 8 landed at 300 ms, 0.157.1)
  loginSweepMs: 1000, // your login's store looked at this often behind fs.watch while a room runs on its copy: a renewal a lost event hid reaches the rooms within this (task row 4)
} as const;

/** A room's keystroke (rooms P1a, task row 1; E155): what Briefy may add to a key's echo over the same program on
 *  a bare terminal — tmux-class, under one 60 Hz frame at p95 — and what the pane may cost the wire per key. People
 *  notice 55–96 ms of added delay and still tell a 33 ms improvement apart (Deber et al., CHI 2015). */
export const ROOM_LATENCY = {
  addedP50Ms: 8,
  addedP95Ms: 16,
  keyBytes: 2048, // one echoed key's frames, where the whole screen and its scrollback were 165 KB
  floodKeyP95Ms: 16, // the call that types a key, while the program floods its terminal (task row 3: the interpreter off the loop)
  resizeP95Ms: 33, // a resize to the program's drawing at its new size on the pane, by the client's next frame (FRAME_MS): 18 ms on bun, 24 on node on 2026-09-27, where it took ~0.3 s (task row 15)
  returnP95Ms: 16, // `^A a` back to a room left running: the whole screen as it stands, within one frame — the terminal lived on, where the old attach started its program cold every time (task row 4)
  keptP95Ms: 100, // a prompt waits for the turn ledger to keep the room's checkout: its tree alone, the commit and the ref after — 34 ms on 1,716 files on 2026-09-27, 250 ms when it waited for all three (task row 6)
} as const;

/** What the machine, not a rule, limits. */
export const HOST = {
  socketPathBytes: 100, // `sun_path` is 104 on macOS, 108 on Linux: past it a bind fails, on macOS as EADDRINUSE
  // One request is one line, counted in the characters the line is held as. Nothing legitimate comes near it:
  // the largest are a preview carrying a 2 MB image as base64 and a transcript tail, both a few million. A
  // client that opens the socket and never sends the newline would otherwise be buffered for ever — 100 MB of
  // one line took the daemon from 27 MB of RSS to 520 MB and its round trip from 9 ms to 30 ms, for every repo
  // and every other client on it (measured 2026-09-04, R27).
  // One daemon **answer** a client reads is the daemon's, not a stranger's line: the board's every row (775 tasks, 9.7 MB)
  // passed `lineChars` on 2026-10-18, was dropped whole, and the client never drew — so answers get their own ceiling.
  // **Every queue a connection has is bounded** (scale step 0e, design §4.3). What the daemon has written to one and it has
  // not read: a client that stopped reading grew this process without end. One behind — no `drain` — for a minute of this
  // loop's running time, or with twice the largest answer it takes unsent, is let go and connects again. One connection's
  // calls: this many run at once, that many more wait their turn — what a client queued while this loop was held (84 s
  // once) arrives together — then `busy`.
  lineChars: 8_388_608, answerChars: 67_108_864, unsentBytes: 134_217_728, behindMs: 60_000, inFlight: 64, waitingLines: 1024, // 8 MiB a request · 64 MiB an answer · 128 MiB unread
  // **A slow daemon leaves a line in its own log** (the owner, 2026-09-16: "sometimes it's stopped"). A handler
  // past this, or one event's fan-out to the sockets past this, is written to `daemon.log` with its name and its
  // time — so a stall a person met is a line they can paste, not a memory. Both are ceilings nothing legitimate
  // approaches: the slowest handlers measured on the E91 stand were git's (`task.hunks` 67 ms, `repo.state` 70 ms).
  handlerMs: 500, // one RPC handler, from the line arriving to its answer
  fanOutMs: 100, // one event written to every connection it belongs to — and the daemon's loop held this long
} as const;

/** Every plan is metered on a rolling five-hour window; spend is compared inside it. A vendor's no with no reopening
 *  time holds at most `unnamedMs` — the longest backoff (`harness/quota.ts`), the longest a start is slowed by it
 *  (`core/pressure.ts`). On one line, as `PRESSURE` is beside it: this file is at its 300-line cap (R6). */
export const QUOTA = { windowMs: 18_000_000, unnamedMs: 300_000 } as const; // 5 h, 5 min

/** How hard the plan's pace, the machine's load and its free memory slow new worker starts, never a running one
 *  (`core/pressure.ts`): the load a core carries before starts slow, the cap's share a bare plan warning keeps, the
 *  share of memory the OS calls free below which starts slow (S196: the owner's Mac read 45% calm), how often the
 *  queue is re-asked. `drops`, the streams a vendor closed on one login: `burst` sessions closed inside `sameMs` of each
 *  other are a burst, and each burst inside `holdMs` halves (`share`) the cap a start on that login meets. `holdMs` spans
 *  the ten minutes the 2026-10-28 bursts came apart (18:19:44, 18:29:45, 18:39:47, 18:49:48), so a recurring one holds.
 *  `logins`, the sessions one subscription login runs at once: that day's login dropped 2 to 4 together while it ran up
 *  to nine, beside the chat's own thread; the vendor names no number, so four is below them all. */
export const PRESSURE = { calmPerCore: 1, warningShare: 0.5, calmFree: 0.3, sampleMs: 15_000, drops: { burst: 2, sameMs: 2_000, share: 0.5, holdMs: 900_000 }, logins: { 'codex-native': 4 } } as const;

/** Memory hygiene (pain 3): what workers infer decays; a worker question is answered from memory only when sure. */
/** A grant (an "always" on a card) is scoped, exact, and lives this long — then the card comes back (M14.0). */
/** Earned autonomy in rooms (rooms P2, task row 6): the clean rounds in a row that earn the offer to take small
 *  changes by themselves, what counts as small, and the minute a typed key is counted in (`room-study.ts`). */
export const ROOM_AUTONOMY = {
  streak: 5,
  smallLines: 60,
  minuteMs: 60_000,
  /** How many of a repo's room events `/study` reads back. */
  read: 20_000,
} as const;

export const GRANT = { ttlMs: 604_800_000 } as const; // 7 days

export const MEMORY = {
  workerTtlMs: 1_209_600_000, // 14 days: an inferred fact nobody reconfirmed is gone
  answerMinConfidence: 0.7, // below this a remembered fact does not answer a worker's question
  answerMinOverlap: 2, // content words the fact must share with the question
  answerMinShare: 0.5, // …and at least this share of them: two common words ("vite", "mode") answered a question about the dial with a note about CSS (2026-09-25)
  listPageSize: 60, // facts `/memory` prints before it says how many more there are
  cardMaxFacts: 12, // facts a repo scan may put on the project card
  cardFactChars: 160, // longest scanned fact
  textMax: 65_536, // a fact is a line someone typed, not a file: `memory.restore` and `/why` refuse past this
  ruleChars: 500, // a standing rule is a sentence: the longest any test or eval phrases one is 89 (E1's e1-086), so a line past this is a paste, kept as typed, as advice, and never read by the grammar — a 200 KB one held the daemon's loop 89 s there (2026-10-01)
} as const;

/** Kill criteria and limits (pain 6/9): a task that loops, repeats itself, or eats the budget is stopped, not admired. */
export const KILL = {
  maxLegs: 12, // checkpoints a task may take before it is stopped
  capWarnLegs: 2, // legs short of maxLegs at which the worker's next input says "commit what you have now" (S110): #250 died at the cap with 12 files changed and nothing committed
  // The same failed attempt or error this many times → reassign; hand-overs in a row, each inside quickRotationMs of the
  // one before (#1517, 2026-10-23: 11 in 55 min, until the leg cap failed it), or sessions in a row replaced without a
  // word (review of #2690: they spend nothing a cap reads), after which a task pauses rather than starts another worker.
  stuckRepeats: 3, quickRotations: 3, quickRotationMs: 300_000, silentSessions: 3,
  // handOns: times a capped task's rest is handed on down one chain before its goal waits on it instead (goal-block.ts
  // mayHandOn): each fresh task has a whole budget, so an unbounded chain is the burn the cap stops.
  handOns: 2, maxTaskTokens: 3_000_000, // tokens a task SPENDS over all its legs — every request's input, its cache read weighted at what the model bills it (spend.ts spentOf, a tenth today) — never the size of one request's context
  // wipLimit: tasks running at once; the rest wait as queued (review bandwidth is the real limit). queued: starts that
  // may wait for a slot at once, every repo's together (`core/semaphore.ts`) — a guess, NOT a measurement: no queue depth
  // has been measured. Twice the hundred tasks at once the scale eval files (e6), so ordinary work never meets it; past
  // it a new build start is a filer in a loop, refused out loud rather than queued for ever.
  wipLimit: 6, queued: 200,
  fanOut: 0, // subagents one worker may start: none (tasks 2026-09-17 row 9) — a sub-agent runs outside the jail, the budget and the board; a limit above 0 offers it again on the terminal path
  tellsBeforeRotate: 2, // sycophancy tells in one session → the trajectory is poisoned, rotate
  verifyRetries: 2, // a report the verifier refuses goes back at most this many times — each one the judge's call, never the loop's (`harness/recourse.ts`)
  verifyTimeoutMs: 300_000, // one verifier command, where its repo gives it no time of its own
} as const;

/** What one read of the hollow pass may cost (§25.97, strays N3): every changed file that can hold a case is read at
 *  two commits, and a read that could not be bounded was a read that could not be trusted. The bytes are node's own
 *  default buffer, which every such read already stopped at — so no file the pass could count before goes uncounted
 *  now; what changes is that a file past it is said to be past it, rather than read as empty. */
export const HOLLOW = {
  readBytes: 1_048_576, // one side of one file, or one file's diff: 1 MiB
  readMs: 10_000, // one git read of it: a blob this size is milliseconds, so this is a hung git, not a slow one
} as const;

/** **The leash** (part E item 4): how far one task may go around the loop before it is parked rather than
 *  handed to a person. Nothing waits on a human, so a wall is not a reason to wake somebody up — the task
 *  parks with its diff, the fleet moves on, and the digest carries the line. Read by `harness/leash.ts`, which
 *  says what each of these counts. */
export const LEASH = {
  blocksInARow: 3, // judge blocks with nothing through between them: the task is fighting a rule it will not win
  pushedBack: 8, // decisions of the task's that did not stand in one run of it, start to end: it is thrashing, not progressing
  parksBeforePause: 2, // parked tasks under one goal before the goal itself stops: one is worked around, two is not
  replayEvents: 300, // a task's newest events read back at a restart for a leash park no row says — the row is read first, and says a pause taken or landed
} as const;

/** The raw-harness worker (R13): our own loop over any API model; tool output is filtered before it costs tokens. */
/** What a goal is expected to cost, and when being wrong about it is worth interrupting you for (§12 phase 3). */
export const ESTIMATE = {
  enoughSamples: 3, // finished tasks of one kind before its own median beats the repo's overall one
  unknownTaskMs: 360_000, // one working session per task, before this repo has any history to measure
} as const;

/** The ceiling a goal may not cross without asking (§12 phase 2): billed dollars, and tokens beside them.
 *
 *  **Set for developers, from data** (task row 75, 2026-10-06). A ceiling is there to stop a runaway, so it sits
 *  above real work rather than inside it. Dollars are money billed — an API key, or a plan's extra usage — never a
 *  plan's list price (the first CLI's stream worker, `paid`). Its vendor's own cost guide puts one developer in one
 *  session at ~$13 an active day, 90% of them under $30 (read 2026-10-06); Briefy runs several at once. The
 *  owner's ledger at list price — what an API key would have paid — over 69 priced tasks: a task $0.68 median, a
 *  goal at most $11.81, a day at most $23.08. So $5 a goal stopped every goal they ran of more than two tasks (three of
 *  ten), and $25 a day sat under one session's 90th percentile. */
export const BUDGET = {
  perGoalUsd: 20, // a goal's billed spend: about twice the dearest goal on record, a typical goal of ~7 tasks at the 90th percentile
  perDayUsd: 50, // everything this daemon bills in a day: above one session's 90th percentile, twice the busiest day on record
  // Tokens beside the dollars (M17 E6): most of what this daemon runs is on a plan login, where nothing is billed
  // and a dollar ceiling is no ceiling at all. Counted the way the task kill counts them — the input side, its
  // cache reads at what the model bills for them (`harness/spend.ts spentOf`): counted whole, a healthy goal "spent"
  // 13.8M and parked three tasks of a day nobody paid for (2026-09-25). Weighed so, the dearest goal on record took
  // 1.93M and the busiest day 4.01M, at ~$9.67 a million — so the day is twice those, never under the dollar line at
  // that price, and in order with the task kill: a task (3M) ≤ the day.
  // **The day's tokens hold key work only** (S115): scaled by the dollar rule, they put a dollar rule on a plan's free
  // work (2026-10-15, 32252k of 32000k). A plan's day is its own window's, and the legs, the task kill and the leash.
  // **Retired, 2026-11-16**: a goal's own token ceiling (4M weighted) and its token pause (350M, the owner 2026-10-29).
  // A goal is one request now, and its request's allowance holds every leg of it on every dial (decisions 18-20).
  // **A request's allowance** (the architecture plan, "Budget and context": one request has one total budget, chat,
  // reviews and repairs included), in the weighted unit above, by kind, fixed on the request at its first admission and
  // owner-settable as `limits.taskRequestTokens` and `limits.goalRequestTokens` (decisions 19 and 20, 2026-11-16). Read
  // 2026-11-16 off the owner's store (read-only, the 14 days from 2026-11-02): 15 of 1164 tasks carried a request, so
  // the units were grouped by hand. A goal with its tasks: p90 8.83M over 24 units, so 9.0M, rounded up to the next
  // 0.5M; one 4M line would have paused 7 of the 24 goals. A lone task's was 2.0M (its p90 with its reviews and fixes,
  // 1.95M over 90 units) until corrected the same day (decision 19): under the task's own cap (`KILL.maxTaskTokens`, 3M)
  // its request stopped it first, and the nesting the day, a request and a task keep (day ≥ request ≥ task) broke. So
  // the task's cap plus room for its reviews and checks, measured at about 0.16M a task in that night's bench: 3.5M.
  // `limits.test.ts` holds every default at or above the task's cap.
  // **Its delivery reserve** (the plan: "Preserve room for verification and delivery"): the part of a request's room
  // only a review, a check's leg and a repair of reviewed or delivered work may draw; every other leg and call stops
  // short of it (`harness/spend-reservations.ts drawsReserve`). One task's review and checks, measured at about 0.16M a
  // task in the bench of 2026-11-16: 160k, so the last review of a request is never starved by its own build legs.
  perTaskRequestTokens: 3_500_000, perGoalRequestTokens: 9_000_000, deliveryReserveTokens: 160_000, // a request's allowance by kind; its delivery reserve
  perDayTokens: 8_000_000, // what work that can bill a key runs in a day, beside its dollars: an unpriced key model books $0
  heldListed: 5, // tasks a day's ceiling still holds from an earlier day, named in the digest newest first; the rest are one clause
} as const;

/** The provider's prompt cache, as a scheduling fact (M17 E6). A cached prefix is content-keyed and lives on a
 *  timer the provider resets on each hit; the daemon's part is to put a repo's tasks back to back inside it and
 *  to keep the bytes in front of the task identical between them.
 *
 *  **Dated (R23), not a law.** Five minutes is the shortest TTL the major APIs documented in 2026-08 and the one
 *  every cache-aware scheduler has to survive; a vendor offering longer only makes the window wider than this.
 *  Re-measure per provider — the gate proves the mechanism, never this number. */
export const CACHE = {
  windowMs: 300_000, // 5 min
  // How many of one repo's tasks may take the slot ahead of the queue's head before the head is taken whatever
  // the cache says. Without a bound a busy repo starves every other one on the daemon, which is a worse bug
  // than a cold prefix.
  runLength: 3,
  // The item's **target** for a provider-reported prefix hit rate on the second task of a repo. It is a target
  // and not a gate, and E79's footer says why: no adapter this repo can run in CI reports a cache read at all,
  // so what E79 gates is the mechanism — the whole stable head of the brief is shared, byte for byte, and the
  // task started inside the window — and what it *reports* is the share of the second brief that head covers.
  // That share is a strict lower bound on any hit rate a provider could report, because everything else in the
  // request Briefy does not write (the vendor's own system prompt, its tool schemas) is stable too and sits in
  // the same cached prefix. Measured, not hoped: 50% of the brief on E79's fixture (R23).
  hitRate: 0.7,
} as const;

/** What detection may spend asking this machine whether a check's runner is here (`harness/runnable.ts`). */
export const DETECT = {
  probeMs: 10_000, // one `python3 -c "import pytest"` or `java -version`: tenths of a second here, so past this it is hung, not slow
  missMs: 15_000, // a runner found missing is asked again after this: reading the miss, installing it and typing the next line take longer, and asking costs a few process starts (under 0.2 s for all of them, measured)
} as const;

/** Progress is repo state (M11.4): the cheapest declared check after every quiet moment that follows a write. */
export const PROGRESS = {
  quietMs: 2000, // no write for this long → the check runs
  pollMs: 5000, // the tree read again behind fs.watch, which loses writes on macOS: a write nothing heard is judged this much later, not never
  pollRest: 10, // the next poll read waits this many times what the last one took: on 1,000,000 files one read is 9 to 11 s, so every 5 s was one after another for the whole task, beside the worker's own searches (2026-11-13). Under 0.5 s a read, nothing changes
  backwardsRuns: 3, // green once, then red this many runs in a row → the run is going backwards
  excerptLines: 12, excerptLineChars: 200, // a red run keeps this many lines of what it said (the failing tests, else its first lines), each cut to this many characters
} as const;

/** How a shell line is read (R20 pass 8, blocker 7). A runner's heredoc and a `-c` program are each read as a line of
 *  their own, and a line nested past this is not read further — it asks, which is the side to be wrong on: nested
 *  runner heredocs cost the square of their length and then overflowed the stack (the R20 review of `c0f4999`). */
export const SHELL_LINE = {
  nesting: 8, // runner heredocs and -c programs inside one another
} as const;

export const RAW = {
  maxRounds: 40, // tool rounds per leg before the worker must report or checkpoint
  toolOutputChars: 6000, // a tool result longer than this keeps its head and tail (pain 4)
  toolTimeoutMs: 120_000, // one shell command
  outsideMs: 600_000, // one command a worker runs outside the sandbox: a whole SwiftPM or Bazel build (`workers/outside.ts`)
  maxOutputTokens: 4000, // one model round, on a model whose max output the provider table does not name (`outputRoom`)
  // Tool outputs a round is shown whole; older ones are masked in steps of this (`workers/mask.ts`). The Complexity
  // Trap's tuned M on SWE-bench Verified (2025): a dated option (R23), re-measured on E162, never a law.
  keepOutputs: 10,
} as const;

/** Making a folder a repo: what the offer counts, and what it refuses outright. A first commit is irreversible,
 *  so every one of these is a bound on what can happen without the developer having read it. */
export const INIT = {
  maxFiles: 20_000, // outside the ignorable directories: past this the folder is not one project
  countMs: 3000, // the pre-count is a guard, not a survey — it stops at the cap or here
  countDepth: 8, // deep enough to find a project's files, shallow enough to stay a guard
  probeMs: 20_000, // `git status --untracked-files=all` on the folder, from the throwaway git dir
  probeBuffer: 33_554_432, // 32 MiB of stdout: one line per untracked file, and node kills the process past it
  statusPathAt: 3, // `git status --porcelain`: two status characters and a space, then the path
} as const;

/** The cockpit's own numbers (the herdr brief). The brief cites "the existing 1000 line stream budget"; there
 *  was no UI group at all, so it is stated here rather than assumed, and `diffPaneFrameMs` is the frame the
 *  brief allows the cockpit with its diff open. Both are measured, never chosen to pass. */
export const UI = {
  streamLines: 1000, // lines pushed through a pane in the frame-time gate: a worker's screen at full tilt
  diffPaneFrameMs: 16, // one frame at 60Hz, with the sidebar, the strip, the panes and the diff all drawn
  breakpointMs: 10_000, // not a key typed into the terminal you hold for this long, and Briefy's own news may speak
  // (rooms task row 6, the reference's breakpoint inbox: start at 10 s, tune from what rooms record)
  toastMs: 5_000, // how long one card stays in the corner before it goes on its own (§B7). Each toast keeps
  // its own clock, so a stack does not hold the oldest one up; the painter wakes once at the earliest expiry.
  wheelLines: 3, // rows one notch of the wheel moves the region under the pointer: the desktop's own step
  slideCols: 2, // columns the diff's code slides for each row the wheel would move (`diff-slide.ts`): a cell is
  // about twice as tall as it is wide, so the code moves sideways about as far as a row moves down
  quietAfterMs: 30_000, // a worker silent this long: its living row and the dock's say how long since its last event (P4)
  quietRowAfterMs: 60_000, // …and past this its sidebar row says `quiet Nm` — honesty, no colour (S2)
  thoughtDeeperMs: 10_000, // a thought this long is said deeper on the chat's status row, and again at each doubling
  // (task row 98): `thinking it over`, then `thinking it through` at 20 s, `deep in thought` at 40 s — the other CLI
  // steps its words at 10, 20, 30 and 45 s (2.1.294)
  diffPollMs: 400, // the floor under how often the diff pane asks git again while a worker is writing (§B8). The
  // pane follows the worker's own events; without a floor a chatty worker would cost one `git diff` per token,
  // and with one much larger than this "the moment the worker writes a file" stops being true.
  idleMoveMs: 1, // a mouse move over nothing that lights (T20): decoded, hit-tested, and the paint it schedules
  // returned unpainted — the price of any-motion reporting, which is what lets a grip light under the hand. A
  // move that cost a frame would be the reason 1003 was once turned off; measured 0.28 ms on the stand.
  idleTickMs: 1, // one tick of the living clock on a screen where nothing drawn moves (S167), the plan it asks for
  // included: the last plan handed back. Rebuilt on every tick, eight a second, it was 6 ms each on 600 rows and the
  // garbage a major collection swept in the 100–600 ms stalls an idle client logged once a minute.
  toolLines: 3, // the lines a command's block shows under its row before a press opens the rest (T18 row 2): the
  // reference CLI's own `d = 3` (and four rather than `… +1 lines`), so a worker on your key reads like the CLI in a room.
  keyEchoMs: 16, // one frame at 60Hz, from the byte arriving to the bytes going out for it (§6, E77). A
  // keystroke that takes longer than a frame to appear is a keystroke you can feel, and the composer repaints
  // locally — no daemon round trip is on this path at all, which is what makes 16 ms an honest ceiling.
  // **The stall detector's three ceilings** (`engine/stalls.ts`; the owner, 2026-09-16: "sometimes it's stopped,
  // not scrolling"). Each is far above what the client does — E91 measures input→paint at a p95 under 15 ms and
  // the loop's drift under 12 ms with a worker streaming — so a line in `client.log` is a stall a person felt,
  // never the client's own rhythm. A tenth of a second is where a screen stops reading as live.
  lagMs: 100, // the event loop's own drift on `core/drift.ts`'s tick: something ran this long without yielding
  inputPaintMs: 100, // from an input arriving to the frame for it going out to the terminal
  rpcMs: 500, // one call to the daemon awaited this long — nothing on the key path awaits one at all (R1)
} as const;

/** The client's socket to the daemon (`ui/client.ts`, `engine/reconnect.ts`; T36, tasks 2026-09-20). The owner's
 *  screen held its last frame for an hour after `dev:restart` had swapped the daemon under it: no socket left,
 *  every call pending forever, nothing said. These are the clocks that end that, and that tell a daemon still running
 *  but blocked ("Briefy is busy", its `status` unanswered) from one killed or replaced (gone within a second). */
export const CLIENT = {
  deadAfterMs: 5_000, // a call unanswered this long, with nothing arriving on the socket, is asked about
  // …and a probe nothing answers within this is the socket's death — unless its daemon still runs: "Briefy is busy".
  // Also how often that daemon, on this machine, is looked at: one killed or replaced is gone within it.
  probeMs: 1_000,
  busyMs: 60_000, // the longest a daemon that still runs and answers nothing is waited on before its socket is let go
  // How often the socket is opened again while the daemon is gone, and how often a connected client reads board.list
  // to check its crew against the daemon's (S208); how long a command the socket died under waits for the next socket
  // to be sent again on, under its id (scale step 6c).
  // And how long nothing has been typed before a window on older code than its daemon takes the update by itself.
  reconnectMs: 1_000, checkMs: 60_000, resendMs: 30_000, reloadQuietMs: 3_000,
} as const;

/** A wait on one task from a shell or an agent (`clients/wait.ts`: `briefy say --wait` and `briefy mcp`'s `wait`;
 *  row 41, 2026-10-01). A `say --wait` lived on for minutes after its daemon was `kill -9`ed, holding no socket:
 *  it listened for events alone, and bun never ends on a promise nothing settles. Now every round reads the board
 *  and the cards again, and the calls each round makes are what lets `CLIENT`'s clock find a daemon that is alive
 *  but frozen — between rounds nothing is pending, so nothing would. */
export const WAIT = {
  roundMs: 5_000, // the longest one round listens before the board is read again; an event about the task ends it sooner
  tries: 3, // a socket gone is opened again this many times in a row before the wait says the daemon cannot be reached
  shaMs: 5_000, // the done branch's tip, read with git: milliseconds on a local repo, so past this git is hung and the end is said without it
} as const;

/** The daemon's own headless browser, one per task that holds the capability (`workers/browser.ts`, tasks
 *  2026-09-17 row 2): what a page may take, what the worker reads back, and how long an act may wait. */
export const BROWSER = {
  width: 1280, height: 800, // a laptop viewport for the page and its screenshot
  navigateMs: 20_000, // a page load on a dev server that is still compiling; a hang past this is the report's
  actMs: 5_000, // one click or fill: a selector that is not there in five seconds is not there
  textChars: 12_000, // the page as text, clipped — a whole document is a wall, and the worker asks for more by selector
  controls: { rows: 48, nameChars: 160 }, // bound the control list even on a large catalog
  keptLines: 200, // console and network lines kept per session, newest last
} as const;

/** A goal in the paired Chrome (T5, D8 "no endless loops"): what one `do(goal)` may spend, and the three model
 *  calls it makes — the planner's one turn, the validator's verdict, the simulator's look ahead. */
export const GOAL = {
  steps: 25, // steps per goal, every batch counted; past this the goal stops and says so
  ms: 90_000, // per goal, waits included; past this the goal stops and says what it tried
  settleMs: 10_000, // a page given this long to go idle after a navigate before it is read as it stands
  plannerTokens: 2000, // one plan: twenty-five steps of JSON at most
  plannerMs: 60_000,
  judgeTokens: 300, // a verdict or a look ahead: one line of JSON
  judgeMs: 20_000,
  chooseTokens: 64, // the choose rung (T47): one ref, or the word none
  chooseMs: 5000,
  attempts: 2, // the planner asked once more when its answer is not the schema
  memoryLines: 6, // what the store knows about the origin, shown to the planner
  learnedConfidence: 0.6, // a site's limit the planner learned (task row 10): Briefy's inference, below a fact you typed
  textChars: 4000, // the page's words shown to the planner, at most; the tree is capped by the snapshot
  stuckBatches: 2, // two batches leaving the same fingerprint is stuck: the next rung, not a third
  replans: 1, // recovery depth: one re-plan per goal, then the report
  diffLines: 40, // what a re-plan is shown of the last diff
  tabs: 4, // callers in the browser at once (T42): each on a tab of its own; a fifth waits its turn
} as const;

/** The eye (T6, D4): the look is not made faster — it is made rare, early and once. Measured 2026-09-19 on an
 *  M2 Pro: a model look is ~1.2 s whatever the runtime, and the picture is 1.09 s of it, so the numbers here
 *  bound how often one is paid, never how long it takes. */
export const EYE = {
  refs: 6, // the unnamed refs of one screen looked at, at most: a page of icons costs six looks once, not one a step
  cropPx: 560, // a crop's longest side: ⌈560/28⌉² = 400 image tokens, the cap the spec sets for one look
  growth: 3, // the crop around the element's box: three times its size, so what is beside it is in the picture
  nameTokens: 40, // what a look answers: two or three words, never a sentence
  lookMs: 20_000, // one look's own deadline; the goal's budget still stands over it
  nameChars: 40, // the longest name a look may give an element
} as const;

/** Briefy's weight (plan 2026-09-26 step 0; the owner: "keep it extremely light weight"). A gate fails past each line —
 *  E154 the memory and the clock, `weight.test.ts` the dependencies — and a raise is an edit here, made on purpose. */
export const WEIGHT = {
  idleDaemonMb: 150, // the daemon's private footprint, idle in a repo: 92 MB on 2026-09-26
  versionMs: 500, // `briefy --version`, warm, through the launcher: 202 ms on 2026-09-26
  // Owner approved keeping immutable 5.1.9 on 2026-10-24: no dependencies of its own, the persistent map behind
  // the client's task table. Owner-supplied in-process measurements at 20,000 rows: board key p50 79 ms on main
  // to 2.1 ms; task.row p50 88 ms to 1.5 ms and p95 394 ms to 1.8 ms. These were not measured by this task.
  prodDeps: 10, // eight dependencies; two more left as headroom, each still a raise made on purpose
  roomMb: 3, // one more open room, a full 160×50 screen and 400 rows of scrollback: 1.3 MB on bun on 2026-09-27 (20.6 with a thread each)
  firstRoomMb: 30, // the first open room with the terminals' thread it starts, paid once: 16 MB on bun on 2026-09-27
} as const;

/** What Briefy keeps of what it writes for itself (task row 86): its logs grew for good — `client.log` 2 MB in three weeks
 *  of stall lines, `daemon.log` since August — and a log past the cap is cut back at boot to its newest part. */
export const KEPT = { logCapBytes: 4_000_000, logKeptBytes: 1_000_000 } as const; // cut back past the cap, to the newest part this long
