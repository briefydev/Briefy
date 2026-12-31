// A room (rooms P1b, task row 4): the developer's own agent CLI on its real terminal, in a worktree of its own inside
// the jail, kept alive while they come and go. Briefy never types into it and never reads a turn out of it — the
// developer drives; the CLI's hooks and its terminal say what it is doing (`room-signals.ts`) — and leaving it leaves
// it running: the vendor allows one process per session, and this one owns its session. Two things are typed for
// the developer: a draft they asked for, and the answer to an opening screen the room has already made
// (`room-opening.ts`).
//
// What differs by CLI is handed in: the command and its environment, where its hooks write (installed by the CLI's
// own module — a flag for one, files in its home for another), its title glyphs, and what a never-rule is answered
// with — `ask` puts the CLI's own dialog in front of the developer with the rule's words, `deny` refuses the call
// for a CLI whose hooks cannot ask.
//
// **Briefy's browser reaches every room** (task row 36), as it reaches a worker: `briefy browser do "<goal>"` run in
// the room lands its ask in the facts directory (`browser-asks.ts`) and is answered on your paired Chrome. Rooms had
// no channel, so a room's Codex asked to open a site took the nearest skill it had — another app's — and stalled.
import { PTY } from '../core/budgets.js';
import { channel } from '../core/channel.js';
import { fields } from '../core/json.js';
import { meterSchema } from '../core/meter.js';
import { PASTE_OFF, PASTE_ON } from '../core/vt-talk.js';
import type { RoomNews, RoomSpawn, SpawnOptions, Worker, WorkerEvent, WorkerScreen } from './adapter.js';
import { answerAsk, factsEnv, watchAsks } from './browser-asks.js';
import { describePermission } from './describe.js';
import { watchHooks, type Hook, type HookAnswer, type HookContext, type HookDialect, type PermissionAnswer } from './hooks.js';
import { callAsked } from './jail-calls.js';
import { unmarked, wallOf } from './mention-wall.js';
import { openingAnswer, type Opening } from './room-opening.js';
import { refusedIn, watchRefusals, type Refusal } from './room-refusal.js';
import { watchSignedOut } from './room-signed-out.js';
import { watchChosen, type ChosenSources } from './room-chosen.js';
import { watchMeter, type MeterSource } from './room-meter.js';
import { firstReading, heardHook, heardSigns, outOfQuota, stillness, STILL_MS, type Reading, type Titles } from './room-signals.js';
import type { SessionCalls, Waiting } from './session-calls.js';
import { variablesOf } from './pty.js';
import { maskText, openTerminal, type TerminalProgram } from './terminal-open.js';

export type RoomTerminal = SpawnOptions &
  Pick<RoomSpawn, 'told' | 'permit'> &
  TerminalProgram & {
    readonly titles: Titles | null;
    /** What the row says, once, where its title says that a turn works and no hook has come from it; null for nothing. */
    readonly unheard?: () => Promise<string | null>;
    /** What the row says as a prompt of this session of the CLI's comes, told before the CLI goes on with it; null for nothing. */
    readonly promptSaid?: (session: string) => Promise<string | null>;
    readonly floor: 'ask' | 'deny';
    /** How this CLI's hooks speak, where it is not the first CLI's shape (rooms P3). */
    readonly dialect?: HookDialect;
    /** A screen this CLI opens on whose answer is the room's own (`room-opening.ts`). */
    readonly opening?: Opening;
    /** How this CLI says it is out of quota, and where (task row 52, `room-refusal.ts`). */
    readonly refusal?: Refusal;
    /** The words of this CLI's own login screen (`RoomDoor` `signIn`, `room-signed-out.ts`). */
    readonly signedOut?: RegExp;
    /** Where the CLI keeps the model and effort you choose inside it (`room-chosen.ts`). */
    readonly chosen?: ChosenSources;
    /** Where the CLI says what it has left — its context, its plan's windows (`room-meter.ts`, task row 115). */
    readonly meter?: MeterSource;
    /** Its prompt hook carries words to the model (`hooks.ts HookContext`, task row 123) — proven per CLI, so only where. */
    readonly tells?: true;
    /** How a draft's places are asked, for a test (`mention-wall.ts`). */
    readonly wallAsk?: (path: string) => Promise<unknown>;
  };

