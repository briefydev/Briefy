// The one contract between the daemon and the extension in the user's own Chrome (T3, D1): every message that
// crosses the loopback wire is a schema here and nothing is retyped on either side — the daemon parses with these,
// the extension imports the types they infer (R7, R29). The wire itself is `channel.ts`; who speaks first and
// what the heartbeat means is `clients/browser.ts`; what a page looks like as data — refs and facts (T4) — is the
// second half of this file, and `browser/tree.ts` reads it.
import { z } from 'zod';
import { exactEnum, wireEnum } from '../core/schema.js';
import { job } from '../core/job.js';
import { attempt } from '../core/result.js';
import { CHARS_PER_TOKEN } from '../core/tokens.js';
import { expectShape, foreseen, keyStep, named, typeStep, WAIT_DEFAULT_MS, waitShape } from '../drive/steps.js';

/** One tab of the paired Chrome, as the extension lists it to be counted: `url` and `title` are empty, and filled only by
 *  an extension older than this one. `briefy` marks a tab the extension opened for a task —
 *  Briefy works in its own window inside the user's Chrome, and the user's own tabs are only ever "this tab". `led`: one
 *  that a page of Briefy's opened under a goal; an older extension says nothing of it. */
const tab = z.object({ id: z.number(), url: z.string(), title: z.string(), windowId: z.number(), briefy: z.boolean(), led: z.boolean().optional() });
export type Tab = z.infer<typeof tab>;

/** Where an element is on the page, in CSS pixels of the viewport: what the eye (T6) zooms on and a trusted click
 *  (T6) lands on. */
const box = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
/** A viewport in CSS pixels: what a replay sizes a tab to (T7) and what a picture of it comes back at. */
const size = z.object({ width: z.number(), height: z.number() });

/** One element of a page as the mirror lists it (T4): a stable `e<n>` ref — the same element keeps the same ref
 *  for as long as it is in the document — its role, its accessible name in short form, its box, and what a field
 *  holds. A ref is good until the next `route` fact; after that it is stale, never a guess (`browser/tree.ts`). */
/** `path` (T8, D15) is where the element stands in the document — tag by tag from the nearest id or the body,
 *  `main>form>button:nth-of-type(2)`, a shadow host passed as `x-form::shadow` (T39) — the half of a step's print
 *  that says "moved" when its words still match. */
/** `look` (T6, row 1): what a person sees of the element, read off the page's own styles and boxes — its colour
 *  in one word, its kind (`icon` · `toggle` · `dropdown` · `input` · `link` · `button` · …), its place against the
 *  viewport and its landmarks (`header top-right`, `sidebar`, `bottom`), and the nearest text on its row or
 *  column — so "the blue Save button" and "the toggle next to Auto-renew" are found with no picture. `nameFrom`
 *  (row 2) says a name is a hint the app's own code left (`code`) or one the eye gave (`eye`), not a label. */
const look = z.object({ colour: z.string(), kind: z.string(), place: z.string(), near: z.string() });
export type LookWords = z.infer<typeof look>;
/** `guard` (T46): what the element meant when it was read, hashed to one short string — its role, name, value,
 *  checked, disabled, expanded, href and the words of the row, form or dialog it stands in. The mirror keeps
 *  the fields in the page and the runner reads them again right before a click, a select or a type: an element
 *  that means something else now stops the batch, naming the field that moved, and is never pressed. */
/** `frame` (T38): the frame the element is in — the browser's own number for it, absent in the top document —
 *  and its ref carries it too, `f3.e7`, so a step names the element and the frame in one word. An `iframe` row
 *  `holds` the frame inside it, when that frame's own mirror has said which it is; an iframe with no `holds` is
 *  one Briefy cannot script — listed `(closed)`, never guessed into. A frame's boxes are the page's (T38: the
 *  daemon adds the iframe's own box, frame by frame), so the eye and a real press land where the element is. */
/** `plain`: words, a heading or a picture, listed because the page shows it and not because it is a control. */
/** `observation` binds an action to the full guard retained for this document's original snapshot. */
/** `pays`: pressing the element can submit a payment field (`PAYMENT_FIELD`). Its form is its form owner — its
 *  `form=` attribute, else the form around a form-associated control — or, with none, the form it stands in, whose
 *  submit its script calls; it submits that form's fields and the frames inside it, by number in `form`. What a
 *  press's script does is not known before it runs, so every press in such a form counts, a radio's too. An element
 *  in no form submits what no form owns and stands in no form, as a checkout's script collects it, and what goes with
 *  a form that shows no submit control, which only a press outside it can send. A press outside every form also pays
 *  where any form shows a card field, as the page's script may use it to pay, unless the element itself says it does
 *  not (`NO_PAY`, a link that goes somewhere): `beside` numbers the frames in those forms, which pay only where they
 *  were read and hold a payment field. A document's mirror says what it can
 *  see, and an element it could not read pays; the daemon adds what its frames hold (`frames.ts merged`), and a frame
 *  nothing could read counts as one that pays, unless it is a browser extension's own page. */
const ref = z.object({ ref: z.string(), role: z.string(), name: z.string(), box, value: z.string().optional(), checked: z.boolean().optional(), disabled: z.boolean().optional(), path: z.string().optional(), look: look.optional(), nameFrom: z.enum(['code', 'eye']).optional(), guard: z.string().optional(), uncut: z.string().optional(), observation: z.string().optional(), frame: z.number().optional(), holds: z.number().optional(), pays: z.literal(true).optional(), form: z.array(z.number()).optional(), beside: z.array(z.number()).optional(), plain: z.literal(true).optional(), /** It stands in what is open over the page. */ onTop: z.literal(true).optional() });
export type Ref = z.infer<typeof ref>;
export type Box = z.infer<typeof box>;

