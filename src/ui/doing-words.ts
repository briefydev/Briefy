// What the status row says while one of the front's tools runs (task row 81), in the words a person uses: "reading
// the board", "merging g10", "handing it to a worker". It said `running act g10` and `running board` — the tool's name
// and its first argument — and, between calls, `thinking` for everything else (the owner: "it only says thinking
// always"). The call's own row keeps the tool's grammar (`⏺ act g10`); this is the live line's sentence.
import { gitCallCommands } from '../core/git-calls.js';
import { remembered } from '../core/remembered.js';
import { isObject } from '../core/schema.js';
import { bodiless, inlineProgramOf, outerStagesOf, outerWordsOf, runsWithin, stagesOf, writesAFile, writtenBy } from '../harness/shell-line.js';
import type { CommandAction } from '../providers/command-actions.js';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** git's first words say what it runs: `git log --oneline`, not every flag after them. */
const GIT_WORDS = 2;

/** `12` is a task, `#12` as everywhere it is drawn; `g10` is a goal, as it is. */
const named = (id: string): string => (/^\d+$/u.test(id) ? `#${id}` : id);

/** Each act verb as a sentence about its task, where it has one. */
const ACTS: Readonly<Record<string, (id: string) => string>> = {
  kill: (id) => `stopping ${id}`,
  pause: (id) => `pausing ${id}`,
  resume: (id) => `resuming ${id}`,
  drop: (id) => `removing ${id}`,
  merge: (id) => `merging ${id}`,
  pr: (id) => `opening the pull request for ${id}`,
  tell: (id) => `telling ${id}`,
  review: (id) => `starting a review of ${id}`,
  report: (id) => `reading ${id}'s report`,
  diff: (id) => `reading ${id}'s diff`,
  trace: (id) => `reading ${id}'s trace`,
  mode: () => 'changing the mode',
  publish: () => 'publishing',
  race: () => 'starting a race',
  every: () => 'setting it to repeat',
  audit: () => 'starting the audit',
  show: () => 'showing it in your file manager',
};