/** How often a room's stillness is looked at: ten times in the silence it measures. */
const LOOKS = 10;
const STILL_LOOK_MS = STILL_MS / LOOKS;
const MS_PER_S = 1000;

/** A turn that is one error and nothing else: what is said for work nobody here will do. */
export const saying = (message: string): AsyncIterable<WorkerEvent> => {
  const turn = channel<WorkerEvent>();
  turn.push({ type: 'error', message });
  turn.close();
  return turn;
};

/** Told for a `send`: nothing is ever typed into a room but by the developer. */
const DRIVEN = 'an agent is driven by the developer at its own terminal; nothing is sent into it';

/** A turn its CLI's own hook says ended (task row 87): done, or failed on an API error — never one its quota ended
 *  (`refused`, the hand-over's), nor an interrupt, which you made yourself. */
const endedBy = (hook: Hook, refusal: string | null): RoomNews | null => {
  if (hook.hook_event_name === 'Stop') return { kind: 'ended', how: 'done' };
  return hook.hook_event_name === 'StopFailure' && refusal === null ? { kind: 'ended', how: 'failed' } : null;
};

type Called = Extract<Hook, { hook_event_name: 'PreToolUse' }>;
/** A call of a CLI that a command of the tab started: it is asked about, and is no news of the tab's. */
const isNested = (hook: Hook): boolean => hook.hook_event_name === 'PreToolUse' && hook.nested === true;
/** The same of a session with no sandbox: the CLI's own permission mode decides each call Briefy says nothing of. */
const openAnswer = async (calls: SessionCalls, floor: RoomTerminal['floor'], { tool_name: tool, tool_input: input, tool_use_id: id = '', transcript_path: log, cwd = '', parent_tool_use_id: parent }: Called, waiting: Waiting | undefined): Promise<HookAnswer | null> => {
  const said = await calls({ tool, input, id, log, cwd, parent }, waiting);
  if (said === null) return null;
  if ('allowed' in said) return { permissionDecision: 'allow' };
  return 'refused' in said ? { permissionDecision: 'deny', permissionDecisionReason: said.refused } : { permissionDecision: floor, permissionDecisionReason: `Briefy asks first: ${said.asks}` };
};

/** The one thing a room's hooks answer: a never-rule, put to the developer as the CLI's own question — even in its
 *  bypass mode (the reference's open test, measured on 2.1.283) — or refused where the CLI's hooks cannot ask.
 *  Everything else is theirs to decide, at their CLI's own prompts. */
const floorAnswer = async (o: Pick<RoomTerminal, 'forbid' | 'judge' | 'calls' | 'floor' | 'jail' | 'cwd'>, hook: Called, waiting?: Waiting): Promise<HookAnswer | null> => {
  if (o.calls !== undefined) return openAnswer(o.calls, o.floor, hook, waiting);
  // The jail's own lines first, never a question (task row 106, `jail-calls.ts`): a CLI whose file tools run outside the
  // jail is held to what the jail refused it before — a login, a key, Briefy's home, a write outside its worktree.
  const walled = await callAsked({ rules: o.jail.rules, cwd: o.cwd }, hook.tool_name, hook.tool_input);
  if (walled !== null) return { permissionDecision: 'deny', permissionDecisionReason: walled };
  const { forbid, floor } = o;
  const checked = o.judge === undefined ? null : await o.judge(hook.tool_name, hook.tool_input);
  if (checked !== null && !checked.ok) return { permissionDecision: 'deny', permissionDecisionReason: checked.error };
  const rule = checked === null ? forbid(hook.tool_name, hook.tool_input) : checked.value;
  return rule === null ? null : { permissionDecision: floor, permissionDecisionReason: `briefy's rule: ${rule}` };
};

/** **Its CLI's permission dialog, a card as well**: the dialog stays at the Mac and the card is the same question, so
 *  whichever is answered first settles it. Your allow or deny on the card answers the dialog; a card nobody answered,
 *  or one taken down — the dialog answered at the Mac ends its hook (`hooks.ts` `ended`) — answers nothing, and the
 *  dialog stays the Mac's. Only where the room can put a card (`permit`). */
