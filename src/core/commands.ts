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
  readonly help: string;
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
  { name: '/diff', args: '<id>', help: 'what this work changed on its branch' , group: 'work', taskArg: 0, reads: true },
  { name: '/merge', args: '<id>', help: 'merge finished work into the branch it lands on — its line says which, `→ main` — never just the one your checkout is on; a dirty checkout raises a card' , group: 'work', taskArg: 0 },
  { name: '/into', args: '<task> [branch]', help: 'the branch a task lands on when you merge it — kept with it from the moment it opens (your rule\'s, else the branch your checkout was on) and changed only here; alone it says where it lands' , group: 'work' },
  { name: '/pr', args: '<id>', help: 'push its branch and open a pull request (needs gh)' , group: 'work', taskArg: 0 },
  { name: '/report', args: '<id>', help: 'the full report: changes, decisions, lessons, findings, and where its worktree is' , group: 'work', taskArg: 0, reads: true },
  { name: '/drop', args: '<id>', help: 'remove its worktree (its branch stays)' , group: 'work', taskArg: 0 },
  { name: '/done', args: '[task]', help: 'the work of a CLI you drive, checked: what it left committed, your repo\'s checks run, another model reads it, and a card puts what the agent claimed beside what was verified' , group: 'work' },
  { name: '/agents', args: '', help: 'your own agent CLIs: the ones open here to go back into, and the CLIs to start one on — what ▸ agents on the tab strip opens' , group: 'work', reads: true },
  { name: '/drive', args: '[cli|login|spec|race|keys|revoke]', help: 'your own agent CLI, named as you type it, for you to drive on its own screen — alone, the agents open here and the CLIs to start one on, to pick from — in its own copy of your repo inside the jail — ctrl+q goes back to Briefy and leaves it running, ctrl+q again comes back, /done checks it and has another model review it · login <cli> keeps a long-lived token for that CLI, sealed · spec <cli> <prompt>: another model writes the tests first, shown to you, then the CLI makes them pass · race <cli> <cli> <prompt>: two CLIs on one prompt, only the winner shown, picked by its checks and review · keys [task]: every login a CLI or worker holds a placeholder for — its calls and the ones refused, never a value · revoke <task|all> cuts one' , group: 'work' },
  { name: '/turns', args: '[task] [n]', help: 'the turns of a CLI you drive: every prompt you sent it, what each turn changed, which were undone · with n, that turn\'s own diff' , group: 'work', reads: true },
  { name: '/failures', args: '[days | sizes]', help: 'this repo’s failed and blocked tasks, counted by cause, and the newest few as they ended · days: each day of the week, the share of work that finished with no stop and what stopped the rest · sizes: per route, the share finished in each length band, against an 80% target' , group: 'work', reads: true },
  { name: '/study', args: '', help: 'what the CLIs you drive cost you: active minutes per merged change, by hand and taken by themselves, and the clean-round streak that earns auto-take' , group: 'work', reads: true },
  { name: '/undo', args: '[task] [n]', help: 'the files of a CLI you drive back to how they were before a turn — its newest that changed a file, or turn n and every turn after it; what was there is kept' , group: 'work' },
  { name: '/again', args: '<cli> [task] [n]', help: 'a turn of a CLI you drive tried again in another CLI: it opens where the turn began, the same prompt its first — /turns compares the two' , group: 'work' },
  { name: '/race', args: '<line>', help: 'the same work on every worker model at once; the best by evidence goes out' , group: 'work' },
  { name: '/every', args: '[when line]', help: 'a line on a clock — night, hour, week, day 06:30, monday 09:00 — filed then as if typed; bare lists them' , group: 'work' },
  // task
  { name: '/plan', args: '<line>', help: 'plan your words into tasks and show the plan before anything runs' , group: 'task' },
  { name: '/resume', args: '<id> [what holds]', help: 'continue paused or failed work from its last checkpoint — with words, it goes on with them settled; for planned work, carry on what you paused' , group: 'task', taskArg: 0 },
  { name: '/tell', args: '<task> <words>', help: 'say something to a running session; it reads it at its next checkpoint · a CLI you drive, at rest, takes your words as its next prompt — its CLI opens again on its session — or, with none, Briefy\'s brief: your last ask, carried on · to planned work (`/tell g3 …`), kept as your word for every later task of it' , group: 'task' },
  { name: '/pause', args: '<id>', help: 'pause a session at its next checkpoint; a queued task never starts until you /resume it; for planned work, hold its queued tasks too' , group: 'task', taskArg: 0 },
  { name: '/kill', args: '<task>', help: 'stop a session now; its worktree stays' , group: 'task' },
  { name: '/recheck', args: '<id>', help: 'run failed planned work\'s own checks again on its branch — its tasks as they are, nothing new filed; a task of it landing does this too' , group: 'task' },
  { name: '/first', args: '<task>', help: 'a queued task goes ahead of every waiter and starts when the next slot frees; nothing running stops' , group: 'task' },
  { name: '/trace', args: '<task>', help: 'the last events of a task: what it did, was asked, was told' , group: 'task', reads: true },
  { name: '/rename', args: '<task> [name]', help: 'your name for a worker — Briefy\'s own or an agent of yours — on its row, its tab and the board, and a word every command that takes a task takes too; alone it says the name, or one to take; its own number gives the number back' , group: 'task' },
  // memory
  { name: '/why', args: '<memory|words>', help: 'where a rule came from, what corrected it, what it compiled to, when it last fired' , group: 'memory', reads: true },
  { name: '/memory', args: '[kind]', help: 'what Briefy is keeping for you: rules, feedback, project facts, decisions, and the grants under them' , group: 'memory', reads: true },
  { name: '/forget', args: '<id>', help: 'drop one fact from memory for good' , group: 'memory' },
  { name: '/import', args: '', help: 'what you already taught your own CLIs here — this repo\'s instruction files, yours in each CLI\'s home, and the notes they kept for this repo that stay true — shown on a card, then kept as memory, a rule compiled as if you had typed it; no file of theirs is changed' , group: 'memory' },
  { name: '/ledger', args: '[all|strike|correct] [n] [words]', help: 'what this conversation decided and holds open — your decisions, the facts you stated, what Briefy said it would do · all shows the closed ones too · strike <n> takes one out · correct <n> <words> puts it right in your words; the next turn reads it so' , group: 'memory', reads: true },
  // model
  // The grammar stays `[task|on|off]`: `/review <task> again` is the one word that spends, and it is said in the
  // help and again in the answer you are looking at when you would want it. A nested `[again]` reads as one
  // token to the menu's corpus parser (`ui/menu.ts literalWords`) and takes `on` and `off` off the menu.
  { name: '/review', args: '[task|on|off]', help: 'read the review a task already has — `/review <task> again` buys a fresh one on another model — or turn automatic review on or off · `/review pr <n>` reviews a pull request on GitHub, `/review prs on|off` every one' , group: 'model' },
  { name: '/suggest', args: '[sure|every|off]', help: 'the guess at your next line, drawn dim in the empty box after an answer — Tab takes it, Enter sends it: sure (the default; only when Briefy is sure), every (every guess, the chat model’s own where it makes one) or off' , group: 'model' },
  { name: '/tests', args: '[off|auto|on]', help: 'whether a tester writes failing tests before a worker builds: off (the default; your checks still gate every merge), auto (large tasks only) or on (every task that writes code)' , group: 'model' },
  { name: '/switch', args: '<task> <model> [effort] [line]', help: 'a running task on another model, at the effort you name: the same provider moves live on its session — nothing redone — another goes at its checkpoint with the handoff; a CLI you drive is handed to the other CLI, carrying your asks and what changed · s on its row opens the picker' , group: 'model' },
  { name: '/model', args: '[add <name> <url> [KEY_ENV]]', help: 'which model is answering you, and which models tasks can run on · add names an OpenAI-compatible server of yours; KEY_ENV is the variable holding its key, none for a server that takes none' , group: 'model' },
  { name: '/key', args: '[vendor] [off|on|forget]', help: 'your own API key: paste it once on a card, checked and kept sealed, and the chat, tasks and agents can run on it at once — nothing moves until you pick its rows in /model · off puts every role on it back on your plan and keeps it, on brings them back, forget deletes it · no argument says each key' , group: 'model', reads: true },
  { name: '/mode', args: '[manual|auto-edits|full-auto|plan]', help: 'how much a worker may do before it asks; no argument shows the current dial' , group: 'model' },
  { name: '/effort', args: '[low|medium|high|xhigh|max]', help: 'how fast work goes here: low is fastest (quick review, lighter thinking), high is careful, xhigh and max think harder still for long work; no argument shows what is set' , group: 'model' },
  // repo
  { name: '/checks', args: '[write|ci]', help: 'what a task here must pass — declared in .briefy.json or detected; `write` declares the detected ones (or none) and commits it; `ci` has your agent declare the checks your CI runs, each in check-only form' , group: 'repo' },
  { name: '/audit', args: '', help: 'run this repo\'s own dependency audit (npm, pnpm or bun — nothing bundled) and list the known vulnerabilities, worst first, with the fix each has' , group: 'repo' },
  { name: '/show', args: '[path]', help: 'show a file or folder of this project in Finder, your file manager — bare, the project folder itself; only what is inside the project is shown' , group: 'repo', menu: false, reads: true },
  { name: '/repo', args: '[name|add|archive|remove] [path]', help: 'your own checkout: branch, what is uncommitted, the last commits, and the repos whose folder is gone · a name moves this session to that repo · add <path> adopts a folder · archive <name> drops the row and keeps everything · remove <name> also gives back what briefy holds under ~/.briefy, never your folder' , group: 'repo' },
  { name: '/init', args: '', help: 'make this folder a repo so tasks can run: a .gitignore first, then a first commit of what is here' , group: 'repo' },
  { name: '/publish', args: '<name> [public]', help: 'make this repo on GitHub as you — private unless you say public — and push this branch; bare, it says what it would make' , group: 'repo' },
  { name: '/github', args: '[pr|merge|local|ask]', help: 'How full-auto sends finished work to GitHub from this project: pr opens PRs you merge, merge merges once GitHub CI is green, local keeps it here, ask asks again before the next push. Asked once before the first push; bare, it says the choice', group: 'repo', menu: false },
  // system
  { name: '/status', args: '[details]', help: 'a short work, model, mode and cost summary; details shows limits and full usage' , group: 'system', reads: true },
  { name: '/settings', args: '[tab|plan-chat on|off]', help: 'every setting in one place — work, rules, models, connections, look, about; plan-chat on|off changes integrated plan chat; chat keep|move changes the keep-or-move answer; films|phone|files on|off turns PR films, the phone link or made files off and on; ^A s and ≡ settings at the foot of the sidebar open it too, and a client with no dialogs gets them as text' , group: 'system' },
  { name: '/budget', args: '[usd]', help: 'the ceiling one piece of planned work may not cross without asking; no argument shows it' , group: 'system' },
  { name: '/browser', args: '[pair|open|close|always <door>]', help: 'which door browser work takes and why: the extension (paired, connected, how many tabs), your browser through its debug door, or a Chrome of Briefy\'s own · pair says the one load step · open lets Briefy open a Chrome of its own, close shuts it · always keeps one door (extension|door|own), off goes back to yours where Briefy is connected in it, else its own', group: 'system' },
  { name: '/linear', args: '[connect|team <KEY>|off|forget]', help: 'Linear issues labelled briefy become work here: connect keeps the key sealed, team binds this repo to a team; its PR says Fixes <id>', group: 'system' },
  { name: '/slack', args: '[connect|off]', help: 'Briefy in a direct message with its own Slack app: connect makes the app in one link and keeps its two tokens sealed; off forgets them', group: 'system' },
  { name: '/login', args: '[<site>|forget <site>]', help: 'a site\'s login kept sealed on this machine and filled in by Briefy — asked on two cards, the password echoed as dots, never shown to a model; forget drops it; alone lists the sites', group: 'system' },
  { name: '/learn', args: '[idle|decisions] [on|off]', help: 'let Briefy learn: idle finds the search of sites you use in a throwaway browser while nothing runs; decisions keeps each plan on this machine for a local picker later — both off until you turn one on; no argument says where they stand', group: 'system' },
  { name: '/eye', args: '[on|off]', help: 'look at a control your page gives no name with a model on this machine instead of the one answering you — on fetches it after one card that says the size, off removes it; no argument says where it stands' , group: 'system' },
  { name: '/record', args: '[url|off]', help: 'record every visit to your app in your own Chrome as a test — a url turns it on, off stops it; no argument says what is recorded and kept' , group: 'system' },
  { name: '/replay', args: '[url] [#recording|all]', help: 'replay recorded visits against your app and say what differs — page, route, console, network; a url tests that build, #recording selects one visit, and all is the default' , group: 'system' },
  { name: '/update', args: '', help: 'check for a newer Briefy now and say where its update stands: out, downloading, installed and waiting for a restart, done or failed — with what is new; the status line\'s pill runs it' , group: 'system', reads: true },
  { name: '/help', args: '[topic]', help: 'common commands; name a command, group or all for details' , group: 'system', reads: true },
  // Typed, and off the menu (`menu: false`). The relay and a script have no dialogs, so the typed form stays a
  // handler for every one of them; what the menu does not list is a choice about the **menu**, which is a list of things
  // to do and not a list of everything that answers. `noSuchCommand` still knows them, so a near miss suggests
  // one and `/help` does not offer one.
  { name: '/use', args: '<id>', help: 'switch the front and remember it' , group: 'model', menu: false },
  { name: '/role', args: '<role> [model|clear]', help: 'bare /role <role> shows the choice; /role <role> clear clears it, e.g. /role reviewer clear; a model sets it — the worker also takes opus, sonnet or haiku, its worker model' , group: 'model', menu: false },
  { name: '/models', args: '', help: 'every model this machine has and what a turn on each costs, and each role\'s row with the rule that decided it' , group: 'model', menu: false, reads: true },
  { name: '/pin', args: '[task|repo] [adapter]', help: 'always use this model here; no adapter clears the pin' , group: 'model', menu: false },
  { name: '/room', args: '[cli|login|spec|race|keys|revoke]', help: 'the old name of /drive' , group: 'work', menu: false },
  { name: '/remove', args: '<task>', help: 'a finished or stopped task off the board, with what waits on it — the row menu\'s `remove from the crew`, ^A X; planned work waiting on it goes on, and /report and /diff still know it' , group: 'work', menu: false },
  { name: '/theme', args: '[clay|paper]', help: 'clay is the dark room, paper the light page; no argument shows the current one' , group: 'system', menu: false },
  { name: '/marks', args: '[dots|symbols]', help: 'how a worker\'s state is marked: one dot whose colour says it, or a glyph per state for a terminal whose colours you do not trust; no argument shows the current one' , group: 'system', menu: false },
  { name: '/context', args: '[add <name> <url|command…> | drop <name>]', help: 'MCP servers every worker searches your code with; no argument lists them' , group: 'system', menu: false },
  { name: '/relay', args: '', help: 'the relay this daemon dials and the link a phone opens; how to set one up when there is none' , group: 'system', menu: false, reads: true },
  { name: '/chatgpt', args: '[sign in]', help: 'whether Briefy holds your ChatGPT plan for Codex, whose, and where to manage its usage; `sign in` runs the sign-in here, in your browser' , group: 'system', menu: false },
  { name: '/codex-login', args: '[native|sharing|stop off|percent|keep-going]', help: 'choose Briefy’s own native Codex login for workers and chat, see its one sign-in command, or set the optional account-week stop (off by default); rooms keep their current login', group: 'model', menu: false },
  { name: '/own-calls', args: '[on|off]', help: 'For this project — on by default: Briefy’s plan, reviews and final check run in your agents’ own sessions, and its code rules decide permissions, unanswered worker questions, failed-check recourse and review depth without a model call; unsettled permissions ask you or park; off goes back to Briefy’s own separate calls, kept until that way is removed; no argument says where it stands', group: 'model', menu: false },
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
  { name: '/decisions', args: '', help: 'the repo\'s decisions with their numbers, newest first; then what briefy decided for you under a "never ask me" rule, and what it parked instead — each with the rule that would lift it' , group: 'memory', menu: false, reads: true },
  { name: '/override', args: '<memory> <why>', help: 'let the next action this rule would refuse through, once, with a reason; twice in a row demotes it' , group: 'memory', menu: false },
  { name: '/export', args: '', help: 'write the managed rules section into this checkout, so your own tools read them too' , group: 'repo', menu: false },
  // `/dismiss` came back typed (S155): its cut sent you to `x` in the review pane, and the chat, `briefy say` and an
  // MCP host have no pane. It runs the pane's own operation (`harness/dismiss.ts`), and the menu still offers the pane.
  { name: '/dismiss', args: '<task> <n> <why>', help: 'overrule finding n of a task\'s review, with your reason: it blocks nothing after, and the reason is kept as feedback so the next review does not raise it again — x in the review pane (^G) does the same' , group: 'task', menu: false },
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
    '/status — current work and cost',
    '/agents — your workers',
    '/settings — settings',
    '/help <command> — how to use one command',
    `/help <group> — ${GROUPS.join(', ')}`,
    '/help all — every command',
  ].join('\n');
  if (topic === 'all') return [...MENU_COMMANDS.map((c) => `${c.name}${c.args === '' ? '' : ` ${c.args}`} — ${c.help}`), '', `also typed, off the menu: ${COMMANDS.filter((c) => c.menu === false).map((c) => c.name).join(' ')}`, ...COMMANDS.filter((c) => c.name === '/role').map(usageOf)].join('\n');
  const group = COMMANDS.filter((c) => c.group === topic);
  if (group.length > 0) return group.map(usageOf).join('\n');
  const command = commandNamed(topic.startsWith('/') ? topic : `/${topic}`);
  return command === null ? `unknown help topic: ${topic} — use /help or /help all` : usageOf(command);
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
