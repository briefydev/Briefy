// The repo's own notes for its agents, as the chat is told them (task row 95). Claude Code puts a repo's CLAUDE.md in
// front of its model before the first word, and Codex its AGENTS.md; Briefy's chat was told none of them. It went
// looking with `read_file`, 6,000 characters a call with the middle cut out, and the reply windows and the draft it
// was asked about (a 67 KB CLAUDE.md, lines 649-763) were in the cut every time.
import { join, relative } from 'node:path';
import { ownPart, regularText, RULES_FILES } from './rules-files.js';

/** At most this much of the notes, all files together, goes into the prefix (about 25k tokens): past it a file is cut at
 *  a line and says where `read_file` goes on. */
const NOTES_CHARS = 100_000;

export type RepoNote = {
  readonly name: string;
  readonly text: string;
  /** The file's lines, and the first one left out where it was cut to fit. */
  readonly lines: number;
  readonly cutAt?: number;
};

/** Whole lines of `text` within `room` characters: how many fit. */
const fitting = (lines: readonly string[], room: number): number => {
  let used = 0;
  let n = 0;
  for (const line of lines) {
    used += line.length + 1;
    if (used > room) break;
    n += 1;
  }
  return n;
};

/** Each rules file holding text of the developer's own, at the repo's root and then in the folder Briefy was opened
 *  in where that is below it (as both CLIs read them, root first) — Briefy's managed section taken out (`ownPart`), a
 *  link never followed, one text once whatever names it is kept under — within `room` characters in all. A file is
 *  named from the root. */
export const repoNotes = (root: string, cwd: string = root, room: number = NOTES_CHARS): readonly RepoNote[] => {
  const seen = new Set<string>();
  let left = room;
  const files = [...new Set([root, cwd])].flatMap((dir) => RULES_FILES.map((name) => join(dir, name)));
  return files.flatMap((file): RepoNote[] => {
    const name = relative(root, file);
    const raw = regularText(file);
    const text = raw === null ? '' : ownPart(raw);
    if (text === '' || seen.has(text) || left <= 0) return [];
    seen.add(text);
    const lines = text.split('\n');
    const kept = fitting(lines, left);
    if (kept === lines.length) {
      left -= text.length + 1;
      return [{ name, text, lines: lines.length }];
    }
    // A file cut to fit is the last one told: the room is spent.
    left = 0;
    return [{ name, text: lines.slice(0, kept).join('\n'), lines: lines.length, cutAt: kept + 1 }];
  });
};
