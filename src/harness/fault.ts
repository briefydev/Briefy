// **Every error in one shape** (task row 117, the owner 2026-10-10: "the error ui ux doesn't seem to be the best"):
// what failed, why in plain words, and what to do now — said by the code that made the error (`core/fault.ts`), which
// knows what happened, and carried beside its words on the event. This is how a screen says it: a task's failure under
// its number, with the task's own step. The raw words stay where they were written (the store, the logs), so every
// reader of them — `causeOf`, the offline resend, the stats — reads what it always read.
//
// Words that came with no fault are said as they came: their head, then the rest, with the step to take where the
// words name one. A few shapes the store has shown are still read here, until the code that makes them says its own.
import { homedir } from 'node:os';
import { paths } from '../core/paths.js';
import type { Fault } from '../core/fault.js';
import { offline } from '../workers/reach.js';
import { COMMANDS, commandNamed, requiredArgs } from '../core/commands.js';
import { KEYS } from '../providers/keys.js';

type Fix = Fault['fix'];
type Said = Omit<Fault, 'fix'>;

/** The task a failure ended, where the words came from a task: a step can then name it (`/report 3`). */
type Taught = (m: RegExpExecArray, task: string | null) => Said;

/** The words a bug is said with — the daemon's (`serve.ts`) and the client's own (`engine/survive.ts`) — and the log
 *  each one's stack is in. */
export const BUG = { daemon: 'handler threw', client: 'client threw' } as const;
const BUG_LOG: Readonly<Record<string, string>> = { [BUG.daemon]: paths.log, [BUG.client]: paths.clientLog };
const bug = (m: RegExpExecArray): Said => ({
  what: m[1] === BUG.client ? 'Briefy hit a bug and kept going' : 'Briefy hit a bug',
  why: sentence(m[2] ?? ''),
  next: `Details in \`${(BUG_LOG[m[1] ?? ''] ?? paths.log).replace(homedir(), '~')}\``,
});

/** The shapes the store has shown whose makers do not say their own fault yet, first match wins. */
const TAUGHT: readonly (readonly [RegExp, Taught])[] = [
  [new RegExp(`^(${BUG.daemon}|${BUG.client}): ([\\s\\S]+)$`, 'u'), bug],
  [/^push failed: '([^']+)' does not appear to be a git repository/u, (m) => ({ what: 'Couldn’t push the branch', why: `This repo has no remote named ${m[1] ?? 'origin'}.`, next: `\`git remote add ${m[1] ?? 'origin'} <url>\`, then try again` })],
  [/^gh pr create failed[^:]*: ([\s\S]+)$/u, (m) => (offline(m[1] ?? '') ? { what: 'Couldn’t open the pull request', why: 'GitHub could not be reached.', next: 'It goes again by itself once you’re back online' } : { what: 'Couldn’t open the pull request', why: sentence(m[1] ?? ''), next: '`gh auth status` says whether gh is signed in' })],
  [/^verifier: ([\s\S]+)$/u, (m, task) => ({ what: 'The work didn’t pass its checks', why: sentence(m[1] ?? ''), next: task === null ? '' : `/report ${task} says what failed` })],
  [/hit your (?:\w+ )?limit · resets (.+)$/u, (m) => ({ what: 'You’ve hit your plan’s limit', why: `It resets ${m[1] ?? 'soon'}.`, next: 'Pick another model with /model, or wait for the reset' })],
];

/** The marks a line wears for a machine and not for a person: the refusal's word, a path's id (`codex-thread: …`). */
const MACHINE_LEAD = /^(?:rejected: |[a-z]+-[a-z]+: )/u;
/** A failure a task ended with, as the corner says it (`engine/say.ts attentionLine`). */
const TASK_LEAD = /^#(\w+) failed (?:—|·) ([\s\S]+)$/u;
/** **A task's failure in the one set of words** every surface reads (design #286, slice 3): the chat's card, the
 *  corner's and the composer's fix all read this line, so one failure is said the same way wherever it stands. A task
 *  that failed without a word is still `#7 failed`, never an empty card. */
export const taskFailed = (taskId: string, message: string): string => (message.trim() === '' ? `#${taskId} failed` : `#${taskId} failed · ${message}`);
/** Where a title ends: a dash, a semicolon, or a colon early in the line — whichever comes first; a line too long to
 *  be a title splits at its first colon wherever it is (`could not open <url>: spawn xdg-open ENOENT`). */
const HEADS = [' — ', '; '] as const;
const COLON = ': ';
const COLON_BY = 48;
const TITLE_MOST = 60;
/** A command of Briefy's in a step, with the task, the goal or the vendor it takes: `/resume 3`, `/merge g1`, `/key openai`
 *  — a goal's id was not read (the first-time walk, 2026-11-28: "task #12 belongs to goal g1 … /merge g1 (or /diff 12 …)"
 *  put `/diff 12` in the composer, `/merge` alone being short of its id) — bare `/key` only
 *  says each key (S206). A path (`/Users/…`) is not one. `/settings chat keep|move` is said whole (2026-11-28): bare, it
 *  opens the dialog, and a card that named the word offered that instead. A kept line's id is `m17` (`rules.ts memoryRef`):
 *  `/forget m17` is read whole, as `/forget 17` was. */
