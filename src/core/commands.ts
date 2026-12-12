// Slash commands (R7): one list feeds the front's /help and the client's completion menu.
// Its argument hints and descriptions belong to client help's wording, even though the catalog is shared.
import { withinOneEdit } from './tokens.js';

/** What a command acts on. The menu stops helping after the command name when forty-three of them arrive as one
 *  flat list (the surface list, 2.1c iii): a developer looking for "how do I undo that merge" is scanning a wall
 *  of unrelated verbs. Grouped by the noun, because that is what someone actually knows before they start
 *  looking — they know they want to do something to a *task*, or to *memory*. */
export const GROUPS = ['work', 'task', 'memory', 'model', 'repo', 'system'] as const;
type Group = (typeof GROUPS)[number];

export type Command = {
  readonly name: string;
  readonly args: string;
  /** One line, sentence case, no period: what the menu, the palette and `/help all` show (2026-12-12, the owner:
   *  professional wording; the leading coding CLIs' and gh's command lists read this way). */
  readonly help: string;
  /** The rest, in full sentences, one option to a line: what `/help <command>` adds under the usage. */
  readonly more?: string;
  readonly group: Group;
  /** Task-name resolution where the display hint is the neutral `<id>` (planned work also takes an id).
   *  Other commands' ids, such as memory and model ids, must never resolve against the crew. */
  readonly taskArg?: number;
  /** Whether the `/` menu lists it. Absent means yes. The commands whose surface is a dialog — the picker's tabs,
   *  the settings dialog — are typed-only, because the relay and a script have no dialogs and the typed form has
   *  to stay, while the menu stops offering a name whose answer is somewhere you already are. */
  readonly menu?: boolean;
  /** Nothing the conversation decided (`harness/ledger.ts`), whatever it is typed with: it only shows what is there,
   *  or it is the ledger's own edit (`/ledger strike`), which the ledger keeps as itself and not as a decision, or its
   *  words may be a secret (`/key <vendor> <key>` typed on one line): a decision is quoted to the model every turn. */
  readonly reads?: true;
};

/** In group order, because the menu draws them in registry order and a developer looking for a command
 *  knows the noun before the verb (2.1c iii). The `group` field is what a heading would read from; the order is
 *  what makes the list navigable without one. */
