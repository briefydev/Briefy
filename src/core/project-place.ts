// Where Briefy starts a project for you, and what it calls it (the owner, 2026-11-29: "if someone directly drop it some
// files and give instructions it should edit it and save it locally"). Films and Reels go beside iMovie's library, in
// `~/Movies/Briefy/<Project>`; everything else in `~/Briefy/<Project>`. Inside, a dropped file has its place by what it
// is: video in `Footage/`, sound in `Music/`, anything else in `Sources/` — the folders the video skills read.
//
// Pure, for both ends of the wire: the daemon makes the folder and the client says where it is, and both say it in the
// words Finder shows (`Movies › Briefy › Spring Sale`), never the machine's own path, which names its owner.
import { extname, join } from 'node:path';
import { FROM_HOME, underHome } from './repo.js';

/** The two places projects are made in, as home's own names. */
const ROOTS = { film: ['Movies', 'Briefy'], work: ['Briefy'] } as const;
type ProjectKind = keyof typeof ROOTS;

/** The folder of projects of a kind, under this home. */
const projectsRoot = (home: string, kind: ProjectKind): string => join(home, ...ROOTS[kind]);

/** Both folders of projects: each holds many projects and is never one itself (`refuse-init.ts`). */
export const projectRoots = (home: string): readonly string[] => [projectsRoot(home, 'film'), projectsRoot(home, 'work')];

/** `Movies › Briefy › Spring Sale`: a folder under home as Finder names it; a folder elsewhere as it is. */
export const finderWords = (path: string, home: string): string => {
  const named = underHome(path, home);
  return named.startsWith(FROM_HOME) ? named.slice(FROM_HOME.length).split('/').join(' › ') : named;
};

export type FileKind = 'video' | 'audio' | 'picture' | 'other';
const EXTENSIONS: Readonly<Record<Exclude<FileKind, 'other'>, ReadonlySet<string>>> = {
  video: new Set(['mov', 'mp4', 'm4v', 'avi', 'mkv', 'webm', 'mts', 'm2ts', '3gp', 'mpg', 'mpeg', 'wmv', 'flv', 'mxf', 'hevc', 'braw', 'r3d']),
  audio: new Set(['mp3', 'wav', 'aif', 'aiff', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'caf', 'wma']),
  picture: new Set(['png', 'jpg', 'jpeg', 'heic', 'heif', 'gif', 'webp', 'tif', 'tiff', 'bmp', 'dng', 'raw', 'psd', 'svg']),
};

/** What a file is, by its name's extension. */
export const kindOf = (name: string): FileKind => {
  const ext = extname(name).slice(1).toLowerCase();
  return ext === '' ? 'other' : ((['video', 'audio', 'picture'] as const).find((k) => EXTENSIONS[k].has(ext)) ?? 'other');
};

/** The project folder a kind of file is copied into. */
export const FOLDER_OF: Readonly<Record<FileKind, string>> = { video: 'Footage', audio: 'Music', picture: 'Sources', other: 'Sources' };
/** The word a card counts each kind in: `3 clips`, `1 track`. */
export const NOUN_OF: Readonly<Record<FileKind, string>> = { video: 'clip', audio: 'track', picture: 'picture', other: 'file' };

/** Words that ask for a film, a Reel or a video: such a request is a film's project even with no clip dropped yet. */
const FILM = /\b(?:films?|reels?|videos?|movies?|clips?|footage|trailers?|vlogs?|montages?|tiktoks?|youtube)\b/iu;
/** The words of a line with its mentions and paths left out: a file's place is never part of a name. */
const prose = (text: string): string => text.split(/\s+/u).filter((t) => !t.startsWith('@') && !t.includes('/')).join(' ');

/** A film's project when a dropped file is video or the words ask for one; a project of work otherwise. */
const projectKindOf = (words: string, files: readonly string[]): ProjectKind =>
  files.some((f) => kindOf(f) === 'video') || FILM.test(prose(words)) ? 'film' : 'work';

