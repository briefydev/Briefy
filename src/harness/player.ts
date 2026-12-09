// **A player of project files left running** (the review of #568): `ffplay`, `afplay`, `mpv` or `vlc`, one plain
// command, every file it names a project file that runs nothing and no playlist, and no flag but a start, a length, a
// loop, a volume, no window or exit at the end. It needs a window and sound, which the jail keeps closed, so of the
// lines left running it alone starts free with no card (`tools/shell.ts leftRunning`); a player line with anything
// else — `--script=`, `-o`, `--log-file=`, `--extraintf=http`, a list file, a URL — takes the card.
import { fromItsFolder, JOINED, reachedHost, recorder, shellWords, shownFile } from './shell.js';

const PLAYERS: ReadonlySet<string> = new Set(['ffplay', 'afplay', 'mpv', 'vlc']);
/** A number: a time, a length, a count, a volume. */
const NUMBER = /^[\d.:]+$/u;
/** How much ffmpeg's players print: a level by name or number (`ffplay -h`, `-loglevel`), never a file. */
const LEVEL = /^(?:(?:repeat|level|[+-])+)?(?:quiet|panic|fatal|error|warning|info|verbose|debug|trace|-?\d+)$/u;
/** The flags a player may carry, each with what follows it, or false for nothing. What a player prints (the matrix of
 *  2026-11-30: `ffplay -ss 14 -autoexit -loglevel error talk.mp4` left running took the card for `-loglevel`) writes
 *  nothing and reads nothing past the file played. */
const FFMPEG_PLAYER: Readonly<Record<string, RegExp | false>> = { '-ss': NUMBER, '-t': NUMBER, '-autoexit': false, '-nodisp': false, '-loop': NUMBER, '-volume': NUMBER, '-loglevel': LEVEL, '-v': LEVEL, '-hide_banner': false, '-fs': false };
const FLAGS: Readonly<Record<string, Readonly<Record<string, RegExp | false>>>> = {
  ffplay: FFMPEG_PLAYER,
  mpv: { '-ss': NUMBER, '-t': NUMBER, '-autoexit': false, '-nodisp': false, '-loop': NUMBER, '-volume': NUMBER },
  vlc: { '-ss': NUMBER, '-t': NUMBER, '-autoexit': false, '-nodisp': false, '-loop': NUMBER, '-volume': NUMBER },
  afplay: { '-v': NUMBER, '-t': NUMBER },
};
/** A playlist or a list of inputs: what it names is read past the files checked here. */
const LIST = /\.(?:m3u8?|pls|xspf|cue|txt|ffconcat)$/iu;

/** The files a player line plays, or null where a word is no allowed flag, its number, or a file. */
const playedFiles = (head: string, rest: readonly string[]): readonly string[] | null => {
  const flags = FLAGS[head] ?? {};
  const files: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const word = rest[i] ?? '';
    const valued = flags[word];
    if (valued === undefined) {
      if (word.startsWith('-')) return null;
      files.push(word);
    } else if (valued !== false) {
      i += 1;
      if (!valued.test(rest[i] ?? '')) return null;
    }
  }
  return files;
};

/** Whether a line is a player's: `free` alone on project files, `card` with anything more, null for no player. A line
 *  that first moves into a folder of the project (`cd <project> && ffplay …`) is read from there (`fromItsFolder`). */
export const playerOf = async (cwd: string, line: string): Promise<'free' | 'card' | null> => {
  const { cwd: from, command } = await fromItsFolder(cwd, line);
  const [head = '', ...rest] = shellWords(command);
  if (!PLAYERS.has(head)) return null;
  if (JOINED.test(command) || recorder(command) !== undefined || reachedHost(command) !== undefined) return 'card';
  const files = playedFiles(head, rest);
  if (files === null || files.length === 0 || files.some((f) => LIST.test(f))) return 'card';
  return (await Promise.all(files.map((f) => shownFile(from, f)))).every(Boolean) ? 'free' : 'card';
};
