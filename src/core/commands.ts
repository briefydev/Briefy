// Slash commands (R7): one list feeds the front's /help and the client's completion menu.
// Its argument hints and descriptions belong to client help's wording, even though the catalog is shared.
import { ROLES } from './roles.js';
import { namesTask } from './task-name.js';
import { MARKS, THEMES } from './theme.js';

/** What a command acts on. The menu stops helping after the command name when forty-three of them arrive as one
 *  flat list (the surface list, 2.1c iii): a developer looking for "how do I undo that merge" is scanning a wall
 *  of unrelated verbs. Grouped by the noun, because that is what someone actually knows before they start
 *  looking — they know they want to do something to a *task*, or to *memory*. */
export const GROUPS = ['work', 'task', 'memory', 'model', 'repo', 'system'] as const;
type Group = (typeof GROUPS)[number];

/** One word after a command's name, by what it may be: a task (its number, `#7` or `g3`, or a worker's name on the
 *  board), a number, one of a closed list of words, any one word (a name, a path, an address), or `text`, the rest of
 *  the line, where a command takes free words by design. `model` is the rest of the line too, and only where the whole
 *  of it is a name or an id in the model list: a shown name can hold a space, and a sentence is never one. */
type Slot = { readonly is: 'task' | 'number' | 'word' | 'text' | 'model' } | { readonly is: 'one'; readonly of: readonly string[] };

/** One way a command's line reads: its words in order. `text` and `model` come last. Words left out are the handler's to ask for. */
export type Form = readonly Slot[];

const TASK: Slot = { is: 'task' }, NUMBER: Slot = { is: 'number' }, WORD: Slot = { is: 'word' }, TEXT: Slot = { is: 'text' }, MODEL: Slot = { is: 'model' };
const one = (...of: readonly string[]): Slot => ({ is: 'one', of });
const ON_OFF = one('on', 'off'), VISIBILITY = one('public', 'private');
/** A command that reads no word, one that reads a task, and one that reads a task or every open one. */
const BARE: readonly Form[] = [[]], ONE_TASK: readonly Form[] = [[TASK]], TASK_OR_ALL: readonly Form[] = [[TASK], [one('all')]];
/** `/drive`, and `/room`, its old name: a CLI to open, or one of its own words and what that word reads. */
const DRIVE: readonly Form[] = [[WORD], [one('login'), WORD], [one('keys', 'revoke'), TASK], [one('revoke'), one('all')], [one('race'), WORD, WORD, TEXT], [one('spec'), WORD, TEXT], [one('resume')], [WORD, one('resume'), WORD]];

/** The word `/role` takes to remove a role's saved choice, and the line that does, as the table, the handler and every
 *  message that sends you to it say them. */
export const CLEAR = 'clear';
export const clearRole = (role: string): string => `/role ${role} ${CLEAR}`;

export type Command = {
  readonly name: string;
  readonly args: string;
  /** One line, sentence case, no period: what the menu, the palette and `/help all` show (the leading coding CLIs' and
   *  gh's command lists read this way). */
  readonly help: string;
  /** The rest, in full sentences, one option to a line: what `/help <command>` adds under the usage. */
  readonly more?: string;
  readonly group: Group;
  /** Every way its line reads. A line that fits none is a sentence that starts with the name, and the chat's
   *  (`router.ts`), whose `act` tool can still run the command. */
  readonly takes: readonly Form[];
  /** Where the menu offers tasks though the display hint is the neutral `<id>` (planned work also takes an id). */
  readonly taskArg?: number;
  /** Whether the `/` menu lists it. Absent means yes. The commands whose surface is a dialog — the picker's tabs,
   *  the settings dialog — are typed-only, because the relay and a script have no dialogs and the typed form has
   *  to stay, while the menu stops offering a name whose answer is somewhere you already are. */
  readonly menu?: boolean;
  /** What running it does that no key takes back: it starts paid work, sends work out of this machine or onto your
   *  branch, or deletes. Absent for a command that reads, or changes only what the next command changes back. A line
   *  offered under a reply is never run on one key where its command declares one (`ui/keymap-offer.ts`). */
  readonly weighs?: 'spends' | 'publishes' | 'deletes';
  /** `runs`: the chat may run it itself (`tools/act.ts`). Absent, only the person types it, so a command added later is
   *  closed to the chat until its row opens it; the chat can still read its help. */
  readonly chat?: 'runs';
  /** The first words the chat may run it with, where it opens only some forms of the command; absent, every form. */
  readonly chatArgs?: readonly string[];
};

/** In group order, because the menu draws them in registry order and a developer looking for a command
 *  knows the noun before the verb (2.1c iii). The `group` field is what a heading would read from; the order is
 *  what makes the list navigable without one. */
