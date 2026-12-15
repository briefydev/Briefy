// **Whose turn a frame of the CLI's is**: the answer to a line of the person's, or a turn the CLI started itself — a command
// it left running has ended, and the model speaks of it. Measured on 2.1.347 (2026-12-15): such a turn has an `init` and
// words like any other, and only its result says `origin.kind: task-notification`; a line of the person's is named as it
// begins by a `command_lifecycle` frame.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

type Frame = {
  readonly parent_tool_use_id?: string | null | undefined;
  readonly origin?: { readonly kind: string } | string | undefined;
  readonly user_message_uuid?: string | undefined;
  readonly user_message_uuids?: readonly string[] | undefined;
};

const humanOrigin = (origin: Frame['origin']): boolean => origin === undefined || (typeof origin === 'string' ? origin : origin.kind) === 'human';
const names = (m: Frame, uuid: string | undefined): boolean => uuid !== undefined && (m.user_message_uuid === uuid || m.user_message_uuids?.includes(uuid) === true);
/** A frame that is the person's: theirs by origin, or one that names the line sent under `uuid`. */
export const forPerson = (m: Frame, uuid: string | undefined): boolean => humanOrigin(m.origin) || names(m, uuid);

const WORDS: ReadonlySet<string> = new Set(['user', 'assistant', 'stream_event']);

export class Whose {
  private asked = false;
  /** A line of the person's begins. */
  begins(): void { this.asked = true; }
  /** **Whether this is of a turn the CLI started itself** (2026-12-15: "the command finished" came glued to the answer of
   *  the line typed after it). A word is the person's once a line of theirs has begun; a CLI that does not name beginnings
   *  (`named`) shows that only by a turn running (`turn`: its line's id, null for none). */
  unasked(m: Frame, type: string, o: { readonly turn: string | undefined | null; readonly named: boolean }): boolean {
    if (type === 'result') {
      this.asked = false;
      return !forPerson(m, o.turn ?? undefined);
    }
    // A helper agent's calls go on past the turn that started it: the turn's while one runs, else heard here.
    if (typeof m.parent_tool_use_id === 'string') return o.turn === null && WORDS.has(type);
    return WORDS.has(type) && !(o.named ? this.asked : o.turn !== null);
  }
}

/** The words of a turn the CLI started itself, whole at its end; null for a frame that ends none, or ends one in no words. */
export const spokenWords = (m: SDKMessage): string | null => {
  const words = m.type === 'result' && m.subtype === 'success' && !m.is_error ? m.result.trim() : '';
  return words === '' ? null : words;
};