/** The grammar and the asking, which name nothing: `make a reel for our spring sale` is named by `spring sale`. */
const FILLER: ReadonlySet<string> = new Set(['a', 'an', 'the', 'my', 'our', 'your', 'their', 'his', 'her', 'its', 'this', 'that', 'these', 'those', 'some', 'all', 'me', 'us', 'it', 'them', 'i', 'we', 'you', 'please', 'can', 'could', 'would', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'by', 'with', 'from', 'into', 'out', 'up', 'using', 'use', 'make', 'makes', 'making', 'create', 'build', 'cut', 'edit', 'turn', 'put', 'do', 'write', 'draft', 'prepare', 'produce', 'render', 'give', 'help', 'need', 'want', 'update', 'fix', 'change', 'add', 'convert', 'check', 'tidy', 'clean', 'finish', 'polish', 'review', 'sort', 'plan', 'summarise', 'summarize', 'translate', 'organise', 'organize', 'new', 'project', 'second', 'seconds', 'minute', 'minutes', 'long', 'short', 'quick', 'files', 'file', 'clips', 'clip', 'photos', 'pictures']);
/** What the work is, when nothing else names it: `Reel 2026-11-29`. */
const GENERIC: ReadonlySet<string> = new Set(['film', 'films', 'reel', 'reels', 'video', 'videos', 'movie', 'movies', 'trailer', 'montage', 'vlog', 'slideshow', 'deck', 'presentation', 'spreadsheet', 'workbook', 'report', 'document']);
/** The words after these name what the work is for: `for our spring sale`, `called Spring Sale`. */
const PURPOSE = /\b(?:for|about|called|named)\s(.+)$/iu;
const NAME_WORDS = 3;
/** The longest a folder name made from words may be: Finder's column shows about this much. */
const NAME_CHARS = 40;

/** Each word as a name holds it: a possessive is the plain word (`Bakery's` → `Bakery`, `bakers'` → `bakers`). */
const wordsOf = (text: string): readonly string[] =>
  prose(text).toLowerCase().replace(/[^\p{L}\p{N}'’]+/gu, ' ').split(' ').map((w) => w.replace(/['’]s?$/u, '')).filter((w) => w !== '' && !/^\d+$/u.test(w));

const titled = (words: readonly string[]): string => words.map((w) => `${w.charAt(0).toUpperCase()}${w.slice(1)}`).join(' ');

/** `2026-11-29`, on this machine's calendar: a name that sorts in Finder. */
const DAY_DIGITS = 2;
const dayOf = (at: number): string => {
  const d = new Date(at);
  const two = (n: number): string => String(n).padStart(DAY_DIGITS, '0');
  return `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/** A name proposed from the request in plain words: what it is for, else what it is, else its kind and the day. */
const proposedName = (words: string, kind: ProjectKind, at: number): string => {
  const line = words.split('\n')[0] ?? '';
  const purpose = PURPOSE.exec(prose(line))?.[1] ?? '';
  const named = wordsOf(purpose).filter((w) => !FILLER.has(w) && !GENERIC.has(w));
  const content = wordsOf(line).filter((w) => !FILLER.has(w));
  const picked = (named.length > 0 ? named : content.filter((w) => !GENERIC.has(w))).slice(0, NAME_WORDS);
  if (picked.length > 0) return folderName(titled(picked));
  const what = content.find((w) => GENERIC.has(w)) ?? (kind === 'film' ? 'film' : 'project');
  return `${titled([what.replace(/s$/u, '')])} ${dayOf(at)}`;
};

/** The project a request asks for, before anything is made: its kind, its folder of projects, and its proposed name —
 *  read the same way by the card that offers it and the birth that makes it. `words[0]` is the line that asked. */
export const projectFor = (words: readonly string[], files: readonly string[], o: { readonly home: string; readonly at: number }): { readonly kind: ProjectKind; readonly root: string; readonly name: string } => {
  const kind = projectKindOf(words.join('\n'), files);
  return { kind, root: projectsRoot(o.home, kind), name: proposedName(words[0] ?? '', kind, o.at) };
};

/** A name as a folder can hold it: no slash or colon, nothing unseen, no leading dot, whole words up to the cap. */
export const folderName = (said: string): string => {
  const plain = said.replace(/[/\\:]+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/gu, ' ').trim().replace(/^\.+/u, '');
  if (plain.length <= NAME_CHARS) return plain;
  const cut = plain.slice(0, NAME_CHARS);
  return cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut;
};