/** A native dialog's kind (T40): the browser's own boxes, `alert`, `confirm` and `prompt`, and the "leave this
 *  page?" a `beforeunload` handler raises — each freezes the tab until it is answered. */
export const dialogKind = z.enum(['alert', 'confirm', 'prompt', 'beforeunload']);
export type DialogKind = z.infer<typeof dialogKind>;
/** How a native dialog is answered: accepted (OK, Leave), or dismissed (Cancel, Stay). */
const dialogAnswer = z.enum(['accept', 'dismiss']);
export type DialogAnswer = z.infer<typeof dialogAnswer>;

/** What a page does, as the facts script sees it (T4, D4 "eyes = facts"): the route changed, a dialog opened or
 *  closed, the page went quiet — `IDLE_MS` with no mutation and nothing in flight — a watched selector's count
 *  moved, the console said something at error or warn, a request came back with its status (0: it failed).
 *  `loaded` (T45): the document is complete and a frame has been drawn since — what a navigate settles on,
 *  said again after a route the page changed by hand, where the document was complete already.
 *  A `dialog` with `native` (T40) is the browser's own box, not the page's: heard by the browser itself — the
 *  debugger the extension attaches, the own Chrome's session — said once as it opens, with its `kind` and its
 *  message, and once as it is answered, with the `answer` given; the page's own dialogs carry neither. */
/** How much of a page's text was left out past its cut, beside the text so a kept recording's text stays as it was. */
const cut = z.number().int().positive().optional();
export const fact = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('route'), data: z.object({ url: z.string() }) }),
  z.object({ kind: z.literal('dialog'), data: z.object({ open: z.boolean(), text: z.string(), cut, native: z.literal(true).optional(), kind: dialogKind.optional(), answer: dialogAnswer.optional() }) }),
  z.object({ kind: z.literal('idle'), data: z.object({ ms: z.number() }) }),
  z.object({ kind: z.literal('loaded'), data: z.object({ url: z.string() }) }),
  z.object({ kind: z.literal('count'), data: z.object({ selector: z.string(), n: z.number() }) }),
  z.object({ kind: z.literal('console'), data: z.object({ level: z.enum(['error', 'warn']), text: z.string(), cut }) }),
  /** `method` and `type` (T8): the verb, and the answer's main type — `json` `html` `text` `other` — so a
   *  goal's requests can be replayed (rung B) without the page. */
  z.object({ kind: z.literal('network'), data: z.object({ url: z.string(), status: z.number(), method: z.string().optional(), type: z.string().optional() }) }),
  /** `said` (2026-09-24, the hands that can do anything): what an act of the browser's own hands left to read —
   *  the files a picker took, what a page's code answered — for the validator and the next plan. */
  z.object({ kind: z.literal('said'), data: z.object({ text: z.string() }) }),
  /** `opened` (2026-09-24): a tab or a popup this tab opened — a link to a new tab, a "Sign in with Google"
   *  window — by the number the backend knows it by; the hands move to it, and back when it closes. */
  z.object({ kind: z.literal('opened'), data: z.object({ tabId: z.number(), url: z.string() }) }),
  /** `download` (2026-09-24): a file the page gave the browser to save — where it went once it is `done`, so a
   *  later step can put it somewhere else. */
  z.object({ kind: z.literal('download'), data: z.object({ url: z.string(), name: z.string(), state: z.enum(['started', 'done', 'failed']), path: z.string().optional() }) }),
]);
export type Fact = z.infer<typeof fact>;

/** One step of a program the runner executes in-page (T5, D5 "ship the plan"): the shared grammar
 *  (`drive/steps.ts`) with the page's own verbs — `click`, `scroll` brings an element into view or moves the
 *  page, `select` picks an option by its words or its value — and the page's signals and facts: a `route` fact,
 *  the page `idle` — settled by the frame rule (T45): two frames or `SETTLE_MS` with nothing moved and nothing
 *  in flight that began after the last act — or `quiet`, the old rule, `IDLE_MS` of the same, for a page that
 *  loads in pieces after its route; a `selector` present and visible, a `text` on the page; a `dialog` open or
 *  closed, a `count` of a selector. */
export const step = z.discriminatedUnion('step', [
  z.object({ step: z.literal('click'), ...named, ...foreseen }),
  /** The pointer over an element (T41): a menu or a tip that opens on hover; the wait after is the planner's. */
  z.object({ step: z.literal('hover'), ...named }),
  /** A native dialog answered (T40): written right after the act that opens one — the browser answers the
   *  box the way it says, `text` what a prompt is given — and the batch ends there, a settle point. Never the
   *  page's to run: the backend takes it, and the page's runner never sees it. */
  z.object({ step: z.literal('dialog'), answer: dialogAnswer, text: z.string().optional() }),
  /** `origin` (a kept secret's, filled on the wire): the one origin it is typed on — the runner refuses any other
   *  document, the page a click in the same program led to or a frame of another site. */
  typeStep.extend({ origin: z.string().optional() }),
  keyStep,
  z.object({ step: z.literal('scroll'), ...named, dir: z.enum(['up', 'down']).optional() }),
  z.object({ step: z.literal('select'), ...named, value: z.string() }),
  /** `after`: the act the browser's own hands made since the last read, which this wait gives the page its time to
   *  answer: the page's runner made none and knows of none. */
  z.object({ ...waitShape, signal: z.enum(['route', 'idle', 'quiet', 'selector', 'text']), after: z.string().optional() }),
  z.object({ ...expectShape, fact: z.enum(['route', 'text', 'selector', 'dialog', 'count']) }),
]);
export type Step = z.infer<typeof step>;