const COMMAND = new RegExp(`(?<=^|\\s)\\/[a-z]+(?= |,|$)(?: [#m]?\\d+| g\\d+\\b| chat (?:keep|move)(?=[ ,.)]|$)| (?:${KEYS.flatMap((k) => k.words).join('|')})(?=[ ,.)]|$))?`, 'gu');
const NAMES: ReadonlySet<string> = new Set(COMMANDS.map((c) => c.name));
/** The commands a step names, in its order: what a row's right margin offers (`ui/forms.ts`). */
export const stepCommands = (next: string): readonly string[] => [...next.matchAll(COMMAND)].map((m) => m[0]).filter((said) => NAMES.has(said.split(' ')[0] ?? ''));
/** A clause that is a step to take: one of Briefy's commands, a key, code it opens on, or a verb of doing. */
const STEP_LEAD = /^(?:`|\^[A-Z]|ctrl\+|(?:run|type|press|try|open|sign|add|use|pick|say|start|check)\b)/iu;
const isStep = (clause: string): boolean => STEP_LEAD.test(clause.trim()) || stepCommands(clause).length > 0;
const CLAUSES = /; | · /u;

const capital = (text: string): string => (text === '' ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`);
/** One line, capitalised and closed: a reason reads as a sentence. */
const sentence = (text: string): string => {
  const line = capital(text.replace(/\s+/gu, ' ').trim());
  return line === '' || /[.!?)]$/u.test(line) ? line : `${line}.`;
};

/** The title and the rest, where the words first split: a dash, a semicolon, or a colon early in the line. */
const headOf = (text: string): { readonly head: string; readonly rest: string } => {
  const colon = text.indexOf(COLON);
  const marks = [...HEADS.map((mark) => ({ mark, at: text.indexOf(mark) })), { mark: COLON, at: colon <= COLON_BY || text.length > TITLE_MOST ? colon : -1 }].filter((m) => m.at > 0);
  const first = marks.reduce<(typeof marks)[number] | null>((best, m) => (best === null || m.at < best.at ? m : best), null);
  return first === null ? { head: text, rest: '' } : { head: text.slice(0, first.at), rest: text.slice(first.at + first.mark.length) };
};

/** The rest as a reason and a step: the last clause, where it is one to take. */
const restOf = (rest: string): Pick<Said, 'why' | 'next'> => {
  const clauses = rest.split(CLAUSES);
  const last = clauses.at(-1) ?? '';
  if (!isStep(last)) return { why: rest === '' ? '' : sentence(rest), next: '' };
  const why = clauses.slice(0, -1).join(' · ');
  return { why: why === '' ? '' : sentence(why), next: capital(last.trim()) };
};

/** Words nobody taught: the head as the title, the rest as the reason and the step. */
const plain = (text: string): Said => {
  const { head, rest } = headOf(text.replace(/\s+/gu, ' ').trim());
  return { what: capital(head), ...restOf(rest) };
};

const read = (text: string, task: string | null): Said => {
  for (const [shape, taught] of TAUGHT) {
    const m = shape.exec(text);
    if (m !== null) return taught(m, task);
  }
  return plain(text);
};

/** A step's code, when the step opens on it: `` `git init` here ``. */
const CODE_LEAD = /^`([^`]+)`/u;
/** A step nothing exact can be sent for: a part you fill in, or a program that wants your own terminal. */
const NOT_SENT = /<\w[\w -]*>|\bin (?:a|your own) terminal\b/u;
const complete = (said: string): boolean => {
  const [name = '', ...args] = said.split(' ');
  const command = commandNamed(name);
  return command !== null && requiredArgs(command).length <= args.length;
};

/** **What resolves a fault, exactly** (task row 118): read off its step — the code it opens on as a shell line, or the
 *  first of Briefy's commands it names with all that command takes (`/switch 3` wants a model too). */
const fixOf = (next: string): Fix => {
  const code = CODE_LEAD.exec(next)?.[1];
  if (code !== undefined) return NOT_SENT.test(next) ? null : { line: `!${code}` };
  const command = stepCommands(next).find(complete);
  return command === undefined ? null : { line: command };
};

/** **An error in the one shape** a screen draws it in, and what resolves it where that is known: the fault its maker
 *  said it in (`made`), else its words as they came. A task's failure is said under its number either way. */
export const faultOf = (message: string, made?: Fault): Fault => {
  const text = message.replace(MACHINE_LEAD, '').trim();
  const lead = TASK_LEAD.exec(text);
  if (lead === null && made !== undefined) return made;
  const said = lead === null ? read(text, null) : onTask(lead[1] ?? '', made ?? (lead[2] ?? '').replace(MACHINE_LEAD, ''));
  return { ...said, fix: fixOf(said.next) };
};

/** The task is the title; what stopped it opens the reason, so the title stays short enough to read at a glance. A
 *  failure its maker says may go through next time is taken up again with the task's own `/resume`. */
const onTask = (task: string, inner: Fault | string): Said => {
  const { what, why, next } = typeof inner === 'string' ? read(inner, task) : inner;
  const step = typeof inner !== 'string' && inner.fix !== null && 'again' in inner.fix ? `/resume ${task} takes it up again` : next;
  return { what: `#${task} failed`, why: [sentence(what), why].filter((part) => part !== '').join(' '), next: step };
};