const permitted = async (o: Pick<RoomTerminal, 'permit' | 'cwd'>, hook: Extract<Hook, { hook_event_name: 'PermissionRequest' }>, signal: AbortSignal): Promise<PermissionAnswer | null> => {
  if (o.permit === undefined) return null;
  const said = await o.permit(describePermission(hook.tool_name, fields(hook.tool_input), o.cwd), signal);
  return said === null || signal.aborted ? null : { permission: said };
};

/** A request older than the program that hears it is not its news — but a tool call is judged all the same: a file's time
 *  is the jail's to set, and a call set back went unjudged (task row 116). */
const leftBehind = async (o: Pick<RoomTerminal, 'forbid' | 'judge' | 'calls' | 'floor' | 'jail' | 'cwd'>, hook: Hook, waiting?: Waiting): Promise<HookAnswer | null> => (hook.hook_event_name === 'PreToolUse' ? floorAnswer(o, hook, waiting) : null);

/** The screen as your keys reach it (`rooms.ts` hands them over): each key noted, so a draft never lands in your words.
 *  Every field said, the size a getter still: spread, it was read once and stood still through every resize (E149's
 *  film of a terminal app, task row 87). */
const yours = (s: WorkerScreen, keyed: () => void): WorkerScreen => ({
  get size() {
    return s.size;
  },
  frame: s.frame,
  view: s.view,
  live: s.live,
  resize: s.resize,
  type: (bytes) => {
    keyed();
    s.type(bytes);
  },
});

