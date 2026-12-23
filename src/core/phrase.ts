// How a line of words is said in less room: a title on the board (`ui/work-title.ts`) and a subject Briefy writes into
// git. One reading, so a commit and its title agree. The words left out can turn the rest round — a condition, an
// exception — and no code can tell which do, so every cut is marked `…` and none is placed by what the words mean.

/** How wide a text is: in characters unless said — cells on a screen, UTF-8 bytes for a commit-msg hook. */
type Width = (text: string) => number;
const chars: Width = (text) => text.length;
/** A subject's width as a commit-msg hook may count it: its UTF-8 bytes, which a shell's `${#subject}` counts where no
 *  UTF-8 locale is set — a daemon started with none — and never fewer than its columns. */
export const hookWidth: Width = (text) => Buffer.byteLength(text);

const CUT = '…';
/** A code span's two backticks: a cut inside one would leave it open. */
const TICKS = 2;
/** Whether `text` ends outside code. */
const outsideCode = (text: string): boolean => (text.match(/`/gu)?.length ?? 0) % TICKS === 0;

/** An aside in brackets. A call's own brackets (`list(tag)`) are not one. */
const ASIDE = / \([^()]*\)/gu;
/** `text` without its bracketed asides, the first thing to go from a line too long. Only those wholly outside code: a
 *  bracket inside backticks is code. */
export const withoutAsides = (text: string): string =>
  text.replace(ASIDE, (aside: string, at: number) => (outsideCode(text.slice(0, at)) && outsideCode(aside) ? '' : aside));

/** Marks that say nothing before a `…`. */
const OPEN_MARKS = ` .,;:—–-(/&+${CUT}`;
const untrailed = (cut: string): string => {
  let end = cut.length;
  while (end > 0 && OPEN_MARKS.includes(cut.charAt(end - 1))) end -= 1;
  return cut.slice(0, end);
};

/** The words of `text` that fit in `cols`, whole; '' where not even the first does. */
const wordsIn = (text: string, cols: number, width: Width): string => {
  let cut = '';
  for (const word of text.split(' ')) {
    const next = cut === '' ? word : `${cut} ${word}`;
    if (width(untrailed(next)) > cols) break;
    cut = next;
  }
  return cut;
};
/** The first characters of `text` that fit in `cols`, for one word too long for the room. */
const charsIn = (text: string, cols: number, width: Width): string => {
  let cut = '';
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (width(cut + segment) > cols) break;
    cut += segment;
  }
  return cut;
};
/** **`text` on one line in at most `cols`, never read as the whole where it is not**: all of it where it fits; else without
 *  its asides, or as many whole words of that as fit, never ending inside code — and one `…` at the end, whatever was left
 *  out. As many as fit, not as many as make a phrase: "Skip the migration step in CI" reads complete, "…in CI unless the
 *  schema…" does not. The caller keeps the whole line within reach, a commit's in its body. */
export const shortened = (text: string, cols: number, width: Width = chars): string => {
  const line = text.replace(/\s+/gu, ' ').trim();
  if (width(line) <= cols) return line;
  const bare = withoutAsides(line);
  const room = cols - width(CUT);
  const words = wordsIn(bare, room, width);
  const closed = outsideCode(words) ? words : words.slice(0, words.lastIndexOf('`'));
  return `${untrailed(closed) || untrailed(words) || charsIn(bare, room, width)}${CUT}`;
};