export const COMMANDS: readonly Command[] = [
  // work
  { name: '/diff', args: '<id>', takes: ONE_TASK, help: 'Show what a task changed on its branch' , group: 'work', taskArg: 0, chat: 'runs' },
  { name: '/merge', args: '<id>', takes: ONE_TASK, help: 'Merge finished work into its target branch', more: 'The task’s line shows the target, such as → main. It is not always the branch your checkout is on. If your checkout has uncommitted changes, a card asks first.' , group: 'work', taskArg: 0, weighs: 'publishes', chat: 'runs' },
  { name: '/into', args: '<task> [branch]', takes: [[TASK, WORD]], help: 'Show or change the branch a task merges into', more: 'A task keeps its branch from the moment it opens: your target branch setting, or else the branch your checkout was on. Only this command changes it. With no branch, it shows where the task will merge.' , group: 'work' },
  { name: '/pr', args: '<id>', takes: ONE_TASK, help: 'Push a task’s branch and open a pull request', more: 'Needs the GitHub CLI (gh).\nOnce GitHub’s checks are green: on full-auto with /github merge, Briefy merges it; on full-auto with /github pr, or where GitHub runs no checks, it leaves the merge to you and asks nothing; on any other dial it asks first. A pull request into the default branch is never merged on GitHub while the merge queue is on: that branch moves only through the queue.' , group: 'work', taskArg: 0, weighs: 'publishes', chat: 'runs' },
  { name: '/report', args: '<id>', takes: ONE_TASK, help: 'Show a task’s full report', more: 'Changes, decisions, lessons, findings, and where its worktree is.' , group: 'work', taskArg: 0, chat: 'runs' },
  { name: '/drop', args: '<id>', takes: ONE_TASK, help: 'Throw a task away', more: 'Stops it, closes its PR, deletes its branch here and on origin, removes its checkout; git keeps the last commit.' , group: 'work', taskArg: 0, weighs: 'deletes', chat: 'runs' },
  { name: '/done', args: '[task]', takes: ONE_TASK, help: 'Check the work of an agent CLI you drive', more: 'Briefy reads what the agent committed, runs your repo’s checks and has another model review it. A card shows what the agent claimed beside what was verified.' , group: 'work', weighs: 'spends' },
  { name: '/agents', args: '', takes: BARE, help: 'List your agent CLIs', more: 'The agents open here that you can go back into, and the CLIs you can start one on. The same list as ▸ agents on the tab strip.' , group: 'work' },
  { name: '/drive', args: '[cli|login|race|keys|revoke]', takes: DRIVE, help: 'Open an agent CLI to drive yourself', more: 'With a CLI name, it opens that CLI on its own screen, in its own copy of your repo. Alone, it lists the open agents and the CLIs you can start. Ctrl+Q goes back to Briefy and leaves it running, and Ctrl+Q again returns. /done checks the work and has another model review it.\n<cli> resume: open it on a copy of a conversation you had with that CLI in this repo. Yours is never changed.\nlogin <cli>: keep a long-lived token for that CLI, sealed.\nrace <cli> <cli> <prompt>: two CLIs work on one prompt. Briefy shows only the winner, picked by its checks and review.\nkeys [task]: every sign-in a CLI or worker holds a stand-in for, with its calls and refusals, never the value.\nrevoke <task|all>: revoke one, or all.' , group: 'work' },
  { name: '/turns', args: '[task] [n]', takes: [[TASK, NUMBER]], help: 'List the turns of an agent CLI you drive', more: 'Every prompt you sent it, what each turn changed and which were undone. With n, that turn’s own diff.' , group: 'work' },
  { name: '/failures', args: '[days | sizes]', takes: [[one('days', 'sizes')]], help: 'Show why tasks in this repo failed', more: 'Failed and blocked tasks, counted by cause, and the newest few as they ended.\ndays: the share of work that finished each day with no stop, and what stopped the rest.\nsizes: per route, the share finished in each length band, against an 80% target.' , group: 'work' },
  { name: '/study', args: '', takes: BARE, help: 'Show what driving agent CLIs costs you', more: 'Active minutes per merged change, by hand and on their own, and the clean-round streak that earns auto-take.' , group: 'work' },
  { name: '/undo', args: '[task] [n]', takes: [[TASK, NUMBER]], help: 'Undo the file changes of an agent CLI turn', more: 'Puts the files back as they were before its newest turn that changed a file, or before turn n and every turn after it. What was there is kept.\nNot ^Z: ^Z takes back the newest step Briefy made, such as a merge.' , group: 'work' },
  { name: '/again', args: '<cli> [task] [n]', takes: [[WORD, TASK, NUMBER]], help: 'Retry an agent CLI turn in another CLI', more: 'It opens where the turn began, with the same first prompt. /turns compares the two.' , group: 'work', weighs: 'spends' },
  { name: '/race', args: '<line>', takes: [[TEXT]], help: 'Run the same work on every worker model', more: 'Asks first, naming the models. All run at once. The best result, by evidence, goes out.' , group: 'work', weighs: 'spends', chat: 'runs' },
  { name: '/every', args: '[when line]', takes: [[one('off'), NUMBER], [one('night', 'hour', 'week', 'day', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'), TEXT]], help: 'Run a line on a schedule', more: 'Times: night, hour, week, day 06:30, monday 09:00. Asks first, then at that time the line runs as if you typed it. Alone, it lists the schedules.' , group: 'work', weighs: 'spends', chat: 'runs' },
  // task
  { name: '/resume', args: '<id> [what holds]', takes: [[TASK, TEXT]], help: 'Continue paused or failed work', more: 'It continues from its last checkpoint. With words, it continues with them settled. For planned work, it continues what you paused.' , group: 'task', taskArg: 0, weighs: 'spends', chat: 'runs' },
  { name: '/tell', args: '<task> <words>', takes: [[TASK, TEXT]], help: 'Send a message to a running task', more: 'The task reads it at its next checkpoint. An agent CLI you drive that is at rest takes your words as its next prompt and opens again on its session. With no words, Briefy sends your last request. Sent to planned work (/tell g3 …), it is kept as your word for every later task of it.' , group: 'task', weighs: 'spends', chat: 'runs' },
  { name: '/pause', args: '<id>', takes: TASK_OR_ALL, help: 'Pause a task at its next checkpoint', more: 'A queued task does not start until you /resume it. For planned work, its queued tasks wait too.' , group: 'task', taskArg: 0, chat: 'runs' },
  { name: '/kill', args: '<task>', takes: TASK_OR_ALL, help: 'Stop a task now', more: 'Its worktree stays.' , group: 'task', chat: 'runs' },
  { name: '/recheck', args: '<id>', takes: ONE_TASK, help: 'Run failed planned work’s checks again', more: 'Runs on its branch with its tasks as they are. Nothing new is filed. A task of it merging does this too.' , group: 'task' },
  { name: '/first', args: '<task>', takes: ONE_TASK, help: 'Move a queued task to the front', more: 'It starts when the next slot frees. Nothing running stops.' , group: 'task' },
  { name: '/trace', args: '<task>', takes: ONE_TASK, help: 'Show a task’s recent events', more: 'What it did, what it was asked and what it was told.' , group: 'task', chat: 'runs' },
  { name: '/rename', args: '<task> [name]', takes: [[TASK, TEXT]], help: 'Name a worker', more: 'Your name for a worker, Briefy’s own or an agent of yours, shows on its row, its tab and the board, and every command that takes a task accepts it. With no name, it shows the name or offers one. The worker’s own number gives the number back.' , group: 'task' },
  // memory
  { name: '/why', args: '<memory|task|words>', takes: [[TEXT]], help: 'Show where a rule came from or why a task is where it is', more: 'For a rule: when it was kept, from where, and why. For a task’s number: its state, the reason, and a merge its checks held back.' , group: 'memory', taskArg: 0 },
  { name: '/memory', args: '[kind]', takes: [[one('rule', 'feedback', 'user', 'project', 'decision', 'reference', 'task', 'workflow')]], help: 'Show what Briefy remembers for you', more: 'Rules, feedback, project facts, decisions and the permissions under them.' , group: 'memory' },
  { name: '/forget', args: '<id>', takes: [[WORD]], help: 'Remove one fact from memory' , group: 'memory', weighs: 'deletes' },
  { name: '/import', args: '', takes: BARE, help: 'Import what your agent CLIs already know here', more: 'Reads this repo’s instruction files, yours in each CLI’s home folder, and the notes they kept for this repo that still hold. A card shows them first. Each is then kept as memory, and a rule as if you had typed it. What you had kept before Briefy recorded who keeps a line is listed on a card of its own, to count as yours, with the /context servers not recorded as added by you here. No file of theirs changes.' , group: 'memory' },
  // model
  // The grammar stays `[task|on|off]`: `/review <task> again` is the one word that spends, and it is said in the
  // help and again in the answer you are looking at when you would want it. A nested `[again]` reads as one
  // token to the menu's corpus parser (`ui/menu.ts literalWords`) and takes `on` and `off` off the menu.
  { name: '/review', args: '[task|on|off]', takes: [[ON_OFF], [TASK, one('again')], [one('pr'), NUMBER], [one('prs'), ON_OFF]], help: 'Show a task’s review, or turn reviews on or off', more: '/review <task> again: a fresh review on another model.\n/review pr <n>: review a pull request on GitHub.\n/review prs on|off: review every pull request in this repo.' , group: 'model', chat: 'runs' },
  { name: '/suggest', args: '[on|off]', takes: [[ON_OFF]], help: 'Show or hide the suggested next message', more: 'The chat model’s own guess at your next message shows dimmed in the empty box after an answer. Tab takes it and Enter sends it.\non (default): show it where the chat model makes one.\noff: none.' , group: 'model' },
  { name: '/switch', args: '<task> <model> [effort] [line]', takes: [[TASK, WORD, TEXT]], help: 'Move a running task to another model', more: 'At the effort you name. On the same provider it moves live on its session, with nothing redone. On another provider it moves at its next checkpoint with a handoff. An agent CLI you drive is handed to the other CLI with your requests and what changed. s on its row opens the picker.' , group: 'model', weighs: 'spends' },
  { name: '/model', args: '[add <name> <url> [KEY_ENV]]', takes: [[WORD], [one('add'), WORD, WORD, WORD]], help: 'Show the chat model and the models tasks can use', more: 'add <name> <url> [KEY_ENV]: add your own OpenAI-compatible server. KEY_ENV is the name of the variable that holds its key. Leave it out for a server with no key.' , group: 'model' },
  { name: '/key', args: '[vendor] [off|on|forget|ask]', takes: [[one('off', 'on')], [WORD, one('off', 'on', 'forget', 'ask', 'pick')]], help: 'Add or manage your own API keys', more: 'Paste a key once on a card. Briefy checks it and keeps it sealed, and the chat, tasks and agents can use it. Nothing changes until you pick its rows in /model.\noff: move every role on it back to your plan, and keep the key.\non: move them back to the key.\nforget: delete it.\nask: ask you again before the next browser goal on it.\nAlone, it lists each key.' , group: 'model' },
  { name: '/mode', args: '[manual|auto-edits|full-auto|plan]', takes: [[one('manual', 'auto-edits', 'full-auto', 'plan')]], help: 'Choose how much a worker may do before it asks', more: 'Alone, it shows the current mode.' , group: 'model', chat: 'runs' },
  { name: '/effort', args: '[low|medium|high|xhigh|max|own]', takes: [[one('low', 'medium', 'high', 'xhigh', 'max', 'own')], [one('fast'), one('ask', 'yes', 'no')]], help: 'Choose how hard the models think in this project', more: 'low is fastest, with lighter thinking. high is careful. xhigh and max think harder for long work. own chooses none: each CLI keeps the level its own settings give it. Alone, it shows the current effort.' , group: 'model' },
  // repo
  { name: '/checks', args: '[write|ci]', takes: [[one('write', 'ci')]], help: 'Show the checks a task here must pass', more: 'Declared in .briefy.json; Briefy never guesses them.\nci: your agent declares the checks this repo runs, each in check-only form.\nwrite: the same as ci.' , group: 'repo', chat: 'runs', chatArgs: ['ci'] },
  { name: '/audit', args: '', takes: BARE, help: 'Run this repo’s dependency audit', more: 'Uses the repo’s own tool (npm, pnpm or bun) and lists known vulnerabilities, worst first, with each fix.' , group: 'repo', chat: 'runs' },
  { name: '/show', args: '[path]', takes: [[TEXT]], help: 'Open a project file or folder in your file manager', more: 'Alone, it opens the project folder. Only paths inside the project open.' , group: 'repo', menu: false, chat: 'runs' },
  { name: '/repo', args: '[name|add|archive|remove] [path]', takes: [[one('add', 'archive', 'remove'), TEXT], [TEXT]], help: 'Show your checkout, or switch repos', more: 'Shows the branch, uncommitted changes, recent commits, and repos whose folder is gone.\n<name>: move this session to that repo.\nadd <path>: add a folder.\narchive <name>: hide the row and keep everything.\nremove <name>: also delete what Briefy keeps for it under ~/.briefy, never your folder.' , group: 'repo' },
  { name: '/init', args: '', takes: BARE, help: 'Make this folder a git repo', more: 'Adds a .gitignore, then commits what is here, so tasks can run.' , group: 'repo' },
  { name: '/publish', args: '<name> [public]', takes: [[WORD, VISIBILITY], [VISIBILITY, WORD]], help: 'Create this repo on GitHub and push', more: 'Asks first, naming the repo, its visibility and the folder. Creates it under your account, private unless you say public, and pushes this branch. Alone, it shows what it would create.' , group: 'repo', weighs: 'publishes', chat: 'runs' },
  { name: '/github', args: '[pr|merge|local|ask]', takes: [[one('pr', 'merge', 'local', 'ask')]], help: 'Choose how full-auto sends work to GitHub', more: 'pr: open pull requests that you merge.\nmerge: open them and merge once GitHub CI is green.\nlocal: merge on this machine only. Nothing is pushed.\nask: ask again before the next push.\nBriefy asks once before a repo’s first push. Alone, it shows the choice.', group: 'repo', menu: false },
  // system
  { name: '/status', args: '[details]', takes: [[one('details')]], help: 'Show work, model, mode and cost', more: 'details: also show limits and full usage.' , group: 'system' },
  { name: '/settings', args: '[tab|plan-chat on|off]', takes: [[one('plan-chat', 'phone', 'files', 'issues'), ON_OFF], [one('chat'), one('keep', 'move')], [one('own-work'), one('sandbox', 'no-sandbox', 'default')], [one('own-work'), one('sandbox', 'no-sandbox', 'default'), one('here')], [TEXT]], help: 'Open settings', more: 'Tabs: Work, Rules, Models, Connections, Look, About. /settings <tab> opens one.\nplan-chat on|off: chat on your plan sign-in inside Briefy.\nchat keep|move: the keep-or-move answer.\nown-work sandbox|no-sandbox|default: where what you type at this machine runs, in every project, or with here in this one. default clears it.\nphone|files|issues on|off: the phone link, made files, or GitHub issues taken as work.\n^A s and ≡ settings at the foot of the sidebar open it too. A client with no dialogs gets settings as text.' , group: 'system' },
  { name: '/budget', args: '[day] [usd]', takes: [[NUMBER], [one('day'), NUMBER]], help: 'Set the spend limit for planned work, or for the day', more: 'Planned work stops and asks before it spends more; past the day’s limit, new work waits and the request under way still ends. Alone, it shows both limits.' , group: 'system' },
  { name: '/browser', args: '[pair|reload|open|close|always]', takes: [[one('pair', 'reload', 'open', 'close')], [one('always'), one('extension', 'door', 'own', 'off')]], help: 'Choose which browser web work uses', more: 'Shows which browser the work uses and why: the extension (paired, connected, how many tabs), your browser through its debugging port, or Briefy’s own Chrome.\npair: show the one setup step.\nreload: load the newest extension in your browser.\nopen: let Briefy open its own Chrome. close: shut it.\nalways <extension|door|own>: always use one. off: use yours where Briefy is connected, else its own.', group: 'system' },
  { name: '/linear', args: '[connect|team <KEY>|off|forget]', takes: [[one('connect', 'off', 'forget')], [one('team'), WORD]], help: 'Turn Linear issues into work here', more: 'Issues labelled briefy become tasks, and each pull request says Fixes <id>.\nconnect: keep the API key sealed.\nteam <KEY>: link this repo to a team.', group: 'system' },
  { name: '/slack', args: '[connect|off]', takes: [[one('connect', 'off')]], help: 'Talk to Briefy in Slack', more: 'In a direct message with its own Slack app.\nconnect: make the app with one link and keep its two tokens sealed.\noff: forget the tokens.', group: 'system' },
  { name: '/login', args: '[<site>|forget <site>]', takes: [[WORD], [one('forget'), WORD]], help: 'Save a site sign-in for Briefy to use', more: 'Asked on two cards, with the password shown as dots. Kept sealed on this machine and never shown to a model.\nforget <site>: remove it.\nAlone, it lists the sites.', group: 'system' },
  { name: '/learn', args: '[idle|decisions] [on|off]', takes: [[one('idle', 'decisions'), ON_OFF]], help: 'Let Briefy learn from your sites and plans', more: 'idle: while nothing runs, learn how the sites you use search, in a spare browser.\ndecisions: keep each browser plan on this machine, to train a local model later.\nBoth are off until you turn one on. Alone, it shows both.', group: 'system' },
  { name: '/record', args: '[url|off]', takes: [[WORD]], help: 'Record visits to your app as tests', more: 'Records each visit in your own Chrome.\n<url>: start recording.\noff: stop.\nAlone, it shows what is recorded and kept.' , group: 'system' },
  { name: '/replay', args: '[url] [#recording|all]', takes: [[WORD, NUMBER], [WORD, one('all')], [NUMBER, WORD], [one('all'), WORD]], help: 'Replay recorded visits and show what differs', more: 'Compares the page, route, console and network.\n<url>: test that build.\n#recording: replay one visit.\nall (default): replay every visit.' , group: 'system' },
  { name: '/update', args: '[agents|automatic|notify|off]', takes: [[one('agents', 'automatic', 'notify', 'off')]], help: 'Check for updates, or choose what a new version does', more: 'Bare, it shows where the update stands: available, downloading, installed and waiting for a restart, done or failed, with what is new, then each agent with a newer release and any new models. The pill in the status line runs it too, or /update agents while it counts agent updates.\nagents: runs each installed agent’s own update.\nautomatic (default): a new version installs itself, and Briefy restarts once agents are between turns.\nnotify: a notice shows; /update installs it.\noff: Briefy never checks; /update still checks when you ask.' , group: 'system' },
  { name: '/help', args: '[topic]', takes: [[WORD]], help: 'Show commands', more: '/help <command>: one command.\n/help <group>: a group of commands.\n/help all: every command.' , group: 'system' },
  // Typed, and off the menu (`menu: false`). The relay and a script have no dialogs, so the typed form stays a
  // handler for every one of them; what the menu does not list is a choice about the **menu**, which is a list of things
  // to do and not a list of everything that answers. `/help all` still lists them, and `/help` does not offer one.
  { name: '/use', args: '<id>', takes: [[WORD], [MODEL]], help: 'Switch the chat model and keep it' , group: 'model', menu: false },
  { name: '/role', args: `<role> [model|${CLEAR}]`, takes: [[one(...ROLES), WORD], [one(...ROLES), MODEL]], help: 'Choose the model for a role', more: `/role <role>: show the choice.\n/role <role> <model>: set it. The worker also takes opus, sonnet or haiku.\n${clearRole('<role>')}: clear it, for example ${clearRole('reviewer')}.` , group: 'model', menu: false },
  { name: '/models', args: '', takes: BARE, help: 'List every model and what a turn costs', more: 'Also each role’s model, with the rule that chose it.' , group: 'model', menu: false },
  { name: '/pin', args: '[task|repo] [adapter]', takes: [[one('repo'), WORD], [TASK, WORD], [one('repo'), MODEL], [TASK, MODEL]], help: 'Always use one model for a task or repo', more: 'With no adapter, it clears the pin.' , group: 'model', menu: false },
  { name: '/room', args: '[cli|login|race|keys|revoke]', takes: DRIVE, help: 'Old name for /drive' , group: 'work', menu: false },
  { name: '/remove', args: '<task>', takes: ONE_TASK, help: 'Remove a finished or stopped task from the board', more: 'Planned work waiting on finished work starts without it; work waiting on a failed task leaves the board with it. /report and /diff still find it, and /resume brings it back. Briefy never merges, publishes or fixes it on its own; /merge and /pr still do. The row menu’s “remove from the crew” and ^A X do the same.' , group: 'work', menu: false },
  { name: '/theme', args: '[clay|paper]', takes: [[one(...THEMES)]], help: 'Choose the colour theme', more: 'clay: dark. paper: light. Alone, it shows the current theme.' , group: 'system', menu: false },
  { name: '/marks', args: '[dots|symbols]', takes: [[one(...MARKS)]], help: 'Choose how worker states are marked', more: 'dots: one dot whose colour shows the state.\nsymbols: a symbol per state, for terminals whose colours you do not trust.\nAlone, it shows the current one.' , group: 'system', menu: false },
  { name: '/context', args: '[add <name> <url|command…> | drop <name>]', takes: [[one('add'), WORD, TEXT], [one('drop'), WORD]], help: 'Manage the code search servers workers use', more: 'Tool servers (MCP) that every worker uses to search your code.\nadd <name> <url|command…>: add one.\ndrop <name>: remove one.\nAlone, it lists them.\nYour own work that may run without the sandbox uses only those you added at a terminal on this machine; /import counts earlier ones as yours.' , group: 'system', menu: false },
  { name: '/relay', args: '', takes: BARE, help: 'Show the phone relay', more: 'The relay this machine connects to, or how to set one up; `briefy pair` shows your phone\'s link in your terminal.' , group: 'system', menu: false },
  { name: '/chatgpt', args: '[sign in]', takes: [[one('sign', 'log'), one('in')], [one('signin', 'login')]], help: 'Show or sign in to your ChatGPT plan for Codex', more: 'Shows whether Briefy holds your ChatGPT plan, whose it is, and where to manage usage.\nsign in: sign in here, in your browser.' , group: 'system', menu: false },
  { name: '/codex-login', args: '[native|sharing|stop off|percent|keep-going]', takes: [[one('native', 'sharing', 'keep-going')], [one('stop'), one('off')], [one('stop'), NUMBER]], help: 'Choose the Codex login Briefy uses', more: 'native: Briefy’s own Codex login for workers and chat. It shows the one sign-in command.\nsharing: share your ChatGPT sign-in.\nstop off|<percent>: an optional weekly stop, off by default.\nkeep-going: continue after a stop.\nAgent CLIs you drive keep their current login.', group: 'model', menu: false },
  // **Two more, typed rather than cut, because their replacement is not there.** The pass cuts a command by
  // moving what it does somewhere better; a cut whose destination does not exist is not a cut, it is a capability
  // deleted — and `no such command: /export — automatic, when a task starts` would be a sentence that is not
  // true. Each is off the menu, each still runs, and plan.md section 26 carries the row and what would close it.
  //
  //  · `/decisions` landed after the audit (P12) and is named in neither of its lists. It answers with a read.
  //  · `/export`'s is "automatic, when a task starts". It is not: `writeRulesFiles` writes the worker's own
  //    worktree at spawn, and `exportManagedSection` writes the **developer's** AGENTS.md in their own checkout,
  //    which `rules-files.ts` says in as many words is deliberately not the same path. Nothing else does it.
  { name: '/decisions', args: '[n]', takes: [[NUMBER]], help: 'Show this repo’s decisions', more: 'Numbered, newest first. Then what Briefy decided for you at full-auto, and what it set aside instead, each with what would release it: the newest 40 lines, with how many more there are.\nn: the newest n lines instead, up to 200.' , group: 'memory', menu: false },
  { name: '/export', args: '', takes: BARE, help: 'Write Briefy’s rules into this checkout', more: 'Writes the managed rules section, so your own tools read the rules too.' , group: 'repo', menu: false },
  // `/dismiss` came back typed (S155): its cut sent you to `x` in the review pane, and the chat, `briefy say` and an
  // MCP host have no pane. It runs the pane's own operation (`harness/dismiss.ts`), and the menu still offers the pane.
  { name: '/dismiss', args: '<task> <n> <why>', takes: [[TASK, NUMBER, TEXT]], help: 'Overrule one finding in a task’s review', more: 'Give your reason. The finding blocks nothing after, and the reason is kept as feedback so the next review does not raise it again. x in the review pane (^G) does the same.' , group: 'task', menu: false },
];

/** Every command the `/` menu lists, in registry order: what there is to *do*, and not everything that answers. */
export const MENU_COMMANDS: readonly Command[] = COMMANDS.filter((c) => c.menu !== false);

/** A bracketed group, which `requiredArgs` drops. */
const GROUP = /\[(?<!\[[^\]]*?\[)[^\]]*\]/gu;

/** `<x>` must be given, `[x]` may be, and brackets win over anything inside them. The gate and the menu both
 *  read this, so a command that needs an argument is never run without one — it used to reach the handler and
 *  answer `no such adapter:` (§13, complaint 2) — and one whose arguments are all optional still runs. A group is read
 *  from the first opener since the last closer, as a search from every opener read it, in one pass (task row 120). */
export const requiredArgs = (c: Command): readonly string[] => [...c.args.replace(GROUP, '').matchAll(/<(?<!<[^>]*?<)([^>]+)>/gu)].map((m) => m[1] ?? '');

export const commandNamed = (name: string): Command | null => COMMANDS.find((c) => c.name === name) ?? null;

/** What a line's words are read against where a slot's set lives outside the table: the names workers go by now. */
export type Known = { readonly workers: () => readonly string[]; /** Whether words are, whole, a name or an id in the model list. */ readonly models?: (said: string) => boolean };
export const NOBODY: Known = { workers: () => [] };

/** `3`, `2.50`, and the marks a number is typed with: `#3`, `$5`. */
const NUMERIC = /^[#$]?\d+(?:\.\d+)?$/u;
const fitsSlot = (slot: Slot, word: string, known: Known): boolean => {
  if (slot.is === 'one') return slot.of.includes(word.toLowerCase());
  if (slot.is === 'task') return namesTask(word, known.workers());
  return slot.is !== 'number' || NUMERIC.test(word);
};

/** The slot a word stands in: the form's own at that place, or its closing `text` or `model`, which takes the rest of the line. */
const slotAt = (form: Form, at: number): Slot | undefined => form[at] ?? (form.at(-1)?.is === 'text' || form.at(-1)?.is === 'model' ? form.at(-1) : undefined);

/** The way of a command's these words read as, or null where they fit none: each word given stands in a slot that
 *  takes it. Whether a line is the command's or a sentence is this and nothing else. */
export const formOf = (c: Command, words: readonly string[], known: Known = NOBODY): Form | null =>
  c.takes.find((form) => words.every((word, at) => { const slot = slotAt(form, at); return slot !== undefined && (slot.is === 'model' ? known.models?.(words.slice(form.length - 1).join(' ')) === true : fitsSlot(slot, word, known)); })) ?? null;

/** A server of yours as `/model add` takes it (D18): a name of one word with no colon — the middle of every model id it
 *  yields — an address a request can be made to, and the **name** of the variable holding its key, if any: a key typed
 *  in its place is never written down (task row 127). Null where the words are not one: the command answers its usage,
 *  and the settings row's ↵ waits for the rest. */
export const endpointOf = (words: readonly string[]): { readonly name: string; readonly url: string; readonly keyEnv: string } | null => {
  const [name = '', url = '', keyEnv = ''] = words;
  return /^[^:\s]+$/u.test(name) && /^https?:\/\/\S+$/u.test(url) && /^(?:[A-Za-z_]\w*)?$/u.test(keyEnv) ? { name, url, keyEnv } : null;
};

export const usageOf = (c: Command): string => `usage: ${c.name}${c.args === '' ? '' : ` ${c.args}`} — ${c.help}`;

/** Text clients get a short starting point; the complete reference stays available on request. */
const helpOn = (topic: string): string | null => {
  if (topic === '') return [
    'Tell Briefy what to build, or use a command:',
    '/status — Show work, model, mode and cost',
    '/agents — List your agent CLIs',
    '/settings — Open settings',
    '/help <command> — Show how to use one command',
    `/help <group> — Show a group: ${GROUPS.join(', ')}`,
    '/help all — Show every command',
  ].join('\n');
  if (topic === 'all') return [...MENU_COMMANDS.map((c) => `${c.name}${c.args === '' ? '' : ` ${c.args}`} — ${c.help}`), '', `also typed, off the menu: ${COMMANDS.filter((c) => c.menu === false).map((c) => c.name).join(' ')}`, ...COMMANDS.filter((c) => c.name === '/role').map(usageOf)].join('\n');
  const group = COMMANDS.filter((c) => c.group === topic);
  if (group.length > 0) return group.map(usageOf).join('\n');
  const command = commandNamed(topic.startsWith('/') ? topic : `/${topic}`);
  return command === null ? null : [usageOf(command), ...(command.more === undefined ? [] : [command.more])].join('\n');
};
/** **What the chat reads of the table** (`act help`): with no name, every command by group with its one line; with one,
 *  its usage, the rest of its help, and whether the chat runs it or only the person types it, from the row that opens it.
 *  A name the table lacks is said to be none, with where a cut one went, and nothing like it is guessed. */
export const chatHelp = (topic: string): string => {
  const name = topic.trim() === '' ? '' : topic.trim().startsWith('/') ? topic.trim() : `/${topic.trim()}`;
  if (name === '') return [...GROUPS.flatMap((group) => [`${group}:`, ...COMMANDS.filter((c) => c.group === group).map((c) => `  ${c.name}${c.args === '' ? '' : ` ${c.args}`} — ${c.help}`)]), 'help <name> gives one command’s arguments, the rest of its help, and whether you run it or the user types it.'].join('\n');
  const command = commandNamed(name);
  if (command === null) return `no such command: ${name} — ${WENT[name] ?? 'help with no name lists every command'}`;
  return [usageOf(command), ...(command.more === undefined ? [] : [command.more]), command.chat !== 'runs' ? 'Only the user types it: name it to them.' : command.chatArgs === undefined ? 'You can run it with act.' : `You can run it with act as ${command.chatArgs.map((w) => `${command.name} ${w}`).join(' or ')}; every other form only the user types.`].join('\n');
};
export const helpText = (topic = ''): string => helpOn(topic) ?? `No help topic named ${topic}. /help shows the common commands, and /help all every one.`;
export const isHelpTopic = (topic: string): boolean => helpOn(topic) !== null;

/** A CLI's own commands for its sign-in and for what guards its calls: the chat's are Briefy's, so a line never passes one
 *  on, a CLI that lists it included (`cli-commands.ts`). */
/** What stands before a command of the chat's own CLI whose plain name is Briefy's. */
export const CLI_WORD = '/cli';
const CLI_GUARDS = ['logout', 'permissions', 'hooks', 'sandbox', 'add-dir'] as const;
const IN_THE_CLI = 'it changes your CLI’s own sign-in or guards: run your CLI in a terminal of its own and type it there';
/** The CLI's commands a chat never passes on, and what to do instead: what changes its sign-in or guards, and what acts on
 *  the conversation Briefy holds or on its model and level, which would leave Briefy showing another than the chat is on. */
const KEPT: Readonly<Record<string, string>> = {
  ...Object.fromEntries([...CLI_GUARDS, 'login'].map((name) => [name, IN_THE_CLI])),
  ...Object.fromEntries(['clear', 'model', 'effort'].map((name) => [name, `it changes the chat Briefy holds, so only Briefy’s own runs here: type /${name}`])),
  resume: 'the chat goes on with the conversation Briefy holds; /resume <id> goes on with a task',
};
export const isKept = (name: string): boolean => KEPT[name] !== undefined;
/** Why `/cli <name>` is not passed on, or null where the line is not one that is kept. */
export const keptSaid = (line: string): string | null => {
  const [first = '', name = ''] = line.trim().split(/\s+/u);
  return first === CLI_WORD && isKept(name) ? `${first} ${name} is not passed on — ${KEPT[name] ?? ''}` : null;
};

/** **Where a command that was cut went.** This is the whole reason the twenty were *cut* rather than hidden: a
 *  person who types `/hunks` has to be told where hunks are now, not told nothing. Every one moved into a card,
 *  a pane, a key or an automatic step (`notes/sessions/2026-09-08-commands-audit.md`, and pass 4 §1's table) —
 *  so the sentence names the thing that does it today, in the words the screen it lives on uses.
 *
 *  It is a table and not a lookup on the registry on purpose: these names are **gone** from the registry, and a
 *  row here is the only record left that they were ever typed. It costs one line each and it is what stops the
 *  cut from being a hole. */
const WENT: Readonly<Record<string, string>> = {
  ...Object.fromEntries(CLI_GUARDS.map((name) => [`/${name}`, IN_THE_CLI])),
  '/commit': '/merge on a dirty checkout raises a card: commit, stash or cancel, and it carries the merge on',
  '/stash': '/merge on a dirty checkout raises a card: commit, stash or cancel, and it carries the merge on',
  '/hunks': 'the review pane walks the hunks — ^G on a worker',
  '/reject': 'r on a hunk in the review pane (^G) takes it back as a commit of yours',
  '/open': 'the worktree is on the task\'s title row, and in /report',
  '/board': 'the sidebar is the board; /status says what is running',
  '/grants': 'the grants section of /memory',
  '/revoke': 'd on a grant in /memory',
  '/policy': '/models shows each role\'s row and the rule that decided it; /pin covers the rest',
  '/sessions': 'gone: adopting a vendor session had one caller, no flow and no drive note behind it',
  '/adopt': 'gone: adopting a vendor session had one caller, no flow and no drive note behind it',
  '/rescan': 'automatic, on attach',
  '/cost': '/status, and the right of the action bar while you work',
  '/quit': '/exit leaves briefy; the daemon keeps running',
  '/eye': 'gone: nothing used the model it downloaded; the eye folder in ~/.briefy can be deleted',
};

/** Whether a slash name the table lacks is one that was cut: the only other exact name a line runs as a command by. A
 *  near miss is no command: the line is the chat model's, which can ask whether a command was meant. */
export const wasCut = (name: string): boolean => WENT[name] !== undefined;

/** What a slash line no handler takes is answered with: where a cut command went, or where every command is listed. */
export const noSuchCommand = (said: string): string => {
  const [first = ''] = said.trim().split(/\s+/u);
  return keptSaid(said) ?? `no such command: ${first} — ${WENT[first] ?? '/help all lists every command'}`;
};