/** What a call comes back with, under the `id` the daemon gave it. `snapshot`: the refs and the tree as text, one
 *  line an element, `more` the count past the cap (`SNAPSHOT_REFS`). `get_text`: the page's own words without its
 *  chrome, and the one table when the content is one. `navigate`: the tab it landed in. `error`: why not —
 *  `stale` a ref the page no longer has, `no tab` a tab that is gone. */
/** One event of a recording (T7, D13): what the vendored recorder emits in the page — a document snapshot, a
 *  mutation, an input, a click — and what the extension's worker puts beside them as it hears it, a fact of the
 *  tab as a custom event. Carried whole; `browser/rrweb.ts` reads them. */
export const recordedEvent = z.object({ type: z.number(), data: z.unknown(), timestamp: z.number() });
export type RecordedEvent = z.infer<typeof recordedEvent>;
/** The tags of the custom events the extension's worker puts beside the recorder's own (T7): a fact of the
 *  tab, a picture of it. Part of the contract; the extension spells them the same (`recording.ts`). */
export const TAG = { fact: 'fact', shot: 'shot' } as const;

/** A field as code reads it: its value the one its line shows, never a password's; `typed` an editor, or a plain row
 *  inside one, whose text stands in its name. */
const field = z.object({ ref: z.string(), role: z.string(), name: z.string(), value: z.string().optional(), typed: z.literal(true).optional() });
export type Field = z.infer<typeof field>;
/** What a snapshot asked `whole` says besides: every row past the caps too, its words uncut, and every field; the
 *  document, by an id of its own; and what moved in it since it was last read: its
 *  `place` (a scroll, the focus, a field's value, a route, a dialog), or only its `content`, which a clock does too. */
const whole = { all: z.array(z.string()).optional(), fields: z.array(field).optional(), document: z.string().optional(), /** The browser's own name for this load of the page, the same after the extension was loaded again. */ load: z.string().optional(), url: z.string().optional(), moved: z.enum(['place', 'content']).optional() };

export const answer = z.discriminatedUnion('of', [
  /** `view` (T6): the viewport the boxes are in, in CSS pixels — what a crop for the eye is cut against. */
  z.object({ of: z.literal('snapshot'), refs: z.array(ref), text: z.string(), more: z.number(), view: z.object({ w: z.number(), h: z.number() }).optional(), /** What the page looks like, that no element's line says (`content-tree.ts page`). */ page: z.string().optional(), ...whole, /** Set where no script of ours answers: why the browser shows its own error page, in its word, or '' for a page that takes no scripts. */ unread: z.string().optional(), /** The document, or a frame below it, holds a payment field, or a frame below it could not be read. */ payment: z.literal(true).optional() }),
  /** `links`: each link's words and address, by the line of `text` it stands in, counted from 0, an
   *  address not to be opened, or too long, said by its scheme and length; an extension from before them has no `links`. */
  z.object({ of: z.literal('get_text'), title: z.string(), text: z.string(), table: z.array(z.array(z.string())).nullable(), links: z.array(z.object({ line: z.number(), text: z.string(), url: z.string() })).optional() }),
  z.object({ of: z.literal('navigate'), tabId: z.number(), url: z.string() }),
  z.object({ of: z.literal('closed'), tabId: z.number() }),
  /** `run`: how many steps completed — every one, or the count before the one that failed — and why it stopped
   *  (`''` when it did not), with every fact the tab pushed while the program ran (T5). */
  /** `untrusted` (T6 row 3): the step number of a click the page never answered — the one right before the
   *  step that failed, with nothing moved and nothing fetched between them, which is what a site that checks
   *  `isTrusted` leaves behind. The daemon presses that element for real and runs the rest again. */
  /** `real` (T44): the click was never made by script — on this door every press is the browser's own — so the
   *  daemon presses it and every click after it the same way, not once per program; `box` is where, the element's
   *  once scrolled into view (the snapshot's box is from before the scroll). */
  /** `needsObservation`: the original bound target failed guard preflight before this step sent any input. */
  z.object({ of: z.literal('run'), done: z.number(), error: z.string(), facts: z.array(fact), untrusted: z.number().optional(), real: z.boolean().optional(), box: box.optional(), needsObservation: z.literal(true).optional(), /** The step that failed had sent its input, or part of it. */ sent: z.literal(true).optional() }),
  /** `replay` (T8, rung B): each request fetched again by the extension with the user's own cookies — its
   *  status, and the answer's words (`REPLAY_CHARS` at most): a JSON body's strings, an HTML body's text. `left`: how
   *  many characters of the words came after those, where any did. */
  z.object({ of: z.literal('replay'), results: z.array(z.object({ url: z.string(), status: z.number(), text: z.string(), left: z.number().optional() })) }),
  /** `record` (T7): how many tabs the recorder is in now. `viewport`: the tab's size once its window was sized. */
  z.object({ of: z.literal('record'), tabs: z.number() }),
  z.object({ of: z.literal('viewport'), ...size.shape }),
  /** `capture` (T11, for the eye of T6): the tab as a JPEG, base64, and the viewport's size in CSS pixels;
   *  `crops` (T6) one JPEG per clip asked, each at its clip's CSS size — what a look is sent, never the whole. */
  z.object({ of: z.literal('capture'), image: z.string(), ...size.shape, crops: z.array(z.string()).optional() }),
  /** `press` (T6 row 3): a real press, from the browser itself rather than from the page's script. `trusted`
   *  is false where this backend cannot make one, and the goal goes on with what a script can do. */
  z.object({ of: z.literal('press'), trusted: z.boolean() }),
  /** `cdp` (2026-09-24): a command on the browser's own debugger, answered — and the event waited for with it,
   *  null when it did not come in its time. */
  z.object({ of: z.literal('cdp'), result: z.record(z.string(), z.unknown()), event: z.record(z.string(), z.unknown()).nullable() }),
  z.object({ of: z.literal('error'), code: z.string(), text: z.string() }),
]);
export type Answer = z.infer<typeof answer>;

