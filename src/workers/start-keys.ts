// The keys a session's CLI is given before its own start was heard: those that answer a question, and no line of text.

/** What a terminal sends that types nothing: a report, an arrow or another named key. */
const SEQUENCE = /\x1b(?:\[[\d:;<=>?]*[ -/]*[@-~]|O[@-~])/gu;
/** A key told by its number, as a program can have its terminal do: letters and Enter come this way too. */
const NUMBERED = /\x1b\[(\d+)(?::[\d:]*)?(?:;[\d:;]*)?u/gu;
const ENTER = 13, KEYPAD_ENTER = 57_414, SPACE = 32;
/** From here on a number stands for a key that types nothing. */
const NAMED = 57_344;
/** Keys that take back what was typed. */
const TAKES_BACK = /[\x08\x15\x17\x7f]/u;
const plain = (text: string): string => text
  .replaceAll(NUMBERED, (_all, code: string) => { const key = Number(code); return key === KEYPAD_ENTER ? '\r' : key === ENTER || (key >= SPACE && key < NAMED) ? String.fromCodePoint(key) : ''; })
  .replaceAll(SEQUENCE, '');

/** One question is answered by one of its letters, by Enter, or by both. Whatever else was typed before, these reach it, so text
 *  is kept and Enter alone goes. `sent`: an Enter went, so what comes next may be a line for the CLI. */
export const answerKeys = (answers: string): { readonly takes: (bytes: Uint8Array) => boolean; readonly sent: () => boolean } => {
  let sent = false;
  return {
    sent: () => sent,
    takes: (bytes) => {
      const text = plain(Buffer.from(bytes).toString('utf8')), typed = text.replaceAll(/\p{Cc}/gu, '');
      if (TAKES_BACK.test(text) || typed.length > 1 || !answers.includes(typed)) return false;
      sent ||= /[\r\n]/u.test(text);
      return true;
    },
  };
};