export const COMMANDS: readonly Command[] = [
  // work
  { name: '/diff', args: '<id>', help: 'Show what a task changed on its branch' , group: 'work', taskArg: 0, reads: true },
  { name: '/merge', args: '<id>', help: 'Merge finished work into its target branch', more: 'The task’s line shows the target, such as → main. It is not always the branch your checkout is on. If your checkout has uncommitted changes, a card asks first.' , group: 'work', taskArg: 0 },
  { name: '/into', args: '<task> [branch]', help: 'Show or change the branch a task merges into', more: 'A task keeps its branch from the moment it opens: your rule’s branch, or else the branch your checkout was on. Only this command changes it. With no branch, it shows where the task will merge.' , group: 'work' },
  { name: '/pr', args: '<id>', help: 'Push a task’s branch and open a pull request', more: 'Needs the GitHub CLI (gh).' , group: 'work', taskArg: 0 },
  { name: '/report', args: '<id>', help: 'Show a task’s full report', more: 'Changes, decisions, lessons, findings, and where its worktree is.' , group: 'work', taskArg: 0, reads: true },
  { name: '/drop', args: '<id>', help: 'Throw a task away', more: 'Stops it, closes its PR, deletes its branch here and on origin, removes its checkout; git keeps the last commit.' , group: 'work', taskArg: 0 },
  { name: '/done', args: '[task]', help: 'Check the work of an agent CLI you drive', more: 'Briefy reads what the agent committed, runs your repo’s checks and has another model review it. A card shows what the agent claimed beside what was verified.' , group: 'work' },
  { name: '/agents', args: '', help: 'List your agent CLIs', more: 'The agents open here that you can go back into, and the CLIs you can start one on. The same list as ▸ agents on the tab strip.' , group: 'work', reads: true },
  { name: '/drive', args: '[cli|login|spec|race|keys|revoke]', help: 'Open an agent CLI to drive yourself', more: 'With a CLI name, it opens that CLI on its own screen, in its own copy of your repo inside the sandbox. Alone, it lists the open agents and the CLIs you can start. Ctrl+Q goes back to Briefy and leaves it running, and Ctrl+Q again returns. /done checks the work and has another model review it.\nlogin <cli>: keep a long-lived token for that CLI, sealed.\nspec <cli> <prompt>: another model writes the tests first and shows them to you, then the CLI makes them pass.\nrace <cli> <cli> <prompt>: two CLIs work on one prompt. Briefy shows only the winner, picked by its checks and review.\nkeys [task]: every sign-in a CLI or worker holds a stand-in for, with its calls and refusals, never the value.\nrevoke <task|all>: revoke one, or all.' , group: 'work' },
  { name: '/turns', args: '[task] [n]', help: 'List the turns of an agent CLI you drive', more: 'Every prompt you sent it, what each turn changed and which were undone. With n, that turn’s own diff.' , group: 'work', reads: true },
  { name: '/failures', args: '[days | sizes]', help: 'Show why tasks in this repo failed', more: 'Failed and blocked tasks, counted by cause, and the newest few as they ended.\ndays: the share of work that finished each day with no stop, and what stopped the rest.\nsizes: per route, the share finished in each length band, against an 80% target.' , group: 'work', reads: true },
  { name: '/study', args: '', help: 'Show what driving agent CLIs costs you', more: 'Active minutes per merged change, by hand and on their own, and the clean-round streak that earns auto-take.' , group: 'work', reads: true },
  { name: '/undo', args: '[task] [n]', help: 'Undo the file changes of an agent CLI turn', more: 'Puts the files back as they were before its newest turn that changed a file, or before turn n and every turn after it. What was there is kept.' , group: 'work' },
  { name: '/again', args: '<cli> [task] [n]', help: 'Retry an agent CLI turn in another CLI', more: 'It opens where the turn began, with the same first prompt. /turns compares the two.' , group: 'work' },
  { name: '/race', args: '<line>', help: 'Run the same work on every worker model', more: 'All run at once. The best result, by evidence, goes out.' , group: 'work' },
  { name: '/every', args: '[when line]', help: 'Run a line on a schedule', more: 'Times: night, hour, week, day 06:30, monday 09:00. At that time the line runs as if you typed it. Alone, it lists the schedules.' , group: 'work' },
  // task
  { name: '/plan', args: '<line>', help: 'Plan your request into tasks before anything runs' , group: 'task' },
  { name: '/resume', args: '<id> [what holds]', help: 'Continue paused or failed work', more: 'It continues from its last checkpoint. With words, it continues with them settled. For planned work, it continues what you paused.' , group: 'task', taskArg: 0 },
  { name: '/tell', args: '<task> <words>', help: 'Send a message to a running task', more: 'The task reads it at its next checkpoint. An agent CLI you drive that is at rest takes your words as its next prompt and opens again on its session. With no words, Briefy sends your last request. Sent to planned work (/tell g3 …), it is kept as your word for every later task of it.' , group: 'task' },
  { name: '/pause', args: '<id>', help: 'Pause a task at its next checkpoint', more: 'A queued task does not start until you /resume it. For planned work, its queued tasks wait too.' , group: 'task', taskArg: 0 },
  { name: '/kill', args: '<task>', help: 'Stop a task now', more: 'Its worktree stays.' , group: 'task' },
  { name: '/recheck', args: '<id>', help: 'Run failed planned work’s checks again', more: 'Runs on its branch with its tasks as they are. Nothing new is filed. A task of it merging does this too.' , group: 'task' },
  { name: '/first', args: '<task>', help: 'Move a queued task to the front', more: 'It starts when the next slot frees. Nothing running stops.' , group: 'task' },
  { name: '/trace', args: '<task>', help: 'Show a task’s recent events', more: 'What it did, what it was asked and what it was told.' , group: 'task', reads: true },
  { name: '/rename', args: '<task> [name]', help: 'Name a worker', more: 'Your name for a worker, Briefy’s own or an agent of yours, shows on its row, its tab and the board, and every command that takes a task accepts it. With no name, it shows the name or offers one. The worker’s own number gives the number back.' , group: 'task' },
  // memory
  { name: '/why', args: '<memory|words>', help: 'Show where a rule came from', more: 'What corrected it, what it compiled to and when it last applied.' , group: 'memory', reads: true },
  { name: '/memory', args: '[kind]', help: 'Show what Briefy remembers for you', more: 'Rules, feedback, project facts, decisions and the permissions under them.' , group: 'memory', reads: true },
  { name: '/forget', args: '<id>', help: 'Remove one fact from memory' , group: 'memory' },
  { name: '/import', args: '', help: 'Import what your agent CLIs already know here', more: 'Reads this repo’s instruction files, yours in each CLI’s home folder, and the notes they kept for this repo that still hold. A card shows them first. Each is then kept as memory, and a rule as if you had typed it. No file of theirs changes.' , group: 'memory' },
  { name: '/ledger', args: '[all|strike|correct] [n] [words]', help: 'Show what this conversation decided', more: 'Your decisions, the facts you stated and what Briefy said it would do.\nall: include the closed ones.\nstrike <n>: remove one.\ncorrect <n> <words>: correct one in your words. The next turn reads it.' , group: 'memory', reads: true },
  // model
  // The grammar stays `[task|on|off]`: `/review <task> again` is the one word that spends, and it is said in the
  // help and again in the answer you are looking at when you would want it. A nested `[again]` reads as one
  // token to the menu's corpus parser (`ui/menu.ts literalWords`) and takes `on` and `off` off the menu.
  { name: '/review', args: '[task|on|off]', help: 'Show a task’s review, or turn reviews on or off', more: '/review <task> again: a fresh review on another model.\n/review pr <n>: review a pull request on GitHub.\n/review prs on|off: review every pull request in this repo.' , group: 'model' },
  { name: '/suggest', args: '[sure|every|off]', help: 'Choose when Briefy suggests your next message', more: 'The suggestion shows dimmed in the empty box after an answer. Tab takes it and Enter sends it.\nsure (default): only when Briefy is sure.\nevery: every suggestion, the chat model’s own where it makes one.\noff: none.' , group: 'model' },
  { name: '/tests', args: '[off|auto|on]', help: 'Choose whether a tester writes tests first', more: 'off (default): no tester. Your checks still gate every merge.\nauto: large tasks only.\non: every task that writes code.' , group: 'model' },
  { name: '/switch', args: '<task> <model> [effort] [line]', help: 'Move a running task to another model', more: 'At the effort you name. On the same provider it moves live on its session, with nothing redone. On another provider it moves at its next checkpoint with a handoff. An agent CLI you drive is handed to the other CLI with your requests and what changed. s on its row opens the picker.' , group: 'model' },
  { name: '/model', args: '[add <name> <url> [KEY_ENV]]', help: 'Show the chat model and the models tasks can use', more: 'add <name> <url> [KEY_ENV]: add your own OpenAI-compatible server. KEY_ENV is the name of the variable that holds its key. Leave it out for a server with no key.' , group: 'model' },
  { name: '/key', args: '[vendor] [off|on|forget]', help: 'Add or manage your own API keys', more: 'Paste a key once on a card. Briefy checks it and keeps it sealed, and the chat, tasks and agents can use it. Nothing changes until you pick its rows in /model.\noff: move every role on it back to your plan, and keep the key.\non: move them back to the key.\nforget: delete it.\nAlone, it lists each key.' , group: 'model', reads: true },
  { name: '/mode', args: '[manual|auto-edits|full-auto|plan]', help: 'Choose how much a worker may do before it asks', more: 'Alone, it shows the current mode.' , group: 'model' },
  { name: '/effort', args: '[low|medium|high|xhigh|max]', help: 'Choose how much care work gets in this project', more: 'low is fastest, with a quick review and lighter thinking. high is careful. xhigh and max think harder for long work. Alone, it shows the current effort.' , group: 'model' },
  // repo
  { name: '/checks', args: '[write|ci]', help: 'Show the checks a task here must pass', more: 'Declared in .briefy.json; Briefy never guesses them.\nci: your agent declares the checks this repo runs, each in check-only form.\nwrite: the same as ci.' , group: 'repo' },
  { name: '/audit', args: '', help: 'Run this repo’s dependency audit', more: 'Uses the repo’s own tool (npm, pnpm or bun) and lists known vulnerabilities, worst first, with each fix.' , group: 'repo' },
  { name: '/show', args: '[path]', help: 'Open a project file or folder in your file manager', more: 'Alone, it opens the project folder. Only paths inside the project open.' , group: 'repo', menu: false, reads: true },
  { name: '/repo', args: '[name|add|archive|remove] [path]', help: 'Show your checkout, or switch repos', more: 'Shows the branch, uncommitted changes, recent commits, and repos whose folder is gone.\n<name>: move this session to that repo.\nadd <path>: add a folder.\narchive <name>: hide the row and keep everything.\nremove <name>: also delete what Briefy keeps for it under ~/.briefy, never your folder.' , group: 'repo' },
  { name: '/init', args: '', help: 'Make this folder a git repo', more: 'Adds a .gitignore, then commits what is here, so tasks can run.' , group: 'repo' },
  { name: '/publish', args: '<name> [public]', help: 'Create this repo on GitHub and push', more: 'Creates it under your account, private unless you say public, and pushes this branch. Alone, it shows what it would create.' , group: 'repo' },
  { name: '/github', args: '[pr|merge|local|ask]', help: 'Choose how full-auto sends work to GitHub', more: 'pr: open pull requests that you merge.\nmerge: open them and merge once GitHub CI is green.\nlocal: merge on this machine only. Nothing is pushed.\nask: ask again before the next push.\nBriefy asks once before a repo’s first push. Alone, it shows the choice.', group: 'repo', menu: false },
  // system
  { name: '/status', args: '[details]', help: 'Show work, model, mode and cost', more: 'details: also show limits and full usage.' , group: 'system', reads: true },
  { name: '/settings', args: '[tab|plan-chat on|off]', help: 'Open settings', more: 'Tabs: Work, Rules, Models, Connections, Look, About. /settings <tab> opens one.\nplan-chat on|off: chat on your plan sign-in inside Briefy.\nchat keep|move: the keep-or-move answer.\nfilms|phone|files on|off: pull request videos, the phone link, or made files.\n^A s and ≡ settings at the foot of the sidebar open it too. A client with no dialogs gets settings as text.' , group: 'system' },
  { name: '/budget', args: '[usd]', help: 'Set the spend limit for one piece of planned work', more: 'Planned work stops and asks before it spends more. Alone, it shows the limit.' , group: 'system' },
  { name: '/browser', args: '[pair|open|close|always <door>]', help: 'Choose which browser web work uses', more: 'Shows which browser the work uses and why: the extension (paired, connected, how many tabs), your browser through its debugging port, or Briefy’s own Chrome.\npair: show the one setup step.\nopen: let Briefy open its own Chrome. close: shut it.\nalways <extension|door|own>: always use one. off: use yours where Briefy is connected, else its own.', group: 'system' },
  { name: '/linear', args: '[connect|team <KEY>|off|forget]', help: 'Turn Linear issues into work here', more: 'Issues labelled briefy become tasks, and each pull request says Fixes <id>.\nconnect: keep the API key sealed.\nteam <KEY>: link this repo to a team.', group: 'system' },
  { name: '/slack', args: '[connect|off]', help: 'Talk to Briefy in Slack', more: 'In a direct message with its own Slack app.\nconnect: make the app with one link and keep its two tokens sealed.\noff: forget the tokens.', group: 'system' },
  { name: '/login', args: '[<site>|forget <site>]', help: 'Save a site sign-in for Briefy to use', more: 'Asked on two cards, with the password shown as dots. Kept sealed on this machine and never shown to a model.\nforget <site>: remove it.\nAlone, it lists the sites.', group: 'system' },
  { name: '/learn', args: '[idle|decisions] [on|off]', help: 'Let Briefy learn from your sites and plans', more: 'idle: while nothing runs, learn how the sites you use search, in a spare browser.\ndecisions: keep each browser plan on this machine, to train a local model later.\nBoth are off until you turn one on. Alone, it shows both.', group: 'system' },
  { name: '/eye', args: '[on|off]', help: 'Use a local model for unnamed page controls', more: 'A model on this machine looks at page controls that have no name, instead of your chat model.\non: download it, after a card that shows its size.\noff: remove it.\nAlone, it shows the setting.' , group: 'system' },
  { name: '/record', args: '[url|off]', help: 'Record visits to your app as tests', more: 'Records each visit in your own Chrome.\n<url>: start recording.\noff: stop.\nAlone, it shows what is recorded and kept.' , group: 'system' },
  { name: '/replay', args: '[url] [#recording|all]', help: 'Replay recorded visits and show what differs', more: 'Compares the page, route, console and network.\n<url>: test that build.\n#recording: replay one visit.\nall (default): replay every visit.' , group: 'system' },
  { name: '/update', args: '[automatic|notify|off]', help: 'Check for updates, or choose what a new version does', more: 'Bare, it shows where the update stands: available, downloading, installed and waiting for a restart, done or failed, with what is new. The pill in the status line runs it too.\nautomatic (default): a new version installs itself, and Briefy restarts once agents are between turns.\nnotify: a notice shows; /update installs it.\noff: Briefy never checks; /update still checks when you ask.' , group: 'system', reads: true },
  { name: '/help', args: '[topic]', help: 'Show commands', more: '/help <command>: one command.\n/help <group>: a group of commands.\n/help all: every command.' , group: 'system', reads: true },
  // Typed, and off the menu (`menu: false`). The relay and a script have no dialogs, so the typed form stays a
  // handler for every one of them; what the menu does not list is a choice about the **menu**, which is a list of things
  // to do and not a list of everything that answers. `noSuchCommand` still knows them, so a near miss suggests
  // one and `/help` does not offer one.
  { name: '/use', args: '<id>', help: 'Switch the chat model and keep it' , group: 'model', menu: false },
  { name: '/role', args: '<role> [model|clear]', help: 'Choose the model for a role', more: '/role <role>: show the choice.\n/role <role> <model>: set it. The worker also takes opus, sonnet or haiku.\n/role <role> clear: clear it, for example /role reviewer clear.' , group: 'model', menu: false },
  { name: '/models', args: '', help: 'List every model and what a turn costs', more: 'Also each role’s model, with the rule that chose it.' , group: 'model', menu: false, reads: true },
  { name: '/pin', args: '[task|repo] [adapter]', help: 'Always use one model for a task or repo', more: 'With no adapter, it clears the pin.' , group: 'model', menu: false },
  { name: '/room', args: '[cli|login|spec|race|keys|revoke]', help: 'Old name for /drive' , group: 'work', menu: false },
  { name: '/remove', args: '<task>', help: 'Remove a finished or stopped task from the board', more: 'Planned work waiting on it continues, and /report and /diff still find it. The row menu’s “remove from the crew” and ^A X do the same.' , group: 'work', menu: false },
  { name: '/theme', args: '[clay|paper]', help: 'Choose the colour theme', more: 'clay: dark. paper: light. Alone, it shows the current theme.' , group: 'system', menu: false },
  { name: '/marks', args: '[dots|symbols]', help: 'Choose how worker states are marked', more: 'dots: one dot whose colour shows the state.\nsymbols: a symbol per state, for terminals whose colours you do not trust.\nAlone, it shows the current one.' , group: 'system', menu: false },
  { name: '/context', args: '[add <name> <url|command…> | drop <name>]', help: 'Manage the code search servers workers use', more: 'Tool servers (MCP) that every worker uses to search your code.\nadd <name> <url|command…>: add one.\ndrop <name>: remove one.\nAlone, it lists them.' , group: 'system', menu: false },
  { name: '/relay', args: '', help: 'Show the phone relay and its link', more: 'The relay this machine connects to and the link your phone opens, or how to set one up.' , group: 'system', menu: false, reads: true },
  { name: '/chatgpt', args: '[sign in]', help: 'Show or sign in to your ChatGPT plan for Codex', more: 'Shows whether Briefy holds your ChatGPT plan, whose it is, and where to manage usage.\nsign in: sign in here, in your browser.' , group: 'system', menu: false },
  { name: '/codex-login', args: '[native|sharing|stop off|percent|keep-going]', help: 'Choose the Codex login Briefy uses', more: 'native: Briefy’s own Codex login for workers and chat. It shows the one sign-in command.\nsharing: share your ChatGPT sign-in.\nstop off|<percent>: an optional weekly stop, off by default.\nkeep-going: continue after a stop.\nAgent CLIs you drive keep their current login.', group: 'model', menu: false },
  { name: '/own-calls', args: '[on|off]', help: 'Choose where Briefy’s own model calls run', more: 'For this project. on (default): Briefy’s plan, reviews and final check run in your agents’ own sessions. Its code rules decide permissions, unanswered worker questions, what follows a failed check, and review depth, with no model call. Permissions they cannot settle ask you or wait.\noff: use Briefy’s own separate calls, until that way is removed.\nAlone, it shows the setting.', group: 'model', menu: false },
  // **Three more, typed rather than cut, because their replacement is not there.** The pass cuts a command by
  // moving what it does somewhere better; a cut whose destination does not exist is not a cut, it is a capability
  // deleted — and `no such command: /export — automatic, when a task starts` would be a sentence that is not
  // true. Each is off the menu, each still runs, and plan.md section 26 carries the row and what would close it.
  //
  //  · `/decisions` landed after the audit (P12) and is named in neither of its lists. It answers with a read.
  //  · `/override`'s destination is "an answer on the card that refused". A `deny` ruling is a sentence, not a
  //    card, and the override itself lives in the ratchet — so there is no card to put the answer on yet.
  //  · `/export`'s is "automatic, when a task starts". It is not: `writeRulesFiles` writes the worker's own
  //    worktree at spawn, and `exportManagedSection` writes the **developer's** AGENTS.md in their own checkout,
  //    which `rules-files.ts` says in as many words is deliberately not the same path. Nothing else does it.
  { name: '/decisions', args: '', help: 'Show this repo’s decisions', more: 'Numbered, newest first. Then what Briefy decided for you under a “never ask me” rule, and what it set aside instead, each with the rule that would release it.' , group: 'memory', menu: false, reads: true },
  { name: '/override', args: '<memory> <why>', help: 'Let a rule’s next refusal through, once', more: 'Needs a reason. Overriding twice in a row demotes the rule.' , group: 'memory', menu: false },
  { name: '/export', args: '', help: 'Write Briefy’s rules into this checkout', more: 'Writes the managed rules section, so your own tools read the rules too.' , group: 'repo', menu: false },
  // `/dismiss` came back typed (S155): its cut sent you to `x` in the review pane, and the chat, `briefy say` and an
  // MCP host have no pane. It runs the pane's own operation (`harness/dismiss.ts`), and the menu still offers the pane.
  { name: '/dismiss', args: '<task> <n> <why>', help: 'Overrule one finding in a task’s review', more: 'Give your reason. The finding blocks nothing after, and the reason is kept as feedback so the next review does not raise it again. x in the review pane (^G) does the same.' , group: 'task', menu: false },
];

