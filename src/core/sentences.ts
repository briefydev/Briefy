// Whole sentences, said once, in words a person reads.
//
// A worker's prose reaches the runner as stream deltas — "I", "'ll start by loo", "king at the repo struct" —
// and every surface that showed them re-joined them its own way, or did not: the worker screen drew one sentence
// as four rows cut mid-word (the owner, 2026-09-02). The runner gathers deltas here and says whole sentences once.
// `plainly` is the other half of the same job: an error the operating system wrote is not a sentence either.
//
// **A cut is only where the worker put one** (the drive's row 8). It used to say the buffer whenever the buffer
// happened to *end* in `.!?:` — a bet on where the vendor's delta stopped, not on where the sentence did. A delta
// that ended at `**Note:` said `**Note:` and opened the next one at `** I deliberately do **not** pin…`; one that
// stopped inside a line of code cut `(id) => store.remove(id)` out of the middle of it. What proves a sentence
// ended is the whitespace after its stop, or a line break. A buffer that merely stops proves nothing, and what is
// left is said the moment the worker does anything else and at the end of its turn (`legs.ts`).
//
// **What is said concatenates back to what was written.** Each chunk carries the boundary that ended it, so the
// client putting consecutive chunks back into one note (`live-worker.ts`) never guesses at a space or a line
// break, and never inserts one the worker did not write.
// The look back is taken only where a blank follows (row 41): taken at every place, a run of closing quotes is read
// again from each — linear on this runtime by its own shortcut, and on none other.
const BOUNDARY = /(?=\s)(?<=[.!?:](?:["')\]`]+)?)\s+|\n+/gu;

/** Where the last boundary in the buffer ends — `0` where it holds none. */
const lastBoundary = (text: string): number => {
  let end = 0;
  for (const m of text.matchAll(BOUNDARY)) end = m.index + m[0].length;
  return end;
};

/** The head cut at every boundary, each chunk keeping the one that ended it. A chunk of pure whitespace is
 *  nothing said — it can only be a buffer that opened with a line break. */
const chunksOf = (head: string): readonly string[] => {
  const out: string[] = [];
  let from = 0;
  for (const m of head.matchAll(BOUNDARY)) {
    const end = m.index + m[0].length;
    out.push(head.slice(from, end));
    from = end;
  }
  if (from < head.length) out.push(head.slice(from));
  return out.filter((s) => s.trim() !== '');
};

/** The prose complete so far, and the tail still being typed. A chunk ends at a sentence stop with whitespace
 *  after it, or at a line break; a buffer past `max` with no boundary anywhere in it is said as it stands, and
 *  the word it stops in the middle of is finished by the chunk after it. */
export const completeSentences = (buffer: string, max: number): { readonly done: readonly string[]; readonly rest: string } => {
  const end = lastBoundary(buffer);
  const cut = end === 0 && buffer.length >= max ? buffer.length : end;
  return { done: chunksOf(buffer.slice(0, cut)), rest: buffer.slice(cut) };
};

/** Two things said one after the other, with the boundary the sentence buffer trimmed away put back: a
 *  consumer that glued whole sentences end to end saw `tests.I will` and never found a sentence end again
 *  (R20 review of the worker screen). The bus carries whole sentences, never mid-word deltas, so a missing
 *  space is always a trimmed boundary; a side that carries its own space is left alone. */
export const joinSaid = (before: string, after: string): string => (before === '' || after === '' || /\s$/u.test(before) || /^\s/u.test(after) ? `${before}${after}` : `${before} ${after}`);

/** What a stretch of thought is about, from its summary as it is written (`Thought for 6s · Checking the budget`): its
 *  first closed `**heading**`, else its first finished line — or, once it has ended, its first line as it stands. ''
 *  while nothing says it yet. */
const HEADING = /\*\*([^*\n]+)\*\*/u;
export const headingOf = (text: string, { ended }: { readonly ended: boolean }): string => {
  const bold = HEADING.exec(text)?.[1]?.trim() ?? '';
  if (bold !== '') return bold;
  const said = text.trimStart();
  const end = said.indexOf('\n');
  return (end >= 0 ? said.slice(0, end) : ended ? said : '').trim();
};

/** An error as a person reads it, not as the machine wrote it. Node puts its own words at both ends of a file
 *  error — `ENOENT: no such file or directory, scandir '/Users/you/Desktop/f2'` — and both ends are noise: the
 *  code says the same thing as the sentence beside it, and the syscall's path is the one already named in front
 *  of it. The owner read that whole string in a toast and asked what it meant (R17, 2026-09-08). */
const ERRNO = /^[A-Z][A-Z0-9]{2,}:\s*/u;
const SYSCALL = /,\s*[a-z]+ '[^']*'\s*$/u;
export const plainly = (error: string): string => error.replace(ERRNO, '').replace(SYSCALL, '').trim();

/** What a command-line tool said, in one line — git's own reason, never the command echoed back at the person.
 *  Node's `execFile` error is `Command failed: git -C … config --local --get user.name\nfatal: --local can only
 *  be used inside a git repository\n`: the first line is the command, the reason is on the `fatal:` line, and a
 *  task row that printed the whole thing cut off at "Command…" (the owner, 2026-09-15). `tool` names who did
 *  not say why — `gh` as readily as `git`. */
const REASON = /^(?:fatal|error|warning):\s*(\S.*)$/mu;
const COMMAND = /^Command failed:[^\n]*\n?/u;
export const gitSaid = (message: string, tool = 'git'): string => {
  const reason = REASON.exec(message)?.[1]?.trim() ?? '';
  if (reason !== '') return reason;
  const rest = message.replace(COMMAND, '').trim().split('\n')[0]?.trim() ?? '';
  return rest === '' ? `${tool} did not say why` : rest;
};