/** What the extension says. `hello` opens every session once the handshake is done, with the page's `proof`
 *  (`browser/handshake.ts`). `pong` answers
 *  a `ping` with the tab list, so the heartbeat that keeps the service worker alive is also the tab count.
 *  `tabs` is the list pushed when it changes between beats. `answer` is a call's, by its id; `fact` is pushed
 *  from a tab the daemon has read or navigated, as it happens. */
/** Said by either side before it closes a session it will not keep. */
const errorMessage = z.object({ type: z.literal('error'), code: z.string(), text: z.string() });

export const fromExtension = z.discriminatedUnion('type', [
  /** `can`: what this extension answers that an earlier one does not (`browser/older.ts`). `focused`: a window of this browser is the one in front (with Briefy in two browsers, the one in use is the one
   *  driven); `browser`: its name, for the log and the line. */
  z.object({ type: z.literal('hello'), proof: z.string(), version: z.string(), tabs: z.array(tab), focused: z.boolean().optional(), browser: z.string().optional(), started: z.number().optional(), can: z.array(z.string()).optional(), /** The mark of the build it was loaded from (`/browser reload`): none on the store's copy, Firefox's and Safari's. */ build: z.string().optional(), /** What started its worker, where the browser said. */ woke: z.string().optional() }),
  /** The person brought a window of this browser to the front: it is the one in use from now. */
  z.object({ type: z.literal('focused'), tabs: z.array(tab) }),
  z.object({ type: z.literal('pong'), t: z.number(), tabs: z.array(tab) }),
  z.object({ type: z.literal('tabs'), tabs: z.array(tab) }),
  z.object({ type: z.literal('answer'), id: z.number(), answer }),
  /** `frame` (T38): the frame the fact is about, absent for the top document — a `route` in a frame stales
   *  that frame's refs alone, and a frame's `idle` settles nothing of the page's. */
  z.object({ type: z.literal('fact'), tabId: z.number(), fact, frame: z.number().optional() }),
  /** A recorded tab's events, in order, as they come (T7): a batch every `recordBatchMs`, and `end` when the
   *  session is over — the tab closed or left the origin, the recorder stopped, or the page was quiet for
   *  `recordSplitMs` (the next input starts a new one). `origin` is the page's own. */
  z.object({ type: z.literal('recorded'), tabId: z.number(), origin: z.string(), events: z.array(recordedEvent), end: z.boolean() }),
  errorMessage,
]);
export type FromExtension = z.infer<typeof fromExtension>;

/** What the daemon says: a `ping` every `HEARTBEAT_MS` — `t` is the daemon's clock, echoed back — an `error`
 *  before it closes a session it will not keep, and the calls (T4), each under an `id` its answer carries back:
 *  `snapshot` a tab's tree (`interactive`: what can be acted on; `all`: headings and landmarks too; `plain`: with a
 *  ref for everything else the page shows; `whole`: with what code reads of it; `find`: only the rows that hold these
 *  words; an extension that does not know one of these words leaves it out), `get_text`
 *  its words, `navigate` a tab to a URL — with no `tabId`, the extension's own reader tab, opened in the window
 *  Briefy keeps inside the user's Chrome. */
/** The wire's numbers, said to the extension once per session — right after its `hello` — so the extension
 *  holds no copy of them: it cannot import this file (zod has no place in a service worker), and a number typed
 *  twice is two numbers. `idleMs` is `IDLE_MS`; `snapshotRefs` and `snapshotChars` cap a snapshot; `waitMs` is
 *  `WAIT_DEFAULT_MS`, what a `wait` step waits when it names no `timeoutMs`. */
/** `recordBatchMs` and `recordSplitMs` (T7) are `RECORD_BATCH_MS` and `RECORD_SPLIT_MS`. `settleFrames`,
 *  `settleMs`, `optionsMs` and `answerMs` (T45) are `SETTLE_FRAMES`, `SETTLE_MS`, `OPTIONS_MS` and `ANSWER_MS`. `paymentField` is
 *  `PAYMENT_FIELD` and `noPay` `NO_PAY`, the two selectors that are no numbers. */
const numbers = z.object({ idleMs: z.number(), snapshotRefs: z.number(), snapshotChars: z.number(), waitMs: z.number(), replayChars: z.number(), recordBatchMs: z.number(), recordSplitMs: z.number(), trustMs: z.number(), settleFrames: z.number(), settleMs: z.number(), optionsMs: z.number(), answerMs: z.number(), paymentField: z.string(), noPay: z.string() });
export type Numbers = z.infer<typeof numbers>;

