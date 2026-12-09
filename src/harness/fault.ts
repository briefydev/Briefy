// **Every error in one shape** (task row 117, the owner 2026-10-10: "the error ui ux doesn't seem to be the best"):
// what failed, why in plain words, and what to do now — read off the words the harness, a vendor or git wrote, the
// way `cause.ts` reads an ending into one word. The raw words stay where they were written (the store, the logs), so
// every reader of them — `causeOf`, the offline resend, the stats — reads what it always read; this is only how a
// screen says them.
//
// The owner's store held the shapes taught here: `…: The operation was aborted.`, `Codex Exec exited with code 1:
// Reading prompt from stdin...`, `worker threw: aborted`, `worker returned no report or checkpoint`. A shape nobody
// has taught it yet is said as it came: its head, then the rest, with the step to take where the words name one.
import { homedir } from 'node:os';
import { paths } from '../core/paths.js';
import { offline } from '../workers/reach.js';
import { NO_REPORT } from '../workers/report.js';
import { COMMANDS, commandNamed, requiredArgs } from '../core/commands.js';
import { KEYS, spentResetIn, spentSaid } from '../providers/keys.js';

export type Fault = {
  /** What failed, as a title: `Couldn't push the branch`. */
  readonly what: string;
  /** Why, in a plain sentence; '' where the title says it all. */
  readonly why: string;
  /** What to do now — a command, a key, a step; '' where there is nothing to do. */
  readonly next: string;
  /** What resolves it, exactly, where the step names that (task row 118): the composer offers it as its suggestion. */
  readonly fix: Fix;
};

/** A line to send — one of Briefy's commands with all it takes, or a shell command as `!cmd`, which the daemon runs in
 *  your folder — or your own line again; null where nothing exact is known (a `<url>` to fill, your own terminal). */
type Fix = { readonly line: string } | { readonly again: true } | null;
type Said = Omit<Fault, 'fix'>;

/** The task a failure ended, where the words came from a task: a step can then name it (`/resume 3`). */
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

const AGAIN = 'Send it again';
const again = (task: string | null): string => (task === null ? AGAIN : `/resume ${task} takes it up again`);

/** A line of a vendor's own log, `… ERROR <where>: <what>`: the part of a program's last words that says why. */
const VENDOR_ERROR = /\bERROR [a-z_]+(?:::[a-z_]+)*: ([^\n]+)/u;
/** What a program prints on every start, before it has done anything: no reason of its own. */
const PRELUDE = 'Reading prompt from stdin';
/** Where no line says ERROR, the program's own first lines are the why, one to a line: a card folds what runs past its
 *  rows behind `+N ▸` (`fault-card.ts`), and the store keeps every line. */
const vendorWhy = (rest: string | undefined, code: string): string => {
  const said = VENDOR_ERROR.exec(rest ?? '')?.[1]?.trim();
  if (said !== undefined && said !== '') return `${capital(said)}.`;
  const own = (rest ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith(PRELUDE));
  return own.length === 0 ? `Its program quit with code ${code} before it answered.` : [`Its program quit with code ${code}:`, ...own].join('\n');
};