/** The host a URL names: `news.ycombinator.com`, not the whole address. */
export const hostOf = (url: string): string => {
  try {
    return new URL(/^[a-z]+:\/\//iu.test(url) ? url : `https://${url}`).host;
  } catch {
    return url;
  }
};

/** The last part of a path: the file a person would name. */
const fileOf = (path: string): string => path.split('/').filter((p) => p !== '').at(-1) ?? path;

/** A thing by its name, or by what it is while its name is not written yet (task row 100: a call is said from its first
 *  byte, before the model has written the path or the pattern it is for). */
const or = (name: string, unnamed: string): string => (name === '' ? unnamed : name);

const browsing = (i: Readonly<Record<string, unknown>>): string => {
  if (text(i['read']) !== '') return `reading ${hostOf(text(i['read']))}`;
  return text(i['check']) !== '' ? 'checking it in your browser' : 'working in your browser';
};

/** The tools by name, each its sentence from what it was given. */
const SAYS: Readonly<Record<string, (i: Readonly<Record<string, unknown>>) => string>> = {
  board: () => 'reading the board',
  act: (i) => (ACTS[text(i['verb'])] ?? ((id: string) => `${text(i['verb'])} ${id}`.trim()))(named(text(i['id']))),
  git: (i) => { const [first = [], ...more] = gitCallCommands(i); return `running git ${first.slice(0, GIT_WORDS).join(' ')}${more.length > 0 ? ` and ${String(more.length)} more` : ''}`.trim(); },
  delegate: () => 'handing it to a worker',
  ask_user: () => 'waiting for your answer',
  remember: () => 'noting it',
  recall: () => 'checking memory',
  read_file: (i) => `reading ${or(fileOf(text(i['path'])), 'a file')}`,
  list_files: (i) => (['', '.'].includes(text(i['dir'])) ? 'listing the repo' : `listing ${fileOf(text(i['dir']))}`),
  search: (i) => (text(i['pattern']) === '' ? 'searching' : `searching for ${text(i['pattern'])}`),
  browser: browsing,
  github: (i) => (text(i['read']) !== '' ? 'reading it on GitHub' : 'checking your GitHub'),
  device: () => 'working on the phone',
  // The model's own harness at work (task row 99): a change it makes itself, the web it reads, a skill of yours.
  edit: (i) => `changing ${or(fileOf(text(i['path'])), 'a file')}`,
  edit_file: (i) => `changing ${or(fileOf(text(i['path'])), 'a file')}`,
  web: (i) => (text(i['url']) !== '' ? `reading ${hostOf(text(i['url']))}` : `searching the web${text(i['query']) === '' ? '' : ` for ${text(i['query'])}`}`),
  picture: () => 'making a picture',
  skill: (i) => (text(i['skill']) === '' ? 'using a skill' : `using your ${text(i['skill'])} skill`),
  wait: (i) => `waiting ${String(i['seconds'])} seconds`,
  agent: (i) => `asking a helper${text(i['description']) === '' ? '' : `: ${text(i['description'])}`}`,
  // The program a person would name, as a worker's pane names it (`commandSubject`): `running caffeinate`, `running
  // tests · a.test.ts` — never the line's every flag, which waits behind the call's row (`call-rows.ts givenOf`).
  shell: (i) => `${i['background'] === true ? 'starting' : 'running'} ${commandSubject(text(i['command']))}`,
};

/** **What the model does with a call's answer**, once it is back and until it says more (task row 100; the owner, of a
 *  row that went back to `thinking` after every call: "make user feel briefy is alive in every step"): it reads what
 *  came back — the matches, the file, the page, the output — and a change it made, it checks. */
const AFTER: Readonly<Record<string, (i: Readonly<Record<string, unknown>>) => string>> = {
  read_file: (i) => `reading ${or(fileOf(text(i['path'])), 'the file')}`,
  search: () => 'reading the matches',
  list_files: () => 'reading the list',
  edit: () => 'checking the change',
  edit_file: () => 'checking the change',
  shell: () => 'reading the output',
  web: (i) => (text(i['url']) !== '' ? 'reading the page' : 'reading the results'),
  browser: (i) => (text(i['read']) !== '' ? `reading ${hostOf(text(i['read']))}` : 'reading what the browser found'),
  board: () => 'reading the board',
  github: () => 'reading what GitHub said',
  recall: () => 'reading what memory holds',
};

/** The status row's words once a call's answer is back; any other call's answer is read as one. */
export const afterDoing = (name: string, input: unknown): string => (AFTER[name] ?? (() => 'reading the result'))(isObject(input) ? input : {});

/** The tense a sentence of the front's takes once its call is back: `merging g10` → `merged g10` (the design, 2026-10-22:
 *  tense is status, a reference CLI's `Reading → Read`). The first word only; a word it does not know stays. */
const PAST: Readonly<Record<string, string>> = {
  asking: 'asked', making: 'made', reading: 'read', merging: 'merged', stopping: 'stopped', pausing: 'paused', resuming: 'resumed', removing: 'removed', opening: 'opened', telling: 'told',
  starting: 'started', changing: 'changed', publishing: 'published', setting: 'set', handing: 'handed', noting: 'noted', checking: 'checked', listing: 'listed',
  searching: 'searched', running: 'ran', using: 'used', working: 'worked', waiting: 'waited',
};
export const pastOf = (doing: string): string => {
  const [first = '', ...rest] = doing.split(' ');
  return [PAST[first] ?? first, ...rest].join(' ');
};

/** **A call that was refused is said as not done** (walk 7, 2026-11-29: `⏺ Merged g1` stood over "goal g1 did not merge —
 *  it conflicts"): `merging g1` → `could not merge g1`. A word it does not know is said as its call failed. */
const BASE: Readonly<Record<string, string>> = {
  asking: 'ask', making: 'make', reading: 'read', merging: 'merge', stopping: 'stop', pausing: 'pause', resuming: 'resume', removing: 'remove', opening: 'open', telling: 'tell',
  starting: 'start', changing: 'change', publishing: 'publish', setting: 'set', handing: 'hand', noting: 'note', checking: 'check', listing: 'list',
  searching: 'search', running: 'run', using: 'use', working: 'work', waiting: 'wait',
};
export const notDoneOf = (doing: string): string => {
  const [first = '', ...rest] = doing.split(' ');
  const base = BASE[first];
  return base === undefined ? `${doing} failed` : ['could not', base, ...rest].join(' ');
};

/** **The front's calls that only look** (the design, 2026-10-22: Briefy's lookups fold to one dim line, as a worker's
 *  reading does): the board, a file, a listing, a search, memory, the web — and an act, a git or a page that only reads. */
const FRONT_LOOKS: ReadonlySet<string> = new Set(['board', 'read_file', 'list_files', 'search', 'recall', 'web']);
const READ_ACTS: ReadonlySet<string> = new Set(['report', 'diff', 'trace']);
const READ_GIT: ReadonlySet<string> = new Set(['log', 'show', 'diff', 'status', 'blame']);
export const frontLook = (name: string, input: unknown): boolean => {
  const i = isObject(input) ? input : {};
  if (FRONT_LOOKS.has(name)) return true;
  if (name === 'act') return READ_ACTS.has(text(i['verb']));
  if (name === 'git') { const commands = gitCallCommands(input); return commands.length > 0 && commands.every((c) => READ_GIT.has(c[0] ?? '')); }
  return (name === 'github' || name === 'browser') && text(i['read']) !== '';
};

/** The tool's own name is not the verb a reader wants: `read_file` is `read`, `list_files` is `list` — a call's row
 *  (`conversation.ts`), and the status row's words for a call that came with no sentence. */
const VERBS: Readonly<Record<string, string>> = { read_file: 'read', list_files: 'list', search: 'grep', remember: 'note', recall: 'recall', delegate: 'task', ask_user: 'ask', board: 'board', act: 'act', git: 'git', edit_file: 'edit' };
export const verbOf = (name: string): string => VERBS[name] ?? name;

/** A line sent whose turn has not started, on the status row and in `briefy say`'s progress. */
export const LINE_SENT = 'getting your line ready';
/** …and one the daemon lists as waiting (`front.waiting`): short, so a narrow pane keeps the reason beside a long clock. */
export const LINE_WAITS = 'waiting: the chat is busy';

/** The status row's sentence while a call runs; an unknown tool says its own name. */
export const callDoing = (name: string, input: unknown): string => (SAYS[name] ?? (() => `running ${name}`))(isObject(input) ? input : {});

/** The programs whose first word after the name is what they do — `git log`, `gh pr` — said with it: `Ran git` named
 *  every git call alike, five in a row (the owner's screen, 2026-10-22). */
const SUBCOMMANDS: ReadonlySet<string> = new Set(['git', 'gh', 'docker', 'cargo', 'go', 'kubectl', 'brew', 'make']);

/** The words that only run the program after them: `time ./soak.sh` ran `soak.sh`. */
const WRAPPERS: ReadonlySet<string> = new Set(['time', 'nohup', 'command', 'exec', 'env', 'sudo']);
/** The programs that run the script they are given: their first argument, where it is no flag, is that script. */
const INTERPRETERS: ReadonlySet<string> = new Set(['bash', 'sh', 'zsh', 'dash', 'python', 'python3', 'node', 'ruby', 'perl']);
/** The stages that only make ready for the one after them: a mode set, a folder made, the shell moved. */
const SETUP: ReadonlySet<string> = new Set(['cd', 'chmod', 'mkdir', 'export', 'set', 'source', '.', 'pushd', 'popd', 'touch', 'true']);

/** An assignment, whatever its value holds: `t=$(mktemp -d)` sets a name and is no program. */
const ASSIGNS = /^[A-Za-z_]\w*=/u;
/** A program word the line does not spell out: a flag, or an expansion, a group or a glob where the name goes. */
const UNREAD = /^-|[\s$\x60(){}<>*?[\]!"'\\]/u;

/** The invoked program or package script — with its sub-command where it has one — never a word from its other arguments;
 *  '' where the line does not say which. */
const commandProgram = (words: readonly string[]): string => {
  const said = words.filter((word) => !ASSIGNS.test(word));
  const [first = '', ...args] = said.slice(Math.max(0, said.findIndex((word) => !WRAPPERS.has(word))));
  const runner = fileOf(first);
  if (UNREAD.test(runner)) return '';
  // A flag first may take a value (`git -C dir log`, `npm --prefix test run`): the program alone, never that value.
  const [verb] = args;
  if (SUBCOMMANDS.has(runner)) return verb === undefined || verb.startsWith('-') ? runner : `${runner} ${verb}`;
  return ['npm', 'bun', 'pnpm', 'yarn', 'npx'].includes(runner) ? scriptOf(runner, args) : runner;
};

/** A package runner's script or program: `npm run -s dup` names `dup` — the flags between the runner's verb and the
 *  script are the runner's — and a runner given a flag first names only itself. */
const scriptOf = (runner: string, args: readonly string[]): string => {
  const [verb] = args;
  const after = ['run', 'exec'].includes(verb ?? '') || (runner === 'bun' && verb === '--bun');
  const program = after ? args.slice(1).find((word) => !word.startsWith('-')) : verb;
  return program === undefined || program.startsWith('-') ? runner : fileOf(program);
};

/** The repo's own checks as a person names them. */
const NAMED: Readonly<Record<string, string>> = { typecheck: 'type checks', eslint: 'lint checks', lint: 'lint checks', dup: 'the duplicate check', jscpd: 'the duplicate check', check: 'checks' };

/** The programs that run tests, by the name `commandProgram` gives them — a package script `test` among them. Node's own
 *  runner is `node --test`: its row read `Ran node`, as a script run does (2026-11-27). */
const TEST_RUNNER = /^(?:vitest(?:\.[cm]?js)?|pytest|jest|mocha|test|go test|cargo test)$/u;

/** The script an interpreter was given, whatever its name ends in: `./build` of `bash ./build`. None behind a flag, which
 *  may take the word after it, where the program comes on its input, or where the line does not spell the name out. */
const scriptGiven = (program: string, words: readonly string[]): string | undefined => {
  const given = INTERPRETERS.has(program) ? words[words.findIndex((word) => fileOf(word) === program) + 1] : undefined;
  return given === undefined || /^(?:-|\d*[<>])/u.test(given) || UNREAD.test(fileOf(given)) ? undefined : given;
};

/** **The file a stage is about, by its name**: the one its output goes to (`cat > app.py`), else the script its program
 *  was given, else the first of its words that is written as a file (`python3 -u gen.py`). A here-document's body is
 *  what is written, not a word of the command. */
const fileNamed = (program: string, stage: string): string => {
  const written = writtenBy(stage);
  if (written !== '') return ` > ${fileOf(written)}`;
  const words = outerWordsOf(bodiless(stage));
  const file = scriptGiven(program, words) ?? words.slice(1).find((word) => /^[^\s=:-][^\s=:]*\.[a-z]\w*$/iu.test(word));
  return file === undefined ? '' : ` ${fileOf(file)}`;
};

/** What a stage runs where nothing better names it: its program, and the file it is about. */
const ranOn = (program: string, stage: string): string => {
  const file = SUBCOMMANDS.has(program.split(' ')[0] ?? '') ? '' : fileNamed(program, stage);
  return file.trim() === program ? program : `${program}${file}`;
};

/** A stage that runs nothing worth naming: a setup program, or only assignments and comments. */
const onlyReadies = (words: readonly string[]): boolean => words.every((word) => ASSIGNS.test(word)) || SETUP.has(commandProgram(words));

/** The stage a line is named by: the first that does something, never one that only makes ready for it — `chmod +x
 *  soak.sh && time ./soak.sh` runs the script. */
const namedStage = (stages: readonly string[]): string | undefined => stages.find((one) => !onlyReadies(outerWordsOf(one))) ?? stages[0];

/** Whether a line's failure is its named command's: only the last command's exit code is the line's, so a command with
 *  another after it may have passed. A comment is no command. */
const endsOnNamed = (command: string): boolean => {
  const stages = outerStagesOf(command).filter((one) => outerWordsOf(one).length > 0);
  const named = namedStage(stages) ?? '';
  const inner = inlineProgramOf(named);
  return stages.indexOf(named) === stages.length - 1 && (inner === null || endsOnNamed(inner));
};

/** What a failed call's row says where its running words name one command of several and the failure may be another's. */
export const failedDoing = (name: string, input: unknown): string | undefined =>
  name === 'shell' && isObject(input) && !endsOnNamed(text(input['command'])) ? 'commands did not all succeed' : undefined;

/** A command's subject, without its flags. The original stays on the call's disclosure. */
const commandSubject: (command: string) => string = remembered((command) => {
  const stage = namedStage(outerStagesOf(command)) ?? command;
  const inner = inlineProgramOf(stage);
  if (inner !== null) return commandSubject(inner);
  const words = outerWordsOf(stage);
  const program = commandProgram(words);
  if (TEST_RUNNER.test(program) || (program === 'node' && words.includes('--test'))) {
    const test = words.find((word) => /\.(?:test|spec)\.[cm]?[jt]sx?$|^test_\w+\.py$|_test\.(?:py|go)$/u.test(fileOf(word)));
    return test === undefined ? 'tests' : `tests · ${fileOf(test)}`;
  }
  return NAMED[program] ?? (program === '' ? 'a command' : ranOn(program, stage));
});

const RUN = ['running', 'ran', 'run'] as const;
const WORKER_ACTIONS: Readonly<Record<string, readonly [string, string, string]>> = {
  bash: RUN, read: ['reading', 'read', 'read'], write: ['changing', 'changed', 'change'], edit: ['editing', 'edited', 'edit'],
  grep: ['searching for', 'searched for', 'search for'], scan: ['searching', 'searched', 'search'], list: ['listing', 'listed', 'list'], fetch: ['reading', 'read', 'read'], find: ['searching for', 'searched for', 'search for'], agent: ['asking', 'asked', 'ask'],
  check: ['checking', 'checked', 'check'],
};

/** A worker's call as its words are made from it: the pane's verb, what it was given — a command's own bytes where it
 *  kept them — and, for a Codex command, each part of it as the CLI read it (`command-actions.ts`), so a
 *  read-and-search pass says that and not `running pwd`. A timeline row (`live-worker.ts` Seen) is one. */
export type WorkerCall = { readonly verb: string; readonly subject: string; readonly command?: string; readonly actions?: readonly CommandAction[] };
type CallState = 'running' | 'done' | 'waiting' | 'failed' | 'refused';

/** One part of a call: its verb, and the thing it is done to as a person names it. */
type Part = { readonly verb: string; readonly on: string };

const partOf = (verb: string, subject: string): Part => ({ verb, on: verb === 'bash' ? commandSubject(subject) : ['read', 'write', 'edit'].includes(verb) ? fileOf(subject) : subject });

/** A part of a command as the CLI read it: `read near.mts`, `searched for BUDGET_MS in scripts`, `listed src`. */
const actionPart = (a: CommandAction): Part => {
  switch (a.type) {
    case 'read': return { verb: 'read', on: or(a.name, fileOf(a.path)) };
    case 'listFiles': return { verb: 'list', on: a.path === null || a.path === '.' ? 'the repo' : a.path };
    case 'search': return a.query === null ? { verb: 'scan', on: a.path ?? 'the repo' } : { verb: 'grep', on: a.path === null ? a.query : `${a.query} in ${a.path}` };
    case 'unknown': return partOf('bash', a.command);
  }
};

/** The parts in order, a run of one verb said once — `read a.ts, b.ts` — and a part said twice in a row once. */
const partsOf = (call: WorkerCall): readonly Part[] => {
  const parts = call.actions === undefined || call.actions.length === 0 ? [partOf(call.verb, call.command ?? call.subject)] : call.actions.map(actionPart);
  return parts.reduce<Part[]>((out, part) => {
    const last = out.at(-1);
    if (last?.verb !== part.verb) return [...out, part];
    return last.on.split(', ').includes(part.on) ? out : [...out.slice(0, -1), { verb: last.verb, on: `${last.on}, ${part.on}` }];
  }, []);
};

/** **The calls that did nothing where they failed**: a write a rule refused left no change, a read of a missing file
 *  read nothing. Past tense said they had — `Changed discount.js +2 −0` over a refusal, its lines drawn green under it
 *  (seen live 2026-11-27). A command or a check that failed did run, and keeps its past tense: its dot says how it went. */
const UNDONE: ReadonlySet<string> = new Set(['write', 'edit', 'read', 'fetch', 'list']);

/** One part of a call as words: its verb in the call's tense and what it is done to — `Read` `near.mts`. */
export type Phrase = { readonly doing: string; readonly on: string };

const phraseOf = (part: Part, state: CallState): Phrase => {
  const action = WORKER_ACTIONS[part.verb] ?? RUN;
  if (state === 'refused') return { doing: `refused: ${action[2]}`, on: or(part.on, 'a call') };
  // A call a card holds is still the call it is — `Running npm run migrate` — its row says `held` (the design).
  const doing = state === 'failed' && UNDONE.has(part.verb) ? `could not ${action[2]}` : action[state === 'running' || state === 'waiting' ? 0 : 1];
  return { doing, on: or(part.on, 'a call') };
};

/** A sentence opening on its capital. */
export const capital = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
const said = (ph: Phrase): string => `${ph.doing} ${ph.on}`;

/** **A worker's call as its row says it**, the reference CLIs' way: each part a plain action on its object, its verb's
 *  tense the call's state — `Reading near.mts` while it runs, `Read near.mts · Searched for BUDGET_MS in scripts` once it
 *  answers (the other reference CLI's `Reading → Read`). How it ended is the row's dot, green or red, never a `✓` or `✕` on every row
 *  (the design, 2026-10-22). A real command is said by its program (`Ran type checks`), its bytes behind the row. */
export const workerCallPhrases = (call: WorkerCall, state: CallState): readonly Phrase[] =>
  partsOf(call).map((part) => { const ph = phraseOf(part, state); return { ...ph, doing: capital(ph.doing) }; });

/** What a worker is doing in the call it waits on, as its pane's status row says it: the same parts, lower case —
 *  `reading near.mts`, `running tests` (the owner, 2026-10-21: the row said `running` and nothing more). */
export const workerDoing = (call: WorkerCall): string => {
  const looked = call.verb === 'bash' ? lookedAt(call) : null;
  return looked === null ? partsOf(call).map((part) => said(phraseOf(part, 'running'))).join(' · ') : lookingSaid(looked);
};

/** **A command that only looks, said as the looking it is** — `reading 4 files, listing the repo` — the words its
 *  fold wears on the pane (`turn-fold.ts`): the live line said `Running cat…` over a row that said `Reading…`
 *  (2026-11-27). One thing of a kind is named, more are counted. */
const lookingSaid = (l: Looked): string => {
  const named = (things: readonly string[], one: (thing: string) => string, many: string): string => (things.length === 1 ? one(things[0] ?? '') : `${String(things.length)} ${many}`);
  return [
    ...(l.reads.length === 0 ? [] : [`reading ${named([...new Set(l.reads)], (file) => file, 'files')}`]),
    ...(l.searched.length === 0 ? [] : [`searching for ${named(l.searched, (q) => `"${q}"`, 'patterns')}`]),
    ...(l.listed.length === 0 ? [] : [`listing ${named(l.listed, (dir) => (dir === '.' ? 'the repo' : dir), 'directories')}`]),
  ].join(', ');
};

/** **A call still being written** (the owner, 2026-10-23): `workerDoing`'s words, but a part whose object is not whole yet
 *  says its action alone — `changing`, `reading` — never `a call`, which no call is. A call that runs something is not
 *  running until it is written, so until then it is said as being written. */
export const workerWriting = (call: WorkerCall): string =>
  call.subject === '' && (WORKER_ACTIONS[call.verb] ?? RUN) === RUN ? `writing ${call.verb === 'bash' ? 'a command' : 'a tool call'}` : partsOf(call).map((part) => { const ph = phraseOf(part, 'running'); return part.on === '' ? ph.doing : said(ph); }).join(' · ');

/** **The programs that only look** (the owner, 2026-10-22: a pane of `Ran sed`, `Ran grep`, `Ran sed`, each with its
 *  lines): a run of calls made only of these folds into one exploration line (`turn-fold.ts`), the way the reference
 *  CLIs say a stretch of reading and searching once. `sed` that edits in place is no look, nor a stage that writes a file. */
const LOOKS: Readonly<Record<string, 'read' | 'search' | 'list'>> = {
  sed: 'read', cat: 'read', head: 'read', tail: 'read', nl: 'read', wc: 'read', 'git log': 'read', 'git show': 'read', 'git diff': 'read', 'git status': 'read', 'git blame': 'read',
  'git shortlog': 'read', 'git describe': 'read', 'git rev-parse': 'read', 'git cat-file': 'read', 'git reflog': 'read', 'git check-ignore': 'read',
  rg: 'search', grep: 'search', 'git grep': 'search', ls: 'list', find: 'list', tree: 'list', 'git ls-files': 'list', 'git ls-tree': 'list',
};
/** Stages that only move the shell or pass text on — `cd`, `| sort`, `| head` with no file of its own: they neither
 *  make a look nor stop one. */
const PASSING: ReadonlySet<string> = new Set(['cd', 'pwd', 'echo', 'printf', 'true', 'sort', 'uniq', 'cut', 'tr', 'jq']);

/** What a look took in: the files it read, the patterns it searched for, the places it listed — each `''` where the
 *  call did not say. */
export type Looked = { readonly reads: readonly string[]; readonly searched: readonly string[]; readonly listed: readonly string[] };

const NOTHING_LOOKED: Looked = { reads: [], searched: [], listed: [] };
const PASSED: Looked = NOTHING_LOOKED;

/** The files a reading stage names: its words that read as a path — a name with an extension, or a folder in it. Every
 *  one of them: `cat cart.js cart.test.js README.md package.json` read four files and its row said `Read package.json`
 *  (2026-11-27). `sed` keeps its last alone, since its script reads as a path too (`s/a.b/c.d/`). */
const fileArgs = (stage: string, program: string): readonly string[] => {
  const paths = stageWords(stage).filter((word) => /^[\w./-]+$/u.test(word) && (/\.[A-Za-z]{1,6}$/u.test(word) || word.includes('/'))).map(fileOf);
  return program === 'sed' ? paths.slice(-1) : paths;
};

/** A stage's words, quotes taken off. */
const stageWords = (stage: string): readonly string[] => outerWordsOf(stage).filter((word) => !ASSIGNS.test(word));

/** Flags whose next word is their value, not the pattern or the place: `grep -A 3 x`, `rg -g '*.ts' x`. */
const VALUED = /^-(?:[ABCmegt]|-(?:glob|type|max-count|context|after-context|before-context|regexp|max-depth|name|iname|path))$/u;

/** The first word after the program that is not a flag or a flag's value: what a search looks for, where a listing looks. */
const firstArg = (words: readonly string[], skip: number): string => {
  for (let i = skip; i < words.length; i += 1) {
    const word = words[i] ?? '';
    if (VALUED.test(word)) i += 1;
    else if (!word.startsWith('-')) return word;
  }
  return '';
};

/** A stage that changes a file: a redirect into one, or `sed` editing in place. */
const writes = (stage: string, program: string, words: readonly string[]): boolean => writesAFile(stage) || (program === 'sed' && words.some((w) => /^-[a-z]*i/u.test(w)));

/** One stage of a command, as a look: what it read, searched or listed; nothing for a stage that only passes text on;
 *  null for one that does more than look. */
const stageLook = (stage: string): Looked | null => {
  const words = stageWords(stage);
  const program = commandProgram(words);
  if (PASSING.has(program)) return PASSED;
  const kind = LOOKS[program];
  if (kind === undefined || writes(stage, program, words)) return null;
  const skip = program.split(' ').length;
  if (kind === 'search') return { ...NOTHING_LOOKED, searched: [firstArg(words, skip)] };
  if (kind === 'list') return { ...NOTHING_LOOKED, listed: [firstArg(words, skip) || '.'] };
  // `| head -5` reads what the stage before it printed: no file of its own, nothing read.
  const files = program.startsWith('git ') ? [program] : fileArgs(stage, program);
  return files.length === 0 ? PASSED : { ...NOTHING_LOOKED, reads: files };
};

const joinLooks = (looks: readonly Looked[]): Looked => looks.reduce<Looked>((all, l) => ({ reads: [...all.reads, ...l.reads], searched: [...all.searched, ...l.searched], listed: [...all.listed, ...l.listed] }), NOTHING_LOOKED);

/** A whole command as a look: every stage of it looks or passes text on, and one of them looks. One that runs another
 *  command inside a word is none: `X=$(rm -rf a) cat b` does more than read `b`. */
const commandLook = (command: string): Looked | null => {
  if (runsWithin(command)) return null;
  const inner = inlineProgramOf(command);
  if (inner !== null) return commandLook(inner);
  const looks = stagesOf(command).map(stageLook);
  if (looks.some((l) => l === null)) return null;
  const all = joinLooks(looks.filter((l): l is Looked => l !== null));
  return all.reads.length + all.searched.length + all.listed.length === 0 ? null : all;
};

/** One part of a call, as a look: null where it does something more than look. */
const lookOf = (part: Part, command: string): Looked | null => {
  if (part.verb === 'read') return { ...NOTHING_LOOKED, reads: part.on.split(', ') };
  if (['grep', 'scan', 'find'].includes(part.verb)) return { ...NOTHING_LOOKED, searched: [part.on] };
  if (part.verb === 'list') return { ...NOTHING_LOOKED, listed: [part.on] };
  return part.verb === 'bash' ? commandLook(command) : null;
};

/** **What a call looked at, where looking is all it did** — every part a read, a search or a listing — or null. */
export const lookedAt = (call: WorkerCall): Looked | null => {
  const parts = call.actions === undefined || call.actions.length === 0 ? [{ part: partOf(call.verb, call.subject), command: call.command ?? call.subject }] : call.actions.map((a) => ({ part: actionPart(a), command: a.type === 'unknown' ? a.command : '' }));
  const looks = parts.map((p) => lookOf(p.part, p.command));
  if (looks.length === 0 || looks.some((l) => l === null)) return null;
  return joinLooks(looks.filter((l): l is Looked => l !== null));
};