export const toExtension = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping'), t: z.number() }),
  z.object({ type: z.literal('welcome'), ...numbers.shape, /** The tabs work is under way in, and whose each is. */ inUse: z.array(z.object({ tabId: z.number(), caller: z.string() })).optional() }),
  /** The extension reads its folder again. Sent only to one that said its `build`. */
  z.object({ type: z.literal('reload') }),
  /** `frame` on the three asked of a document (T38): which frame's mirror or runner — absent, the top's. The
   *  daemon walks the frames itself (`browser/frames.ts`): a tab's tree is the top's rows with each frame's under
   *  its iframe's line, and a program is run frame by frame, in the frame each step's ref names. A frame with no
   *  mirror answers `error` `no frame`. */
  z.object({ type: z.literal('snapshot'), id: z.number(), tabId: z.number(), filter: z.enum(['interactive', 'all']), plain: z.literal(true).optional(), whole: z.literal(true).optional(), find: z.string().optional(), frame: z.number().optional(), observations: z.record(z.string(), z.string()).optional() }),
  z.object({ type: z.literal('get_text'), id: z.number(), tabId: z.number(), frame: z.number().optional() }),
  /** `caller` (T42): whose tab a navigate with no `tabId` lands in — the front, a task, a replay — one tab per
   *  caller in Briefy's window, opened on the first navigate, reused after; `close` shuts a tab of Briefy's when
   *  its caller is done — by the tab, or by the caller — and never one of the user's. */
  // `show` (2026-09-24): the person asked to watch — the caller's window comes to the front, over theirs.
  z.object({ type: z.literal('navigate'), id: z.number(), tabId: z.number().optional(), url: z.string(), caller: z.string().optional(), show: z.boolean().optional() }),
  z.object({ type: z.literal('close'), id: z.number(), tabId: z.number().optional(), caller: z.string().optional() }),
  /** `real`: a click or a hover is the browser's own from the start, where that shows the user nothing. The extension's
   *  own press shows a bar over the user's page, so it does not take the word. */
  z.object({ type: z.literal('run'), id: z.number(), tabId: z.number(), steps: z.array(step), real: z.literal(true).optional(), frame: z.number().optional(), observations: z.record(z.string(), z.string()).optional() }),
  /** The GETs of a kept flow, fetched again as the user — never a write (T8, rung B). */
  z.object({ type: z.literal('replay'), id: z.number(), requests: z.array(z.object({ url: z.string() })) }),
  /** The recorder on or off (T7, D13): in every tab of the user's on `origin` — the ones open now and every
   *  one that commits there after — or in the one tab named, Briefy's own, while a session is replayed in it.
   *  `shots`: a picture of the tab after every step, for the pixel diff, when the machine can compare pixels. */
  z.object({ type: z.literal('record'), id: z.number(), on: z.boolean(), origin: z.string().optional(), tabId: z.number().optional(), shots: z.boolean() }),
  /** The tab's viewport made this size (T7): a replay's pictures at the size the recording's were taken at —
   *  the tab's window grown or shrunk by the difference, since a viewport is a window less its chrome. */
  z.object({ type: z.literal('viewport'), id: z.number(), tabId: z.number(), ...size.shape }),
  /** The tab as a picture (T11): what the eye (T6) looks at, on either backend. `clips`: the boxes to cut out
   *  of it, in CSS pixels of the viewport — the picture is taken once and cut as many times. */
  z.object({ type: z.literal('capture'), id: z.number(), tabId: z.number(), clips: z.array(box).optional() }),
  /** A real press at a box's centre (T6 row 3), for a page that ignores a script's click: the extension
   *  attaches the browser's own debugger to the tab and dispatches it; the daemon's own Chrome is attached
   *  already. With no box the attach is dropped instead — the goal is over and the bar goes with it. `hover`
   *  (T41): the pointer moved there and nothing pressed, for a page that ignores a script's hover. */
  z.object({ type: z.literal('press'), id: z.number(), tabId: z.number(), box: box.optional(), hover: z.boolean().optional() }),
  /** One command on the browser's own debugger for the tab: a person's hands — a pointer held down along a path, keys,
   *  the wheel, a file put into a picker or dropped, a paste — and code in the page, all made by the daemon
   *  (`hand-acts.ts`) out of these, so neither backend holds a copy. The extension attaches as a real press does and
   *  takes the four domains a hand needs (`CDP_DOMAINS`); the own Chrome sends it on the tab's session. `wait`: an
   *  event armed before the command is sent — the file picker a press opens — and answered with it. */
  z.object({ type: z.literal('cdp'), id: z.number(), tabId: z.number(), method: z.string(), params: z.record(z.string(), z.unknown()).optional(), wait: z.object({ event: z.string(), ms: z.number() }).optional() }),
  errorMessage,
]);
export type ToExtension = z.infer<typeof toExtension>;
/** The calls among what the daemon says — what the extension's `pages.ts` answers — and one as a caller makes it,
 *  before the link gives it an id (`browser/calls.ts`). */
export type Call = Extract<ToExtension, { id: number }>;
type WithoutId<C> = C extends { id: number } ? Omit<C, 'id'> : never;
export type Asked = WithoutId<Call>;

