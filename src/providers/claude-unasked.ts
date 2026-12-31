// **Whose turn a frame of the CLI's is**: the answer to a line of the person's, or a turn the CLI started itself — a command
// it left running has ended and the model speaks of it, or a timer it set has fired. Measured on 2.1.347: a command's turn
// has an `init` and words like any other, and only its result says `origin.kind: task-notification`. A line of the
// person's is named as it begins by a `command_lifecycle` frame. On 2.1.358 a timer's fire begins with one too, under an
// id Briefy never sent, and its result names no origin at all: a result is judged by whether a line of the person's began.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { OwnEnd, Spoken } from './types.js';

type Frame = {
  readonly parent_tool_use_id?: string | null | undefined;
  readonly origin?: { readonly kind: string } | string | undefined;
  readonly user_message_uuid?: string | undefined;
  readonly user_message_uuids?: readonly string[] | undefined;
  readonly result_index?: number | undefined;
};

const humanOrigin = (origin: Frame['origin']): boolean => origin === undefined || (typeof origin === 'string' ? origin : origin.kind) === 'human';
const names = (m: Frame, uuid: string | undefined): boolean => uuid !== undefined && (m.user_message_uuid === uuid || m.user_message_uuids?.includes(uuid) === true);
/** A frame that is the person's: theirs by origin, or one that names the line sent under `uuid`. */
export const forPerson = (m: Frame, uuid: string | undefined): boolean => humanOrigin(m.origin) || names(m, uuid);

const WORDS: ReadonlySet<string> = new Set(['user', 'assistant', 'stream_event']);
// A turn's start, its thinking and an empty text block show nothing: a turn of them alone leaves no row.
const TEXT: ReadonlySet<unknown> = new Set(['text', 'text_delta']), CALL: ReadonlySet<unknown> = new Set(['tool_use', 'server_tool_use']);
type Block = { readonly type?: unknown; readonly text?: unknown };
const shown = (b: Block | undefined): boolean => b !== undefined && (CALL.has(b.type) || (TEXT.has(b.type) && typeof b.text === 'string' && b.text !== ''));
/** Whether a frame shows something of a turn: words, or a call the model makes. */
const showing = (value: unknown, type: string): boolean => {
  const v = value as { readonly event?: { readonly delta?: Block; readonly content_block?: Block }; readonly message?: { readonly content?: unknown } };
  if (type === 'stream_event') return shown(v.event?.delta ?? v.event?.content_block);
  const content = type === 'assistant' ? v.message?.content : undefined;
  return Array.isArray(content) && content.some((b: Block) => shown(b));
};
/** What a steered line needs of the CLI (its `system/init` `capabilities`): a stop that cancels the lines no turn has
 *  begun (`cancel_queued`), and a `command_lifecycle` frame naming each one it cancels. */
export const STEERS = ['interrupt_cancel_queued_v1', 'msg_lifecycle_v1'];
export type Stop = { readonly cancelQueued?: boolean };
export const interruptOf = (o: Stop = {}): Readonly<Record<string, unknown>> => ({ subtype: 'interrupt', ...(o.cancelQueued === true ? { cancel_queued: true } : {}) });
// Lines that reach the CLI close together run as one turn named for the last of them; its result lists them all.
export const matchesTurn = (m: Frame, uuid: string | undefined): boolean =>
  uuid === undefined || m.user_message_uuid === undefined || m.user_message_uuid === uuid || m.user_message_uuids?.includes(uuid) === true;
/** A helper agent's partial message: its own, never the turn's. */
export const childStream = (m: Frame, type: string): boolean => type === 'stream_event' && typeof m.parent_tool_use_id === 'string';
/** `stopped`: the frame is the result of a turn of the CLI's own that a stop ended. `opens`: its first content to show. */
export type Between = { readonly stopped: boolean; readonly opens: boolean };
/** A worker needs background completions and usage too, including between its own sends. */
export type BinaryObserver = {
  readonly message: (value: unknown) => void;
  readonly ended: (cause: Error) => void;
  readonly foregroundOnly?: true;
  /** What the CLI says in a turn it started itself, between the person's lines (`unasked`). Absent: it stays in the stream. */
  readonly between?: (value: unknown, o: Between) => void;
  /** The id of a command the CLI began on its own as it begins, and null as it ends or the CLI goes (`Whose`). */
  readonly owns?: (id: string | null) => void;
};

