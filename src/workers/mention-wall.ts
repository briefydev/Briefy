// Words a CLI outside the jail is sent are held to the same reads as its file tools: a mention of a file those keep is left
// as plain words. It errs on that side.
import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Channel } from '../core/channel.js';
import type { Setup } from './claude-arguments.js';
import { jailSpecOf, linesOf, sharedOf, type Jail, type JailRules } from './jail.js';

/** A character a CLI reads as part of a path's last word: a mention never ends just before one, nor before a `/`. */
const GOES_ON = /[A-Za-z0-9_/]/u;
/** The longest path a system takes: a longer candidate is broken unread. */
const MOST = 4096;
/** How far after an `@` is read: past the longest path, with its quotes. */
const WINDOW = MOST + '""'.length;
/** Why a path cannot be attached by anyone: such a path is judged as spelled. */
const ABSENT = new Set(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ELOOP']);
/** What one text may cost, in characters judged as spelled and in lookups on the disk: past either, every `@` left is
 *  broken unread, so a stranger's text cannot hold the daemon. Briefs, diffs and mail stay far under both. */
const SPELLED = 262_144, LOOKUPS = 2048;
/** The characters a reader may take for an `@`, with the forms it may normalise to one. */
const ATS = /[@\uFF20\uFE6B]/gu;
/** A control or format character that is not a space: a run that holds one is left as plain words. */
const HIDDEN = /(?!\s)[\p{Cc}\p{Cf}]/u;

type Look = (path: string) => string;
type Ask = (path: string) => Promise<unknown>;

/** **A place is opened on the daemon's one thread only once it has answered.** Under Bun a real path opens the place, and
 *  an automounted `/home` or a folder behind a privacy prompt holds that call until someone answers (`core/same-path.ts`).
 *  So before words are walled, each place they name is asked once, off the thread and with a time limit; one that does
 *  not answer in time is never asked again, and a mention of a place not known to answer is broken unread. */
const ANSWER_MS = 1500, ASKED_AT_ONCE = 4, STILL_ASKED_MOST = 4, KNOWN_MOST = 4096;
const answered = new Set<string>(), unanswering = new Set<string>();
/** Asks that ran past their limit and still wait in the thread pool: past a few, no place is asked. */
let stillAsked = 0;
const beyond = (at: string): boolean => { for (let p = at; ; p = dirname(p)) { if (unanswering.has(p)) return true; if (dirname(p) === p) return false; } };
const askOne = async (at: string, ask: Ask, until: number): Promise<void> => {
  if (answered.has(at) || beyond(at) || stillAsked >= STILL_ASKED_MOST || Date.now() >= until) return;
  // One that answers late, as a question the user answers after the limit, is opened from then on.
  const state = { late: false, settled: false };
  const asked = ask(at).then(() => true, () => true).finally(() => { state.settled = true; if (state.late) { stillAsked -= 1; unanswering.delete(at); answered.add(at); } });
  const intime = await Promise.race([asked, new Promise<false>((done) => { setTimeout(() => { done(false); }, until - Date.now()).unref(); })]);
  if (answered.size >= KNOWN_MOST) answered.clear();
  if (intime || state.settled) answered.add(at);
  else { state.late = true; stillAsked += 1; unanswering.add(at); }
};
/** Where in the words the person's own typing is: its `@`s are theirs to make. */
type Spared = { readonly from: number; readonly to: number };
/** One text's judging: its answers kept, and what it may still spend. */
type Judging = { readonly reads: (path: string) => boolean; readonly look: Look; readonly cwd: string; readonly home: string; readonly known: Map<string, boolean>; spelled: number; lookups: number };
const spent = (j: Judging): boolean => j.spelled > SPELLED || j.lookups > LOOKUPS;

/** The path a mention names, from home or the folder the words are read in. */
const placed = (named: string, j: Judging): string => {
  if (named === '~' || named.startsWith('~/')) return join(j.home, named.slice(1));
  return isAbsolute(named) ? resolve(named) : resolve(j.cwd, named);
};
/** Whether a path is there as the disk has it and readable: one that cannot be looked up for another reason is not. */
const onDisk = (j: Judging, path: string): boolean => {
  const was = j.known.get(path);
  if (was !== undefined) return was;
  j.lookups += 1;
  let ok: boolean;
  try { ok = j.reads(j.look(path)); } catch (cause) { ok = cause instanceof Error && 'code' in cause && ABSENT.has(String(cause.code)); }
  j.known.set(path, ok);
  return ok;
};
/** What may follow an `@`: its quoted path, and the run up to the next space, in each form it is judged in. */
const candidates = (rest: string): readonly string[] => {
  const run = /^\S*/u.exec(rest)?.[0] ?? '';
  const close = rest.indexOf('"', 1), line = rest.indexOf('\n');
  const quoted = rest.startsWith('"') ? [rest.slice(1, close === -1 ? (line === -1 ? rest.length : line) : close)] : [];
  const raw = [...quoted, run].flatMap((c) => [c, c.trim()]);
  return [...new Set([...raw, ...raw.map((c) => c.normalize('NFC')), ...raw.map((c) => c.normalize('NFKC'))])].filter((c) => c !== '');
};
/** The beginnings of a candidate that are judged with it: before any character that does not go on a word. */
const beginnings = (named: string): readonly string[] => {
  const out: string[] = [named];
  for (let end = named.length - 1; end > 0; end -= 1) if (!GOES_ON.test(named[end] ?? '')) out.push(named.slice(0, end));
  return out;
};
/** Whether one candidate, or a beginning of it, names a path the rules keep: as spelled first, then on the disk. */
const keeps = (j: Judging, named: string): boolean => {
  if (named.length > MOST || HIDDEN.test(named)) return true;
  const paths = beginnings(named).map((b) => placed(b, j));
  j.spelled += paths.reduce((sum, p) => sum + p.length, 0);
  if (spent(j) || paths.some((p) => !j.reads(p))) return true;
  return paths.some((p) => spent(j) || !onDisk(j, p));
};

/** `disk: 'none'`: judged as spelled alone, every path taken as absent, nothing asked. `ask` and `ms` are a test's seam. */
type WallOptions = { readonly look?: Look; readonly ask?: Ask; readonly ms?: number; readonly disk?: 'none' };
/** A wall: the words walled now, and `ready`, which asks the places they name first, so that what answers is judged. */
export type Wall = ((words: string, spare?: Spared) => string) & { readonly ready: (words: string) => Promise<void> };
const NONE: Look = () => { throw Object.assign(new Error('not looked up'), { code: 'ENOENT' }); };

/** The places a text's mentions name, as the wall would judge them, up to what one text may cost. */
const placesIn = (words: string, j: Judging): readonly string[] => {
  const out = new Set<string>();
  for (const m of words.matchAll(ATS)) {
    const at = m.index + m[0].length;
    const named = candidates(words.slice(at, at + WINDOW)).filter((c) => c.length <= MOST && !HIDDEN.test(c));
    for (const b of named.flatMap(beginnings)) { out.add(placed(b, j)); if (out.size >= LOOKUPS) return [...out]; }
  }
  return [...out];
};

export const walledMentions = (rules: Pick<JailRules, 'reads'>, cwd: string, home: string = homedir(), o: WallOptions = {}): Wall => {
  const opened = o.disk === 'none' ? (): boolean => true : (path: string): boolean => answered.has(path);
  const judging = (): Judging => ({ reads: (path) => opened(path) && rules.reads(path), look: o.disk === 'none' ? NONE : (o.look ?? realpathSync), cwd, home, known: new Map(), spelled: 0, lookups: 0 });
  const ready = async (words: string): Promise<void> => {
    if (o.disk === 'none') return;
    const places = placesIn(words, judging()).filter((p) => !answered.has(p)), until = Date.now() + (o.ms ?? ANSWER_MS);
    for (let i = 0; i < places.length; i += ASKED_AT_ONCE) await Promise.all(places.slice(i, i + ASKED_AT_ONCE).map((p) => askOne(p, o.ask ?? realpath, until)));
  };
  return Object.assign((words: string, spare?: Spared) => walledNow(judging(), words, spare), { ready });
};

/** The words with each `@` broken whose path the rules keep from a reader in `cwd`: a space after it, which no reader
 *  takes for a mention. */
const walledNow = (j: Judging, words: string, spare?: Spared): string => {
  let out = '', from = 0;
  for (const m of words.matchAll(ATS)) {
    const at = m.index + m[0].length;
    if (spare !== undefined && m.index >= spare.from && m.index < spare.to) continue;
    if (!spent(j) && !candidates(words.slice(at, at + WINDOW)).some((named) => keeps(j, named))) continue;
    out += `${words.slice(from, at)} `;
    from = at;
  }
  return out + words.slice(from);
};

/** A message's words walled but for the line the person typed in them, where it is found there whole: all of them where it
 *  is not. */
export const walledBut = (walled: (words: string, spare?: Spared) => string, words: string, typed: string | undefined): string => {
  const at = typed === undefined || typed === '' ? -1 : words.lastIndexOf(typed);
  return at === -1 || typed === undefined ? walled(words) : walled(words, { from: at, to: at + typed.length });
};

/** Words with no `marker` left in them: all that is typed inside a paste is judged inside it. */
export const unmarked = (words: string, marker: string): string => {
  const out: string[] = [];
  for (const c of words) {
    out.push(c);
    if (out.length >= marker.length && out.slice(-marker.length).join('') === marker) out.length -= marker.length;
  }
  return out.join('');
};

/** The places words name, asked ahead of a wall that cannot wait for them (a room's first prompt, read as it opens). */
export const askedFor = (words: string | null | undefined, cwd: string): Promise<void> => (words === null || words === undefined ? Promise.resolve() : walledMentions({ reads: () => true }, cwd).ready(words));

/** The wall for a session: none for one that runs as the user, outside every jail. */
export const wallOf = (rules: JailRules, cwd: string, o: { readonly open: boolean; readonly ask?: Ask }): Wall => (o.open ? Object.assign((words: string) => words, { ready: () => Promise.resolve() }) : walledMentions(rules, cwd, homedir(), o.ask === undefined ? {} : { ask: o.ask }));

/** An input channel for that CLI whose every message's words are walled as they are pushed: in order, each once the places
 *  it names have answered or run out of time, so the turn that reads it waits for that and no more. */
export const walledInbox = (inbox: Channel<SDKUserMessage>, walled: Wall): Channel<SDKUserMessage> => {
  let last = Promise.resolve();
  const then = (step: () => Promise<void> | void): void => { last = last.then(step, step); };
  return {
    [Symbol.asyncIterator]: () => inbox[Symbol.asyncIterator](),
    push: (m) => { then(async () => {
      const said = m.message.content;
      await walled.ready(typeof said === 'string' ? said : said.map((block) => (block.type === 'text' ? block.text : '')).join('\n'));
      inbox.push({ ...m, message: { role: 'user', content: typeof said === 'string' ? walled(said) : said.map((block) => (block.type === 'text' ? { ...block, text: walled(block.text) } : block)) } });
    }); },
    close: () => { then(() => { inbox.close(); }); },
  };
};

// The second layer: what no worker reads, as paths, given to such a CLI as its own deny rules, so its own reads that no
// hook of Briefy's sees are held to the same lines.
/** The secrets hidden, as written and as the disk has them, less any that holds or lies in a folder a room shares, which
 *  `jailRules` opens again: every one, and all below it, is a path `jailRules(s).reads` refuses. */
export const closedPaths = (jail: Jail): readonly string[] => {
  const s = jailSpecOf(jail);
  if (s === null) return [];
  const { hidden, secrets, line } = linesOf(s), shared = sharedOf(s, hidden, secrets, line);
  const meets = (p: string): boolean => shared.some((d) => d === p || d.startsWith(`${p}${sep}`) || p.startsWith(`${d}${sep}`));
  return [...new Set([...hidden, ...secrets])].filter((p) => !meets(p));
};

/** A path as a pattern that matches it alone, escaped as the CLI escapes a path into a rule of its own (its folder
 *  rules, `escapeGlobs`): `\\ [ ] ( ) | + ^ $ *`. It leaves `?` as a pattern for any one character, so a path with one,
 *  a line break or a trailing space is given no rule: a wider rule could take away what the jail allows. The first layer
 *  still holds such a path. */
const patternOf = (path: string): string | null => {
  if (/[?\n\r]|\s$/u.test(path)) return null;
  return path.replaceAll('\\', '\\\\').replace(/[[\]()|+^$*]/gu, (c) => `\\${c}`);
};
/** A rule's words as its settings hold them: the CLI reads `\\`, `\\(` and `\\)` in them as the character itself. */
const ruleOf = (content: string): string => `Read(${content.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')})`;
/** Those paths as the CLI's deny rules for reads: each, and all below it (`//` names a path from the root). */
/** On Linux a process's own files under `/proc`, and the names that lead there, as `jail-paths.ts ownProcess` closes them:
 *  a character class and `*` are the CLI's own pattern syntax. */
const OWN_PROCESS_RULES = ['/proc/self', '/proc/thread-self', '/proc/[0-9]*', '/dev/fd'].flatMap((p) => [ruleOf(`/${p}`), ruleOf(`/${p}/**`)]);
export const closedRules = (jail: Jail, platform: NodeJS.Platform = process.platform): readonly string[] => [
  ...closedPaths(jail).flatMap((p) => { const pattern = patternOf(p); return pattern === null ? [] : [ruleOf(`/${pattern}`), ruleOf(`/${pattern}/**`)]; }),
  ...(platform === 'linux' ? OWN_PROCESS_RULES : []),
];
/** Those paths as the CLI's deny rules for reads, each and all below it (`//` names a path from the root), added to the
 *  rules handed on; none for a session that runs as the user. */
export const withClosed = (rules: Setup['rules'], jail: Jail, o: { readonly open: boolean }): Setup['rules'] => {
  const closed = o.open ? [] : closedRules(jail);
  if (closed.length === 0) return rules;
  return { deny: [...(rules?.deny ?? []), ...closed], ask: rules?.ask ?? [], allow: rules?.allow ?? [] };
};