/** One message off a wire, read with its contract, or null for anything else: not JSON, not a shape here. */
export const readWire = <T>(schema: z.ZodType<T>, text: string): T | null => {
  const json = attempt((): unknown => JSON.parse(text));
  if (!json.ok) return null;
  const read = schema.safeParse(json.value);
  return read.success ? read.data : null;
};

/** **The host wire** (T33): how the extension gets the daemon's key with no hand on it. The browser spawns the
 *  native messaging host the daemon registered under this name — only for the extension whose id the manifest
 *  allows — and the extension's one ask is answered with the port and the token, or with why not (the daemon is
 *  not up). Chrome frames each message as a 4-byte little-endian length and the JSON (`clients/browser-host.ts`). */
export const HOST_NAME = 'com.briefy.daemon';
export const toHost = z.object({ type: z.literal('key') });
export type ToHost = z.infer<typeof toHost>;
export const fromHost = z.union([z.object({ port: z.number().int().positive(), token: z.string().min(1) }), z.object({ error: z.string() })]);
export type FromHost = z.infer<typeof fromHost>;
/** What the daemon hands the host, and `browser.key` answers: the door and the word that opens it. */
export type Key = Extract<FromHost, { readonly port: number }>;

/** Where each door is on the port: the socket the extension's worker keeps open, and the socket the side panel
 *  opens (T10) — the same token, another door, so a session is never mistaken. */
export const DOORS = { socket: '/browser', front: '/front' } as const;

/** **The handshake** on both doors (security pass 2026-09-25, `browser/handshake.ts`): no token on the wire. A page's
 *  first word is `knock`, a nonce of its own; the daemon's first is `proof`, a nonce of its own and an HMAC-SHA256 keyed
 *  by the token over both and the port; the page's `hello` then carries its own. Nonces are 16 random bytes in hex. */
export const knock = z.object({ type: z.literal('knock'), nonce: z.string().regex(/^[0-9a-f]{32}$/u) });
export type Knock = z.infer<typeof knock>;
export type Proof = { readonly type: 'proof'; readonly nonce: string; readonly proof: string };

/** **The side panel's wire** (T10): the front beside the page. The panel is a client of the front the way the
 *  phone's relay is (`clients/telegram.ts`) — it speaks in turns and answers, and hears lines, cards and the
 *  reply as it streams; the daemon's half (`clients/panel.ts`) maps the bus to these and these to the daemon's own
 *  calls, so the panel holds no copy of an event's shape and no RPC of its own.
 *
 *  `tabContext` is "this tab" (T10): the page the user is on and what they marked on it — its URL and title,
 *  the words selected, the element right-clicked or holding the selection as the mirror lists it. It rides the
 *  panel's `context` message and, from there, the next turn's state (`turnParams`, `harness/front-state.ts`). */
export const tabContext = z.object({ url: z.string(), title: z.string(), selection: z.string(), ref: ref.nullable() });
export type TabContext = z.infer<typeof tabContext>;

/** A picture sent with a line by a client with no path to give: `turn.run`'s and the panel's `turn`'s. */
export const sentImage = z.object({ mediaType: exactEnum(['image/jpeg', 'image/png']), data: z.string().min(1) });
export type SentImage = z.infer<typeof sentImage>;

/** What the panel says. `hello` first, with its proof; `turn` is a line typed; `answer` is a card's button —
 *  the pair `clients/outbound.ts inboundAnswer` reads off a keyboard tap; `context` is "this tab", or null to
 *  let it go; `finished` asks for that many of the last finished tasks among the rows, from now on; `use` chooses the
 *  chat's model by the id its row in `models` has, and `effort` the project's effort by its word there; `held` is
 *  the newest turn a panel still shows, by its `seq`, 0 for none; `clear` starts the chat anew, and ends an answer that
 *  runs only where it `stops`. */
export const fromPanel = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), proof: z.string() }),
  z.object({ type: z.literal('turn'), input: z.string().min(1), /** The panel's own name for the line. */ ref: z.string().min(1).optional(), images: z.array(sentImage).min(1).optional() }),
  z.object({ type: z.literal('answer'), questionId: z.string(), answer: z.string(), /** Each answer ticked on a card that takes several. */ picked: z.array(z.string().min(1)).min(1).optional() }),
  z.object({ type: z.literal('context'), tabId: z.number(), context: tabContext.nullable() }),
  z.object({ type: z.literal('finished'), rows: z.number().int().positive() }),
  z.object({ type: z.literal('stop'), turnId: z.string().min(1) }),
  z.object({ type: z.literal('use'), id: z.string().min(1) }),
  z.object({ type: z.literal('effort'), word: z.string().min(1) }),
  z.object({ type: z.literal('held'), seq: z.number().nonnegative() }),
  z.object({ type: z.literal('clear'), stops: z.literal(true).optional() }),
]);
export type FromPanel = z.infer<typeof fromPanel>;

/** One row of the board as the panel draws it: the id, the state, the brief's first line. */
const panelRow = z.object({ id: z.string(), state: z.string(), brief: z.string() });
export type PanelRow = z.infer<typeof panelRow>;

/** One model the chat can be on: its name, the heading it stands under, and what is said beside it. `on` is the one that
 *  answers now; `off` is one that cannot be chosen, `said` then says why. `agent` is what holds it: the id of an agent's
 *  own row, which stands for the model that agent's settings name, or one word for all that no agent holds. `apart` tells it
 *  from another of its name, `billed` is one paid by use, and `ownEffort` one whose CLI offers no level to choose. */
