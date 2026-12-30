// One goal's conversation with a model: what is said to it, and its next move, which is a call of the one tool it has.
// The call's result is the next thing said, so a whole goal is one turn of the model's session and only what is new
// goes out each time.
import { z } from 'zod';
import { onAbort } from '../core/abort.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { toJsonSchema } from '../core/schema.js';
import type { Dispatch, Image, ManagedTool, Provider, StreamEvent, ToolAnswer } from '../providers/types.js';

/** `prompt`: all the session is told beside the messages. `shape`: what a move is. */
export type GoalTool<A> = { readonly prompt: string; readonly description: string; readonly shape: z.ZodType<A> };
export type GoalSaid = { readonly text: string; readonly pictures?: readonly Image[] };
/** `history`: whether the model still has all that was said; left out where nobody can tell. */
type GoalReply<A> = { readonly move: A; readonly history?: 'whole' | 'shortened' };
/** `over`: the conversation has ended, and nothing more can be said. */
type Unsaid = { readonly why: string; readonly over: boolean };
/** An answer belongs to the message last said: one to an earlier message is dropped, never given as the answer to this. */
export type GoalTalk<A> = { readonly say: (said: GoalSaid, ms?: number) => Promise<Result<GoalReply<A>, Unsaid>>; readonly signal: () => AbortSignal };

const MOVE_TOOL = 'next';
const RULE = `Each message to you starts with its number. Answer every message with one call of the tool "${MOVE_TOOL}", with that number in "message" and your answer in "answer". The result of the call is the next message. Say nothing outside the call.`;
const ENDED = 'the goal’s conversation has ended';
const NO_CALL = 'the model answered in words and sent no move';
/** How long a conversation's end waits for the model to stop and say what it used. */
const END_MS = 2000;
/** Turns in a row that end without a move before the conversation is given up: each is a paid answer. */
const WORDY = 2;
/** Room for one move; a session that holds its own cap reads none. */
const MOST_OUT = 16_000;

export type TalkDeps<A> = {
  readonly tool: GoalTool<A>;
  readonly model: string;
  /** Opens the session on this prompt with these tools alone. */
  readonly open: (o: { readonly prefix: string; readonly tools: readonly ManagedTool[]; readonly dispatch: Dispatch }) => Provider;
  /** The end of each turn of the session, which carries its usage; null for one that ended without saying any. */
  readonly book: (end: StreamEvent | null) => void;
  /** The user's stop. */
  readonly signal?: AbortSignal | undefined;
};

type Waiting<A> = { readonly n: number; readonly said: GoalSaid; /** The model has it. */ given: boolean; /** Its one answer without the right shape came. */ unread: boolean; readonly settle: (r: Result<GoalReply<A>, Unsaid>) => void };
const numbered = ({ n, said }: Pick<Waiting<unknown>, 'n' | 'said'>): string => `Message ${String(n)}.\n${said.text}`;
const failureOf = (last: StreamEvent | null): string | null => last === null ? 'the model’s session ended without an answer' : last.type === 'error' ? last.message : null;
/** The end of a turn that failed or was stopped without its usage, on what it said on the way. A request `cut` before it
 *  ended used more than was said, so the count is marked as not whole. */
const withUsage = (end: StreamEvent | null, said: StreamEvent['usageObservation'], o: { readonly cut: boolean }): StreamEvent | null =>
  end?.type !== 'error' || end.usageObservation !== undefined || said === undefined || said.usage === null ? end
    : { ...end, usageObservation: o.cut ? { ...said, usage: { ...said.usage, cacheKnown: false } } : said };
const saysUsage = (e: StreamEvent): boolean => e.type === 'done' || (e.type === 'error' && e.usageObservation !== undefined && e.usageObservation.usage !== null);

type Input<A> = z.ZodObject<{ message: z.ZodNumber; answer: z.ZodType<A> }>;
const inputOf = <A>(tool: GoalTool<A>): Input<A> => z.object({ message: z.number().int(), answer: tool.shape });
/** What a session of this tool is opened on. It is the same for every goal, so a session can be open before there is one. */
export const openingOf = <A>(tool: GoalTool<A>): { readonly prefix: string; readonly tools: readonly ManagedTool[] } => {
  const input = inputOf(tool);
  return { prefix: `${tool.prompt}\n\n${RULE}`, tools: [{ name: MOVE_TOOL, description: tool.description, inputSchema: toJsonSchema(input), shape: input.shape, alwaysLoaded: true, longAnswers: true }] };
};

/** `close`: settles once the model has stopped and its usage is booked. `gone`: once its program has ended too, which a
 *  goal's result does not wait for. */