/** Every command the `/` menu lists, in registry order: what there is to *do*, and not everything that answers. */
export const MENU_COMMANDS: readonly Command[] = COMMANDS.filter((c) => c.menu !== false);

/** A bracketed group, `requiredArgs` drops and `argSlots` counts as one word. */
const GROUP = /\[(?<!\[[^\]]*?\[)[^\]]*\]/gu;

/** `<x>` must be given, `[x]` may be, and brackets win over anything inside them. The gate and the menu both
 *  read this, so a command that needs an argument is never run without one — it used to reach the handler and
 *  answer `no such adapter:` (§13, complaint 2) — and one whose arguments are all optional still runs. A group is read
 *  from the first opener since the last closer, as a search from every opener read it, in one pass (task row 120). */
export const requiredArgs = (c: Command): readonly string[] => [...c.args.replace(GROUP, '').matchAll(/<(?<!<[^>]*?<)([^>]+)>/gu)].map((m) => m[1] ?? '');

export const commandNamed = (name: string): Command | null => COMMANDS.find((c) => c.name === name) ?? null;

/** Where a command takes a task, counted in the words after its name — `/tell <task> <words>` 0, `/again <cli> [task] [n]`
 *  1 — read off its own arguments unless its neutral id hint declares the slot; -1 where it takes none. */