export const roomTerminal = (o: RoomTerminal): Worker => {
  const safe = (text: string): string => maskText(text, o.secrets ?? []);
  /** Hooks can echo a key too: redact before the room ledger, bus and logs hear its news. */
  const tellNews: RoomSpawn['told'] = (news) => {
    if (news.kind === 'asked') return o.told({ ...news, prompt: safe(news.prompt) });
    if (news.kind === 'claimed') return o.told({ ...news, text: safe(news.text) });
    if (news.kind === 'reading') return o.told({ ...news, line: safe(news.line) });
    if (news.kind === 'refused') return o.told({ ...news, words: safe(news.words) });
    if (news.kind === 'exit') return o.told({ ...news, said: safe(news.said) });
    if (news.kind === 'session') return o.told({ ...news, id: safe(news.id) });
    if (news.kind === 'model') return o.told({ ...news, model: safe(news.model), ...(news.effort === undefined ? {} : { effort: safe(news.effort) }) });
    if (news.kind === 'meter') return o.told({ ...news, meter: meterSchema.parse(JSON.parse(safe(JSON.stringify(news.meter)))) });
    return o.told(news);
  };
  /** When this program started: a hook request older than that is another's (`hooks` below). */
  const born = Date.now();
  /** News nothing waits on. */
  const tell = (news: RoomNews): void => {
    void tellNews(news);
  };
  let reading = firstReading(Date.now());
  /** A reading is told only when the row would say something else. */
  const read = (next: Reading): void => {
    const changed = next.state !== reading.state || next.line !== reading.line;
    reading = next;
    if (changed) tell({ kind: 'reading', state: next.state, line: next.line });
  };
  /** Whether the title has said the room works since its last prompt — before any prompt, it has. */
  let titleWorked = true;
  /** Its CLI said it is out of quota and no hook has spoken since: the turn ended on it, whatever the title says — Gemini's
   *  stays "Working…" under its quota dialog (0.62.0, 2026-10-03). */
  let refusedLast = false;
  // When the program last wrote: a draft waits for its screen to go still (`draft` below).
  let wrote = Date.now();
  // When a key of yours last reached it (task row 87): a draft still waiting then is dropped (`draft` below).
  let keyed = 0;
  let look = (): void => undefined;
  /** Told from the first title of a turn, whose hook may come a little after it. */
  let hearing: NodeJS.Timeout | undefined;
  const unheard = async (): Promise<void> => {
    const said = await o.unheard?.() ?? null;
    if (said !== null && reading.hookAt === 0) tell({ kind: 'setup', said });
  };
  const listen = (title: string): void => {
    if (o.unheard === undefined || hearing !== undefined || o.titles?.working.test(title) !== true) return;
    hearing = setTimeout(() => { void unheard(); }, PTY.roomHookS * MS_PER_S);
    hearing.unref();
  };
  /** Its CLI said it is out of quota (task row 52): the turn ended on it, and the room hears the CLI's own words. */
  const refused = (words: string): void => {
    refusedLast = true;
    read(outOfQuota(reading, words, Date.now()));
    tell({ kind: 'refused', words });
  };
  /** How a hook ends a turn, where it does: its quota, or its CLI's own word that it ended (task row 87). */
  const turnEnd = (hook: Hook): void => {
    const words = refusedIn(o.refusal, hook);
    if (words !== null) refused(words);
    const ended = endedBy(hook, words);
    if (ended !== null) tell(ended);
  };
  // `screen` is the terminal's, opened below: the watch reads it only once it has moved.
  const refusals = watchRefusals(o.refusal, { view: () => screen.view() }, refused);
  const signedOut = watchSignedOut(o.signedOut, { view: () => screen.view() }, () => {
    tell({ kind: 'signed-out' });
  });
  const chosen = watchChosen(o.chosen, { view: () => screen.view() }, (c) => {
    if (c.model !== undefined) tell({ kind: 'model', model: c.model, ...(c.effort === undefined ? {} : { effort: c.effort }) });
  });
  // What it has left, looked at each time a hook speaks and whenever the file it writes moves; the model it names goes
  // through the choice watch above, which tells a model once.
  const meter = watchMeter(o.meter, {
    meter: (m) => {
      tell({ kind: 'meter', meter: m });
    },
    chosen: chosen.told,
  });
  const { pty, vt, screen, close } = openTerminal({
    ...o,
    env: () => ({ ...variablesOf(o.env), ...factsEnv(o.factsDir) }),
    onData: () => {
      wrote = Date.now();
    },
    moved: (signs) => {
      listen(signs.title);
      const next = heardSigns(reading, signs, o.titles, Date.now());
      if (next.by === 'terminal' && next.state === 'working') titleWorked = true;
      // A turn its CLI's refusal ended stays ended until a hook speaks, whatever the terminal is told.
      const held = refusedLast && next.by === 'terminal';
      // After a prompt, the title's idle is the turn's end only once the title has shown it working: the startup ✳ of a
      // CLI started on its prompt, read late on a busy machine, closed the turn before its first edit (CI, Linux).
      if (!held && (next.by !== 'terminal' || next.state !== 'idle' || titleWorked)) read(next);
      refusals.moved(reading.state);
      signedOut();
      chosen.moved();
      look();
    },
    onExit: (code, said) => {
      tell({ kind: 'exit', code, said });
    },
  });
  look = openingAnswer(o.opening, screen);
  // Let go: the program ends on its own, its last hooks answered at once — Claude Code's session end waited on an answer
  // nobody gave, until the hard kill two seconds on (task row 122) — and they are no news.
  let closing = false;
  const notOurs = (at: number): boolean => at < born || closing;
  /** A prompt: its turn begins once the room has kept its checkout — the turn's first edit lands after it — and what the
   *  room has to tell its CLI first (task row 123: where its work lands, as that changed) rides the answer. */
  const prompted = async ({ prompt, session_id: session = '' }: Extract<Hook, { hook_event_name: 'UserPromptSubmit' }>): Promise<HookContext | null> => {
    const said = await o.promptSaid?.(session) ?? null;
    if (said !== null) await tellNews({ kind: 'setup', said });
    titleWorked = false;
    refusals.asked();
    const words = await tellNews({ kind: 'asked', prompt });
    return o.tells === true && typeof words === 'string' && words !== '' ? { context: words } : null;
  };
  /** What a hook is answered: a prompt with its words, the dialog with its card, a tool call with the floor; the rest
   *  with nothing. */
  const answered = (hook: Hook, waiting: Waiting | undefined): Promise<HookAnswer | HookContext | PermissionAnswer | null> => {
    if (hook.hook_event_name === 'UserPromptSubmit') return prompted(hook);
    if (hook.hook_event_name === 'PermissionRequest') return permitted(o, hook, waiting?.signal ?? new AbortController().signal);
    return hook.hook_event_name === 'PreToolUse' ? floorAnswer(o, hook, waiting) : Promise.resolve(null);
  };
  const hooks = watchHooks(
    o.factsDir,
    async (hook, at, waiting) => {
      // A request the program before this one left in the room's folder as it closed — its session ending, on a switch
      // or a reopen — is not this one's news: the row read `unknown · its session ended` mid-switch (task row 113).
      if (notOurs(at)) return leftBehind(o, hook, waiting);
      if (isNested(hook)) return answered(hook, waiting);
      o.hooked?.();
      refusedLast = false;
      read(heardHook(reading, hook, at));
      turnEnd(hook);
      meter.look();
      if (hook.session_id !== undefined && hook.session_id !== '' && hook.hook_event_name === 'SessionStart') tell({ kind: 'session', id: hook.session_id });
      if (hook.hook_event_name === 'Stop' && hook.last_assistant_message !== undefined) tell({ kind: 'claimed', text: hook.last_assistant_message });
      if (hook.hook_event_name === 'Stop') chosen.turnEnded();
      return answered(hook, waiting);
    },
    o.calls === undefined ? 'pass' : 'judged',
    o.dialect,
  );
  const asks = watchAsks(o.factsDir, (ask, signal) => o.answerBrowser === undefined ? answerAsk(o.browser, ask, signal) : o.answerBrowser(ask, signal));
  const still = setInterval(() => {
    read(stillness(reading, Date.now()));
  }, STILL_LOOK_MS);
  still.unref();
  // A program that never started is a room whose program has ended, said the same way — once its owner can hear it.
  if (!pty.ok) {
    const why = pty.error;
    queueMicrotask(() => {
      tell({ kind: 'exit', code: null, said: why });
    });
  }
  return {
    id: o.workerId,
    capability: o.capability,
    send: () => saying(DRIVEN),
    interrupt: () => Promise.resolve(),
    // Typed once the screen is still: a CLI redraws its prompt after its turn's last hook, and a draft typed into
    // that redraw landed in the middle of it (the other session's find on Linux, 2026-09-30). A draft with no evidence
    // is the line alone: an empty paste is a paste all the same to a CLI. And a
    // draft still waiting when a key of yours comes, or a close begins, is dropped: your words are never broken by a draft.
    draft: (d) => {
      if (!vt.paste()) return false;
      const asked = Date.now();
      const walled = wallOf(o.jail.rules, o.cwd, { open: o.asYou !== undefined, ...(o.wallAsk === undefined ? {} : { ask: o.wallAsk }) }), evidence = unmarked(d.evidence, PASTE_OFF);
      // In a room in the jail, a draft's line and evidence are held to its reads (`mention-wall.ts`), once its places are asked.
      const typedOf = (): string => [walled(d.ask.replace(/\s+/gu, ' ').trim()), d.evidence === '' ? '' : `${PASTE_ON}${walled(evidence)}${PASTE_OFF}`].filter((part) => part !== '').join(' ');
      const typeWhenStill = (typed: string): void => {
        if (keyed >= asked || closing) { d.typed?.(false); return; }
        const still = Date.now() - wrote;
        if (still >= PTY.draftQuietMs || Date.now() - asked >= PTY.draftWaitMs) { screen.type(Buffer.from(typed)); d.typed?.(true); }
        else setTimeout(() => { typeWhenStill(typed); }, PTY.draftQuietMs - still);
      };
      // A key or a close while its places are asked drops it, as one while the screen settles does. With none to ask, it is
      // typed in the same tick, as before any wall.
      const waits = walled.ready(`${d.ask}\n${evidence}`);
      if (waits === null) typeWhenStill(typedOf());
      else void waits.then(() => { typeWhenStill(typedOf()); });
      return true;
    },
    close: async () => {
      closing = true;
      clearInterval(still);
      clearTimeout(hearing);
      asks.close();
      refusals.close();
      chosen.close();
      meter.close();
      await close();
      hooks.close();
    },
    screen: yours(screen, () => {
      keyed = Date.now();
    }),
  };
};
