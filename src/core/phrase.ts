// Where a line of words may be cut and still read whole: a title on the board (`ui/work-title.ts clipPhrase`) and a
// subject Briefy writes into git (`wholeSubject`). One reading of English, so a commit and its title agree.

/** How wide a text is: in characters unless said — cells on a screen, UTF-8 bytes for a commit-msg hook. */
type Width = (text: string) => number;
const chars: Width = (text) => text.length;

/** Where a clause ends: before its mark — `,` `;` `:`, a dash, a bracket that opens an aside. */
const CLAUSE_ENDS = /(?=[,;:](?:\s|$))|(?=\s[—–-]\s)|(?=\s\()/gu;
/** A past participle a `by` phrase completes — `run by node's type stripping`, `caused by empty tags` — where that phrase
 *  starts: a cut before `by` alone left the subject "converted linkbox to strict TypeScript run" (the fourth walk,
 *  2026-11-29). The regular ones end in `ed`, never a word that only ends so (`speed`, `need`); the rest are the
 *  common irregular ones. */
const PARTICIPLE = String.raw`(?:(?!(?:need|speed|feed|seed|bleed|breed|embed|exceed|proceed|succeed|indeed)\b)\p{L}+ed|run|made|built|done|set|kept|held|read|written|driven|given|taken|shown|seen|found|sent|led|left|told|paid|put|brought|caught|thought|taught|bought|won|lost|spent|meant|sold|shut|known|grown|drawn|thrown|chosen|broken|spoken|hidden|begun)`;
/** Where a phrase ends: before the word that joins the next one on, and before the participle a `by` completes. */
const PHRASE_ENDS = new RegExp(String.raw`(?=\s(?:and|or|but|so|because|since|as|to|for|with|without|in|into|on|at|from|via|using|that|which|who|where|when|while|if|unless|until|instead|then|after|before)\s)|(?<!(?:^|\s)${PARTICIPLE})(?=\sby\s)|(?=\s${PARTICIPLE}\sby\s)`, 'giu');
/** The shortest share of the room a whole clause or phrase may take: a lone `Skeleton` out of `Skeleton: route a …`
 *  says less than its first words cut at a word. */
const LEAST = 0.5;
/** The share a first clause may take where no clause or phrase holds half the room: `add CLI test for search` out of
 *  `add CLI test for search; review failure was…`, never a lone `Root fix` out of `Root fix: a goal's …`. */
const FIRST_CLAUSE = 0.33;
/** A code span's two backticks: a cut inside one would leave it open. */
const TICKS = 2;
/** How many backticks `text` holds: an odd count before a place puts that place inside code. */
const ticksIn = (text: string): number => text.match(/`/gu)?.length ?? 0;
/** Words no phrase ends on, even one whose preposition stands last ("the repo it lands in"): the ones that join two
 *  parts or open a noun. "Add a --json flag to the list command so", cut where its "that" began, was a task's title on
 *  every surface (the fourth walk, 2026-11-29). */
const NEVER_LAST: ReadonlySet<string> = new Set(['and', 'or', 'but', 'so', 'nor', 'than', 'the', 'a', 'an', 'its', 'their', 'our', 'your', 'my']);
const hangs = (head: string): boolean => NEVER_LAST.has(head.slice(head.lastIndexOf(' ') + 1).toLowerCase());
/** The words before the last place in `ends` that leaves `text` whole enough (`least` of `cols`), fits, ends on no
 *  word that joins or opens (`NEVER_LAST`), and sits outside code. */
const lastEnd = (text: string, ends: RegExp, o: { readonly cols: number; readonly width: Width; readonly least: number }): string | null => {
  const fits = [...text.matchAll(ends)].map((m) => text.slice(0, m.index).trimEnd()).filter((head) => o.width(head) <= o.cols && o.width(head) >= o.cols * o.least && !hangs(head) && ticksIn(head) % TICKS === 0);
  return fits.at(-1) ?? null;
};

/** An aside in brackets, the first thing a writer drops from a line too long: `add a search command (find links by
 *  text in the title or url)` is `add a search command`. A call's own brackets (`list(tag)`) are not an aside. Read on a
 *  line whose spaces are single. */
const ASIDE = / \([^()]*\)/gu;
/** `text` with its bracketed asides dropped — only those wholly outside code: a bracket inside backticks is code, and
 *  dropping it misquoted the code on every surface (a guard on "if (row === undefined)" in backticks read as one on
 *  "if"; the review of the fifth walk's fixes, 2026-11-29). An aside that holds a whole code span is still an aside. */
export const withoutAsides = (text: string): string =>
  text.replace(ASIDE, (aside: string, at: number) => (ticksIn(text.slice(0, at)) % TICKS === 0 && ticksIn(aside) % TICKS === 0 ? '' : aside)).trim();

/** `text` cut as its writer would to fit `cols`: its asides dropped — all of it where that fits — then at the last clause
 *  that fits, else the last phrase, each at least half of `cols`; null where none does. **The board's title and the git
 *  subject read the same** (the fifth walk, 2026-11-29: a goal of a search and an export command was titled `add a
 *  search command (find links by text in the title or url)` on every surface, cut before its second command, and its
 *  commit read `add a search command and an export command`). */
export const phraseCut = (text: string, cols: number, width: Width = chars): string | null => {
  const bare = withoutAsides(text);
  if (width(bare) <= cols) return bare;
  return lastEnd(bare, CLAUSE_ENDS, { cols, width, least: LEAST }) ?? lastEnd(bare, PHRASE_ENDS, { cols, width, least: LEAST });
};
/** Words a whole phrase never ends on: the ones that join, point at or wait for the next word. */
const DANGLING: ReadonlySet<string> = new Set(['and', 'or', 'but', 'so', 'nor', 'to', 'for', 'with', 'without', 'in', 'into', 'on', 'onto', 'at', 'by', 'from', 'via', 'of', 'off', 'than', 'as', 'the', 'a', 'an', 'its', 'their', 'his', 'her', 'our', 'your', 'my', 'this', 'that', 'these', 'those', 'which', 'who', 'whose', 'it', 'they', 'we', 'is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'will', 'would', 'can', 'could', 'should', 'not', 'no']);
/** Marks a whole phrase never ends on. */
const OPEN_MARKS = ' ,;:—–-(/&+';

/** The words of `text` that fit in `cols`, whole; '' where not even the first does. */
const wordsIn = (text: string, cols: number, width: Width): string => {
  let cut = '';
  for (const word of text.split(' ')) {
    const next = cut === '' ? word : `${cut} ${word}`;
    if (width(next) > cols) break;
    cut = next;
  }
  return cut;
};
/** `cut` short of a bracket or a code span it left open. */
const closed = (cut: string): string => {
  const open = cut.lastIndexOf('(') > cut.lastIndexOf(')') ? cut.lastIndexOf('(') : -1;
  const shut = open > 0 ? cut.slice(0, open) : cut;
  return (shut.match(/`/gu)?.length ?? 0) % TICKS === 0 ? shut : shut.slice(0, shut.lastIndexOf('`'));
};
/** `cut` with no word left hanging and no mark at its end. */
const untrailed = (cut: string): string => {
  let whole = cut;
  for (let before = ''; before !== whole;) {
    before = whole;
    while (whole !== '' && OPEN_MARKS.includes(whole.charAt(whole.length - 1))) whole = whole.slice(0, -1);
    const space = whole.lastIndexOf(' ');
    if (space > 0 && DANGLING.has(whole.slice(space + 1).toLowerCase())) whole = whole.slice(0, space);
  }
  return whole;
};
/** The first characters of `text` that fit in `cols`, for one word too long for the room. */
const charsIn = (text: string, cols: number, width: Width): string =>
  [...new Intl.Segmenter().segment(text)].reduce((kept, { segment }) => (width(kept + segment) <= cols ? kept + segment : kept), '');