export const taskSlot = (c: Command): number => c.taskArg ?? c.args.split(/\s+/u).findIndex((a) => a.replace(/[<>[\]]/gu, '').split('|').includes('task'));

/** How many words a command takes after its name, read off its own arguments with a bracketed group as one, read as
 *  `requiredArgs` reads it — `/status [details]` 1, `/rename <task> [name]` 2, `/model [add <name> <url> [KEY_ENV]]` 1: the words
 *  past a group's first are its handler's to read, so `/model what is sonnet doing` is three words unread, never four
 *  declared. A word inside them is its argument, read or not, and never a sentence past it (S22). */
export const argSlots = (c: Command): number => c.args.replace(GROUP, '[]').split(/\s+/u).filter((a) => a !== '').length;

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
export const helpText = (topic = ''): string => {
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
  return command === null ? `No help topic named ${topic}. /help shows the common commands, and /help all every one.` : [usageOf(command), ...(command.more === undefined ? [] : [command.more])].join('\n');
};

/** The literal words an argument list *offers* — `[manual|auto-edits|full-auto|plan]` — as against the
 *  `<placeholders>` `requiredArgs` reads. A switch line names one of these, so nothing has to be guessed. */
const optionsOf = (c: Command): readonly string[] => [...c.args.matchAll(/\[(?<!\[[^\]]*?\[)([^\]]+)\]/gu)].flatMap((m) => (m[1] ?? '').split('|'));