const panelModel = z.object({ id: z.string(), name: z.string(), group: z.string(), said: z.string(), agent: z.string().optional(), apart: z.string().optional(), billed: z.literal(true).optional(), ownEffort: z.literal(true).optional(), on: z.literal(true).optional(), off: z.literal(true).optional() });
export type PanelModel = z.infer<typeof panelModel>;
/** The effort for the model that answers: the levels to choose from, none where it takes none; `on`, the word of the marked
 *  one; `asked`, the level it is asked at where one was chosen; `said`, what holds beyond the marked level, '' for nothing; `next`, a level that
 *  counts from the next line, because an answer was running as it was chosen. */
const panelEffort = z.object({ levels: z.array(z.object({ word: z.string(), name: z.string() })), on: z.string(), asked: z.string().optional(), said: z.string(), next: z.string().optional() });
export type PanelEffort = z.infer<typeof panelEffort>;

/** What the daemon says to the panel. `line` is one of `clients/outbound.ts outbound`'s — a card when it
 *  carries `options` and a `questionId`, and then the buttons; `answered` is a card taken, here or anywhere;
 *  `turn` is a turn begun, by whoever typed it — the panel draws the line as the user's, or as the daemon's
 *  news when its `kind` is `event`; `delta` and `done` are the reply as it streams; `step` is a call of the turn,
 *  sent again as it changes, `job` how its browser goal stands and `joined` for one of a turn that began before this
 *  panel listened; and `doing` what the turn is at between them; `unstopped` answers a `stop` that
 *  stopped nothing; `rows` is the board, on hello and after every task event; `models` is what the chat can be on, on
 *  hello and whenever it changes, `next` naming a choice still waiting for the answers before it;
 *  `cleared` is the chat begun anew, by whoever did it, and `kept` answers `held` where it was not; `uncleared` answers a
 *  `clear` that would have ended an answer; `takes`, said first, is what this daemon takes from the panel beyond words.
 *  A turn's `seq` is its place in the conversation. */
export const toPanel = z.discriminatedUnion('type', [
  z.object({ type: z.literal('line'), text: z.string(), options: z.array(z.string()).optional(), /** The options are ticked, and sent together. */ several: z.literal(true).optional(), questionId: z.string().optional(), /** A task asks it, not the chat. */ task: z.literal(true).optional() }),
  z.object({ type: z.literal('answered'), questionId: z.string(), answer: z.string(), /** Closed with nobody's answer. */ closed: z.literal(true).optional() }),
  /** `stops`: this daemon takes a `stop` for the turn and says its end by id, however it ends. */
  z.object({ type: z.literal('turn'), turnId: z.string(), kind: z.string(), input: z.string(), stops: z.literal(true).optional(), /** The line it answers, where this panel sent it under a name. */ ref: z.string().optional(), seq: z.number().optional() }),
  /** The line's turn came: a `stop` for it holds from here, before its `turn`. */
  z.object({ type: z.literal('begins'), ref: z.string(), turnId: z.string() }),
  /** A line sent under a name is answered, or was not taken and `why`. */
  z.object({ type: z.literal('settled'), ref: z.string(), why: z.string().optional() }),
  z.object({ type: z.literal('delta'), turnId: z.string(), text: z.string() }),
  z.object({ type: z.literal('done'), turnId: z.string() }),
  z.object({ type: z.literal('step'), turnId: z.string(), callId: z.string(), state: z.string(), text: z.string(), now: z.string().optional(), job: job.optional(), joined: z.literal(true).optional() }),
  z.object({ type: z.literal('doing'), turnId: z.string(), text: z.string() }),
  z.object({ type: z.literal('unstopped'), turnId: z.string() }),
  /** `finished`: how many finished tasks the rows hold and how many the board has, said where that is not all. */
  z.object({ type: z.literal('rows'), rows: z.array(panelRow), finished: z.object({ shown: z.number(), total: z.number() }).optional() }),
  z.object({ type: z.literal('models'), models: z.array(panelModel), next: z.string().optional(), effort: panelEffort.optional() }),
  z.object({ type: z.literal('cleared') }),
  z.object({ type: z.literal('kept') }),
  z.object({ type: z.literal('uncleared') }),
  /** `pictures`: a `turn` may carry `images`. A daemon that says nothing of it drops them. */
  z.object({ type: z.literal('takes'), pictures: z.literal(true) }),
  errorMessage,
]);
export type ToPanel = z.infer<typeof toPanel>;

/** The daemon's word on the browser, to its own clients: on `status` at attach and on `browser.changed` after.
 *  `not paired` is a machine with no token; `disconnected` is a paired one whose extension is not on the socket
 *  now — Chrome closed, or two beats unanswered; `port` is where the door is, 0 before pairing. */
/** `recording` (T7): the recorder's word — `recording · 3 · 1.2 MB` — or '' while nothing is recorded. */
/** `own` (T11): the tabs in the Chrome the daemon opened as its own — the fallback when no extension is on the
 *  socket — or 0 while none is up. */
/** `ours` and `waiting` (T42): how many of the tabs are Briefy's own, and how many callers wait for a turn behind
 *  the `GOAL.tabs` at once. */
export const browserState = z.object({ state: wireEnum(['not paired', 'connected', 'disconnected']), tabs: z.number(), port: z.number(), recording: z.string().default(''), own: z.number().default(0), door: z.string().default(''), doorTabs: z.number().default(0), ours: z.number().default(0), waiting: z.number().default(0) });
export type BrowserState = z.infer<typeof browserState>;