export class Whose {
  /** `told` hears the id of a command of the CLI's own as it begins, and null as it ends. */
  constructor(private readonly told: (id: string | null) => void = () => undefined) {}
  private asked = false;
  /** A command Briefy never sent has begun, and its result has not come: the CLI's own turn is at work. */
  private foreign = false;
  /** A stop was sent while that command was at work: its result is a stop, never a failure. */
  private halted = false;
  /** The CLI's own turn has shown something: a turn is open for it, or one of the person's covered it. */
  private shown = false;
  /** The lines sent whose beginning has not been heard. */
  private readonly sent = new Set<string>();
  /** The newest result's place in the run (`result_index`). */
  private last = -1;
  /** A command of the CLI's own is at work: begun, its result not come. */
  get working(): boolean { return this.foreign; }
  /** Whether the next result ends a command of the CLI's own that a stop reached. */
  get stopped(): boolean { return this.halted; }
  /** A stop is sent: a command of the CLI's own at work now ends stopped. */
  halts(): void { this.halted ||= this.foreign; }
  /** Whether a frame of the CLI's own turn is its first to show (`showing`), in the turn itself, never a helper agent's. */
  shows(m: Frame, value: unknown, type: string): boolean {
    if (this.shown || typeof m.parent_tool_use_id === 'string' || !showing(value, type)) return false;
    return (this.shown = true);
  }
  /** A line of the person's is sent under `uuid`. */
  sends(uuid: string | undefined): void { if (uuid !== undefined) this.sent.add(uuid); }
  /** A command begins under `uuid`, with `open` the turn open for a line sent, if any: the person's where it is a line
   *  sent, never a command of the CLI's own, such as its scheduler's fire. A frame or an open turn naming no id is theirs. */
  begins(uuid: string | undefined, open: { readonly uuid?: string } | null): void {
    if (uuid === undefined || (open !== null && open.uuid === undefined) || this.sent.delete(uuid)) this.asked = true;
    else if (!this.foreign) {
      this.foreign = true;
      this.told(uuid);
    }
  }
  /** The CLI is gone: a command of its own at work has ended with it. */
  gone(): void {
    if (this.foreign) this.told(null);
    this.foreign = false;
  }
  /** A result counted as new: false for one said again, which ends no turn and is said nowhere. */
  counts(m: Frame): boolean {
    if (m.result_index === undefined) return true;
    if (this.saidAgain(m)) return false;
    this.last = m.result_index;
    return true;
  }
  /** A result whose place in the run (`result_index`) a counted result already took. */
  private saidAgain(m: Frame): boolean { return m.result_index !== undefined && m.result_index <= this.last; }
  /** **Whether this is of a turn the CLI started itself** (2026-12-15: "the command finished" came glued to the answer of
   *  the line typed after it). A word is the person's once a line of theirs has begun; a CLI that does not name beginnings
   *  (`named`) shows that only by a turn running (`turn`: its line's id, null for none). */
  unasked(m: Frame, type: string, o: { readonly turn: string | undefined | null; readonly named: boolean }): boolean {
    if (type === 'result') return this.ends(m, o);
    // A helper agent's calls go on past the turn that started it: the turn's while one runs, else heard here.
    if (typeof m.parent_tool_use_id === 'string') return o.turn === null && WORDS.has(type);
    return WORDS.has(type) && !(o.named ? this.asked : o.turn !== null);
  }
  /** Whether a result ends a turn the CLI started itself. Where lines are named as they begin, one that no line of the
   *  person's began and that names none is the CLI's own, whatever origin it names or lacks, where no line is open or a
   *  command of the CLI's own was heard begin: a timer that fired before the line was sent ends before it begins. With
   *  neither, a line open ends on it as before, so a line the CLI runs with no beginning said never hangs. One said
   *  again is left to the turn's reader, which drops it. A result whose origin says it is not the person's is the CLI's
   *  own whatever its place, and uses up none: the person's next result may carry the same `result_index`. */
  private ends(m: Frame, o: { readonly turn: string | undefined | null; readonly named: boolean }): boolean {
    const begun = this.asked, foreign = this.foreign, line = o.turn ?? undefined;
    const theirs = forPerson(m, line);
    if (theirs && this.saidAgain(m)) return false;
    this.asked = false;
    this.gone();
    this.halted = false;
    this.shown = false;
    return !theirs || (o.named && !begun && !names(m, line) && (o.turn === null || foreign) && this.counts(m));
  }
}

/** A frame that ends the turn of the line sent under `line`: its result, or a cancel before it began, which is owed none. */
export const endsLine = (m: { readonly state?: string | undefined; readonly command_uuid?: string | undefined }, type: string, line: string | undefined): boolean =>
  type === 'result' || (type === 'command_lifecycle' && m.state === 'cancelled' && line !== undefined && m.command_uuid === line);

/** Why a turn failed, in the CLI's words: its result, else its errors, else the kind of end it was. */
const failedWhy = (m: Extract<SDKMessage, { type: 'result' }>): string => {
  const why = (m.subtype === 'success' ? m.result : m.errors.join('; ')).trim();
  return why !== '' ? why : m.subtype === 'success' ? 'the CLI gave no reason' : m.subtype;
};
/** How a turn the CLI started itself ended: its words, whole; why it failed, in the CLI's own words; or that a stop ended
 *  it. A success after a stop is its words: the stop came after it had finished. Null for a frame that ends none. */
const ownEnd = (m: SDKMessage, { stopped = false }: Partial<Between> = {}): OwnEnd | null => {
  if (m.type !== 'result') return null;
  if (m.subtype === 'success' && !m.is_error) return { words: m.result.trim() };
  return stopped ? { stopped: true } : { failed: `${FAILED}${failedWhy(m)}` };
};
const FAILED = "a turn the chat's CLI started on its own failed: ";

/** **The CLI's own turns, as `Spoken` hears them.** One opens on its first content (`opens`) with `stop`, and ends once, on
 *  its result, its CLI's failure or its close. One that never opened — a line of the person's covered it, or it showed nothing before
 *  its end — is opened and ended at once where it has words or failed, and is not shown at all where it has neither. */
export const spokenTo = (listener: Spoken, stop: () => boolean): { readonly heard: (m: SDKMessage, o: Between) => void; readonly gone: (cause: Error | null) => void } => {
  let end: ((e: OwnEnd) => void) | null = null;
  const ends = (e: OwnEnd): void => { end?.(e); end = null; };
  return {
    heard: (m, { stopped, opens }) => {
      if (opens) end = listener(stop);
      const e = ownEnd(m, { stopped });
      if (e === null) return;
      if (end === null && ('failed' in e || ('words' in e && e.words !== ''))) end = listener(() => false);
      ends(e);
    },
    gone: (cause) => { ends(cause === null ? { stopped: true } : { failed: `${FAILED}${cause.message}` }); },
  };
};