/** Every word a line can name and the command it means. Options first and names second, so a name wins the
 *  collision: "turn on plan mode" means `/mode`, though `plan` is also what `/mode` offers. */
const SWITCH_WORDS: ReadonlyMap<string, string> = new Map([
  ...COMMANDS.flatMap((c) => optionsOf(c).map((o): readonly [string, string] => [o, `${c.name} ${o}`])),
  ...COMMANDS.map((c): readonly [string, string] => [c.name.slice(1), c.name]),
]);

// The words named start past the blanks (row 41): from inside them, before a break, they cost the square of the run.
const SWITCH = /^turn\s+(?:on|off)\s+(?!\s)(.+)$/iu;

/** "turn on full auto" is a line to Briefy about Briefy — the router says so — and it is not a slash command and
 *  never was one, so it reached the dispatcher, found no handler, and got the whole list. The dial it names is
 *  spelled out in the registry itself, so the command it meant can be found rather than guessed: the whole tail
 *  hyphenated first ("full auto" → `full-auto`), then its words from the last back, because the noun a switch
 *  line is about is the one it ends on ("the task board" is `/board`, not a `<task>` argument). */
/** The words a switch line could be naming, best first: the whole tail hyphenated ("full auto" → `full-auto`),
 *  then its words from the last back, because the noun a switch line is about is the one it ends on ("the task
 *  board" is the board, not a `<task>` argument). One reading, two readers (R7). */