export type Closing = { readonly close: () => Promise<void>; readonly gone: () => Promise<void> };
export const goalTalk = <A>(d: TalkDeps<A>): GoalTalk<A> & Closing => {
  const input = inputOf(d.tool), { prefix, tools } = openingOf(d.tool);
  const stop = new AbortController(), late = new AbortController();
  let serial = 0, wordy = 0, over: string | null = null, closing: Promise<void> | null = null;
  let waiting: Waiting<A> | null = null, running: Promise<void> | null = null;
  /** The model's call that waits for the next message. */
  let held: ((answer: ToolAnswer) => void) | null = null;

  const settle = (r: Result<GoalReply<A>, Unsaid>): void => {
    const was = waiting;
    waiting = null;
    was?.settle(r);
  };
  const release = (answer: ToolAnswer): boolean => {
    const was = held;
    held = null;
    was?.(answer);
    return was !== null;
  };
  const end = (why: string): void => {
    over ??= why;
    settle(err({ why: over, over: true }));
  };
  const messageFor = (w: Waiting<A>): ToolAnswer => {
    w.given = true;
    return { ...ok(numbered(w)), ...(w.said.pictures === undefined ? {} : { pictures: w.said.pictures }) };
  };
  /** The call waits for the next message; one the model's side gave up on waits no more. */
  const hold = (signal: AbortSignal | undefined): Promise<ToolAnswer> => new Promise((resolve) => {
    const answer = (a: ToolAnswer): void => { unlisten(); resolve(a); };
    const unlisten = onAbort(signal, () => {
      if (held === answer) held = null;
      resolve(err(ENDED));
    });
    held = answer;
  });
  const wrongShape = (w: Waiting<A>, error: z.ZodError, signal: AbortSignal | undefined): ToolAnswer | Promise<ToolAnswer> => {
    const why = `the answer does not have the tool's shape: ${z.prettifyError(error)}`;
    if (!w.unread) {
      w.unread = true;
      return err(`${why}\nNothing ran. Answer message ${String(w.n)} again.`);
    }
    settle(err({ why, over: false }));
    return hold(signal);
  };
  const dispatch: Dispatch = async (_name, given, signal) => {
    if (over !== null) return err(over);
    if (held !== null) return err('Only the first call of an answer counts. This one was not used.');
    // Its message was given up on, or never was: nothing it says is used, and it waits for the next.
    if (waiting === null) return hold(signal);
    if (!waiting.given) return messageFor(waiting);
    const answer = input.safeParse(given), n = z.object({ message: z.number() }).safeParse(given);
    if (n.success && n.data.message !== waiting.n) return err(`That answers message ${String(n.data.message)} and was not used. Answer message ${String(waiting.n)}.`);
    if (!answer.success) return wrongShape(waiting, answer.error, signal);
    wordy = 0;
    settle(ok({ move: answer.data.answer }));
    return hold(signal);
  };
  const session = d.open({ prefix, tools, dispatch });
  let shut: Promise<void> | null = null;
  const shutSession = (): Promise<void> => shut ??= tryCatch(() => session.close()).then(() => undefined);

  const turn = async (w: Waiting<A>): Promise<void> => {
    w.given = true;
    const ended: { by: StreamEvent | null; said: StreamEvent['usageObservation'] } = { by: null, said: undefined };
    const pictures = w.said.pictures ?? [];
    const read = await tryCatch(async () => {
      for await (const event of session.stream({ model: d.model, prefix, tools: [], maxOutputTokens: MOST_OUT, messages: [{ role: 'user', content: numbered(w), ...(pictures.length === 0 ? {} : { images: pictures }) }] }, late.signal)) {
        ended.said = event.usageObservation ?? ended.said;
        if (event.type === 'done' || event.type === 'error') ended.by = event;
      }
    });
    // With its call open, the model had ended every answer it began.
    const last = withUsage(ended.by, ended.said, { cut: held === null });
    d.book(last !== null && saysUsage(last) ? last : null);
    const failed = read.ok ? failureOf(ended.by) : read.error.message;
    release(err(ENDED));
    if (failed !== null) end(failed);
  };
  const start = (w: Waiting<A>): void => {
    running = turn(w).then(() => {
      running = null;
      if (waiting === null) return;
      // Said while the model was still busy with an earlier message, and that turn is over: this is the next one's.
      if (!waiting.given) { start(waiting); return; }
      wordy += 1;
      if (wordy < WORDY) settle(err({ why: NO_CALL, over: false }));
      else end(NO_CALL);
    });
  };

  const close = (): Promise<void> => closing ??= (async () => {
    stop.abort();
    end(ENDED);
    if (running !== null) {
      // A session closed under a turn waits for no more of it.
      const cut = (): void => { late.abort(); void shutSession(); };
      const timer = setTimeout(cut, session.finish === undefined ? 0 : END_MS);
      // Asked to stop before its call is answered, or it would go on to one more answer.
      void tryCatch(async () => { await session.finish?.(); });
      await running;
      clearTimeout(timer);
    }
    void shutSession();
  })();
  if (d.signal !== undefined) onAbort(d.signal, () => { void close(); });

  return {
    signal: () => stop.signal, close, gone: async () => { await close(); await shutSession(); },
    say: (said, ms) => new Promise((resolve) => {
      if (over !== null) { resolve(err({ why: over, over: true })); return; }
      serial += 1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const mine: Waiting<A> = { n: serial, said, given: false, unread: false, settle: (r) => { clearTimeout(timer); resolve(r); } };
      waiting = mine;
      if (ms !== undefined) timer = setTimeout(() => { if (waiting === mine) settle(err({ why: `the model did not answer within ${String(ms)} ms`, over: false })); }, Math.max(0, ms));
      if (held !== null) release(messageFor(mine));
      else if (running === null) start(mine);
    }),
  };
};