/** The shapes the store and the code have shown, first match wins. */
const TAUGHT: readonly (readonly [RegExp, Taught])[] = [
  [new RegExp(`^(${BUG.daemon}|${BUG.client}): ([\\s\\S]+)$`, 'u'), bug],
  // A plan's usage spent, whatever it rides in on — a disconnect, a program's exit (S206): one sentence, never a login,
  // and its reset where the words name one.
  ...KEYS.flatMap((k): (readonly [RegExp, Taught])[] => (k.plan.spent === undefined ? [] : [[k.plan.spent.words, (m) => spentSaid(k, spentResetIn(m.input))]])),
  // The runtime's own words for a request our clock ended, exactly: `Operation timed out` is ssh's and git's.
  [/(?:^|: )The operation (?:was aborted due to timeout|timed out)\.?$/u, (_, task) => ({ what: 'The model took too long', why: 'No answer came in time, so Briefy stopped waiting.', next: again(task) })],
  [/(?:^|: )The operation was aborted\.?$/u, (_, task) => ({ what: 'The answer stopped early', why: 'The request was closed before the model finished.', next: again(task) })],
  [/session ended$/u, (_, task) => ({ what: 'The model’s session ended', why: 'Its program closed before it answered.', next: again(task) })],
  [/^(\S+) Exec exited with code (\d+)(?:: ([\s\S]*))?$/u, (m, task) => ({ what: `${m[1] ?? 'The agent'} stopped`, why: vendorWhy(m[3], m[2] ?? '?'), next: task === null ? `${AGAIN}, or pick another model with /model` : `/resume ${task}, or /switch ${task} to another model` })],
  [/^worker threw: ([\s\S]+)$/u, (m, task) => ({ what: 'The agent’s program stopped', why: `It quit in the middle of the task (${m[1] ?? ''}).`, next: again(task) })],
  [new RegExp(`^${NO_REPORT}$`, 'u'), (_, task) => ({ what: 'The agent stopped without a report', why: 'It never said what it did, so its work could not be checked.', next: again(task) })],
  [/^push failed: '([^']+)' does not appear to be a git repository/u, (m) => ({ what: 'Couldn’t push the branch', why: `This repo has no remote named ${m[1] ?? 'origin'}.`, next: `\`git remote add ${m[1] ?? 'origin'} <url>\`, then try again` })],
  [/^gh pr create failed[^:]*: ([\s\S]+)$/u, (m) => (offline(m[1] ?? '') ? { what: 'Couldn’t open the pull request', why: 'GitHub could not be reached.', next: 'It goes again by itself once you’re back online' } : { what: 'Couldn’t open the pull request', why: sentence(m[1] ?? ''), next: '`gh auth status` says whether gh is signed in' })],
  [/^verifier: ([\s\S]+)$/u, (m, task) => ({ what: 'The work didn’t pass its checks', why: sentence(m[1] ?? ''), next: task === null ? '' : `/report ${task} says what failed` })],
  [/hit your (?:\w+ )?limit · resets (.+)$/u, (m) => ({ what: 'You’ve hit your plan’s limit', why: `It resets ${m[1] ?? 'soon'}.`, next: 'Pick another model with /model, or wait for the reset' })],
  // A model API refusing the key, in its own JSON (the owner's chat, 2026-10-14): `401 {"type":"error","error":{"type":
  // "authentication_error","message":"invalid x-api-key"},"request_id":…}` was the card's whole title.
  [/^(401|403)\b[\s\S]*?"message":\s*"([^"]+)"/u, (m) => ({ what: 'The API key was refused', why: `The model’s API answered ${m[1] ?? '401'}: ${m[2] ?? 'not allowed'}.`, next: 'Paste a working key with /key' })],
];

/** A model's API that never answered — a vendor's words for it, and the network's below them. Git, ssh and a daemon
 *  over `--host` say their own words when the network is down, and those words stand. */
const MODEL_API = /can['’]t (?:reach|connect to) the api|API Error|fetch failed|stream disconnected|waiting for network|failed to lookup address/iu;
const unreachable = (task: string | null): Said => ({ what: 'Can’t reach the model', why: 'The internet or DNS isn’t answering.', next: task === null ? 'It goes again by itself once you’re back online' : `/resume ${task} once you’re back online` });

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
  return offline(text) && MODEL_API.test(text) ? unreachable(task) : plain(text);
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

/** **What resolves a fault, exactly** (task row 118): read off its step — your line again, the code it opens on as a
 *  shell line, or the first of Briefy's commands it names with all that command takes (`/switch 3` wants a model too). */
const fixOf = (next: string): Fix => {
  if (next.startsWith(AGAIN)) return { again: true };
  const code = CODE_LEAD.exec(next)?.[1];
  if (code !== undefined) return NOT_SENT.test(next) ? null : { line: `!${code}` };
  const command = stepCommands(next).find(complete);
  return command === undefined ? null : { line: command };
};

/** **An error's words, in the one shape** a screen draws them in, and what resolves it where that is known. */
export const faultOf = (message: string): Fault => {
  const said = saidOf(message);
  return { ...said, fix: fixOf(said.next) };
};

const saidOf = (message: string): Said => {
  const text = message.replace(MACHINE_LEAD, '').trim();
  const lead = TASK_LEAD.exec(text);
  if (lead === null) return read(text, null);
  const task = lead[1] ?? '';
  const inner = read((lead[2] ?? '').replace(MACHINE_LEAD, ''), task);
  // The task is the title; what stopped it opens the reason, so the title stays short enough to read at a glance.
  return { what: `#${task} failed`, why: [sentence(inner.what), inner.why].filter((part) => part !== '').join(' '), next: inner.next };
};
