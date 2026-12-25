// Which pipeline a heredoc's opener stands in, and where the command it opens in begins. No policy here — `shell-line.ts`
// decides whose line a body is from what this hands it (R6: split out of `shell-line.ts` at its line limit). Read from the
// scan, so what the shell reads as one command — a line continued past its newline, a group closed before the opener —
// is one command here.
import { leadingAtMost, scan, spliced, type Scanned } from './shell-scan.js';

type Heredoc = Scanned['heredocs'][number];

/** Where one pipeline ends and the next begins. */
export const PIPELINES = /&&|\|\||;|(?<![<>|])&(?![>&])/u;
/** Where one stage of a pipeline ends. */
export const STAGES = /\|&?/u;
/** A backslash that ends a line, not itself escaped: the shell deletes the two, and `x\\⏎` is a backslash, then a newline. */
export const CONTINUED = /(?<!\\)((?:\\\\)*)\\\r?\n/gu;

/** The stages of the pipeline a heredoc opens in, which of them holds the opener, and whether where its command begins
 *  was read for certain. */
export type Pipeline = { readonly stages: readonly string[]; readonly opener: number; readonly sure: boolean };

/** **The pipeline a heredoc opens in**: `bash <<'EOF'`, `cat <<'EOF' | sh` — the pipeline only, since a body is its
 *  opener's stdin and goes nowhere else. Read over the whole line, `node --version && cat > s.sh <<'EOF'` made a script
 *  written for bash node's (R20 review of `6e291ce`). Cut where the scan sees code, so a `;` or a `|` inside a quote
 *  cuts nothing; begun where the command begins, not where its physical line does (R20 review of `fa17312`); and each
 *  stage read with its continuations deleted, as the shell deletes them. */
export const pipelineOfOpening = (command: string, h: Heredoc): Pipeline => {
  const { code } = scan(command);
  const lead = commandStart(code, code.lastIndexOf('\n', h.at) + 1, h.at);
  const ends = code.slice(h.rest, h.line).search(AFTER_ENDS);
  const tail = ends < 0 ? h.line : h.rest + ends;
  const [text = '', masked = ''] = [command, code].map((whole) => `${whole.slice(lead.start, h.at)} ${whole.slice(h.rest, tail)}`);
  const stages = cutWhereCode(text, masked, STAGE_CUT).map((stage) => stage.replace(CONTINUED, '$1'));
  return { stages, opener: [...code.slice(lead.start, h.at).matchAll(STAGE_CUT)].length, sure: lead.sure };
};
/** What ends the opener's pipeline after it: a list separator, or a group or a substitution opening one of its own. */
const AFTER_ENDS = new RegExp(`${PIPELINES.source}|[(\\x60]`, 'u');
const STAGE_CUT = new RegExp(STAGES.source, 'gu');
/** Every list separator and group mark before an opener. */
const LEADS = new RegExp(`${PIPELINES.source}|[()\\x60]`, 'gu');

/** A command's start as the walk back from an opener has it, and the groups still open around it. */
type Start = { readonly start: number; readonly sure: boolean };
type Open = Start & { readonly tick: boolean };

/** **Where the command an opener stands in begins** on its logical line — `code` has an escaped newline blanked already:
 *  past the last list separator, or inside the last group still open at the opener. A group closed before it — `$(:)`, a
 *  pair of backticks — is a word of that command, not the start of one: read as a start, `tee s.sh `` cat <<'EOF' |
 *  python3` left `cat` bare in front of the writer (R20 review of `fa17312`). Not `sure` inside backticks, or past a `)`
 *  whose `(` is not on the line: what stands in front of it there is unread. */
const commandStart = (code: string, from: number, to: number): Start => {
  const open: Open[] = [];
  let at: Start = { start: from, sure: true };
  for (const m of code.slice(from, to).matchAll(LEADS)) at = past(open, at, m[0], from + m.index + m[0].length);
  return at;
};
const past = (open: Open[], at: Start, token: string, end: number): Start => {
  if (token === ')' || (token === '`' && open.at(-1)?.tick === true)) return open.pop() ?? { start: at.start, sure: false };
  if (token !== '(' && token !== '`') return { start: end, sure: true };
  open.push({ ...at, tick: token === '`' });
  return { start: end, sure: token === '(' };
};

/** `text` cut wherever `code` — the same text with its quotes and bodies blanked — matches `cut`. */
const cutWhereCode = (text: string, code: string, cut: RegExp): readonly string[] => {
  const cuts = [...[...code.matchAll(cut)].map((m) => [m.index, m.index + m[0].length] as const), [text.length, text.length] as const];
  return cuts.map(([end], i) => text.slice(cuts[i - 1]?.[1] ?? 0, end));
};

/** **Each stage with the bodies its own openers take.** A body stands under the line its opener is on, so a line cut
 *  where the shell cuts leaves it in the line's **last** stage: `cat <<'EOF' > notes.md && curl … | bash⏎./run.sh⏎EOF`
 *  read `./run.sh` as the script bash was handed, and the pipe as a download (R20 review of `4fcaf2f`). Each body is
 *  moved to the stage its opener stands in and blanked, its length kept, where it stood. `starts`/`ends` are the
 *  stages' offsets in `text`. */
export const stagesWithBodies = (text: string, starts: readonly number[], ends: readonly number[]): readonly string[] => {
  const moved = new Map<number, string[]>();
  const left = new Map<number, (readonly [number, number])[]>();
  const stageOf = (at: number): number => leadingAtMost(starts.length, (i) => starts[i] ?? 0, at) - 1;
  const add = <T>(into: Map<number, T[]>, at: number, item: T): void => {
    const items = into.get(at) ?? [];
    items.push(item);
    into.set(at, items);
  };
  for (const h of scan(text).heredocs) {
    const [home, stands] = [stageOf(h.at), stageOf(h.body)];
    if (home === stands) continue;
    add(moved, home, text.slice(h.body, h.end));
    add(left, stands, [h.body - (starts[stands] ?? 0), h.end - (starts[stands] ?? 0)] as const);
  }
  const stage = (start: number, i: number): string => text.slice(start, ends[i]);
  if (moved.size === 0) return starts.map(stage);
  return starts.map((start, i) => `${spliced(stage(start, i), left.get(i) ?? [], (from, to) => ' '.repeat(to - from))}${(moved.get(i) ?? []).join('')}`);
};