/** A ping every twenty seconds: Chrome ≥ 116 keeps a service worker alive while its socket is exchanging messages,
 *  and its idle limit is thirty. Two beats unanswered and the session is over (`clients/browser.ts`). */
export const HEARTBEAT_MS = 20_000;
export const MISSED_BEATS = 2;
/** The token's bytes: this machine's own secret, minted once and kept in `config.json`. */
export const TOKEN_BYTES = 32;
/** A snapshot lists this many refs at most and says `+N more` of the rest (T4), and its text stops at
 *  `SNAPSHOT_CHARS`, whichever comes first. A step can search the rows left out. */
export const SNAPSHOT_REFS = 900;
/** The fields of a payment, by the autofill names the HTML standard gives them, each matched as a whole token: what
 *  both browsers read a press's payment fact from (`content-mirror.ts`, `workers/browser.ts`). */
export const PAYMENT_FIELD = ['cc-name', 'cc-given-name', 'cc-additional-name', 'cc-family-name', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc', 'cc-type', 'transaction-currency', 'transaction-amount']
  .map((name) => `[autocomplete~="${name}" i]`).join(', ');
/** The controls that say by their own element, role or state that pressing them opens, moves or fills something: a press
 *  on one, outside every form, is no payment because a form elsewhere on the page shows a card field. */
export const NO_PAY = [
  'summary', '[aria-expanded]', '[aria-haspopup]:not([aria-haspopup="false" i])', '[popovertarget]',
  'input:not([type="submit" i], [type="image" i], [type="button" i], [type="reset" i])', 'select', 'textarea',
  ...['tab', 'checkbox', 'radio', 'switch', 'textbox', 'searchbox', 'combobox', 'option', 'slider', 'spinbutton'].map((role) => `[role="${role}" i]`),
].join(', ');
const SNAPSHOT_TOKENS = 6000;
const SNAPSHOT_CHARS = SNAPSHOT_TOKENS * CHARS_PER_TOKEN;
/** A page is idle after this long with no mutation and no request in flight (T4): what `quiet` waits on, and the
 *  ceiling of `idle` (T45) — never a sleep, and since T45 never the floor. */
export const IDLE_MS = 500;
/** A page has settled after an act (T45, jev's rule) when this many animation frames pass in a row with nothing
 *  moved and nothing in flight — or `SETTLE_MS` pass so, for a tab whose frames are not being drawn. Measured on
 *  their Flights run: the browser's share of a step is 30–175 ms; ours was ≥ `IDLE_MS` of silence per act. */
export const SETTLE_FRAMES = 2;
export const SETTLE_MS = 50;
/** Whether a tab has no address yet: a new one, before it says where it goes. */
export const isBlank = (url: string): boolean => url === '' || url === 'about:blank';

/** An act the page has not answered at all is watched this long before its silence is taken for one: a list filled
 *  or a month drawn from a timer comes well after two still frames. */
export const ANSWER_MS = 1300;
/** A combobox typed into is given this long to show an option (T45): the suggestion is then clickable in the
 *  next step with no wait written; a field that shows none costs this much once, not a planner turn. */
export const OPTIONS_MS = 200;
/** The last grace a failing program gives a click before it is called ignored (T6 row 3): the step after the
 *  click has already failed on its own clock, and this is the beat in which a slow answer can still arrive.
 *  Paid only by a program that is already failing — never by a click that worked. */
const TRUST_MS = 150;
/** What a replayed answer is read up to (T8): the words a check looks for are in the first pages of a body,
 *  and twenty thousand characters is a listing, not a download. */
const REPLAY_CHARS = 20_000;
/** A recorded tab's events go up in batches this often (T7): a human's clicks are seconds apart, and a batch
 *  a third of a second old is one message where a hundred would be a hundred. */
const RECORD_BATCH_MS = 300;
/** A page with no input for this long ends its session (T7): what comes after is another visit, another test —
 *  the next input starts a new recording with a fresh snapshot. */
const RECORD_SPLIT_MS = 300_000;
/** How long the daemon waits for a call's answer before it is an error: a navigation to a slow site is the
 *  longest, and thirty seconds is a page that is not coming. A `run` waits for its steps' own waits on top. */
export const CALL_TIMEOUT_MS = 30_000;

/** The debugger domains a `cdp` call may use: the hands (`Input`), a file into a picker (`DOM`), the picker
 *  itself (`Page`) and code in the page (`Runtime`) — never the browser's cookies, storage or network. */
export const CDP_DOMAINS: readonly string[] = ['Input', 'DOM', 'Page', 'Runtime'];

/** The wire's numbers as one object: what `welcome` carries to the extension and what the daemon's own Chrome
 *  (T11) puts into its pages — one place, so the two backends never hold two copies (R29). */
export const NUMBERS: Numbers = { idleMs: IDLE_MS, snapshotRefs: SNAPSHOT_REFS, snapshotChars: SNAPSHOT_CHARS, waitMs: WAIT_DEFAULT_MS, replayChars: REPLAY_CHARS, recordBatchMs: RECORD_BATCH_MS, recordSplitMs: RECORD_SPLIT_MS, trustMs: TRUST_MS, settleFrames: SETTLE_FRAMES, settleMs: SETTLE_MS, optionsMs: OPTIONS_MS, answerMs: ANSWER_MS, paymentField: PAYMENT_FIELD, noPay: NO_PAY };