/** The whole words of `text` that fit in `cols`, with no word left hanging (`DANGLING`), no mark, bracket or code span
 *  left open; the first `cols` of one word too long for the room. */
const atWord = (text: string, cols: number, width: Width): string => {
  const cut = wordsIn(text, cols, width);
  if (cut === '') return charsIn(text, cols, width);
  const whole = untrailed(closed(cut));
  return whole === '' ? cut : whole;
};

/** **A subject Briefy writes into git is a whole short phrase** (the third walk, 2026-11-28: the user's history read
 *  `add a search command (find links by text in the title or…`, `add serve command with node:http JSON API, page and
 *  bookmark…`). It never ends in `…`: a subject is read as a headline, in `git log --oneline` and on GitHub, and a cut mark
 *  says the writer ran out of room. Cut as its writer would: its bracketed asides dropped, then at the last clause or phrase
 *  that fits, then at a first clause of a third of the room or more, last at a word with nothing left hanging. The caller keeps
 *  the whole line in the body where it was cut (`merge-way.ts landingMessage`). `cols` as `width` measures it. */
export const wholeSubject = (text: string, cols: number, width: Width = chars): string => {
  const line = text.replace(/\s+/gu, ' ').trim();
  if (width(line) <= cols) return line;
  const bare = withoutAsides(line);
  return phraseCut(line, cols, width) ?? lastEnd(bare, CLAUSE_ENDS, { cols, width, least: FIRST_CLAUSE }) ?? atWord(bare, cols, width);
};
