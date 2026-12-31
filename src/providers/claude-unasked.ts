// **Whose turn a frame of the CLI's is**: the answer to a line of the person's, or a turn the CLI started itself — a command
// it left running has ended and the model speaks of it, or a timer it set has fired. Measured on 2.1.347: a command's turn
// has an `init` and words like any other, and only its result says `origin.kind: task-notification`. A line of the
// person's is named as it begins by a `command_lifecycle` frame. On 2.1.358 a timer's fire begins with one too, under an
// id Briefy never sent, and its result names no origin at all: a result is judged by whether a line of the person's began.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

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

export class Whose {
  private asked = false;
  /** A command Briefy never sent has begun, and its result has not come: the CLI's own turn is at work. */
  private foreign = false;
  /** The lines sent whose beginning has not been heard. */
  private readonly sent = new Set<string>();
  /** The newest result's place in the run (`result_index`). */
  private last = -1;
  /** A line of the person's is sent under `uuid`. */
  sends(uuid: string | undefined): void { if (uuid !== undefined) this.sent.add(uuid); }
  /** A command begins under `uuid`, with `open` the turn open for a line sent, if any: the person's where it is a line
   *  sent, never a command of the CLI's own, such as its scheduler's fire. A frame or an open turn naming no id is theirs. */
  begins(uuid: string | undefined, open: { readonly uuid?: string } | null): void {
    if (uuid === undefined || (open !== null && open.uuid === undefined) || this.sent.delete(uuid)) this.asked = true;
    else this.foreign = true;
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
    this.foreign = false;
    return !theirs || (o.named && !begun && !names(m, line) && (o.turn === null || foreign) && this.counts(m));
  }
}

/** A frame that ends the turn of the line sent under `line`: its result, or a cancel before it began, which is owed none. */
export const endsLine = (m: { readonly state?: string | undefined; readonly command_uuid?: string | undefined }, type: string, line: string | undefined): boolean =>
  type === 'result' || (type === 'command_lifecycle' && m.state === 'cancelled' && line !== undefined && m.command_uuid === line);

/** The words of a turn the CLI started itself, whole at its end; null for a frame that ends none, or ends one in no words. */
export const spokenWords = (m: SDKMessage): string | null => {
  const words = m.type === 'result' && m.subtype === 'success' && !m.is_error ? m.result.trim() : '';
  return words === '' ? null : words;
};