const switchWords = (line: string): readonly string[] => {
  const target = SWITCH.exec(line)?.[1]?.trim().toLowerCase();
  return target === undefined ? [] : [target.replace(/\s+/gu, '-'), ...target.split(/\s+/u).reverse()];
};

const switchMeant = (line: string): string | null => switchWords(line).map((w) => SWITCH_WORDS.get(w)).find((c) => c !== undefined) ?? null;

/** **Where a command that was cut went.** This is the whole reason the twenty were *cut* rather than hidden: a
 *  person who types `/hunks` has to be told where hunks are now, not told nothing. Every one moved into a card,
 *  a pane, a key or an automatic step (`notes/sessions/2026-09-08-commands-audit.md`, and pass 4 §1's table) —
 *  so the sentence names the thing that does it today, in the words the screen it lives on uses.
 *
 *  It is a table and not a lookup on the registry on purpose: these names are **gone** from the registry, and a
 *  row here is the only record left that they were ever typed. It costs one line each and it is what stops the
 *  cut from being a hole. */
const WENT: Readonly<Record<string, string>> = {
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
};

/** The same names, reachable from a switch line: "turn on the task board" is about the board, and the board is
 *  somewhere now. Read **before** `switchMeant`, or the line falls through to whatever else its words happen to
 *  match — `task` is an option of `/pin [task|repo]`, so with `/board` gone that line suggested `/pin task`
 *  (found by re-running the registry's own test after the cut). */
const SWITCH_CUT: ReadonlyMap<string, string> = new Map(Object.keys(WENT).map((n): readonly [string, string] => [n.slice(1), n]));

const switchCut = (line: string): string | null => switchWords(line).map((w) => SWITCH_CUT.get(w)).find((n) => n !== undefined) ?? null;

/** What a line the handler table has no entry for is answered with. It used to be the whole registry: `/hlep`,
 *  and the `/usage` and `/compact` a developer types here out of habit from another CLI, were each answered with
 *  forty-five lines, not one of which said the name was wrong or named it back — and the request was gone
 *  (bugs.md, R27 2026-09-05). One line instead: what was typed, and either where it went or the command it is
 *  one keystroke from. `/help` is the one name with no handler whose answer *is* the list, and the caller keeps
 *  it. */
/** Where a name this pass cut went, whether it was typed with a slash or spelled out. A near miss could never
 *  say it: `/grants` is one edit from nothing, and `/boadr` suggesting `/board` would name a command that no
 *  longer exists. Its own function because `noSuchCommand` is at the complexity cap without it. */
const wentTo = (line: string, first: string): string | null => {
  const cut = line.startsWith('/') ? (WENT[first] === undefined ? null : first) : switchCut(line);
  return cut === null ? null : (WENT[cut] ?? null);
};

export const noSuchCommand = (said: string): string => {
  const line = said.trim();
  const [first = ''] = line.split(/\s+/u);
  const slash = line.startsWith('/');
  const went = wentTo(line, first);
  if (went !== null) return `no such command: ${slash ? first : line} — ${went}`;
  const near = COMMANDS.find((c) => withinOneEdit(c.name, first))?.name;
  // The arguments go with the suggestion: `/mrege 3` meant `/merge 3`, and nothing that was typed is dropped.
  const meant = slash ? (near === undefined ? null : `${near}${line.slice(first.length)}`) : switchMeant(line);
  return `no such command: ${slash ? first : line}${meant === null ? ' — /help all lists every command' : ` — did you mean ${meant}?`}`;
};
