# Briefy guide

The full reference for using Briefy: install, first run, how one line becomes a branch, your agents, rules,
commands, safety and limits. The [README](../README.md) is the short version. [How Briefy works, in depth](how-it-works.md)
covers merges and conflicts, files, packs and what Briefy can control on each route; [the SDK](sdk.md) covers the socket.

## Install

```sh
curl -fsSL https://briefy.sh/install.sh | sh
```

The script (`scripts/install.sh`) reads which release is newest from GitHub, where it is published. If GitHub does not
answer, or the signature on what it answers does not check out, the script asks `briefy.sh` instead, which can be up to
ten minutes behind, and says that a newer release may be out. With `BRIEFY_RELEASE` set, only that release folder is
read. Whichever answers, the script checks the release's signature and the binary's checksum, puts `briefy` in
`~/.local/bin` and runs `briefy doctor --brief`. Nothing else is installed: the binary carries its own runtime. A
copy installed that way updates itself, looking each time you open a window and every hour: it restarts between agent turns, or after two minutes if they are still going
(`"update": { "auto": false }` in `~/.briefy/config.json` makes that a notice instead). A pill at the right end of the
status line says where an update stands — a release out, downloading, ready and waiting for the restart, updated, or
failed — and a press on it runs `/update`, which checks now and links the release notes. With no news of Briefy’s own,
the pill counts what is new for your agents, and a press installs their updates (see `/update agents` below).

Run again while Briefy is open, the script asks the Briefy already running to restart onto the new copy once its agents
are between turns. Where that is refused — a card is waiting on you — it says why, and that `briefy restart` does it
now; what the restart says after the script has gone is kept in `restart.log` beside the installed versions.

**From a checkout** (needs [bun](https://bun.sh) and Node 24+), to change Briefy itself or to run the newest commit:

```sh
git clone https://github.com/briefydev/Briefy.git
cd Briefy && npm install && npm run link    # puts `briefy` on your PATH
```

Then run `briefy doctor`. To update a checkout, `git pull && npm install` in it.

**What you need:**

| | |
|---|---|
| macOS, Linux or WSL2 | work that is not your own runs in the OS sandbox; on Windows, use WSL2 |
| git | every task is a branch |
| a sandbox | built in on macOS. Linux: `sudo apt install bubblewrap`; Ubuntu 24.04 and newer also `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` |
| one model | one of the two agent CLIs that run tasks ([Your agents](#your-agents)), signed in (Codex with `briefy login chatgpt`), your own API key (`/key`), or a local model on [Ollama](https://ollama.com) |
| OpenSSH 8.1 or newer | for the one-line install only: it checks the release's signature with `ssh-keygen`. macOS has it; Debian and Ubuntu: `sudo apt install openssh-client` |

`briefy doctor` checks the sandbox program, git and your models: one row each, `✓` ready or `✗` with the fix. It does
not check the Ubuntu setting or your OpenSSH version. A folder that is not a git repo yet
is not a `✗`: the `repo` row says how it becomes one.
The `git` row runs Git through the worker shell environment and shows its path and version, or the original
failure. Briefy checks Git before starting a worker. If Git is missing from the daemon's PATH, doctor reports it;
that diagnostic alone does not block worker startup. An installed Git that fails or resolves to a different
executable in the worker shell still blocks startup. On Linux, the Git check retries with `/bin/sh` if the selected
shell is missing. On macOS, worker shells preserve the daemon's command path instead of letting shell profiles put
Apple's Git ahead of a working Git.

**Keep the home path short.** Briefy checks that the full worker socket path fits before its daemon starts,
including when you set `BRIEFY_HOME`. If it is too long, startup stops and names the byte limit and the fix, a
shorter `BRIEFY_HOME` such as `/tmp/briefy`; doctor marks the daemon `✗` with the same line. A short symlink to a
longer directory does not help: Briefy checks the resolved path.

## Uninstall

Stop Briefy first, then take away what it put on this machine. Each line says what it removes.

```sh
briefy stop          # the daemon and the process that keeps rooms open; add --force when tasks are running
briefy uninstall     # only if you ran `briefy install`: removes the login item (launchd or systemd --user)
briefy lid off       # macOS, only if you ran `briefy lid on`: removes the root job and turns normal sleep back on
rm -rf ~/.local/share/briefy ~/.local/bin/briefy    # the program: every version, and the link on your PATH
rm -rf ~/.briefy     # Briefy's home: settings, store, logs, keys, tool caches, every task's checkout, set-aside files
```

- **The login item.** `briefy uninstall` removes `~/Library/LaunchAgents/dev.briefy.daemon.plist` on macOS or
  `~/.config/systemd/user/briefy.service` on Linux. Without `briefy install` there is none.
- **Moved folders.** If you set `BRIEFY_BIN_DIR` or `BRIEFY_DATA_DIR` for the install, or `BRIEFY_HOME` for the home,
  remove those folders instead.
- **The home** holds a checkout of each task under `~/.briefy/worktrees`. Work committed there is on the task's branch
  in your repo and stays; uncommitted changes in those checkouts go with the home. Afterwards, `git worktree prune` in
  each repo forgets the checkouts. Task branches stay in your repos as ordinary branches; Briefy's own bookkeeping refs
  are under `refs/briefy/`, and `git for-each-ref --format='%(refname)' refs/briefy | xargs -n 1 git update-ref -d`
  removes them from a repo. Files git ignores that a task made are kept under `~/.briefy/set-aside` when its checkout
  goes, and go with the home too. If `rm` says "Permission denied" under
  `~/.briefy/push-hooks`, a chat was still running when Briefy ended: run `chmod -R u+w ~/.briefy/push-hooks` and delete again.
- **Browsers.** `/browser pair` writes `com.briefy.daemon.json` into each browser's `NativeMessagingHosts` folder
  (Firefox: `native-messaging-hosts` on Linux). `find ~/Library/Application\ Support ~/.config ~/.mozilla -name
  com.briefy.daemon.json 2>/dev/null` lists them; add `-delete` to remove them. Remove the extension on the browser's
  extensions page. A Safari build from a checkout is `~/Applications/Briefy.app`.
- **From a checkout**, `npm unlink -g briefy` takes the command off your PATH; then delete the clone.

## Start

1. **Open it in your project.** `cd your-project && briefy` starts a background daemon and opens the cockpit. Not a
   git repo yet? Your first task sets up its safety net (git) itself, on a disk inside your Mac, and says so; `^Z`
   takes it back. A network share is refused; a USB stick, `/Users/Shared`, an iCloud Desktop or Documents folder, a
   folder over 2 GB, or a repo with no commits that you made yourself is asked on a card; on full-auto Briefy makes it, or its first
   commit, and says so. `/init` makes one any time.
   Your home folder, a whole disk and a synced folder are never offered.
2. **Watch the dry run.** On the first open, choose who answers you; the welcome card then says what it found.
   <kbd>Enter</kbd> runs one whole task on a throwaway repo with a scripted worker: free, and nothing of yours is
   touched. <kbd>Esc</kbd> skips it; `/tour` runs it any time.
3. **Say what you want**, in your own words: `add rate limiting to the upload route`. The chat does small work itself,
   and often larger work too; what it changes itself gets no review. Work it files as a task runs in its own worktree
   and is reviewed by the model the welcome card names. To have a line run as a task, ask the chat for one, or file it
   with **+** on the tab strip (<kbd>F2</kbd>). For several pieces, the chat lists them as linked tasks on one goal and
   shows the list before anything runs. Chat runs in a coding
   CLI installed and signed in on its own login, or on your own API key: a folder with no chat
   model yet opens the picker as you enter it, by starting Briefy there or by moving to it, and a line you type
   there is sent once you pick. <kbd>Esc</kbd> closes the picker and chooses nothing; your first line then asks which
   one answers, and is sent once you say, unless you kept your earlier chat with `/settings chat keep`. A key's models stand beside your CLIs in `/model`, for the chat and for tasks; with a key
   and no CLI, the picker lists its models. With neither, the welcome card,
   your first line and `briefy doctor` say so and give the ways on: install a CLI and sign in with it, add a key with
   `/key`, or run a local model on Ollama. The welcome card and your first line also offer a model server with
   `/model add`, which answers the chat only. Each stands in `/model` beside your CLIs. With a ChatGPT plan in Briefy
   as your chat, your first line asks first whether to keep that chat. A new
   folder takes the chat model your other folders share; where they differ, or none has one, it asks once, and
   the answer is kept for that folder. Under each reply, the chat names the model that answered it, as its vendor
   reported it. Where the vendor names none, it says the model Briefy asked for, followed by `(asked for)`; the
   status line, the board, a task's screen and a report's usage say it the same way.
4. **Watch it work.** Workers on the left, sorted by what needs you; the chat in the middle; the board on the right
   with **Needs you**, **Working**, **Landing**, **Pull requests** and **Done today**. A
   goal's tasks land on the goal's own branch first: **Done today** marks them `on goal` until the goal is merged. A finished task whose review is
   still out reads `reviewing` under **Working**, and one Briefy is deciding on or merging by itself reads `finishing`: it
   needs you once there is something for you to decide. Code the chat changed itself gets
   no review, and the line under that turn says `not reviewed`. Only a turn that edits a code file gets that line: one
   that changes only documents or data files, such as a spreadsheet or a CSV, shows none, and is not reviewed either. Below
   full-auto, a card asks before most risky steps. A permission card's first line says in plain words what kind of call
   it is and where it acts, such as `Change a file OUTSIDE the project folder, as you, with no sandbox`, `Read a file`,
   `Send commits to origin` or `Run a command in the sandbox`, from what Briefy knows of the call and never from the
   command's text. A command is said to run in the sandbox only where a sandbox holds that very call; otherwise the line
   says no place, since a command reaches whatever its walls allow. That line stands where the reach stood, with the
   same word for whether it can be undone. Under it comes the exact command or change, whole; then, where the agent's CLI
   describes the call, its description in quotes under the CLI's name, as its words and not Briefy's; then what the call
   can reach. The chat's own cards say their command or file call the same way, by the folder the call is made in; they
   have no reach, so their first line has no word for whether it can be undone, and a call of another kind keeps its own
   words. The answers do not change. A card opens only in a window on the repo it is for, or in the chat
   that raised it; a window on another repo names that repo under **Needs you** and in the sidebar, and Enter on its
   board row goes there. Every open card counts under **Needs you**, one for a command the chat runs included; Enter on such a
   row opens the card, and it is answered there. The chat, too, is told of the cards its own windows open,
   and only how many wait in other repos.
5. **Land it.** For **Add rate limiting to the upload route** (#3), use `/diff 3` to read it, `/merge 3` to merge it,
   or `/pr 3` for a pull request (needs `gh`).

If Briefy cannot save a startup preference, it reports the write error and starts with the last saved settings.

**From the keyboard.** <kbd>F2</kbd> opens the same new-task form as **+** on the tab strip, including from help,
files or repositories. In the board list, <kbd>n</kbd> opens it too; <kbd>s</kbd> opens the selected task's model
and effort switcher. If Briefy cannot list available agents or models, the form shows why.
The worker menu lists each agent once, with its number shortcut beside its name and its setup status in a
separate column. The **agents** menu groups open sessions above agents you can start; long descriptions wrap.
The new-task form also wraps its model, effort and workflow details, with each control still clickable on its displayed row.

**One list to reach everything.** <kbd>Ctrl</kbd>+<kbd>Space</kbd> opens the Deck, Briefy's command palette;
<kbd>Ctrl</kbd>+<kbd>K</kbd> does too when the chat input is empty. It includes **New task**, **Settings**,
role model pickers and repositories alongside commands, tasks and files. Browse the whole list with the arrow
keys or mouse wheel, or type to narrow it. <kbd>Enter</kbd>, <kbd>Tab</kbd> or a click takes an action; command
and file entries keep their usual completion behavior. A search with no results says **No matches**.

**Folds and notices.** <kbd>Ctrl</kbd>+<kbd>O</kbd> opens every fold in the chat and on the panes, and shuts them again. A notice in
the corner stands whole or not at all: where more wait than the corner has room for, it says how many, and points to the
chat when they are all said there too.

The right of the bottom bar says the model, how full its context is, what was billed in the last 24 hours against your
daily ceiling, and the fullest limit of the plan it runs on, with the time it resets once three quarters is used. A
narrow window shows fewer of them. Click any of them to open the usage card. It is about the model you are on and
nothing else, one bar a row: how full its context is, each limit of its plan with the time it resets, and what was
billed in the last 24 hours against your daily ceiling. The last row says how many workers run. The plan's limits are
what the CLI itself last said while it worked, in the chat or in a worker on the same plan; a limit on one model alone
shows only while the chat is on that model. A reading half an hour old or more says when it was taken. On an API key
or a local model there are no plan rows. What nobody reported says **not reported**; where it is not known what pays,
that row is called Usage, not Plan. A line you type while the card is open closes it and goes to the chat input whole,
also where it starts with one of the card's own keys.
<kbd>s</kbd>, then <kbd>Enter</kbd>, asks for the full status.
Context means the messages, files and instructions the AI is working with. Press <kbd>w</kbd> for the
workers running now, each with its model, context and cost (plan work marked ≈, as below), and <kbd>Esc</kbd> to go back. Press <kbd>m</kbd> for
this chat by model since it started or was last cleared: tokens sent new, read from the cache and written, and what
they were billed. Where a plan's CLI was billed money for its calls, on an API account or the plan's extra usage, the
row shows that amount with no estimate beside it. Other work on a plan is billed nothing, so it shows what the same
tokens would cost at API prices, marked
**≈**: an estimate, never added to billed money or counted against your ceiling, and **not priced** for a model with no
known price. Sub-agents count under the model that started them, and calls Briefy made for itself have a row of their
own. Past 2,000 calls only the newest are counted, and the page says so; <kbd>a</kbd> counts every call once. In a
folder with no git repository this page has no numbers. Press <kbd>d</kbd> for
recorded token counts and technical details, or <kbd>Esc</kbd> to close. Recorded token totals are not a percentage
of your plan. Native account activity appears only on that connection's Details page, labeled with its recording
period. The bottom bar uses the same account readings as the card. Enter opens the agent switcher only when
the card shows that action.

`/status` gives a short overview of current work, model, mode and cost. Waiting reasons and permission
warnings stay visible. Use `/status details` for worker limits and usage breakdowns. Its turns include Briefy’s own
calls on the chat’s model, made for no line you sent, such as the check that a picked model answers: they stay in
every total, and the line says how many there were and, while they are all there is, that no line has had a turn yet.
Typed at this machine, it also lists each limit of the chat’s plan with its share and the time it resets, in the words of
the usage card; on an API key, or before the plan has said its limits, there is no such line.
`/update` checks for a newer Briefy now and says where its update stands, with a link to what is new. It also lists
each installed agent CLI with a newer release (looked up once a day on the npm registry) and any model your sign-ins
did not list before; the same pill counts them. `/update agents` runs each one’s own update command and says how each
went. A press on the pill does the same while it counts agent updates; one that failed stays counted, and new models
counted beside them stay on the pill for the next press, which lists them.
Text clients get a short `/help`; use `/help status` for one command, `/help task` for a group, or `/help all`
for the complete reference. Questions about the current mode show the current choice and any permission warning.

The working line appears as soon as you send a line: `Getting your line ready…` until its turn starts, or
`Waiting: the chat is busy…` while the chat finishes something first. `briefy say` at a terminal says the same.

Chat replies, task titles, notices, retry reasons and decision cards reflow to the pane's current width as you resize
it. Wrapped task titles stay clickable. Tables wrap within their columns, then stack as labelled fields when the
pane is too narrow.

An agent pane made shorter or narrower keeps what was on it. Lines on the agent's main screen are rewrapped to the
new width, and the rows that no longer fit move into the pane's scrollback, where you can scroll back to them. Rows
below the cursor are given up first, as in a terminal, and a full-screen view is redrawn by its program, not rewrapped.
Rows already in the scrollback keep the width they had and are shown cut to a narrower pane until it is widened.

When a check reports a named failing test and assertion, the work's failure message puts them before the
counts and keeps their complete wording.

The workers list starts with **Working** selected. Click the text dropdown in its header or press Ctrl+A, then F to choose Working, Needs input, Idle, Done, Failed, or All. Use arrow keys and Enter to select; Escape closes the menu. Idle is separate from paused and finished workers, which remain available under All. Scrollable panes use a thin grey position marker with no visible track.

## How one line becomes a branch

```
your line
   ↓  router     slash commands from the command table are handled here with no model call
   ↓  front      a question gets an answer; work becomes a task
   ↓  compiler   the task gets a spec: scope, proof, your rules pinned
   ↓  worker     builds in its own worktree and branch, in the sandbox where the work is not your own
   ↓  checks     YOUR test · lint · typecheck, as the branch it lands on declares them
   ↓  reviewer   another model reads the diff; a must-fix goes back for repair
                 (never the model that wrote it; by default, a family with only one
                 model reviews itself)
   ↓  you        /diff · /merge · /pr
```

The reviewer must treat a concrete way around a requested guard as must-fix, even when it is rare. Its one independent check should target an input or lifecycle state the worker did not cover, prefer a concrete finding, and test the production caller when the request is end to end. The check source names the request sentence it tests; speculative risks and missing tests alone remain notes.

- **A line you type while an answer runs waits in the follow-ups box.** The answer takes it in where it can; otherwise
  it goes when the answer ends. <kbd>Enter</kbd> on an empty line, a second or more after your last <kbd>Enter</kbd>,
  stops the answer and sends your waiting lines at once. They go in the order you typed
  them: plain lines that follow each other as one message, and a command, a `!` line or a line that files a task in a
  turn of its own. <kbd>↑</kbd> takes the last line back to edit, and <kbd>Esc</kbd> stops the answer.
  A stop waits for a tool of Briefy's that may change something. One that only reads is left after a second, and the
  chat says so. Under the stop, a line then says how many files in your checkout differ from its last commit, as git
  counts them, whoever changed them; with none, outside a repository, or where git takes over two seconds, it says
  nothing, and the stop never waits for it.
  While a card is up, <kbd>Enter</kbd> answers the card.
  Where a question takes several answers, a number or <kbd>Enter</kbd> ticks one, and **Send the ticked answers** sends
  them together, with any words of your own. The phone's page, the side panel and `briefy say --wait` tick the same
  way. A button in Slack or Telegram sends one answer: the card says so there, and the agent is told others may hold too.
  A card in Slack or Telegram reads in the terminal's order: its plain line first, then the command and what each
  answer costs, then the agent's own words about it.
- **Done means your checks pass.** Briefy runs exactly the checks `.briefy.json` declares and guesses none from
  your project files; `/checks` shows them. `/checks ci` (or `/checks write`) has your agent read the CI, task runner
  and project files and declare what they run, each check in a form that only reports (`ruff check --no-fix`,
  `prettier --check`), and the task's own verdict runs them before they land, as the task's own. Every worker is told
  never to change or remove a declared check. Where none is declared, work is never sent back to ask for one; the
  first such work in a repo says on its done line what gates work there, and that `/checks ci` adds checks. A branch
  that brings a project its first checks, unasked, lands its work while your `.briefy.json` stays as it was, and a
  card asks whether to take them: "take it" commits them on your branch, "leave it" keeps the project without
  checks and Briefy does not ask again (`/checks` then says so). A check that keeps files (a film's render, a
  workbook's or a deck's build) is the work's build, not a gate: it lands with its work and is never asked about, a
  no kept or not, and a project whose checks all keep files counts as one with none. Where it comes beside other
  first checks, the card says that "leave it" keeps that build out too. A branch that is the check file alone, or work you
  drove in a tab, always gets the card. `/checks ci` typed at your terminal lands its checks with its work and clears
  that no; from `briefy say` or MCP it gets the card like any other. Asked for the checks your CI runs, the chat files
  `/checks ci` too, and first checks from its task come on the card; where you kept the project without checks, the chat files nothing and
  names `/checks ci` for you to type. A phone cannot send `/checks`: it is not among
  the commands a phone may run. A standalone task's check commands
  are read at the tip of the branch it lands on, so its worker cannot change them by editing `.briefy.json`; a task of
  planned work, or one with no landing branch, reads them at the commit it started from. A check the task's own
  branch declares under a new name is run beside them and shown, three at most, as the task's own: red, it sends the
  work back where the base declares checks, the task was filed with `/checks` or the check keeps files, and elsewhere
  once (see below); it gates and vouches for nothing until it lands. The scripts a command calls are
  the worker's copy unless you name them: give a check `"own"`, the globs of the scripts, config and specs that make
  it what you approved (`"own": ["tsconfig.json", "spec/**"]`, or a spec folder a proof checker reads). A command owns
  the file it runs without your naming it: its first word where that is a path to a file in the repo, such as
  `scripts/tsc.sh --noEmit` or `./scripts/check.sh`, or the file it hands `node`, `sh`, `bash`, `python3`, `bun`,
  `deno run`, `tsx` or `ts-node`, such as `node scripts/check.mjs` or `sh -e scripts/check.sh`, a file a flag before it names too
  (`node --import scripts/setup.mjs`), and behind `NAME=value`, `env`, `cross-env`, `npx` or `bunx`. Where a flag before the file
  takes no value, the word after the file is owned as well. The files a command only reads, such as
  `src/index.ts` in `eslint src/index.ts`, and what follows a flag that runs no file, such as the tests in
  `node --test` or the code in `sh -c`, stay the task's, since the check is there to read them. A command also owns
  the config its runner or runtime reads by itself from where it runs, by the lookup each one documents: `.npmrc` for
  `npm` and `npx`, `bunfig.toml`, `tsconfig.json` and the `.env` files for `bun`, `deno.json` or `deno.jsonc` for
  `deno`, and the files `yarn`, `pnpm`, `tsx`, `ts-node` and `make` look for. In the task's gate that includes such a file the task left in its checkout without committing it, an
  ignored `.env` among them, but not what Briefy put there: its own files, the installs it links, and a copy
  `.worktreeinclude` made that still holds your own file. Config any other tool finds on its own, such as `vitest.config.ts`, and the files a
  script imports are owned only where `"own"` names them. Where a task changed an imported file `"own"` does not name,
  the check runs once more with that file as the base has it, and a red there is a note to you and the reviewer, not a
  hold. The same second run and note cover the config that `vitest`, `jest`, `mocha`, `eslint`, `tsc` and `pytest` find by
  themselves, or that a flag such as `--config` names: a task that edits `vitest.config.ts` or `conftest.py` so that the
  failing test is left out passes, and the note says the check fails with your copy. In `package.json`, `pyproject.toml`,
  `tox.ini` and `setup.cfg` only the runner's own section counts, so a new dependency runs nothing twice. Name such a
  config in `"own"` to have a red with your copy hold the work instead, and any other tool's to have it looked at. Imports are read in JavaScript and TypeScript, through a `tsconfig.json`'s `paths`, a `package.json`'s `imports`
  and a workspace package's name too; for a check written in another language, such as Python or Go, name what its
  program imports in `"own"`. Name there the files your test runner loads before any test
  file (its config, its setup files, the script that starts it) and every module they import, since a change to any
  of them changes what the check runs. A command that runs a package script,
  such as `npm run -s lint`, `npm test`, `npm run -w app lint`, `pnpm lint`, `node --run lint`, `bun run lint` or `bun lint`, owns the files the
  script's definition runs the same way, its `pre` and `post` scripts' and those of the scripts it runs in turn
  included, every word after the runner read as a name it may run, and owns `package.json` where the task changed one
  of those definitions; a change to `package.json` elsewhere, such as a new dependency,
  leaves the check as it is. Where a task changed one of a check's
  own files, its verifier runs that check as the task left it, then whole
  with those files as the base has them, in a throwaway checkout of the task's work, so the work is held to the check
  you approved, not to the one it rewrote, and a check whose command runs the program the task changed, such as
  `bun src/cli.ts --version`, still runs the task's program: a red in either run is red, and a pass is a note. In a
  project that has not started, whose base holds only dotfiles, dot folders and texts such as `README.md`, the first task
  writes what the check runs, such as the `package.json` of `npm run build` or the `Makefile` of `make test`. For a
  command that names nothing the base has and joins its parts with `&&` alone, where the
  check fails on that base as it is, the own files the base does not have stay as the task wrote them. That run decides, and a pass is a note that names the files nobody approved before. The merge gate runs it the same
  way on the merged tree, with the files as the branch it lands on has them, and the chat's check at the end of a
  turn runs it with them as your last commit has them, a new file among them left out, an ignored one the turn wrote
  too, without touching your checkout. The change is named on the
  verdict, on the merge line and to the reviewer, so you read the check's change itself before you merge. `"own"` is
  read on the landing branch, like the checks, and names only files that define the check: a file the task must
  change to do its work, such as `package.json` for a new dependency, does not belong in it.
  A check that was already failing before a task began is not held against that task: the row says
  `still red, as before`, and the merge waits for you. The exception is a task that asked for that check to pass
  ("make `npm test` pass"). The chat files such a task with the check named in its done-when, by the name or command
  `.briefy.json` has for it. For a check not named there, Briefy asks your chat's model once whether the task, with what
  you told it since, asked for it to pass. Either way, a red in that check goes back to the agent until it is green or
  the tries are spent.
  A repo that declares no checks has no gate, and the task says so: `no checks declared in .briefy.json, so Briefy runs
  none of this project’s tests before work lands`. Where the task changed code and none of the checks declared where it lands ran on
  that change, the task finishes `ungated`, and a check its own branch added does not change that: the verdict says
  only the task's own checks ran. Nothing is written into your repo to hide that.
  A check the task's own branch adds gates that task alone: in a project that declares checks, or a task filed with
  `/checks`, a red one sends it back like any other. In a project with none, a red one goes back once with its
  reason and is then a note on the work, since no gate was chosen there. One that keeps files sends it back every
  time, since without it the film, workbook or deck is not built.
- **A worker on your plan's own CLI is your own agent** (the one that reads `SKILL.md` skills). What follows about the
  sandbox holds for a sandboxed worker; [your own work](#what-runs-with-no-sandbox-and-why) may run with none. It
  starts with your
  instructions, skills, commands, agents, output styles, settings and deny and ask rules, and never the repo's settings.
  It also gets the MCP servers your CLI starts in that folder: yours, and where you trusted the folder in your own CLI,
  the folder's own and the `.mcp.json` servers you approved there. Each server your CLI starts runs inside the sandbox;
  one whose headers a command makes (`headersHelper`) is left out. In a trusted folder it gets a copy of the repo's
  skills, commands and agents too, each name led by the repo's config folder. `/context add` names one more server for
  every worker. What a worker leaves out of your setup, and why, is the first row of its first turn in the task's pane,
  and is in the log; a server of your own or the repo's left out is in the log alone. A change you make to your setup
  reaches the next task that starts, and not a worker already running.
  - **A call your deny rules or hooks refuse reads as refused** in the task's pane, `Refused: run touch`, with the CLI's
    whole reason under it, and never as a command that ran and failed.
  - **Your hooks run inside the sandbox**: each command hook run by bash and each prompt hook. Keep their scripts in the
    `hooks` folder of your CLI's config folder, which the sandbox can read; the rest of that folder it cannot. Left out:
    a hook that would run outside the sandbox (one with `args`, a PowerShell, http, agent or MCP tool hook), one that
    answers a permission or a server's question for you, one that decides a model switch or makes a worktree, and the
    repo's own hooks (`briefy doctor` lists every one). While you have a `PreToolUse` hook, Briefy rules again on each
    call as it will run, since the hook may change it. The attached terminal cannot do that, so those hooks do not run there.
  - **A skill, command or agent of yours may declare hooks** where each of them runs inside the sandbox and none is a
    `PreToolUse` hook, and an agent may name servers you already have; any other that declares a hook or a server is left
    out, and so is every one of the repo's that does. Front matter is read the way your CLI reads it (once more with its values quoted where it
    does not parse as written, so `description: Fix issue: run tests` reads). Where it still does not read as one YAML
    mapping, a skill or a command comes without it, as in your own CLI, and an agent is left out. One the repo links in
    from outside its checkout is left out too. Your instructions come whatever their file opens with.
  - The repo's own instruction files come as well. The one at its top is read from the start, and a sub-folder's
    once the worker reads or changes a file there. The attached terminal reads only the top one.
  - **Each plugin you enabled comes** as its skills, commands, agents and output styles under its own name, with its hooks and the MCP
    servers it starts, each inside the sandbox. Where they name the plugin's own folder, they name the one it is
    installed in, read where it is; the data folder your CLI gives it is an empty one of the sandbox's own. A server
    is left out where it is on the web, takes a value from your setup, or sets any variable, as Briefy cannot tell a
    setting from a password; a password written among the words of its command is not recognised, so keep none there. The
    rest of the plugin loads nothing in a worker. A skill or plugin your CLI synced from your account is left out and named:
    install it yourself to have it in a worker.
  - **Your other settings come**, but those that could run a program outside the sandbox, hold a key (your `env` among
    them), answer a permission (your allow rules), turn off Briefy's hooks or its servers, or send the session elsewhere.
    A switch that turns something on is left out as well. Your default model and effort come where Briefy names none;
    your lists of allowed or denied models, your fallback models and your effort limit do not, as Briefy chooses each worker's.
  - **Your skills are read where you keep them**, never copied, in a worker and in a room: each skill's folder is opened to
    the sandbox to read, never to write, and a change you make reaches the next one opened. A file in it named like a key
    or a login stays closed, with the files beside it, and a worker's copy of your commands, agents and output styles
    leaves out any file named so. A worker loads the `SKILL.md` it checked when it started, so a skill that later gains
    hooks does not run them there. What a room's sandbox does not read of your skills is said on the room's row, and stays
    there while its CLI runs, also after Briefy restarts. A plugin synced from your account does not load in a room either.
- **The Codex worker reads your own skills** where you keep them (your Codex home's `skills` folder, and
  `.agents/skills` in your home), in the same way, and the skills of each plugin your Codex config enables, by their own
  names. A plugin's hooks, MCP servers and apps load nothing there. It says on its first turn what it could not take.
- **Packs hand a worker the know-how its work needs.** You may have no skill for a film, a workbook or a deck. Every
  worker started on that same CLI gets Briefy's packs (`video`, `excel`, `presentations`) as that CLI's own skills, with no setup. A repo narrows them (`"packs": ["video"]` in
  `.briefy.json`) or turns them off (`"packs": []`). Packs are Briefy's own, shipped with it and never fetched. [The detail](how-it-works.md#packs).
- **A check can keep the files it makes.** Where the result of the work is a file — a rendered video, a built
  workbook, a deck — give its check `"keeps": ["out/final.mp4"]` in `.briefy.json`. After a green run Briefy copies
  each named file into its own store (`~/.briefy/artifacts`, under the SHA-256 of the file's bytes, until 30 days
  after the last task that needs it ends, and for good while it is your only copy of work that is done or taken) and
  the task's checks say `✓ render kept out/final.mp4 44 KB 1a2b3c4d`.
  A named file the run did not make turns the check red.
  An entry may also say what the file is declared to be (`{"file": "out/final.mp4", "seconds": [25, 35]}`): Briefy
  measures a video itself, and one outside its declaration is refused in its own numbers and not stored. It counts
  a workbook's sheets, formulas and error cells, a deck's slides and a PDF's pages the same way
  (`{"file": "out/model.xlsx", "errors": 0}`), and draws a PDF's pages on one sheet.
  Briefy also saves each kept file in your own project folder, so the film, workbook or deck is on your disk with no
  GitHub needed: a draft in `Exports/Drafts` as soon as its checks pass, and the version you take (`/merge`, or `m` on
  its offer, "Keep it as final") in `Exports/Final`. Each name says the project, what the file is, a film's shape, the
  day and a version: `Exports/Drafts/Spring-Sale_9x16_2026-11-29_v01.mp4`. Briefy never replaces a file there, and
  keeps the folder out of git. The chat, the board, the offer and `/report` all say where each copy is.
  [The detail](how-it-works.md#files-a-check-keeps), and [where Briefy saves what it makes](how-it-works.md#where-briefy-saves-what-it-makes).
- **Failures go to the right repair.** Briefy distinguishes outside-service waits, failures proven already red on
  the base or main, and regressions caused by the change. Worker retries carry the regressions. Failures proven
  already red get their own repair only on full-auto, in a repo whose `origin` is on github.com, with `gh` signed in
  and the sandbox on; on any other dial, the default one included, or in any other repo, Briefy names
  them and files no repair. Verification, branch watches and PR repair reuse matching work, with one repair per
  incident, even across affected files and daemon restarts. Independent causes in the same run stay separate;
  matching error text alone does not combine them. A check whose program could not start (the shell's exit 127 or 126,
  as when a tool is missing or the sandbox does not reach it) before any test was counted is shown not run, never
  failed, and still holds the task: it goes back to the worker once, in case the check names the wrong script, and the
  same again waits for you. Where tests were counted first, it is the red they show. A program installed with nvm,
  volta, asdf or Homebrew runs in the sandbox; one reached through a link you made into a folder of your home the
  sandbox keeps closed does not.
  A worker sign-in or usage refusal holds affected tasks behind one shared card for that incident, keeping their
  selected login and billing route. **Check again** rechecks readiness; **Keep paused** leaves them for you to resume.
  A usage refusal is the vendor's own word: its plan's limit signal, the class its CLI gives the failure, or a 429
  status on its API's answer. A failed task whose error only mentions a rate limit, a quota or the number 429 is shown as it failed
  and holds no route.
  A push that fails while GitHub answers is sent once more, and what it says then stands; while GitHub is silent,
  Briefy waits and sends it when GitHub answers.
- **One loop.** The lean loop was removed. A `.briefy.json` that still says `"loop": "lean"` reads as before: the
  key is ignored, the default path runs, and `briefy doctor` says so in one line.
- **Bigger work becomes linked tasks.** The chat lists its pieces, each with a short title its board row shows (or the
  task's number, where it has none); Briefy files them as tasks on one goal, run at once
  where they don't depend on each other, and lands them on one branch. Briefy plans nothing itself and no model judges
  the goal: it finishes on its tasks' declared checks and its branch's. Where its branch's checks are red, it files one
  task to close that gap, and if they are still red it ends with the gap said in its summary. A request of one piece
  runs as a plain task, with no goal. For **Improve uploads** (g1), use `/diff g1`, `/merge g1`, `/pr g1`. Once it is
  done, `/merge g1` lands it or `/pr g1` opens one pull request from that branch; nothing goes out until you say so. Only
  full-auto, switched on for a repo with checks, acts unasked, once every task's review is clean
  too: one pull request if the repo is on GitHub, `gh` is signed in and the merge queue is off, otherwise a merge. Its
  tasks never go out as their own pull requests.
  Tasks filed through chat keep that order too: “A, then B using A” queues B until A has landed on the shared branch.
  Worker briefs keep each finding they act on in full, including its file:line and quoted text.
  Words you type on the plan card that are not one of its three answers bring the same list back up: tell the chat
  what to change, and it files the changed list.
  If the list of **Improve uploads** (g1) could not be filed before any task existed, `/resume g1` puts its card up
  again from the saved list.
- **Reviews go first.** Reviews run in places of their own, as many as your worker count, so a review never waits for
  a worker's place and a repo's own worker limit counts only its workers. Builds leave one of the
  machine's cores free, so a review starts beside them. Together, builds and reviews share all its cores and its memory:
  where those are short, a review takes them before any new build. When a worker's slot frees, a review's fix runs
  before new build work, unless you have put a task ahead with `/first`.
- **A task parked on your card holds no slot.** Its row says `waiting on you · parked` and other work runs meanwhile.
  Once you answer, it goes on at once in the same session, even one over your limit; only a machine short of memory or
  cores can hold it, and its row then says so. A browser or phone goal you asked for in the chat gives its place to
  other work while its card is open, too, and goes on at once when you answer.
- **Done needs a change or your checks' word, and a review needs a change.** A task whose branch changes no file has
  nothing to merge. Where its report lists changed files, it goes back at once. Where it lists none, your declared
  checks run on the tree as it stands, and the task ends `nothing to do here` only where they all pass. A check red
  there as it was before the task holds the task on a card for you, on full-auto too: **retry** sends it back,
  **accept** takes it as done. A check the task asked to pass, or one that was not red before, goes back to the agent.
  Finished work with nothing a review reads —
  a lock file alone, a merge that changed no file — says `review: none · no changes to review`. Automatic reviews,
  `/review` and reviews resumed after a restart all skip it.
- **One review, one fix round.** Every must-fix goes back to the worker once. Briefy then runs the check it came with,
  and what is still red is a note on the work. One that came with no check Briefy can run is a note too, which says
  nothing shows it fixed, and so is one whose check gave no result, with what stopped it. The task's line and the
  merge's note name the first of them and count the rest, so you know what landed unfixed without opening the review.
  A goal's merge says a note its tasks share once, with how many or which of them share it. No second review reads the
  fix.
- **Your dials.** `/mode manual|auto-edits|full-auto|plan` sets how much a worker may do before it asks. At plan the
  chat's edits are refused, and a command that may change something asks on a card that says plan mode is on. A card
  for a file says whether the chat's CLI changes, deletes or moves it, and where to if the CLI says. A folder
  starts on full-auto, already switched on; money, secrets and anything outward still ask. [Your own work with no
  sandbox](#what-runs-with-no-sandbox-and-why) follows it too, and asks as at `manual` once another client moves the dial. Full-auto can
  also land work: on that default, or once you switch it back on for a repo after moving the dial (↵ on full-auto in the dial, or `/mode full-auto` typed yourself;
  no card asks, and the chat, an agent or a script only moves the dial), Briefy merges a worker's task or planned work by
  itself when its checks and review pass; until then finished work waits for your `/merge`. With `origin` on GitHub,
  `gh` signed in and the merge queue off, it asks once, before the repo's first push, how finished work goes out: `pr`
  opens pull requests that you merge, `merge` also merges them on GitHub once GitHub's own CI is green (never with no CI,
  and never past branch protection; once merged, its branch is deleted on GitHub, never the repo's default or a
  protected one, and a delete that fails is a note), and `local` merges only on your machine. `/github pr|merge|local` or Settings → Work → Send to GitHub changes it,
  `/github ask` asks again before the next push, and `briefy doctor` shows it.
  `/effort low…max` sets how hard the models think; until you choose one, each agent CLI keeps the level its own
  settings give it, a worker on an API key or a local model keeps the model's own, and `/effort own` goes back to that. `/review off` skips the review.
  A chat on Cursor or Copilot is set to the level you chose before your next line, in the same session, where that CLI
  offers the level for its model. Where it does not, the CLI's own level stays. The chat says which level is in force when
  it changes.
- **Steer while it runs.** For **Add rate limiting to the upload route** (#3), use `/tell 3 <words>`, `/pause 3`,
  `/resume 3`, `/kill 3`; `/switch 3 <model>` moves a running task to another model.
  It stays on the task's own CLI where that offers the model. Where several others do and one runs on a key of yours, or
  Briefy cannot tell what it bills, it moves nothing and lists each with what pays for it, and `/switch 3 <cli>:<model>`
  picks one. The answer says so when the task lands on a key.
  `/tell` reaches reviewers at a checkpoint too; a resumed reviewer
  keeps its full original brief and your steering. A message counts as taken only once a worker answers the input
  that carried it. Until then it is saved: a leg whose worker never answered hands it to the next leg or the next
  model, a model that answered and then failed with nothing done hands it to the one that takes over, and a restart
  of Briefy hands it to the task's next leg, once. One said as a run ends, before any leg took
  it, goes with the task's next run: yours among your words above the task, Briefy's own to its first leg. `/pause g1` holds **Improve uploads** (g1) even while its card is up;
  `/resume g1` carries it on. A goal stopped with `/kill g1` is dropped: `/resume` brings back neither it nor any task
  of it, and says so; send what is left of it again as a new line. A task or goal you pause, yourself or through the chat in a line you type, stays paused
  until your own `/resume`: Briefy never carries it on by itself, on full-auto or after a restart, a login or a quota
  coming back. When the chat asks to carry on a task you paused or stopped, it asks you on a card first: whose stop it
  was and when, why, which agent and model it starts on, that it spends your plan, and any words the chat wrote for it,
  marked as the chat's. Your yes lifts only that pause or stop; a card left open when its turn ends, is cancelled or
  Briefy restarts comes down, and answers nothing. A pause Briefy takes itself, or the chat takes on a turn nobody
  typed, it may carry on. Pausing a task
  Briefy already paused makes that pause yours. An agent's own terminal is different: `/pause` there closes its CLI, and
  it stays closed until you open it, tell it something or switch it, with no `/resume` needed; a restart or a switch
  under way is given up.
  Stopping a planning or other read-only task with `/kill` reports `killed by you: stopped with /kill`, without
  treating your stop as a recurring failure to fix.
- **A clean stop finishes saving.** A normal daemon shutdown waits for active reviews, PR polling and repair
  publication, and finishes saving task and conversation records before closing storage. Review feedback
  interrupted by the stop stays visible on its task as `not delivered`.
- **One daemon owns the home.** The daemon holds a lock on `~/.briefy/daemon.lock` for as long as it lives, and the
  system gives the lock up when the process ends, however it ends. A second daemon that finds the lock held leaves, and
  `briefy` starts a daemon only when nobody holds it. A daemon that holds it but does not answer is named with its
  process id, so you can stop that process; the next `briefy` starts a new one.
- **A file Briefy cannot read is never written over.** Briefy replaces its own files whole, so a crash or a full disk
  leaves the old file or the new one. A `config.json` that is not a JSON object is kept beside it as
  `config.json.unreadable`, or under a name of its own where an earlier copy is kept, never over it; the defaults are
  written in its place, and you are told once. A `.briefy.json` in your
  checkout that is not a JSON object is left as it is, and the change that needed it says to fix it and commit it.
- **`config.json` carries its version.** A field Briefy renamed or retired is moved once, when a newer Briefy first
  reads the file, and the file is rewritten whole with the `version` that says so. A file a newer Briefy wrote is read
  for the settings this one knows and left as it is, its version and its other fields kept through any change you make
  here; you are told once.
- **A window older than its daemon still shows what it can.** A value, a card or a row this window has no name for is
  shown as it was sent, and a card of a kind it does not know can still be answered. What it cannot read at all is
  left out and counted: `2 items this version cannot show`, with the way to get the new window.
- **A report with a field missing or wrong keeps the rest.** The agent is asked once for that field, by name. A summary
  still left out reads `no headline: the report had no summary`, and the report's notes name what was missing.
- **A task that wrote no report still has something to say.** `/report 12` on one that was stopped or failed says its
  state and why, which files it left uncommitted and where they are, its branch, and its worker's last words.
- **A report says where its work came from.** Under `filed`, `/report 12` names the door the work was filed through
  (your own line, the chat's hand-over of a line, an issue, a schedule, a fix Briefy filed for a conflict) and whose
  words its done-when and limits are. Briefy keeps this when the work is filed and never reads it off the brief, so a
  line that only opens the way one of Briefy's own fixes does is ordinary work. Work filed before Briefy kept it says
  its origin is unknown. Where the chat or a goal's plan wrote them, the worker and the reviewer are told so too.
- **Worker records stay with the task.** Research notes, plans, handoffs and deferred work belong in reports or
  follow-up tasks; commits adding those records are refused. Requested product docs and assets belong in the repo.
- **A worker that answers in prose is still checked.** A worker on an API key or a local model that ends with
  plain words instead of a report, even after being asked once more for one, has those words taken as its report
  when it left work: its changed files are read from its commits, and the repo's checks decide, as for any report.
  A report written as JSON counts wherever it starts in the worker's last words: the first JSON object there that fits
  the report schema, after a sentence or inside a code fence. Inside a sentence, only an object that names its `kind`
  counts; one the answer quotes without a kind, a config line or an example, stays part of its words. A task filed to read rather than build (investigate,
  review, run, browse, or a goal's planner or judge) has its words taken as its report even with nothing changed,
  since the answer is the whole of its work; a review given this way never counts as a clean one. An implement task
  with no work left stops without a report.
- **A silent start has a limit.** A worker with no activity at the start of a turn is
  interrupted after five minutes; a card waiting on you, or a wait for its turn on a local model or for that
  model's first word, holds the clock. Before work has begun, Briefy allows at most
  two silent attempts across the available routes, then reports the failure and waits for you. For **Add rate limiting
  to the upload route** (#3), `/resume 3` starts it again with new attempts. Work already done stays in its checkout
  or on its branch.
- **Any stopped task goes on.** When #3's checks refuse its report, or it stops on a conflict in its own brief,
  `/resume 3` sends it back with what stopped it, and `/resume 3 <what holds>` with your words. Its attempts start over.
  It goes on from its own branch, never rebased; where the branch it lands on has commits its branch does not, the reply
  says how many, and `/merge 3` joins the two.
  Asked in the chat, a resume carries your words only where the chat passes whole lines you typed, as you typed them;
  any other wording is Briefy's.

In depth — merges and conflicts, processes, context and memory: [docs/how-it-works.md](how-it-works.md).

### How work merges

There are three ways to merge finished work:

| Value | What lands on your branch |
| --- | --- |
| `squash` | one commit that holds the whole change |
| `merge` | every commit as it was made, under a merge commit |
| `rebase` | every commit replayed onto the branch, with no merge commit |

Briefy uses the first of these that applies:

1. The repository's `.briefy.json`, where the team sets one way for everyone: `"merge": "squash"`, `"merge": "merge"` or
   `"merge": "rebase"`. Any other value is ignored. It is read from the last commit, so commit the change.
2. Separate commits you asked for. Ask the chat for them on a task or on planned work ("one commit per helper"), and it
   merges by `merge`. A **Merge method** of `rebase` keeps commits separate already, so it stays in force. Planned work
   lands as one: asked for on any task of it, separate commits apply to all of it. Commits the worker made to correct its
   own work are kept too.
3. **Merge method** in `/settings`: `squash`, `merge commit` or `rebase`, for this repository or for every one.
4. The default, `standard` in `/settings`: a task is squashed, and planned work keeps a merge commit.

The chat is told how work will land when it files it, before the work starts. Where `.briefy.json` says `squash` and you
asked for separate commits, that answer says so. The same request filed again is the task that already exists: the
answer says how that task will land, and separate commits asked for only the second time are not added to it. Where
Briefy cannot read whether you asked for them, it keeps the commits and says so.

Pull requests that Briefy merges on GitHub follow the same order without the Merge method setting, and GitHub must allow
the way chosen. A `rebase` needs your checkout to be on the branch the work lands on. Only the final result is checked,
so a commit in the middle may not pass the checks on its own.

## Your agents

Sixteen agent CLIs open inside Briefy, each on its own real screen, in its own worktree, with every command it runs
inside the sandbox unless the work is your own and runs without one ([Safety](#safety)). Codex and one more vendor's CLI
also run as Briefy's own workers. The other fourteen open only as yours, and some need a key or token first, given with
`/drive login <cli>` or in the **+** form. A tab in the sandbox needs one, even where you are signed in to the CLI already.
These need none:

- a tab with no sandbox of Copilot, Grok, OpenCode, Crush, Aider, Amp, Pi or Goose;
- a tab with no sandbox of Kimi, where your own Kimi has a sign-in or a provider;
- a tab with no sandbox of Gemini or Qwen on your own key or coding plan. A Qwen account and Google's sign-in do not work
  there: such a tab needs a key given to Briefy;
- Kilo from 7.8.43 on, in the sandbox too, since it reads no key;
- `aider`, `pi`, `crush` and `goose` while `/key` shows the other vendor's API key on.

The fourteen:

`gemini` · `copilot` · `cursor` · `opencode` · `amp` · `aider` · `kilo` · `pi` · `droid` · `qwen` · `kimi` · `grok` ·
`crush` · `goose`

Vibe is no longer offered pending Mistral's written authorization; saved choices remain readable and show a notice.

```
/drive codex                          your own Codex in a tab, holding every key you type
/drive <cli> resume                   the same, on a copy of a conversation you already had with it in this repo
^Q                                    the keys back to Briefy; Codex keeps running · ^A a goes back in
/done                                 typed in Briefy after ^Q: what it committed, your checks, another model's review
/turns · /undo · /again <cli>         every turn kept · put files back · try a turn again on another CLI
/drive race codex gemini <prompt>     two CLIs on one prompt; checks and review pick the winner, or you do
```

An `opencode` or `kilo` tab reads your settings from `~/.config/opencode` or `~/.config/kilo`, comments included, with your
agents, commands, themes and screen settings, as they are when the tab opens. It takes the settings Briefy knows, and the
tab's row names every other one, and what stays out: your plugins, skills and tools; the providers, tool servers and
plugins your settings name, and policies on them; a model of another provider than the tab's own; a setting that takes its text from a file; an
address of instructions that may hold a sign-in; a file that does not parse; and instructions the sandbox cannot read. A plain `opencode.json` is taken whole. There a
setting that takes its text from a file is passed on where the file is named by a full path or from `~/` and the tab can
read it, and is named on the row where not.

While a CLI's tab is in front, everything you type goes to that CLI, a line starting with `/` included: press **^Q**
first (or the chord `~/.briefy/keys.json` binds instead), then type Briefy's command. While a CLI, or a worker's
terminal you opened with `^A a`, holds the keys, the bar under it says that key: `ctrl+q to Briefy`, spelled as
`keys.json` binds it. Before the key it says what the tab waits for or lacks: that the CLI is still starting, that it
installs something of its own first, or that Briefy's hook is switched off. A narrow window says that in fewer words,
and keeps the key to the last.

`/drive <cli> resume` lists the conversations your own CLI kept for this repo; pick one and the agent opens on a copy of
it. Yours is only read, never changed, and what the agent adds stays in the copy. The agent works in its own checkout, so
edits you had not committed are not there, and long tool outputs saved beside the conversation are not copied. An old
conversation can hold a secret, so commands the agent runs cannot read the copy's file. A CLI that
cannot take one says so, and one is picked only on Briefy's own screen, never from a phone.

The opening prompt is kept as turn 1 too: `/turns <task> 1` shows its file diff once it finishes.

Inside agent panes, decorative callout borders use continuous lines so they stay joined between terminal rows.
Solid blocks in artwork and meters also fill their whole cell, so font line spacing cannot cut through them.
Text and partial-block shapes stay intact. Dimmed, blinking and animated blocks keep their original paint.

Agent tabs, the agent chooser and the model menu use bundled brand images when the terminal supports
Kitty graphics, inline images or measured sixel. No custom font is needed. Unknown brands, plain-text
terminals and screen-reader mode keep readable text. Icons that do not fully fit also stay as text.
The images follow the same resize and placement handling as other pictures. Agent panes keep the CLI's
own artwork. A running client must be reopened from the updated installation to load rendering fixes.

`ctrl+v` in the chat's line adds the picture on your clipboard, as if you had dropped its file there. A terminal's own
paste (`cmd+v`) carries words alone. macOS needs nothing for it; Linux uses `wl-paste` or `xclip` where one is there. With
the daemon on another machine a line says to copy the file there instead.

A picture is drawn in the conversation where the terminal supports one of those three: under the line you dropped it
on in the chat, and under the call that returned it, in the chat and in a worker's pane. A click makes it as big as the pane allows, and
a second click makes it small again. Under a grown picture, `open outside` opens it in your image viewer; a picture that
is already as big as it gets opens there on the first click. Other terminals, and any terminal inside tmux or screen,
show one line with its size instead. A JPEG is drawn on macOS only; elsewhere a line says so and the model still
gets it. A very large picture is drawn, and opened outside, from a smaller copy. The chat takes PNG, JPEG and WebP; on
macOS also a GIF, as its first frame, and an iPhone's HEIC photo. Elsewhere those two stay in the line as the file's path. A
client you close and open again no longer shows earlier pictures.

In your own chat on Codex, Codex makes pictures too where it is signed in with a ChatGPT plan: the row says where the file
is, and the picture is drawn under it. On an API key each picture is billed, so Codex makes none there and the chat says so
once. Sign Codex in with a key while the chat is open and it stops from your next line, also where that ends a command
the agent left running.

Ghostty's `xterm-ghostty` identity enables full colour and compact brand images even when `COLORTERM`
or `TERM_PROGRAM` is missing. Terminal.app keeps its 256-colour palette and readable text icons.
`NO_COLOR` and explicit `BRIEFY_CAPS` choices still apply. Inside tmux or screen, colour depth follows
the multiplexer’s `TERM` and `COLORTERM` rather than an inherited Ghostty name.

**Logins stay theirs.** Each CLI keeps its own login: Briefy never reads, copies or forwards one. It asks the CLI whether it
is signed in when you pick it and when a task starts, so a new sign-in needs no restart. Where the installed Codex is
signed in with an API key, the chat says once that its turns are billed to that key, and they count toward `/budget day`. An API key you give
Briefy (`/key`) is sealed on this machine and normally reaches an agent as a placeholder, swapped in at Briefy's own door.
A key exported in your shell (`OPENAI_API_KEY`, or the variable the other vendor's CLI reads) is handed to Briefy by the
next `briefy` you open there, and wins over a pasted one, as each vendor's own CLI lets it. Keys come from your shell or from `/key`; Briefy does not read a project's `.env`. The
picker, `/models` and `briefy doctor` say which key is in use. A shell that sends a vendor's calls to another server (its
`*_BASE_URL` variable) hands that key to no one.
Cursor rooms receive your key through the CLI's documented `CURSOR_API_KEY`; the CLI handles authentication, and Briefy
masks the key in terminal recordings, frames and room news.
Commands that run in a Cursor tab can read this key. So make a key for Briefy alone, with only the permission to sign in
to the CLI and an expiry date, and delete it in your dashboard when you are done with it.
Codex can run on your ChatGPT plan through OpenAI's Sign in with ChatGPT (`briefy login chatgpt`). The browser page says Briefy has
your plan only once OpenAI has issued the token. Where OpenAI turns the sign-in down, Briefy asks once more in the same
tab, as OpenAI's page for apps says to, and OpenAI's page then says why: a plan that apps may not use (a Free plan, when
this was tried) ends there, and nothing is kept. Local models on
Ollama and any OpenAI-compatible server (`/model add <name> <url>`) work too. Briefy looks for Ollama on `127.0.0.1:11434`,
or where `OLLAMA_HOST` says, and lists the server `OPENAI_BASE_URL` names, where it is set. A server you add answers the
chat only. A
model on Ollama also runs tasks: where you chose it for workers, where you chat on it, or where it has finished the most
here and your chat names no worker. It goes first where the repository's policy is `light`, but not for reviews or work
that reaches outward. It takes a task whose own worker could not be started at all, and it may take one where nothing
names a worker, as in a chat on Cursor, Copilot or a server you added. A worker that is out of quota hands nothing to
it: the task waits. Until
Ollama lists a pulled model, Briefy's picker ends with one row that says how to get one. The picker and `briefy doctor`
show the window Ollama will serve each local model at; Briefy's chat needs 32,768 tokens, so a smaller window, or one
Ollama picks only as it loads the model (4,096 tokens with less than 23 GiB of GPU memory), is marked with the fix:
start Ollama with `OLLAMA_CONTEXT_LENGTH=32768`. Until Ollama names a model's window, the chat never takes one from the
price list for it, since Ollama picks its own as it loads the model. A server added with `/model add` is asked for its
window where it says one: vLLM's `/v1/models` (`max_model_len`), llama-server's `/props` (`n_ctx`), LM Studio's
`/api/v1/models` (the loaded model's `context_length`) and Ollama's own. The picker, `briefy doctor` and the chat's
thread use that window, and a window too small is marked with that server's fix. A server that names none says `window
unknown`, `briefy doctor` notes it without failing, and the chat goes by the model's window from the price list as
before, or restarts its thread at 120,000 tokens where the list has none. Asking never loads a model: llama-server's
router is asked with `autoload=false`. After each answer the chat asks again each door whose answer may change, so a
model LM Studio, Ollama or a llama-server router loads later, or a door that was slow once, still names its window. A
door the server answered it does not have (404, 405, 410 or 501), and a vLLM-style `/v1/models` list that has answered,
are not asked again until the picker, `briefy doctor` or a failed request asks them all; Ollama's own doors count as missing only where `/api/ps`
is. A model you pick is asked one short question first, booked as the chat's like its turns; a local model that is still loading when 20 seconds have passed
is said to have not answered yet, and the question runs on so the load finishes for your first line rather than starting
again; its answer, when it comes, is said too. Until a local model's first word, the working line says what it waits
on, asked of Ollama once as the turn starts: that the model is loading first, or that it is loaded and reads the
conversation. Where the server does not say, the line says there is no word yet and why that can take a while. No time
limit ends that wait for Ollama or for a server you added at an address of this machine (`localhost`, `127.0.0.1`): it
lasts until the model answers or you stop it. A worker's row says the same after ten seconds and then each minute, with
how long it has waited. On the board and on the task's card, whatever a running task waits for stands in place of its
worker's last words until the wait ends. Then the line says that it is thinking where the model reasons first. Conversations on the same local model, the chat's and any worker's, take
turns, a whole turn each, so each keeps its prompt in the model's cache; the one waiting says it waits for the model,
and says so again when its turn comes. The chat's turn includes the summary it writes of itself when its conversation
restarts, and the picker's question, the judge's, and the one on your environment's variable names wait their turn
too; the judge's and the names' clocks start once they are sent. Stopping or pausing a worker that waits for the model
ends the wait at once, and nothing is sent. A message told to it, or a switch of its model, ends the wait too, and the next leg
is sent with the brief the first was given. A model whose output limit Briefy's price table does not know may write in
one answer what its request leaves of the window its server last said, Ollama or one added with `/model add`, asked as
the chat opens, else 4,000 tokens until it has said one; an answer that stops at that cap is said, and the model is asked to go on from where it stopped. An answer that still runs past the window,
where the server drops the start of the conversation to go on, is said as well, also where the request alone reached
the window and the server reports only what it kept. A server that reports no token counts has its conversation measured
by its length, so that it still restarts before the window is full. A request that leaves an answer no room in the
window Ollama last said is not sent: the server is asked its window again, as it may run the model at a bigger one since, and
where the request still does not fit, the chat or worker says the window, about how much it needs, and the fix. A model
Ollama has not loaded since a restart is read at the window Ollama fixes for it, such as `OLLAMA_CONTEXT_LENGTH`. When the worker you chose for a role is
not signed in inside Briefy, no longer here, or on an API key you switched off, `/model` says which, and before work
runs on another model a card
asks whether it may, also where nothing else is named for the role and the work would go to the first worker signed
in. The answer holds for that role moving onto that model in that folder; a move onto another model
asks again. `/role worker clear` runs it on what is here. `/model` opens the picker, one
tab per role, and `/models` prints every model, what each role runs on and what a turn on each model costs. That is
nothing inside a plan's window; nothing for a model on this machine; a model's price per million tokens in and out where
an API key pays, or `?` where the price is not known, marked `on your API key` where an installed CLI is signed in with
one; and `?` where a CLI's sign-in does not say how it pays. Codex answers the chat on its own login,
which runs no task, so the worker and reviewer tabs have a Codex row of their own. Until you sign in to ChatGPT in
Briefy, that row says so and <kbd>Enter</kbd> on it signs in. After that you choose Codex there; its models are listed
once the role is on it, or in a search (`/`). A worker you did not choose then follows a chat on the installed Codex.
It never follows that chat onto an OpenAI key: where only a key runs Codex, the row says `API key`, and tasks go there
if you choose it, and count toward `/budget day` as all work on a key does. Briefy asks before a task moves onto a key
you did not choose for it, once for each role in a folder, and the task stands paused until you answer. After a restart
of Briefy, `/resume` puts the question up again. An installed CLI that only answers the chat, such as Cursor or Copilot,
is named in one line on those tabs.
`/role reviewer <model>` changes one, `/use <model>` the chat's, and `/pin <task> <model>` one task's. A
choice for the chat made while it answers, in the picker or by its command, takes effect after that answer. In each,
type the name the picker shows, also one with a space in it, or the id `/models` lists. An agent CLI's models stand under the names
that CLI gives them, and two of one name say beside it what tells them apart. Where several rows share a
name, Briefy lists their ids with what pays for each and changes nothing. The answer to a choice that runs on an API key
says so.

Cursor and Copilot say which models they offer only in a chat that is open. The first time you chat on one, its models
join `/model` under its name, and Briefy keeps the list. Its first row leaves the choice to the CLI. If the CLI no longer
offers the model you chose, the chat says so and does not answer on another one.

The models of the Codex you installed join `/model` under its name in the same way, once a chat on it has started. A pick
keeps the conversation and what runs in it: your next line is answered on the new model, on both of the chat's threads.
The first row goes back to the model your Codex settings name. An effort the new model does not have is left at that
model's own. The picked model is kept over a restart.

Codex agent tabs check the installed CLI's model settings before opening and send effort settings in the format accepted by
the sharing connection. Model and effort choices stay yours, including when reopening a saved session. After this
update, existing rooms move to the updated background process when idle; busy turns continue on their current process.

If `/model add` cannot save an endpoint, it reports the write error and leaves the previous configuration in place.

A chat on the installed CLI marked ✳ (the ✳ stands before its name in Briefy) is saved by that CLI, as your own sessions are: Briefy's chats now show in its
`--resume` list for the folder. The chat goes on with the whole conversation after Briefy restarts, or when you pick
another model of that CLI. `/clear` starts a new one. Where the CLI no longer has the conversation, the chat says so and
starts from its newest turns.

Reminders that this CLI sets in the chat (with `/loop` or a scheduled prompt) run only while that chat's CLI runs.
Briefy keeps the list that the CLI reports after each turn and says what happens to each reminder:
- When `/clear`, another chat or another CLI takes the chat's place, Briefy says the reminder will not run while the chat
  that set it is closed. The chat you leave can be opened again from `/chats`, and its CLI may bring the reminder back.
- When a one-time reminder came due while its chat was closed, Briefy says it was due then, as soon as that chat opens
  again, and does not send it to the model.
- When a reopened chat no longer lists a reminder, Briefy says it is no longer set.

A task that `briefy stop --force` cut short reads "paused by your stop of Briefy" when Briefy next starts, and goes on by
itself, as work cut short by a restart does.

`briefy stop` names the reminders still to come in the chats that are open, and never refuses to stop because of them.
A one-time reminder in an open chat that is due within the hour, or up to five minutes late, keeps Briefy and its
folder from stopping when they are idle, and keeps a newer build from replacing the running daemon until the reminder
has run. A recurring reminder holds nothing.

`/chats` lists the chats in this folder, newest first, each by the first line you sent it and when it was last used;
a chat started from a phone or another client says so. Enter goes on with the chat under the bar: it opens with its
own turns and its own saved CLI session, and the chat you leave is kept as it was. An answer that is running stops,
and what it said so far stays in the chat you left; a line you sent while it ran goes to the chat you went back to.
When there are more than fifty, the last row shows the older ones.

When the chat's CLI starts a turn on its own, such as a reminder it set coming due or a command it left running ending,
that turn shows in the chat as it runs. Esc stops that turn, not the reminder's schedule: a repeating reminder still
comes due next time. A line you type meanwhile waits until that turn ends, then runs.

Integrated plan chat applies to a chat kept with `/settings chat keep` and is off by default; enable it in Settings → Models or with `/settings plan-chat on`. Earlier saved plan-chat choices remain enabled. An installed CLI's own chat row needs no switch. Workers and CLI rooms keep their own login behavior.

The model picker lists the installed Codex's models for the chat before it has answered once. Cursor and Copilot name theirs
only in a session, so theirs show after their first answer.

The model picker keeps named native Codex models available when installed CLI chat is selected.
The installed Codex chat connection and Briefy's native Codex worker login are separate: choose a
named native model for workers or reviewers. The picker preserves each role's saved model.
Both kinds of Codex worker may run your own work without Briefy's sandbox. The worker on the Codex you installed then uses
your own Codex settings: its approval policy, its sandbox and its command rules. A native Codex worker does not use them:
Briefy's permissions decide its commands, edits and tool-server calls, no sandbox of Codex's is behind a
yes, and it starts no sub-agents. The first row of the task says so.
Neither can type into a command that is already running: Briefy starts it with Codex's
terminals off, so that Briefy's check reads each command whole. A command that waits for an answer gets none;
the model has to run it with its answers given.
If a separate Briefy instance detects Codex but has native login off, the picker explains the setup step;
it does not enable a login or copy another instance's settings automatically.

## Rules that stick

```
remember: prefer small commits, one change each
remember: answer in plain words and say the result first
```

The chat's model keeps a rule when you ask it to, in your words. Every rule is pinned, as you wrote it, into each brief
it applies to and into the chat's own instructions. Briefy never reads a rule's words to refuse, hold or allow
anything. What must hold is a check declared in `.briefy.json`, which the gate runs. What Briefy itself does (the branch
work lands on, [how it merges](#how-work-merges), whether commits carry Briefy's co-author line, how many workers run, what work may spend) is a setting in `/settings` and `/budget`.
Whatever is kept new — a rule, a note on how you like things, a fact about you, a reviewer's line you keep from a pull
request, a lesson you say yes to — applies to this repo, or to every repo if `/settings` says so; a note stays a note,
and is never turned into a rule. A team's rules are the `ask` lines of its committed
`.briefy.json`, told the same way.

Rules kept by an earlier version that enforced them are set right once, on the first start: a rule you said in the
chat or set in the old settings dialog that reads exactly `spend up to $N a day` or `spend up to $N per planned work`
becomes that `/budget` limit when it is at or under the limit in force, and Briefy says which rules it moved. One that
asks for more stays a rule and is named with the command that raises a limit; a line read off a repo's files never
becomes a limit. Briefy also names once every other kept rule that held an act, with the commands that hold such acts
now (`/budget`, `/github local`, `/settings`). After that start no rule's words are read again.

Rules and facts kept for particular planned work apply only to its tasks. Decisions learned from its workers stay with
that work in briefs and reviews; tasks in other planned work, or standalone tasks, do not inherit them.
`/memory` shows whether a fact applies to particular planned work, this repo or everywhere.

An instruction or reference kept for particular planned work reaches only its plan, implement, fix and review tasks,
even when their wording differs. Instructions kept without that scope still follow topic recall.
Briefy hands a task no past lessons: put what every task should know in the repo's AGENTS.md.
`/memory` lists what Briefy keeps, `/why` says where a rule came from, `/forget` drops one. With a task's number,
`/why 12` says why that task stands where it does: its state, the reason, and a merge its checks held back. Typed alone,
`/why` asks which of the two you mean; on a task's own tab it answers for that task. A note the
chat's model wrote down shows as `(chat)`: it lasts as long as your own, but it never takes the place of a line you
typed or said yes to, and it is never the acceptance a task's work is judged by, as a correction you said yes to is.

## Beyond the terminal

- **Your browser, signed in as you.** Ask, *"check that the pricing page lists three plans"*, and Briefy
  works out the clicks through its extension, a Chromium debug port, or a browser of its own (`/browser`). That own
  browser closes once no page is open in it: a task's page closes with the task, and the chat's page stays open. You
  stay signed in where you were until Briefy stops. One you opened with `/browser open` stays until `/browser close`,
  which also signs that browser out of each site whose sign-in lasts only until the browser closes.
  Through the extension, a tab Briefy opened for a task, in its tab group named Briefy, closes when the task is done with
  it too. Where Briefy pressed, typed or touched in that tab through the browser's debugger, the debugger is put on for
  the close, so a page that asks before it is left is answered that it may leave, and the browser's debugging bar shows
  for that moment. A page that still holds its tab keeps it, and Briefy says the tab could not be closed: its page did
  not let it go, and it stays open.
  A goal goes on while the page keeps moving. It stops, and says which limit it met:

  - after 25 steps or 90 seconds with nothing changed;
  - after 250 steps or 10 minutes in all, counted from when it has a worker's place;
  - 14 minutes after you asked for it, every wait included. A card still open then closes with nothing pressed.

  The time you take over one of its cards or questions counts toward the last limit alone: the goal goes on once you
  answer, and asks again if the page changed there meanwhile. A goal runs on a worker, so it can wait for a worker's
  place: its row says what holds it, as a queued task's does. A plan used up faster than its time slows new tasks,
  never a goal you ask for in the chat; your worker limit and the machine's memory and cores hold both.
  The model
  that plans each press (the planner of a browser or phone goal, or a worker clicking in its own browser) declares
  what the press does: it only reads, it changes the site (a send, a save, a booking), it removes something (a
  delete, an unfollow, a revoke), or it pays. A press is a click, a tap, a key, a swipe, a drag, a drop, a file put
  into a picker, a paste or code run in the page; typing and choosing a value are not presses, the press that sends
  them is. Briefy reads that declaration, never the words on the button. A press declared to change the site or
  remove something, or one that declares nothing, waits for you: below full-auto each such press is its own card,
  with no "always" to answer it, and full-auto holds it. A press declared to remove something waits for you on this
  machine's own pages too, and its card shows your own words beside it. A press declared to pay is held as a payment,
  and so is a goal whose plan says that reaching it pays; full-auto never lets a payment through. Any other press on
  this machine's own pages (`localhost`) is the task's own app and is not asked. Beside the declaration, your browser and a worker's own browser hold a press that submits a
  card field as a payment, whatever was declared. A card field is a form field marked for a card number, expiry,
  security code or payment amount. A press submits the fields of the form it belongs to, even when the button sits
  outside that form and names it with `form=`. A field inside a web component, and a frame such as a payment
  provider's, belongs to the form it stands in; a button that stands in no form but names one with `form=` also
  submits every field and frame no form owns. A control that is no form control of its own, such as a box made to
  act as a button or a button inside a web component, submits the form it stands in. A press in no form at all
  submits the card fields and frames that stand in no form, as a checkout page whose script collects them. It also
  submits a form with card fields that shows no submit button of its own, since only a press outside can send it. Where a form
  shows card fields and a submit button, a press in no form counts as a payment too, since the page's script may pay
  from it. What the element itself says keeps the ordinary ones free: a link that goes somewhere, a control marked as
  opening a menu, a dialog or a section, a tab, a switch, a field. A plain button there, such as one that closes a
  notice, is asked about. A page that pays with a saved card and shows no card field has nothing in it that marks the
  press, so there a payment is held by its declaration alone. What a page's script does on a
  press is not known before it runs, so every press in a form with a card field counts, a radio or a checkbox too,
  and a frame in that form that Briefy cannot read counts as one holding a card field, unless it is a browser
  extension's own page. A press Briefy cannot place on
  an element, such as a key where the plan never put the focus or code run in the page, is held as a payment on any
  page that holds a card field or a frame Briefy cannot read. On a phone, apps do not mark
  their card fields where Briefy can read them, so there a payment is held by its declaration alone. `/login <site>` keeps a password sealed; the model never sees it.
  `/browser pair` writes one small helper file into your browsers' own folders, so the extension can find Briefy;
  nothing is written there before you ask. The answer names the browsers that got the file. Briefy looks for browsers
  in Applications on macOS and in `/usr/bin` on Linux, and says so when it does not find your default browser there, or
  finds none. After an install the extension opens one page that says what it reads and
  where that goes; until you agree there it does not connect and reads nothing. It then shows whether it found Briefy.
  The extension's side panel (the sidebar in Firefox) is the same chat beside the page. Its tasks fold away, a reply
  shows its Markdown, and a link opens in a new tab with the site it goes to named after it. **This tab** adds the page
  beside it to your next line; a title too long for it shows whole when you hold the pointer over it. Before anything
  is said it offers three starting lines; pressing one writes it for you to
  send and adds the page beside it, as **This tab** does. Beside **This tab** stands the model that answers. Press it for
  the agents the chat can be on, and beside them the models of the one that answers. Press another agent to see its
  models, which chooses nothing yet, and press a model to switch; the chat gets no line of it. **Default** leaves the
  model to the agent. An agent that has told no models yet shows only that row; those it offers join it after its first
  answer. One that is signed out says so in place of its models, and one that runs on an API key, its own or the one its
  CLI is signed in with, says **Your key, billed** above its models. A choice made while an answer runs counts from your
  next line; one made while Briefy asks which CLI answers is the answer to that, and a choice in the terminal shows here
  too. The effort you chose for the project stands beside the
  model's name. The line under the list changes it, as `/effort` does, for the chat's next line and the next step of
  this project's tasks. It offers the levels that the model that answers takes, so for another agent choose a model
  first. **Auto** leaves the level to the CLI. A CLI that offers no effort says, once it has answered a line, that it
  sets the effort itself. **Low** here asks nothing about fast mode; `/effort low` in the terminal does. Where more holds
  than the marked level, the line's tooltip says it. A picture pasted in the field, or a file dropped on the panel, waits
  above the field for your next line, and its **×** takes it away. A line carries up to four PNG or JPEG pictures, at most
  11 MB together; the panel names each file it did not add and says why. Pictures sent without words go under their file
  names, a pasted one as "pasted picture", and the line you sent shows its pictures. A line you send stands in the chat at once, with who is
  starting or waited for and for how long, and **Stop** works from there on. An answered question folds to one line, which
  opens it again. While a turn runs, its steps stand over the reply and fold into
  one line when it ends; press that line to open them again. Work in the browser shows there its site, how long it has
  gone on, each step once its result is known, why one failed, and what comes now. **Show tab** brings the tab Briefy works
  in to the front, where this browser holds it. What was typed is shown only where the page itself shows it, and a kept
  password never. **New chat** at the top begins the conversation anew, here and in the terminal, as
  `/clear` does; your tasks go on, and a line you send while it begins, or one already waiting behind a running answer,
  is the new chat's first. Something asked before it, such as putting a conversation back with `^Z`, still runs first.
  Where an answer is
  running it asks once, since a new chat stops it. The button under a finished answer copies its Markdown. Typing `/clear`
  alone does what **New chat** does. In an empty field the up arrow brings back your earlier lines one by one and the
  down arrow goes back toward the newest, as in the terminal; in a line of several rows, also where a long line wraps,
  they move between its rows first.
  **Stop** ends the turn it names, and stands in the send button's place while the field is empty; Esc in the field stops
  it too, and keeps what you have written. While Briefy is not running or this browser is not paired, the panel says what
  to run, and it connects by itself. Its colours are the terminal's clay and paper themes and follow the browser's dark
  or light setting.
  A run task whose worker leaves the app answering on the task's `$PORT` is checked in the paired browser when it
  reports, and one whose worker puts an app on a simulator or emulator is checked there. What the worker did starts
  the check, never the words of the brief.
  When a target check detects a change before a press, recovery needs a fresh decision on the current page and follows your
  selected permission mode. An unfinished interaction can request another observation within the same goal's
  limits; that request never counts as proof that the goal is done.
  Actions tied to an observed element keep its original meaning through later page reads and mouse positioning.
  A changed or expired observation requires a fresh decision; moving an unchanged element does not.
  Controls marked “select by exact value” can select a requested value from their explicitly linked listbox.
  An already-open listbox can be selected without pressing or editing its hidden or covered opener.
  Duplicate matches, changed targets and unsupported popup styles stop for a fresh decision.
  A step presses a control by its reference from the page as read. A step that names a control instead takes it
  only when exactly one control has exactly that name; a name that two controls share, or that others only
  resemble, presses nothing and lists those controls with their references to choose from. A name longer than 60
  characters is read cut, with how many characters were left out beside it; a step names such a control as it was read,
  cut. A field's value longer than 60 characters reads the same way; a password field shows no value and no count. A
  pop-up over the control is named and left open, never closed for you.
  A hover the page did not answer, followed only by waits or checks, is made again with the browser's own pointer,
  so a menu that opens only under the pointer opens. That puts Briefy's debugger on the tab, and the browser shows
  its bar from then until the goal ends. A menu that closes when the pointer leaves it is not covered.
  Pages already open before this feature was installed need a reload to load its browser helpers.
  Saved browser flows need checks of the final page's content to finish without another model check.
  A saved flow remembers whether its goal pays and asks again before it runs. One saved before that was recorded is
  planned once more. A step on a control with no name is not saved, so that goal is planned again on each visit.
  Reaching a URL alone is not proof of success, including when a flow worked before.
  Briefy never runs the same acts twice on a screen they did not change. A goal that stops there is judged on what the
  screen shows: done where it is met, else the line says what is still missing.
  When you stop the chat, or Briefy restarts, in the middle of a goal on a page or in a phone app, the ended turn
  names what the goal pressed or may have pressed, never what it typed, and the chat is told before your next line.
  After a stop, a goal in a phone app starts no further step. A task's worker whose goal was cut off is told the same
  once: the next goal it asks for presses nothing and answers with those names, and the one after runs.
  Every answer, a saved flow's included, brings back the words the page showed, to the chat and to agents.
  A goal that asks for a picture can bring it back as a file: the visible part of the page, or the phone's screen,
  drawn in the chat under the call. Only the one that asked can read the file, the chat or that task's agent, and no other task's
  agent can. A capture that fails twice stops the goal, which then is not done, and says why. The model that plans the
  goal decides whether to take a picture: a goal that ended with none names no file. A goal that took one is planned
  each time, and a flow saved before goals could take pictures is planned once more. An agent's pictures go with its
  checkout's temporary files; the chat's are removed when Briefy starts, once they are a week old.
  A page read lists where its links go, each by the line it stands in. An address that is no web page or mail address,
  or is longer than 4,000 characters, is said by its kind and length. Links need the extension that came with this
  version: an older one sends none, and the read says so.
  In an agent's own browser, a click, a typed text or a choice whose result is unknown holds back only a repeat of
  that same act (the same control on the same page, with the same text) until the page is read again.
  A browser with an older Briefy extension still reaches its goals the earlier way, and the answer says so once: the
  store updates the extension by itself, and one loaded by hand is loaded again with `/browser reload`. It does so only
  while nothing runs in the browser. The browser closes the side panel with it, which the answer says; Briefy's icon opens it
  again. An extension from before that command needs Reload on the browser's extensions page once.
  When the extension restarts under a goal, the goal waits up to 35 seconds for that browser and goes on in the same
  tab, or in the sign-in window or other tab a page opened for it. Where that one closed meanwhile, or the extension was
  loaded again and no longer knows it, the goal goes back to the page that opened it and says so. An act under way at that
  moment is not made again: the page is read to see what came of it.
- **Your phone.** `briefy pair` shows a QR. The board and every card that needs you reach your phone sealed end to end
  (AES-256-GCM), under a key the relay never sees. `briefy relay` runs the relay on your own network instead.
  Settings → Phone says when a phone is connected. If you lose your phone, run `briefy pair --new` in a terminal on the
  Mac: every phone paired before is cut off, the turn a phone is running stops, and a merge, a pull request or an undo
  it asked for that still waits is not run. The tasks and goals a phone started that are still open are paused and listed,
  for you to resume or stop, in projects that are not open too. That includes work that already waits for a login, a
  limit, an update or another task: it does not start again by itself. A task of a phone's that failed in a goal still
  open is listed too, and starts again only when you resume it. Finished work a phone started is listed as well:
  full-auto neither lands nor publishes it until you type `/merge`, `/pr`, `/resume` or `/tell` with its number in
  Briefy, and what a review or a red pull request finds on it is left for you. When you ask the chat in plain words to go
  on with such work, it runs, but lands only after `/resume N`, `/tell N` or `/merge N`. Work that already waits in a
  merge queue is named as such, and lands unless you take it out there. The command says first whether the phone is cut
  off, and names a project whose work it could not pause. It shows a new link; the phone you keep scans it again.
  Settings changed from a phone before that stay as they are, so look through them.
- **Reviews of pull requests.** With `/review prs on`, Briefy watches the newest 30 open pull requests and reviews each
  one it did not open, once per push. A draft waits until it is ready, and a bot's is reviewed only when you ask. Where
  more than 30 are open, the chat says so once, with the count; `/review pr <n>` reviews any open one, an older one or a
  bot's too. The posted review names, in one line, the files GitHub sent no text diff of (a binary file, or a diff too
  large), and says when a pull request has more files than the 3,000 GitHub lists.
- **A fix asked for on GitHub.** With `/review prs on`, a comment "@briefy fix" on a watched pull request Briefy did
  not open, from its repo's owner, a member or a collaborator, asks for the fix. It spends and it publishes,
  so one card asks you first on every setting, full-auto included, and no setting or budget answers it for you: who
  asked, on which pull request, the model the task starts on and the branch it pushes to. `start` covers both the task and
  the push of its fix; with the sandbox off, the push is still held. `leave it` starts and posts nothing, and that comment
  is not asked about again. The card holds nothing else up, a restart brings it back until you answer, and a newer such
  comment on the same pull request takes its place. The fix is told the comments of people with a say in the repo,
  not those of bots or anyone else, and how many were left out. A pull request from a fork gets a reply saying Briefy cannot push there.
- **Another machine.** `briefy --host you@workstation` opens the cockpit here on that machine's daemon, over your own
  ssh. Its tasks, sandbox and logins stay there.
- **Your other agents and scripts.** `briefy mcp` makes Briefy an MCP server (`say`, `wait`, `board`);
  `briefy say "<line>" --wait --json` files work from a script; [docs/sdk.md](sdk.md) covers the socket API. `board`
  answers the newest 30 tasks with the `total`, and `next` is the `from` that gets the 30 before them; a row shows the
  first line of its brief and the start of its summary, says in `more` when either is longer, and `task` gets one
  task's whole. A command still waiting behind another on the same task or checkout when its sender leaves is not run,
  and the chat says so in one row; a `/merge` runs all the same.
- **Work that arrives by itself.** `/every night <line>` runs a line on a clock, once you say yes on its card. It runs from
  Briefy's background process: with no window open, that process stays up for a schedule due before its next idle check
  in a folder opened since it started, and otherwise closes after 15 minutes with no window and no work. A time that passes while it is closed, or not open in
  that folder, runs once when Briefy is next opened there; one that passes while the computer sleeps with that folder
  open runs once soon after waking; never once per time missed. `/linear` turns labelled
  Linear issues into tasks; `/slack` brings Briefy into a Slack DM. In a repo on GitHub, every open issue labelled `briefy` becomes a
  task while Briefy runs there: it looks every two minutes, at every open issue under the label, files the issue, posts
  "On it" on it under your login, and its pull request closes it. A GitHub Enterprise host whose name does not say
  GitHub is looked at once `gh` is signed in to it; any other host is not asked, which `briefy doctor` says. An issue's words past 4,000 characters are not in the
  task's brief: the brief ends with a line saying how much of the issue is shown and where the rest is. A card or an
  answer longer than one Slack or Telegram message arrives as several, nothing left out. A photo sent in Telegram, or a
  JPEG or PNG sent as a file, goes to the chat with its caption; any other kind of message there is answered with why it
  was not sent on, and so is a Slack message with a file on it. When Briefy restarts, both
  connect to it again on their own, and a message that did not reach Briefy is answered with why. Briefy keeps which
  task it filed for an issue, so an issue is filed once even after that comment is edited or deleted; an issue carrying the comment of a Briefy on another
  machine is left to that one. Where the issues or their comments cannot be read, nothing is taken and Briefy says so
  once; where the comment cannot be posted, the task still runs and Briefy says so. `/linear` works the same way on
  Linear's issues. Remove the label to stop it for one issue; `/settings issues off` stops the
  intake in every repo, and a repo's folder in `"issuesOff": ["/path/to/repo"]` in `~/.briefy/config.json` stops it
  there alone.

### Turning a feature off

Each of these is on until you turn it off, and `on` brings it back. Nothing is deleted, and what was already kept stays.

| Line | What stops |
|---|---|
| `/settings phone off` | This machine stops dialing the relay; `briefy pair` says it is off. Your pairing keys stay. |
| `/settings files off` | A check keeps none of the files it declares (it says so), and a chat line's files are not measured. |
| `/settings issues off` | Open GitHub issues labelled `briefy` are no longer taken as tasks, in any repo. |

Each line answers with what it stops. Suggest next message has its own word (`/suggest off`), and so has the Mac menu bar
(`briefy menu off`). A race, a schedule, the dry run and browser work start only when you ask for them.

## Commands

Type `/` to find a command. Commands that need a target open a searchable form with the current task, model, or connection details. Enter continues; Esc goes back. Complete commands with arguments still work as shortcuts.

Each command takes a fixed shape of words: a task, a number, one of a few words, or free text where the command is about text (`/tell 3 use the staging db`, `/race <what to build>`). A line that starts with a command's name and does not fit its shape is not run as the command; it goes to the chat as a sentence. `/kill 3` stops task 3, and `/kill 3 processes still hang` is a message to the chat.

`/publish <name> [public]`, `/race <what to build>` and a new `/every <when> <line>` ask on a card first, on every permission mode. The publish card names the repository, its visibility and the folder it is created from; the race card names the work and the models it runs on; the schedule card names the line and its first run. Nothing is created, started or scheduled on any answer but yes, and with no client attached to answer, nothing happens.

When a reply offers numbered next steps, a number takes a step that only reads or can be changed back, such as a diff or a pause. A step that starts paid work, publishes or merges, or deletes (resume, a fix request, merge, a pull request, drop) takes two keys: its number moves onto it, and the same number or Enter runs it. The line under the steps says which numbers to press twice.

In `/mode`, arrows preview a choice, Enter applies it, and Esc keeps the current mode. Long results open in reading tabs. Use Page Up/Page Down to read and Esc to return to the form or Settings. Memory and model lists support `/` to search. Settings offers `?` for the full help or error message.

In the terminal UI, `/review <task>` opens the saved findings and diff without starting a reviewer; `/review` alone does the same for the task whose tab you are on, and elsewhere asks which. Whether finished tasks are reviewed at all is a setting: Review finished tasks in `/settings`, or `/review on|off`. Use `/review <task> again` when you want a fresh review that spends usage. Work that is merged already gets none: its branch went with the merge.
For a long review, Page Up and Page Down move through its contents; Home and End reach either end. The review facts and action keys stay visible. Arrow keys move between hunks and start each new hunk at the top.

Command text fields keep the full text you paste, including line breaks and indentation. Arrow keys move the cursor, Home/End reach the line's ends, and Shift highlights text for replacement. Delete removes the next character; Backspace removes the previous one. Shift+Enter adds a line, and Enter keeps the field. Long fields scroll with the cursor so their controls stay visible when you resize the window.

Task, agent, rename, and message forms use the same draft editing: Left/Right move the cursor, Home/End reach the line's ends, Shift selects text, and Ctrl+_ undoes an edit. Changing workers or models keeps your draft and its insertion point. Long pastes appear as a compact label; submitting sends their full contents.

Reloading the client keeps an open form's purpose, selected agent and model, cursor, selection, and pasted text. It does not submit the form. A typed API key must be entered again after reload; an interrupted request shows a reminder to check its result before retrying.

| In your shell | |
|---|---|
| `briefy` | open Briefy in this repo (starts the daemon if needed) |
| `briefy doctor` | what is ready, what is missing, and how to fix it |
| `briefy pair` | pair your phone |
| `briefy pair --new` | cut off every phone paired before, pause the work they started, and show a new link |
| `briefy --host <machine>` | the cockpit on another machine's daemon |
| `briefy say "<line>"` · `briefy mcp` | hand work to Briefy from a script or another agent; at a terminal, `say` prints what Briefy is doing until the reply |
| `briefy login chatgpt` | Sign in with ChatGPT for Codex |
| `briefy update` · `briefy restart` · `briefy stop` | update an installed release now (it asks GitHub, where the release is published, since briefy.sh can answer up to ten minutes late; if GitHub does not answer, it says so and what briefy.sh named; a checkout answers with its own pull line) · restart the daemon (open windows reconnect by themselves) · stop it (refused while a task holds a worker, naming it; it says which programs a closed tab left running, which are asked about at a push again once Briefy is open; open windows say Briefy was stopped and start it again only when you press S there) |
| `briefy menu on` · `briefy menu off` | on a Mac, the daemon shows Briefy's mark (the b and pink cursor) in the menu bar: what it is doing, and **Stop Briefy** (asks first when work would be cut, then stops it with `--force`). The menu has no hide; `off` hides it from a terminal and `on` brings it back within seconds. Only the daemon on `~/.briefy` shows one, so a test run or a second daemon does not |
| `briefy install` · `briefy uninstall` | start the daemon at login and again after a crash (launchd / systemd); it still exits after 15 minutes with nothing connected or at work |
| `briefy lid on [--battery]` · `off` · `status` | macOS: keep work running with the lid closed — off until you turn it on (one admin prompt); on the charger only unless `--battery` (then above 10%). A small root job holds sleep off only while Briefy's heartbeat is fresh, so sleep comes back within 30 s of the work ending, a crash or a reboot, and on low battery or heat |

| Inside Briefy | |
|---|---|
| `/diff` · `/merge` · `/pr` | read, land or open a pull request for a task or planned work |
| `/tell` · `/pause` · `/resume` · `/kill` | steer a running task |
| `/drive <cli>` · `/done` | drive your own agent CLI, then have it checked |
| `/review` · `/checks` | a task's review · what a task here must pass |
| `/mode` · `/effort` | how much a worker may do · how hard the models think |
| `/model` · `/models` · `/role` · `/key` | which models answer and work · your API keys |
| `/memory` · `/why` · `/forget` | what Briefy keeps for you |
| `/budget [day] [usd]` | what was spent and the two spend limits · set the limit for planned work, or with `day` the day's |
| `/clear` · `/chats` | start a new conversation · go back to an earlier one in this folder |
| `/settings` · `/help` | every setting · every command |

In Settings, changes save as you make them. Under the list, each choice says what it does and its default. A value you
changed has a • after its name, and <kbd>r</kbd> puts it back to the default.

**Context size**, in Settings → Work, sets when a CLI compacts its own conversation: near 200k tokens, near 100k, or
the CLI's own choice, which is the default. Your plan's own CLI and Codex are given it, in every project, for the next
chat and the next task; no other CLI is, and Briefy compacts nothing itself. On your plan's own CLI, a size in your
environment wins over it, and one you set for a single model can; the row names either where it finds it, and says when
automatic compaction is turned off there. A tab you drive keeps its CLI's own settings.

### Your own work and the sandbox

What you type in a terminal on this machine runs as you, with your logins and no sandbox, on the agents that can: your
lines to the chat on your plan's own CLI, the tasks your lines start there or in a chat on the installed Codex CLI, Cursor
or Copilot, a task you file yourself (<kbd>F2</kbd>, or **+** on the tab strip), and an agent's tab you open. All other work runs in the sandbox. [What
runs with no sandbox, and why](#what-runs-with-no-sandbox-and-why) has the whole table. One switch keeps your own work
in the sandbox too:

| Type | What it does |
|---|---|
| `/settings own-work` | says how it stands, as `briefy doctor` does |
| `/settings own-work sandbox` | your chat lines, tasks and tabs run in the sandbox, in every project |
| `/settings own-work no-sandbox` | they run as you, with no sandbox, on the agents that can |
| `/settings own-work default` | back to where it starts, which is no sandbox, in every project that keeps no setting of its own |
| `here` after any of them | sets it for this project alone; `default here` drops the project's own, so it follows every project |

- It is also **Your own work** in Settings → Work. It is set only in Briefy's own terminal on this machine: a phone, a
  script, another program and the chat itself are refused.
- A project's own setting wins over the one for every project. Setting it for every project names the projects that keep
  their own. It belongs to that folder: a copy of the project, or another git worktree of it, follows the setting for
  every project until you set its own.
- What puts work in the sandbox applies at once, and stays in force until Briefy restarts even where it could not be
  saved: the chat's answer to your own line stops, its session outside the sandbox closes with the commands it runs, and
  each task of yours that is running goes on in the sandbox, with the reason on its row. What takes the sandbox off
  applies once it is saved, from your next line, and to each task when it next starts. A task you file while the switch
  is at `sandbox` stays in the sandbox after you change it.
- A folder Briefy sees for the first time, or whose Git settings it cannot read or write, has no `no-sandbox` of its
  own; where you set one there, the answer says that it lasts only until the folder is next opened after a restart. A
  project Briefy makes for one of your lines takes a `sandbox` from the folder you typed it in, never a `no-sandbox`.
- Where the settings file exists and cannot be read, your own work runs in the sandbox, and Briefy says so.
- A line that runs as you follows the project's dial, which starts on full-auto; `/mode manual` there makes it ask. Once
  another client moves the dial, or where the settings that hold it cannot be read, it asks as it does at manual, and each
  card says why, until you set the dial again in Briefy's own terminal on this machine. Your CLI's own check may still ask.
- `briefy doctor` says what the running Briefy holds, or what the settings file has where none runs, and which it read.
- It does not change where the commands of a chat on the installed Codex CLI, Cursor or Copilot run: that CLI runs them
  as you ([Safety](#safety)). Nor does it change a line you run yourself with `!`. The switch says so where you read or set it.

## Safety

- **The sandbox.** Every command that a task's worker or an agent in a tab runs is in the OS's own sandbox, seatbelt on
  macOS and bubblewrap on Linux, unless the work is your own and runs without one, as the next points say. The kernel
  refuses its writes outside the worktree, temp folders, package caches and the agent's own home and git files. Some
  agents' own process runs outside it ([the table](how-it-works.md#what-briefy-can-control-on-each-route) says which). A
  command reads and writes the terminal it runs on and those it opened, and none of your others. On macOS it can use named
  semaphores, and a worker's command can debug the programs its own sandbox runs, and no other. Two kinds of sandbox give no
  debugger: a tab's whose CLI runs inside it, and a worker's on a native Codex session, which runs your Codex profile's
  tool servers with their credentials. That worker's checks have one.
- **What asks from a native Codex worker with no sandbox.** Every command, edit and call of a tool server comes to Briefy
  before it runs, and the dial decides it. Briefy asks at a push or a publish, a read of a secret, its own home, an
  erased disk, a deletion outside the project, an administrator's command, another machine, this machine's settings, a
  changed git remote, a dropped stash and a line it could not read whole. On full-auto it declines all of these but the
  last: a line it could not read whole is a card that stays until you answer it. While the task is parked on it, it holds
  no slot and other tasks go on; your answer takes its session up again.
- **What asks from a worker on the Codex you installed, with no sandbox.** Briefy asks at a push or a publish, a read of a
  secret, its own home, an erased disk and a deletion outside the project. Codex asks at the rest as your settings for it
  say.
- **A push from a worker with no sandbox.** Where a task's worker runs outside the sandbox, a git push asks where git runs
  its pre-push hook from that worker: Briefy reads what it sends for secrets, then it is a card. On
  full-auto it is held, or a card where the agent's own permission mode decides its calls. One
  with nothing to send asks nothing. A push the command itself names asks once, on that command's card. No
  push has an "always": each one asks. Where the workers' git does not run that hook, in the shell their commands run in, the task stays in the
  sandbox and its row says why. On a git before 2.54 the hook is run from a hooks folder of Briefy's, as in the chat
  ("Pushes on an older git" below): hooks already installed run as usual, and the task's row says once that a command
  or a check of that task that installs git hooks may fail there; run that one yourself, in your own terminal. On such
  a git, a task whose agent has its own sandbox switched on stays in Briefy's, and its row names the setting; the
  setting is read when the worker starts. The
  asks cover a push that git makes with its hooks on; the sandbox is what holds a program.
  The task's row names any other git on your PATH that
  does not ask or was not checked; `briefy doctor` says it for the chat's commands and a task's apart.
- **The checks of a worker with no sandbox.** Its declared checks run with no sandbox too, in the environment of the
  terminal the work was typed in. So do the checks of a landing, a goal, a pull request or a race, each in a checkout of
  its own, where every task in that work is yours and ran with no sandbox; otherwise they are sandboxed, and a red one
  says so where some of those tasks were not. What runs this way includes commits others merged to the repository's base
  branch, once Briefy has brought your copy of that branch up to date after a merge, and nothing from a branch your
  repository does not hold. When work goes back to the sandbox, a check of a landing, a goal, a pull request or a race
  that is already running finishes as it started; the next one is sandboxed. A Python `.venv` is copied into such a
  checkout and its scripts still name yours, so a check that installs through it changes your own environment. A
  program such a check starts in a session of its own is not ended with the check: it keeps running with the terminal's
  variables, as it would after a command in your own terminal. The checkout made for the check is removed, and a push the
  program makes is refused.
- **Work that ran in the sandbox stays there.** Once a worker or a CLI in a tab that could change a task's files was
  started in the sandbox, every later worker of that task is too, and the task's row says so. So is every later worker of
  work that shares its files: the other tasks of its goal, a fix of it, and the task a fix is for. A review or an answer
  does not count. This holds where the reason has passed, such as git giving no answer twice in a row. A new task starts
  with no sandbox. Work that landed on the repository's base branch is your repository from then on, whoever wrote it, so
  a new task there starts with no sandbox and reads the project's settings as they landed. Where you leave landing to
  Briefy, that includes sandboxed work nobody read.
- **An agent's tab with no sandbox.** Where work of your own runs outside the sandbox, a tab of most
  CLIs ([the table](#what-runs-with-no-sandbox-and-why) names them) starts as that CLI does in your terminal: in the
  environment of the terminal you opened it from, with your settings and the project's, your permission mode and your rules. Its row says there is no sandbox,
  and that the sites it reaches are not asked about. A call to a tool server of your own is asked about by the CLI, in
  its own way. Its project's declared checks run with no sandbox while it does. A
  tab that still runs when Briefy starts again goes on as it was started. A tab of any other CLI stays in the sandbox
  and its row says so. On a git before 2.54 the pushes of such a tab, an Amp tab aside, are asked about
  from a hooks folder of Briefy's, as in the chat ("Pushes on an older git" below), and its row says that a command that
  installs git hooks may fail there. On such a
  git, a tab whose CLI has its own sandbox switched on stays in Briefy's, and so do every Kilo tab and a Codex tab where your
  config, the project's or an administrator's makes or names a permission profile that is not one of Codex's own; its row
  says which.
  These settings are read when the tab starts. Git 2.54 or later has neither limit.
  The CLI marked ✳ asks you whether you trust the repository, unless it has recorded that you do. It runs no hook before
  your answer, so Briefy first starts it once in an empty folder and waits for its hook there; your own start hooks
  and tool servers run in that start too. Then the tab opens in the checkout and takes your keys, for that question. A
  yes in the tab is kept for that tab; another tab asks until you trust the repository in your own terminal. It reads
  the hooks, tool servers, skills, commands and agents in the task's own checkout, as it would in your terminal, and
  applies a hook that changes there while it runs. Where a setting of yours turns all hooks off, the project's hooks,
  tool servers, skills, agents and commands are left out, and its permission rules are kept. The rules you saved for
  the project in its main checkout apply; an “always” you give in the tab is saved in the task's checkout and ends
  with the task. For one that lasts, give it in your own CLI in the main checkout. You and the agent may change the branch there as in your
  terminal. The task's branch goes along to a branch that holds its commits. Where the checkout goes to other work, the
  task's branch stays at its last commit and the row says where the checkout is; the diff is then the task's branch, and
  `/done` checks nothing until you go back with `git switch --detach <the task's branch>`. The tab has a private home, so
  that CLI started from inside it, or a tool server added with it there, uses that home and not yours.
- **A Codex tab with no sandbox** reads your config, instructions, hooks, rules, prompts, plugins, agents and skills,
  and the project's once you trust it. Your approval policy and Codex's own sandbox stay as you set them. Codex asks
  whether you trust the repository unless your config says so. The tab starts from a copy of your `config.toml` each
  time it is opened, so what Codex saves there in the tab is gone at the next opening: a yes to the repository, a yes
  to a hook, and any setting you change. A command you allow for good is saved in your own Codex rules. A plugin you
  install or remove in the tab changes the plugin files you share with your own Codex, and not your own config. Where
  your config turns hooks off, only Briefy's run. Codex keeps one memory for all repositories; the tab has a copy of
  it, made once, and what Codex learns there stays with the tab. Codex does not say who answered its prompt, so what
  Briefy asks about is asked on a card at this machine: a command that publishes, reads a secret or deletes your
  files, and a patch that deletes them, each read in the folder it runs in. In a shell command that is a patch written
  in the command itself. What is typed into a command that already runs is not asked about, except a push it starts.
  No other call waits for a card, and Codex may still ask by its own prompt after your yes. This needs Codex 0.166.0
  or later. Before each start Briefy asks that Codex which hooks it runs in this tab, with your configuration and in this
  checkout. Where Briefy's are not among them the tab runs in the sandbox, and the row says why. That task stays in the sandbox; a new task is checked again. With Codex 0.175.0 and
  later, a patch in a shell command is asked about on its own as well, unless you allowed the command on a card that
  named every file of yours the patch deletes. The tab runs the newer of your
  installed Codex and the one that comes with Briefy. The tab runs on the sign-in Briefy uses for Codex, and a tool
  server you signed in to may ask you to sign in again. The variables in your Codex folder's `.env` are left out, and
  the row says so. Where your config or the project's chooses which variables commands are given, or one of the
  git settings in your terminal's `GIT_CONFIG_` variables is named by an address that holds a sign-in, those git
  settings do not reach them.
  Where your own `config.toml` names a `model_provider`, the tab runs on that provider, with the key variable of your
  terminal or the command that provider names, and the row names it. Its use is not counted to Briefy's plan. A name in the
  project's config does not count. A key you gave Briefy for Codex tabs comes first, and a provider that takes Codex's own
  OpenAI sign-in stays on Briefy's login. In the sandbox a Codex tab always runs on Briefy's login. The row says each of these.
  On your provider the tab opens without Briefy's ChatGPT sign-in and without an OpenAI key. Where such a tab has to have
  the sandbox and Briefy has neither, Codex opens there signed out, and the row says how to sign in.
- **A Gemini tab with no sandbox** reads your settings, instructions, commands, skills, agents and policies, and the
  project's once you trust it. Your approval mode stays as you set it. Gemini asks whether you trust the repository
  unless its own list says so. The tab starts from a copy of your `settings.json` each time it is opened, so a setting
  you change in the tab is gone at the next opening; a yes to the repository stays with the tab. What Gemini saves in its
  `GEMINI.md` is saved in your own; the private notes it keeps for the project are not read in the tab, and what it adds to
  them stays with the tab. A command you allow for good is saved in your own policies, where you have that folder,
  or else goes there when the tab is opened again. Your Gemini extensions are left out, and the row names them. The
  variables in your Gemini folder's `.env` are left out and the row says so, unless the checkout lies in your home
  folder, where Gemini finds that file itself once you trust the repository. Where your settings turn hooks off, only Briefy's
  run. Gemini does not say who answered its prompt, so Briefy asks on a card at this machine, as for Codex, and Gemini
  may still ask by its own prompt after your yes. The tab runs in the sandbox, and the row says why, where this Gemini
  does not load Briefy's extension, where Gemini is set to run in its own sandbox, and where the project's settings, or
  those of this machine, turn all hooks off or name the extensions that may load. That task then stays in the
  sandbox, as does any task once work on it ran there; a new task is checked again. Where only the task's own checkout does so, Gemini is told not to trust it there, which leaves the project's settings out, and the row says so. A key you
  gave Briefy comes first: your commands there find it in place of one you export, and a program they start can use it.
  Without one the tab runs on the key your own Gemini uses. A key you saved inside Gemini is not read: Gemini asks for it
  once in the tab, and the row says so. With Google's sign-in set in your settings or your terminal, give Briefy a key.
  Where the project sets that sign-in, the tab runs in the sandbox, on a key given to Briefy.
  Where the Gemini settings of this computer, an administrator's, choose the sign-in with Google, Gemini itself does not use
  that key, and the row says so. Before you sign in there, check that Google's terms allow it in a tab of another program;
  Gemini in a terminal of its own is the sure way. A tool
  server you signed in to may ask you to sign in again. In a tab in the sandbox your extensions are left out too, and the
  row names them. There, where Gemini works on a turn and Briefy
  has heard nothing from its hooks since the start, the row says once that Briefy does not ask before Gemini's calls there.
- **A Qwen tab with no sandbox** runs on your own Qwen folder: your settings, instructions, hooks, commands, skills
  and extensions, and the project's once you trust it. What you change or save in the tab is changed for your own
  Qwen too. Your approval mode stays as you set it, and Qwen asks whether you trust the repository where its settings say
  so. Briefy adds its hooks and window title, turns off Qwen's own update, and keeps the tab's conversation with the tab.
  The tab does not use what your Qwen has saved in its memory, and what it saves there stays with the tab.
  A key you gave Briefy comes first: the tab runs on it at the Model Studio address your Qwen settings name, or at the
  mainland China one where they name none, and the row says so. Without one the tab runs on the key or coding plan your
  own Qwen uses. With a Qwen account set in your settings or the project's, give Briefy a key. Your commands there
  find that key and address in place of those you export, and a program they start can use the key. A model you set up with a key variable of its own uses that
  key. Qwen does not say who answered its prompt, so Briefy asks on a card at this machine, and Qwen may still ask by its
  own prompt after your yes. Qwen does not wait long for an answer, so a call you have not answered within about half a
  minute is refused, and the agent is told to run it again once you have. The card stays open, and your yes is for the next
  call that is the same, once. It ends unused with the agent's next turn (only a turn whose end Qwen reports counts), with
  the tab, and where the tab goes on in the sandbox. Qwen can hand work to an agent that another CLI runs, two that are
  built into it among them (`codex`, and one for the CLI marked ✳). Briefy cannot see what that CLI does there, so it
  cannot ask you first. In this tab it asks you on a card whether such a hand-over may go,
  and also for an agent that no file defines and that Briefy does not know as Qwen's own. Your yes is for that agent until
  the tab ends or goes on in the sandbox; where the agent's file changes, or Briefy was started again, Briefy asks again.
  Without your yes the hand-over is refused: open that CLI in a tab of its own instead, or use the agent from a Qwen tab
  in the sandbox.
  Where `artifact.publisher` in your Qwen settings or the project's is not `local`, it also asks before Qwen publishes a
  page, and that yes is for one call. The tab runs in the
  sandbox, and the row says why, with a Qwen older than 0.31.1, where Qwen is set to run itself or its commands in a
  sandbox of its own or to start in a mode that runs no hooks, where a `.env` in your home names your Qwen folder, where your settings or the project's turn
  all hooks off, and where an administrator keeps Qwen settings on this machine.
- **A Copilot tab with no sandbox** runs on your own Copilot: your settings, instructions, hooks, plugins, skills,
  tool servers and sign-in, and the project's once you trust the folder.
  - **What it runs on.** Briefy adds its hooks and a note for the agent, and turns off Copilot's own update. It opens
    without a token given to Briefy, on the sign-in your Copilot has; where you gave one, the tab runs on it. A new
    conversation starts in the permission mode your settings name, and the calls you allowed for the project stay
    allowed. Copilot runs no hook before you trust the folder, so Briefy first starts it once in an empty folder, with
    no sign-in and no model, and waits for its hook there.
  - **What asks.** On full-auto, set at this computer, Briefy answers Copilot's questions with yes for you, whatever
    `/permissions` says in the tab, but for a command it could not read whole and for text typed into a running
    terminal. Briefy still asks first, on a card at this machine, before a push or a publish, a read of a secret and a
    deletion of your files; your yes there is the only one needed. Briefy reads each text that Copilot types into a
    running terminal by itself: a command sent in several pieces, or changed by keys such as arrows or backspace, is
    not read as one line. A `git push` that such a terminal starts is still asked about, by git itself. Where your
    settings deny addresses, Briefy gives Copilot no yes, on full-auto or after a card, and Copilot asks its own
    questions. A call that Briefy has not judged in time is refused, and the agent is told to try it again. Copilot's
    own questions are answered in the tab, not on a card.
  - **When it has the sandbox.** The tab runs in the sandbox, and the row says why, with a Copilot older than 1.0.129,
    where your settings or your terminal have Copilot allow everything (choose another mode there, and full-auto in
    Briefy), where Copilot is set to run commands in its own sandbox, where the project's settings turn all hooks off,
    and where an administrator keeps Copilot settings on this machine. Where the tab goes on in the sandbox, it starts
    a new conversation there: the one before stays in your own Copilot.
  - **What stays after it.** What you change or save in the tab is changed for your own Copilot too, and its
    conversations are in your own list.
- **A Grok tab with no sandbox** runs on your own Grok: your settings, instructions, hooks, plugins, skills, tool
  servers and sign-in, and the project's once you trust the folder.
  - **What it runs on.** Briefy adds its hooks and a note for the agent, and turns off Grok's own update. It opens
    without a key given to Briefy, on the sign-in your Grok has; where you gave one, the tab runs on it. Where Grok
    asks you to sign in because your sign-in has expired, sign in with `grok` in a terminal and open the tab again.
    Where Grok asks whether you trust the folder, you answer in the tab, and what you type after that is kept until
    Grok has started. The tab does not share a background process with your other Grok windows (`--no-leader`), so
    work in it ends when the tab closes.
  - **What asks.** The tab keeps the permission mode your settings name, on full-auto too: Shift+Tab in it changes how
    much Grok asks. Before a push or a publish, a read of a secret and a deletion of your files, Grok asks you first
    in every mode: once, in its own prompt in the tab, which gives Briefy's reason. Where a settings file sets Grok's
    mode to `dontAsk`, in which Grok asks nothing, Briefy asks on a card at this machine. A call that Briefy has not
    judged in time is refused, and the agent is told to try it again. Briefy's hooks are listed in Grok's `/hooks`,
    where you can switch them off; the row says so until they are on again.
  - **When it has the sandbox.** The tab runs in the sandbox, and the row says why, with a Grok older than 1.0.113 or
    from 2.0 on, where Grok is set to run in its own sandbox, and where your settings or your organization's leave
    Briefy no way to ask first. Where the tab goes on in the sandbox, it starts a new conversation there: the one
    before stays in your own Grok.
  - **What stays after it.** What you change or save in the tab is changed for your own Grok too, and its
    conversations are in your own list.
- **An OpenCode tab with no sandbox** runs on your own OpenCode: your settings, instructions, agents, commands, plugins,
  permission rules and sign-ins, and the project's, as in your terminal. What you change or save in the tab is changed for
  your own OpenCode too, and its conversations are in your own list. Briefy adds its plugin and a note for the agent, turns
  off OpenCode's own update. It opens without a key given to Briefy, on the sign-ins your OpenCode has. Where you gave one,
  OpenCode Zen runs on it, a program that a command in the tab starts can use it, and every other provider
  runs on your own sign-in. OpenCode does not tell Briefy who answered
  its prompt, so Briefy asks on a card at this machine, and OpenCode may still ask by its own prompt after your yes. Where
  the tab goes on in the sandbox, it starts a new conversation there: the one before stays in your own OpenCode, and the
  row names the command that opens it. The tab runs in the sandbox, and the row says why, where `OPENCODE_PURE` turns all
  plugins off or `OPENCODE_CONFIG_CONTENT` is set in your terminal. OpenCode 2 sessions run in the sandbox in this release;
  a tab of OpenCode 1, from 1.18.33 on, runs without it. The tab is for the folder it was opened in. A shell line in a
  command file of yours or the project's runs as you type that command, as in your terminal.
- **A Kilo tab with no sandbox** runs on your own Kilo in the same way, with the same prompts and conversations. It has the
  sandbox where `KILO_PURE` or `KILO_CONFIG_CONTENT` is set in your terminal. It runs on your own sign-ins. A Kilo older than
  7.8.43 runs Kilo's own models on the key you gave Briefy. In the sandbox, a Kilo tab uses the key you gave Briefy up to
  Kilo 7.8.40. From 7.8.43 on, Kilo signs in with an account and reads no key; a tab without the sandbox uses that account.
  Briefy asks for no key for such a Kilo, and a tab of it in the sandbox opens and says so on its row. In the sandbox on a Mac,
  such a Kilo cannot reach its account folder, so the models of Kilo's own service are not there; a tab without the sandbox has them.
  The tab runs in a process of its own and does not join a Kilo daemon you started. What Kilo starts by itself, in a skill or in a second `kilo`, is decided by Kilo's own permission mode.
  A push of theirs on which git runs its pre-push hook is asked about by Briefy. Where Kilo's temp folder can be written by others and Kilo's own sandbox is on, a push is
  refused; push from your terminal. A wake-up or
  a scheduled task the agent sets for later runs in the Kilo that is open in that folder then.
- **A Crush tab with no sandbox** runs on your own Crush: your settings, instructions, hooks, tool servers, plugins and
  sign-ins, and the project's, as in your terminal.
  - **What it runs on.** It opens without a key given to Briefy. Where you gave one, the models of that key's vendor run
    on it unless your Crush settings have a key for them.
  - **What asks.** Crush asks its own questions in the tab, by the permission mode you set. On full-auto, set at this
    computer, Briefy answers them with yes for you, but for a command it could not read whole and for text typed into a
    running terminal. Briefy still asks first, on a card at this machine, before a push or a publish, a read of a secret
    and a deletion of your files; your yes there is the only one needed. Briefy reads each text that Crush types into a
    running terminal by itself: a command sent in several pieces, or changed by keys such as arrows or backspace, is not
    read as one line. A call that Briefy has not judged in time is refused, and the agent is told to try it again.
  - **When it has the sandbox.** The tab runs in the sandbox, and the row says why, with a Crush older than 1.1.0. Where
    the tab goes on in the sandbox, it starts a new conversation there: the one before stays in your own list.
  - **What stays after it.** Its conversations are in your own Crush's list for your checkout, and a tab you open again
    goes on with its own.
- **An Aider tab with no sandbox** starts as Aider does in your terminal, on your own settings and keys. Briefy does not see
  Aider's calls before they run, so it asks about none of them. A push asks where git runs its pre-push hook. A key you
  gave Briefy for Aider is used in the sandbox alone. Aider keeps its chat history where your settings say, by default in
  the checkout, as `.aider.chat.history.md` and `.aider.input.history`. Briefy leaves these two files and Aider's index of
  your code out of the task's change, unless your repository tracks them or its `.gitignore` takes them back in; the row
  says which. It names them in the repository's `info/exclude`, so git ignores them in every checkout of it, also after
  the tab closes. When the task's checkout goes, the two files are kept under `~/.briefy/set-aside`, and the task says how
  many files were kept and where. A history you keep in the checkout under another name is part of the change. Where the
  tab goes on in the sandbox, it starts a new conversation there.
- **An Amp tab with no sandbox** starts as Amp does in your terminal, on your own settings and login. Briefy does not see
  Amp's calls before they run, so it asks about none of them, and it does not promise a question before a push by Amp. A
  key you gave Briefy for Amp is used in the sandbox alone. Where the tab goes on in the sandbox, it starts a new
  conversation there; the one before is in your Amp threads.
- **A Pi tab with no sandbox** runs on your own Pi folder: your settings, sign-ins, extensions, packages, skills and tool
  servers, and the project's once you trust it, as in your terminal. What you change in the tab is changed for your own Pi
  too, and its conversations are in your own list. Briefy checks what the model asks for: each call to a tool, also one
  that code mode makes. A command is shown as it runs, with the `shellCommandPrefix` and the `shellPath` of your settings.
  Where an extension of yours changes what one of Pi's own tools was asked to do, Briefy looks at it again. Pi asks no question of its own
  before a call, so Briefy asks on a card at this machine before a publish, a read of a secret or a deletion of your
  files. The tab opens without a key given to Briefy; where you gave one, that key's provider runs on it if your Pi has
  no sign-in for that provider. Where the tab goes on in the sandbox, it starts a new conversation there: the one before stays with your
  own Pi, and the row names the command that opens it. The tab runs in the sandbox, and the row says why, with a Pi older
  than 1.5.2.
- **A Goose tab with no sandbox** runs on your own Goose: your settings, sign-ins, plugins, extensions and recipes, as
  in your terminal.
  - **What it runs on.** The tab starts on the provider your Goose is set to, or on the one its conversation had,
    where Briefy knows that provider to be a model API. A provider that hands the conversation to another agent CLI,
    such as `codex` or `cursor-agent`, runs in the sandbox. Where you change to such a provider in the tab, the row
    says at your next prompt, before the provider is called, that Briefy does not hear its own calls; the tab goes on,
    and you decide.
  - **What asks.** Goose's hooks can refuse a call and not ask, so Briefy asks on a card at this machine, and Goose
    may still ask by its own prompt after your yes. Briefy asks on a card before Goose starts a subagent on such a
    provider or on one Briefy cannot tell, a script that calls Goose's tools itself, or a scheduled run. A call to one
    of Goose's optional extensions, such as Computer Controller, brings up no card of Briefy's, like a call to a tool
    server of your own. A call that Briefy has not judged in time is refused, and the agent is told to try it again.
  - **When it has the sandbox.** A key you gave Briefy for Goose is used in the sandbox alone. The tab runs in the
    sandbox, and the row says why, with a Goose older than 1.55.0, where no provider is set up or your Goose settings
    cannot be read, where `.agents` or `.agents/plugins` in the checkout is a link or cannot be written to, and where
    the project's git includes `.agents/plugins`. Where the tab goes on in the sandbox, it starts a new conversation
    there, and the row names the command that opens the one before.
  - **What stays after it.** What you change or save in the tab is changed for your own Goose too, and its
    conversations are in your own list. While the tab runs, Briefy's hooks are in a plugin folder in the checkout,
    `.agents/plugins/briefy-tab-` and an id. It does nothing in any other Goose. The repository's `info/exclude` names
    it, so it is no part of the change. It goes when Goose ends or the tab closes, or at the tab's next start where
    Briefy or this machine stopped first. Goose lists each plugin it finds under `plugins` in your `config.yaml`, and
    Briefy takes its own entry out at the same time; where it cannot, the row says which entry to delete. Goose writes
    that file anew whenever it saves a setting, and keeps no comments in it. Your text is put back as it was where
    nothing else in the file changed. Where Goose also adds its own extensions, or saves a setting you change, your
    settings stay and the comments go.
- **A Kimi tab with no sandbox** runs on your own Kimi: your settings, sign-in, plugins and tool servers, as in your
  terminal.
  - **What it runs on.** A key you gave Briefy for Kimi is used in the sandbox alone. Kimi takes a plugin only from one
    list of yours, `~/.kimi-code/plugins/installed.json`, so Briefy asks you once at this machine whether it may keep one
    plugin there while a Kimi tab is open. After a no, Kimi tabs run in the sandbox; your answer is `hookIn` in Briefy's
    settings file. Where another Kimi writes the list without Briefy's plugin, Briefy puts it back, so removing it with
    `/plugins` does not last while a tab is open; switch it off there instead. While it is off, and where Kimi ran a call
    that Briefy did not hear of, the row says so and how to load the plugin again: type `/reload` in the tab. With a Kimi
    older than 2.9 the agent is not told of `briefy browser`; it can use it where you name it.
  - **What asks.** Kimi's hooks can refuse a call and not ask, so Briefy asks on a card at this machine, and Kimi may
    still ask by its own prompt after your yes. A card that nobody has answered after about ten minutes refuses the call,
    and tells the agent that you have not answered yet.
  - **When it has the sandbox.** The tab runs in the sandbox, and the row says why, where you have not answered that
    question, where your organization keeps your own plugins or hooks from running, where Briefy cannot add its plugin to
    the list, and where your own Kimi has no sign-in and no provider while Briefy has a key for it, which the tab then
    runs on. Where the tab goes on in the sandbox, it starts a new conversation there, and the row names the command that
    opens the one before.
  - **What stays after it.** Its conversations are in your own list. The plugin says nothing in a Kimi outside Briefy,
    and it is taken out of the list with the last Kimi tab, or at Briefy's next start where Briefy or this machine
    stopped first.
- **A Gemini, Qwen, OpenCode, Crush, Aider, Amp, Pi, Goose or Kimi tab that has to have the sandbox** needs a key given to Briefy there. Without one it is not started: the
  row says how to give one and shows the text the tab was to start on, which was not sent. What you typed in the tab
  meanwhile was not sent either, and the row says so.
- **While such a tab starts,** you see the CLI's own screen, and the row says "waiting for Gemini to start; what you
  type is kept", with the CLI's name. In a Copilot or Grok tab it says that what you type is sent once the CLI has
  started, or that it is not sent while Briefy checks its hook. What is kept goes once, in its order, to the program
  that runs. Gemini, Qwen, OpenCode, Kilo, Crush, Pi, Goose and the CLI marked ✳ tell Briefy through its hook that they
  started, before they take a prompt; Gemini, Qwen and Pi do so also while they ask about trust. Codex tells it only
  at the first prompt, so Briefy asks it for its hooks instead. Briefy waits this long to hear it:

  | The CLI | The wait |
  |---|---|
  | OpenCode while it installs its plugin package | 5 minutes |
  | OpenCode otherwise, Kilo and Crush | 45 seconds |
  | every other CLI whose start Briefy waits for | 30 seconds |

  After that the tab starts again in the sandbox, as a new session of that CLI unless it was resumed, and the row says
  so. What you typed goes there. Closing the tab ends the wait. This covers the start of the tab.
  Kimi tells Briefy that it started only with your first message, so its tab opens at once.
- **A tab opened with a first prompt** starts the CLI once without it, and gives the prompt to a second start once the
  first was heard, so your own start hooks and tool servers start twice. Where the second is not heard, the prompt is
  not given again: the row has its text and says that it may not have been read.
- **The first OpenCode tab with no sandbox** can take a few minutes to start: OpenCode installs its own plugin package once in
  each of its config folders, and loads no plugin before that. The row says so, and so it does where OpenCode waits for a start
  you closed in the middle of it. Briefy installs nothing there. An install that is not done in 5 minutes is cut off: the tab
  starts again in the sandbox, and the next tab with no sandbox starts the install again.
- **Where the CLI marked ✳ may have a question for you first,** such as whether you trust the folder or approve a tool
  server the project names, it may not tell Briefy that it started before you answer. Briefy then checks its hook with
  that CLI in an empty folder. If it hears it there, the tab opens and you answer the question; if not, it starts in the
  sandbox. In a folder you trust already, Briefy waits the 30 seconds there first.
- **What you type while a CLI has a question open.** Where any of these CLIs but Codex, OpenCode, Kilo and Goose asks whether you trust the folder,
  or the CLI marked ✳ may ask you anything else, what you type before the tab has started is not sent, so it cannot answer
  that question for you, and the row says so. Text that Briefy has for the tab is kept until you answer. Then it is put
  into the CLI's input line, and you press Enter to send it. So is a first prompt with Gemini and Qwen; the CLI marked ✳
  keeps that itself and reads it after your answer. Where that CLI still tells no start 30 seconds after you said that you
  trust the folder, the row says that Briefy may not see what it does there.
- **What Briefy asks about in such a tab.** In an Aider tab, a push made by git alone. For an Amp tab,
  Briefy promises no question. In every other, three things: a publish, a read of a secret and a deletion of your files:
  files outside the project, anything in a `.git` folder and stashed work. A deletion in the task's own checkout is not
  asked about. The question is that CLI's own prompt, with Briefy's reason, or for Codex, Gemini, Qwen, Copilot, OpenCode, Kilo, Crush, Pi, Goose and Kimi a card. Everything else is decided by that CLI's
  own permission mode
  and rules, also a command that runs as the administrator or reaches another machine.
  With Briefy closed, a publish, a read of a secret and a call that could not be read are refused, and say so. Where a CLI does not say who answered its
  prompt, the question is one card at this machine that lists each such thing the call does, and the call waits for it;
  a no, no answer in ten minutes, and Briefy closed refuse it. After ten minutes with no answer the agent is told that you
  have not answered yet, and have not said no. Where Briefy is open and does not answer in
  half a minute, a call that was read to its end and does none of the three goes on, and the row says once that Briefy is
  slow to answer. Any other call that gets no answer is refused, and says that it can be tried again.
- **A push from such a tab,** an Amp tab aside, asks where git runs its pre-push hook, whatever the command that started it looks like, and
  is read for secrets first. A push the command names asks once, in that CLI's own prompt; any other, and
  each one from Aider, asks on a card at this machine, also one by a program that a closed tab left running. A card that nobody answers in ten minutes refuses
  the push, which can be started again. While Briefy is stopped, a push by such a program is refused; `briefy stop`
  names the programs. Briefy stores no answer. Only your own answer lets a push go, in that CLI's prompt or on Briefy's
  card. Where a hook or a rule allows the command, yours or the project's, or the CLI's own mode does, you are asked
  once more than in your terminal: the push waits for a card at this machine that names where it goes. A CLI version
  that keeps no record of the commands it was allowed to run asks twice for each push a command names, and a command of
  a subagent may too. If the program that holds the tab crashes, a push that waits is refused only when its time to
  answer has passed. The limits of a worker's push above hold here too.
- **How Briefy knows who answered.** It starts the CLI marked ✳ with its telemetry on, sent to Briefy on this machine alone, and
  reads from it only which call was allowed and by whom. Telemetry that you or your organization set up is left as it
  is, and so is the CLI's where one of its settings files cannot be read; then each push is asked on a card, and the
  tab's row says so. Settings that your organization serves are read from the copy the CLI keeps on this machine. In a
  CLI's first session after they are served there is no copy yet: where they name a collector, that session's decision
  events go there, and each push is asked on a card.
- **Its memory is a copy.** Such a tab starts with a copy of what your CLI remembers of the repository, and what it
  learns stays with the tab. In the CLI marked ✳ a rule keeps it from changing your own memory folder. The rule binds the CLI's own file
  tools and the shell commands it recognises; a program the session runs has your own reach, as with any CLI outside a
  sandbox.
- **The proxy.** A worker's sandboxed commands, and those of Briefy's own chat shell, reach the web only through
  Briefy's proxy. A host passes if it is on a short
  list (model APIs, git hosts, package registries, and the download hosts of Gradle, Maven, Android, CocoaPods, rustup, Node and Electron, with `plugins-artifacts.gradle.org`, where Gradle's plugin portal sends a download, and `cdn.jsdelivr.net`, where CocoaPods does), allowed for this repo, or allowed on a card you answered.
  A task's card also offers “any site for this task”: every site it asks for by name passes with no further card,
  each one said in the conversation, until its work lands, it fails or is stopped, it reads a secret, or you revoke it in
  `/memory`. A restart of Briefy keeps it, but not for an agent in a tab. The task could send project files to any of them.
  On the git hosts and the registries a package is published to (npm, PyPI's upload hosts, crates.io, RubyGems, the Gradle plugin portal and `plugins-artifacts.gradle.org`), a
  sandboxed command only reads: a push, a publish, a package taken down or any other write is refused at the request,
  whatever command made it, and no login it sends is passed on. Briefy delivers a task's work itself.
  A card for plain HTTP, or for any port but 443, names the host and port; approvals cover that port only, and the list covers HTTP 80 and
  HTTPS 443. A connection to another port that is not plain HTTP gets its own card, marked `/tcp`, which neither “any site for this task”
  nor an approval for plain HTTP covers. A sandboxed command opens none to a git host or such a registry. Java programs are told the proxy in `JAVA_TOOL_OPTIONS`, which
  Java repeats in one line on its error output. On Linux a
  program that sends the proxy no password still reaches what its sandbox may, as the sandbox itself gives the password; a
  password the program does send is kept. On macOS such a program, Maven before 3.10 among them, reaches the listed hosts from a
  worker's commands and no site at all from the chat's or from a check, which need what it downloads to be there already; use Maven 3.10 or later.
  Maven 3.9.0 does not take the proxy from those properties, on either system: use 3.9.1 or later, or pass `-Dmaven.resolver.transport=wagon`.
  Unreadable request authorities are refused without a permission card.
- **Your MCP servers in the chat.** The chat on the Codex CLI you installed starts the MCP servers your own Codex
  config names, outside the sandbox as your CLI does. Each of their tool calls goes to Briefy's permission gate and its card
  first, as in the other chats, whatever approval your config gives that server or tool, on your ChatGPT login as on
  the installed CLI, and in whichever form your Codex version asks it. The servers the folder's own
  `.codex/config.toml` names start too where you trust the folder in Codex, in the same way: each call asks first. They
  are read as the chat opens, and the chat names them; a change to them counts from your next chat (`/clear`) or when
  Briefy starts again. In a folder you do not trust there they stay off, and the folder's hooks, rules and other Codex
  settings stay off in every chat. A Codex plugin's tool servers start and every call asks first, in the version
  installed as the chat opens; its hooks and connected apps are off in a chat, and so are its skills, and a Codex tab with
  no sandbox has them. Where an administrator has settings for Codex on the computer, plugins follow those, and a chat
  adds none of their servers. A plugin installed for your ChatGPT account alone, and not in your Codex config, is not
  started. No server runs on a chat that has nobody to answer its asks. The Codex
  chat on Briefy's ChatGPT plan or your OpenAI key starts them inside its sandbox, with a worker's environment.
- **Your logins, never Briefy's.** See [Your agents](#your-agents). Your own CLIs' login
  files are hidden inside the sandbox. A sign-in you make inside an agent's tab can stay in that agent's own home.
- **What sandboxed Codex reads of your settings.** A Codex worker, tab or chat in the sandbox works from a copy of your
  Codex `config.toml`. What signs you in to a model provider of your own is left out, unless an administrator set that
  provider. The rest is there for the agent and its commands to read, with any token written into an MCP server's
  entry, so give such a server a token of its own, with few rights and an expiry date.
  A token that the entry takes from a variable of your shell does not reach a server in the sandbox. A new task of yours that
  runs [with no sandbox](#your-own-work-and-the-sandbox) has the variables of the terminal you type it in, but for those
  whose names start with `OPENAI_` or `CODEX_`.
- **Your home is closed.** Everything in your home is hidden from a worker, `~/Documents`, `~/Downloads` and files at
  its top included, but its own checkout, and for a checkout Briefy made (a task's, a merge gate's) the repository's
  git folder and installed dependencies it was made from (`node_modules`, `.venv`, `vendor` and the like) read-only, with the folders of the
  repository an editable install names in them (a `.pth` file's `src`). Where it names a project's own folder, as a flat
  layout does, only what Python can import from it opens: its packages, modules and project files. A workspace
  package linked in `node_modules` points at the task's own copy of it. Also open, to read: the packages your
  package managers downloaded (npm's in `.npm/_cacache`, Cargo's registry and git checkouts, Go's modules, Bun's cache and global
  packages, pip's, uv's, Poetry's, pnpm's and Yarn 2 and later's caches, each where you set its variable or at its own default, and
  Maven's and Gradle's), never the settings and logins kept beside them, such as `~/.cargo/config.toml` and
  `~/.cargo/credentials.toml`, nor a login among the packages themselves: a git clone's own `config` and files such as
  `.npmrc`, `.netrc` and `credentials.toml` stay closed there. A command can see that a clone's `config` is there (on
  macOS its size and its date too), and not what it holds, which is enough for Cargo to build offline with a git dependency it has
  already checked out. Yarn 1's cache stays closed whole; `rustup`'s toolchains; .NET's programs in
  `~/.dotnet`; what tools
  install under `.local` and `~/Library` (Python's user packages, pnpm's store, mise's and uv's installs), JDKs in
  `~/Library/Java/JavaVirtualMachines`, Android Studio's SDK, the SDK and toolchain folders your
  own variables name (`ANDROID_HOME`, `ANDROID_SDK_ROOT`, `ANDROID_NDK_HOME`, `ANDROID_NDK_ROOT`, `JAVA_HOME`, `DEVELOPER_DIR`, `GOROOT`, `RUSTUP_HOME`,
  `DOTNET_ROOT`, which every worker is given), Go's `~/sdk` toolchains, git's settings and the files
  they include, version managers' settings and installs, and each folder on your `PATH` itself, with the package a
  link in it runs. The rest of a dot-folder a `PATH` folder lies in stays hidden, so `~/.fly/bin` on your `PATH` leaves
  `~/.fly`'s settings closed, and `~/Documents/bin` opens nothing else of `~/Documents`. A `PATH` folder named `bin` opens
  the `lib` folder beside it, which its programs load, so `~/miniconda3/bin` opens `~/miniconda3/lib` and nothing else of
  `~/miniconda3`. On Linux a sandbox also reads the one file of Briefy's own program, which carries the proxy into it,
  however Briefy was started, unless that file lies in your temp folder, in Briefy's own home or in a folder that stays
  closed. A worker can also read and run programs your tools keep in
  your user data folder (`~/Library/Application Support` on macOS, `~/.local/share` or your `XDG_DATA_HOME` on Linux), up to three folders
  deep: only files marked executable for everyone, with the names of the files beside them. Files in the Linux trash
  stay closed, and a program installed after a worker starts stays closed to that worker. A folder that does not answer in
  1.5 seconds, such as one on a network disk that is away, does not hold a worker up: it starts with what was last found
  there, its rules and the task's start line name the folder, and Briefy looks again before the next worker. Everything else there is
  closed too, so a tool that needs its own data files may still not work. To let workers and the chat's commands read a whole folder, name it
  in `~/.briefy/config.json`: `"workerReads": ["~/sdks/kit"]`, and the next worker and the next command of the chat have it, with no restart; what already runs keeps what it had. They can then read
  everything in it, whatever a file there is called, and what they read goes to their model. The setting covers the chat too,
  so check the folders you already name in it. Naming a folder never lets anything be written there. A folder that is, holds or lies in a place
  Briefy keeps closed for its logins or keys is refused by name: when Briefy reads the setting, in `briefy doctor`, on each task's start line and
  in its worker's rules. One a link leads elsewhere opens there, and Briefy says where as it reads the setting and in `briefy doctor`. Browser profiles and password apps' stores stay closed inside a folder you name; Briefy
  does not know every app's folder, so name the tool's own and none above it. A chat command that opens a file there named as a key or a login still asks. A repository cannot name one. What the sandbox opens as the worker's own (its checkout, git folders, scratch) is
  opened as the path itself: one the worker replaced with a link to another folder opens nothing of that folder in the
  next sandbox, and a link in the repository's installed dependencies or source opens nothing it points at. Your home,
  and the folders on the way to what is open, cannot be listed; the repository folder
  the installed dependencies lie in can, names only, since a package resolver such as Bun's finds `node_modules` that way.
  An agent CLI's folder is hidden in its usual place, and where the CLI's own variable moves it.
  Nothing else in `~/.cache` is open, since tools keep logins there too. Every command and check in a sandbox gets
  `XDG_CACHE_HOME` in a folder of its own: a task's in its scratch folder, emptied when the task ends, and each command
  the chat runs and each of Briefy's own checks and installs (a merge's gate, a goal's check, the chat's look at a page)
  a new, empty one in `/tmp`, removed when it ends or is stopped, since those run the branch's code. An agent CLI that names its own `XDG_CACHE_HOME` keeps it.
  On Linux `XDG_RUNTIME_DIR` names the folder that cache lies in, not your login's, which stays hidden.
  A command that runs with no sandbox is given none of these folders, nor Briefy's tool home: its tools use your own folders.
  What you installed under a cache is named to a sandboxed command by its tool's own variable and opened read-only:
  Playwright's browsers (`PLAYWRIGHT_BROWSERS_PATH`), Cypress's binary (`CYPRESS_CACHE_FOLDER`), Deno's modules
  (`DENO_DIR`), Puppeteer's browsers (`PUPPETEER_CACHE_DIR`), Corepack's package managers (`COREPACK_HOME`), Hugging
  Face's downloaded models (`HF_HUB_CACHE`, never the rest of `HF_HOME`, which holds your token) and torch's
  (`TORCH_HOME`), each where you set the variable or at the tool's own default; on macOS, node-gyp's headers in
  `~/Library/Caches/node-gyp` too, Electron's in `~/.electron-gyp`, and the Electrons you downloaded in `~/Library/Caches/electron`. Gradle, .NET, CocoaPods, Electron, electron-builder and
  Android's tools write their homes and caches to Briefy's own tool home, so the first build downloads what it needs again, the
  Maven that a project's `mvnw` names too. On macOS, electron-builder 26.10 and later downloads Electron at each packaging, unless yours has that version;
  Electron Forge and `@electron/packager` need it there, or a `cacheRoot` in the project (`packagerConfig.download` in Forge). Maven 3.9 and later reads your `~/.m2/repository` first, keeps its downloads for every task, and shows what
  `mvn install` puts there to the same task alone, or to every task of the same goal, with their checks and their merge, until that work is merged or dropped. A Maven before 3.9, and one
  that an older `mvnw` starts by its own jar, uses your own `~/.m2/repository`, which the sandbox only reads: it builds with what is there, and stops where it has to download or install
  something. NuGet reads the packages in your `~/.nuget/packages` first. A sandboxed .NET build
  takes its package sources from the project's `nuget.config`, not from your own settings. A first run of `dotnet`
  there makes no HTTPS development certificate, and the `dotnet` command sends Microsoft no usage data from there unless you set
  `DOTNET_CLI_TELEMETRY_OPTOUT` yourself. Sandboxed .NET builds do not look for known problems of the SDK unless you set
  `DOTNET_SDK_VULNERABILITY_CHECK_DISABLE` yourself; your own builds do. Android apps built there are signed with a debug key of that home, not yours. On Linux each task has a
  Gradle home of its own, since Gradle cannot share one between sandboxes. Anything kept in `~/.cache` or `~/Library/Caches` but these and the package managers' downloads is not seen in a
  sandbox: a check that needs it finds it missing, and may fetch it again only from a site its task may reach: the listed hosts, and those you
  allowed. A red check names the sites it was refused, and says when it tried the network without the proxy. A file the browser
  uploads, drops or pastes for a goal is held to the same line. One from a closed folder is refused: attach it in the
  browser yourself, or drop it into the chat first. Known logins stay hidden inside what is open too, and so does your keychain. A file or
  folder made in your home after the worker starts is hidden as well.
- **A browser in the sandbox.** On macOS a command can run a headless Chromium: Playwright's headless shell, which its
  tests start by default, on a file of the project or a server on this machine. It reaches the web on the same terms as any
  other command. Chromium's own inner sandbox cannot start inside this one, so it runs with `--no-sandbox`, as Playwright
  starts it. A full Chrome window or Chrome's own headless mode does not start there: it needs macOS services that open
  apps, and those stay closed, as do your clipboard and your keychain.
  Two things are open for it, to every sandboxed command. One is Chromium's own service name, with any process id, since the
  sandbox is set before the browser has one. The other is macOS's power driver: through it a command can read and change
  power settings, put the Mac to sleep or keep it awake, but not shut it down or restart it, and it opens no secret and no
  write outside the work. It is there for projects whose Playwright is older than 1.65: the Chromium of 1.63 (build 1243)
  crashes without it, that of 1.65 (build 1254) does not need it, and 1.64's was not tried. It goes when those builds are
  no longer in use.
- **Package managers in the sandbox.** npm uses a cache folder of Briefy's, with your downloaded packages linked in. What
  `npx` installed for you is not used there: a task installs it again, and later tasks reuse that. A check that runs with no
  network takes it from the downloaded packages, and fails if they are not all there. Of pnpm's folder
  (`~/.local/share/pnpm`), only its store is written. pnpm 10 keeps the other pnpm versions a project's
  `packageManager` asks for beside the store, so run `pnpm` once in that project yourself first; pnpm 11 keeps them in the store.
- **What Briefy itself calls out to, and how to stop it.** No telemetry. Beside the models and CLIs you chose (a key
  you gave is asked for its vendor's model list): each time you open a window, and every hour, it asks `briefy.sh` whether a newer release is out (`briefy update` and `/update` ask GitHub first, then `briefy.sh` where GitHub does not answer), and an
  install made with the one-line installer then updates itself between agent turns; and once a day it fetches a public
  price list (models.dev, else LiteLLM's file on GitHub, about 5 MB) so a key's models can show a price. In
  `~/.briefy/config.json`, `"update": { "check": false }` stops the first, `"auto": false` makes it a notice instead of
  an update, and `"prices": false` stops the second. The phone relay and push gateway are reached only after you pair
  a phone; the Android helper is downloaded only when you ask for it.
- **What Briefy writes into your repository's git settings.** Two things, both in the repository's own `.git/config`,
  never in your global one. `briefy.id`: a random mark that ties this checkout to its memory under `~/.briefy`, written
  when Briefy first opens there. And, before a task first commits there, `user.name` and `user.email`, copied from the
  identity git already uses for you (a worker's sandbox cannot read your home's git settings); where git has no
  identity at all, `briefy <briefy@localhost>`. A repository that names its own identity is left as it is. The copy
  stays if you later change your global identity: `git config --local --unset user.name` and the same for `user.email`
  remove it.
- **A chat on an API key can search the web, where its vendor's search is wired.** That is the other vendor's key, not
  OpenAI's yet, nor a local model: those are told they have none, and can fetch a page whose address they know with the
  shell. The search is the vendor's own, on your key, and bills $10 per 1,000 beside the tokens. One turn makes at most
  10, each counts toward `/budget day`, and a turn gets no more than the day's money left pays for. A page an answer
  cites is linked after it.
- **The chat's commands run in the sandbox**, but for your own lines on your plan's own CLI (below). On a chat with an API key or a local model (Briefy's own chat shell), on
  the chat on your plan's own CLI (its shell, and the hooks and servers it starts, through that CLI's own command
  prefix), and on the Codex chat on Briefy's ChatGPT plan or your OpenAI key (its whole Codex process, as a Codex worker
  runs, with a Codex home Briefy keeps for these chats, one shared by all of them (`~/.briefy/vendor/chat-codex`): your
  `config.toml` copied in, no login, and their threads kept there rather than in `~/.codex`), each command the chat runs is in the same sandbox as a worker's, in the project's folder: it can build, test,
  commit and write the project, your temp folders and the package managers' download caches outside `~/.cache`
  (npm's, Bun's, Cargo's and Go's, and on macOS pip's, Poetry's, Yarn's and pnpm's in `~/Library/Caches`) and Briefy's
  tool home, where Go, Cargo, pip, uv, Bun, Yarn, Gradle, Maven, .NET, CocoaPods, Electron and Android's tools keep their homes as on a worker's, and reach the web through the proxy on a worker's
  terms. A site off the list, a git host or registry of your own or an address by number among them, is a card, once a
  site in a turn, unless you allowed the site always for this repo on a worker's card. Sites wanted together share one
  card that names each: yes or no answers for all of those and no other, and `ask one by one` gives each a card of its
  own. The card names the command, or
  each it may be where that CLI runs several, and nothing reads what passes there, so it says a yes lets the command
  write there too. Once every command it may be for has ended, the card closes by itself with the site refused, and a
  later command that wants the site asks again. The wait for your answer, up to three minutes, does not count against the time limit of Briefy's own
  chat shell; a limit the command or that CLI sets itself does run, and the chat's model is told that it waited on you. A code
  host's or registry's write is refused at the request whatever script, alias or program makes it, and no login rides
  there, so a private repo is not fetched either; with the door off (`BRIEFY_CODE_HOST_DOOR=0`) those hosts are cards
  too. Nothing your own git or that CLI runs later is the command's to write: git's settings and every file they
  include, its hooks, the files that point git at another store, a submodule's store, any repo below the project, made
  later too, and what that CLI loads from the folder (its settings folder, whole, and the servers `.mcp.json`
  names), or Codex does (`.codex`, in the project and each folder down to the chat's). Of that CLI's own home a command reads and runs one folder, where the CLI keeps the `rm` it puts in front of the
  system's; its login, settings and history stay closed. A command can lower its own priority (`nice`), never another
  program's. A repo a line of Briefy's own chat shell still leaves below the project (one a folder renamed into the
  project brings, or on Linux one it makes there) is moved after the line into `~/.briefy/set-aside`, never deleted,
  and the line's answer and a row of yours in the chat say where; one that could not be moved is named on that row,
  in red, with why. A `.git` you had before the line stays as it is, wherever the line moves the folder that holds it.
  A folder of yours that cannot be read or passed is opened to you for the look and closed again after it, its mode
  always changed on the folder itself, never through a link. On macOS a folder closed even to you for reading cannot
  be opened that way: it is named instead, and a repo in it is moved once a later line opens the folder.
  A line left running is looked at as its start is answered, and again when it ends or is stopped: a repo it makes
  meanwhile stays until then, and one still running when Briefy stops is not looked at again. A repo anyone makes below
  the project while a line runs, you too, is taken for the line's. The chat's own file edits, which run outside the
  sandbox, ask first for those same files, on every dial,
  full-auto too, and on a disk that ignores case (the macOS default) also for those names spelled in another case. Of
  Briefy's own home it reads the logs alone. Of your home it reads what a worker does: the packages your package managers
  downloaded, any folder you name in `workerReads`, and none of your logins or other dot-files. A command that opens a downloaded package is not asked about.
  Its own file search does not look through those folders; a command can.
  With its file tool, the chat on your plan's own CLI can also read back the long outputs its own session saved in that CLI's home.
  Its environment is a worker's: only the names a worker keeps, and on that CLI the names it sets for what it starts
  (git's editor, its session, Bun's options), never one shaped like a key or token, whether Briefy's environment or
  that CLI's settings set it. On that CLI the same holds for its hooks and the servers it starts: a server's own `env`
  entries reach it only where a worker keeps the name. A folder that is no
  repo is written but for the repos in it; a folder that holds your home is read-only, and the chat is told so. To push,
  pull or fetch a private repo, the chat uses its git tool, which asks first and runs as you. A command in the sandbox
  cannot move or replace a submodule's folder: the git tool switches branches and updates submodules. On Briefy's own chat
  shell, a command that must run as you, with your logins (a publish you asked for, a program that reaches your desk
  such as `open`, `osascript` or `pgrep`), runs outside the sandbox once you say yes on a card, on every dial,
  full-auto too; the card shows the whole command. Where that CLI itself asks leave for a call and says why, the card
  opens with its reason; a call its own safety check hands to you is a yes or no card on every dial, full-auto too,
  with no "always". Its chat runs its commands without your shell's aliases
  and functions, which your shell's startup files hold.
  On Linux (bubblewrap) the sandbox binds paths, not patterns, so it holds those lines another way: the git store is
  read-only, and the chat is told so, so it commits with its git tool and no repo a command makes below the project
  becomes a submodule of it; every `.git` already below the project, a repo of yours or a linked worktree's pointer,
  is read-only too; a folder that is no repo is read-only; a command's `/tmp` is its own, so what a turn keeps
  goes in its `$TMPDIR`, a folder in your temp folder that is open to the lines of its turn; that CLI's settings folder in the project, and Codex's, is held by an empty read-only one where it
  was not there, and its `.mcp.json` is held only where the folder has one; the Codex chat's process runs as you, outside the sandbox, since its model and
  Briefy's tools are on your machine's localhost, which that network does not reach; and a command has a network
  of its own, so a server one command leaves running, or a database on your machine's localhost, is not reached from
  the next one (run such a command with `outside`). Where the machine has no sandbox (Windows, or `BRIEFY_JAIL=off`),
  a command runs as you, read as a signed-in CLI's are below, and its answer says it ran outside any sandbox. A line you
  typed yourself runs as you, as it would in your terminal.
  Any chat whose commands run as you says so once, on a `no sandbox` row before the first one.
  A card also comes first, on every dial, for a command Briefy reads as one that reads a secret, deletes or replaces a
  file past the project (the card names each file, or says that Briefy cannot tell which and names those it may be), runs as the administrator, changes the machine's settings or reaches another machine. No
  command is read as one that pays: nothing on a line shows that it does, and a URL that says *pay* is no proof. A command only reads where each program it runs has no way to write a file or run another (`cat`, `grep`,
  `ls`, `diff`; not `sed`, `sort`, `find`, `rg`, `printf` or git, which can, whatever their flags). The git tool only reads
  in git's own reading forms: `log`, `diff`, `status` and the like, or a branch, tag, stash or remote listed; a file named
  by `--output`, any other subcommand or option of those, and `help`, which starts a program, are writes. At manual and plan every other
  command is a card; on Briefy's own news, so it is on every dial below full-auto. On the other dials every other line
  is kept first, and `^Z` puts the files back. Where no copy can be kept (a project past 20,000 files, or 1,024 files
  and 64 MB on a disk that cannot clone files, or a folder that holds a home), the line is a card that says no copy was
  kept, on every dial. On a disk that clones, a file it will not clone is copied whole within those 64 MB; one past them
  is named on the line's card, and `^Z` puts back the rest. The copies of what a line changed stay a day, or until `^Z`
  spends them, and those of one project hold at most 2 GB, the oldest let go first; a large file a line deletes frees its
  space only then. Temp folders are free to write and delete in. A secret read is a secret's file the line opens, a variable
  whose value is a secret known by where it came from or a credential in its vendor's published format (an `sk-ant-`
  API key or OAuth token, an OpenAI, OpenRouter or DeepSeek key, a GitHub, GitLab, Slack or npm token, a Stripe secret or
  restricted key, a Google API key (`AIza…`), an AWS access key id, a private key, each with its real length and
  characters: `sk-learn-pipeline-v2` is none), or a secret known by where its value came from anywhere on the line,
  as it is, percent-encoded as a URL writes it or escaped in a JSON string; a word such as `token` on the line is none,
  and a variable's name alone counts for nothing. Nor is a variable read where nothing fills it in: in single quotes, or
  escaped, on a line that only says or keeps its words (`echo '$TOKEN' > notes.md`), or in a prompt handed to an agent,
  whose own commands are each read. A secret known by where it came from is a key Briefy holds, or a
  value no worker in the sandbox is given of the environment Briefy started in or of a shell you opened `briefy` from (each `briefy`
  hands its shell's environment to the daemon over this machine's own socket, kept in its memory only), whatever its
  format (a cloud secret key, a password). Until its variable is said to hold a secret, only a value of 16 characters or more with no space in it counts, and not a
  path on disk or part of a value workers get: a shorter value turns up in ordinary text by chance and one with a
  space is words, so following them would take ordinary files and output for secrets, and a variable that holds one
  is most often a setting (`NODE_ENV=development`). Such a value is still never given to a worker in the sandbox. Which variables hold a secret and which a setting (`GOPROXY`, a
  terminal's bundle id) is asked of the chat model once per variable, those with a short or spaced value included, by
  the variable's name alone, never its value; the answer is kept in Briefy's store, and the daemon's log
  (`~/.briefy/daemon.log`) names the variables it called settings whose values were held until then. Once a variable with a short or spaced value is said to hold a
  secret, a read of it is held; a value of 16 characters or more with spaces is then hidden and held wherever it shows,
  and a shorter one is still not looked for in text. Until the model has answered, a longer value with no space is a
  secret; a command that reads one being asked about waits up to 15 seconds for the answer and is decided on it. The
  question goes only through the model's door with no tools, is booked as the chat's own calls are, and on a local
  model waits its turn. A chat model with no such door (an agent chat such as Cursor or Copilot, or integrated plan
  chat) is not asked: the values stay secrets, and the next chat model you pick is asked. Where the question fails
  (offline, signed out), it is asked again the next time you open `briefy`. Either is in the log, and in the chat only
  once a variable nobody has answered for holds work: why it counts as a secret, with the `envSecrets` entry to add.
  `briefy doctor` lists every variable the model called a setting, with the entry that makes one a secret. A
  setting's value is no longer hidden or held, and is still never given to a worker. Your word stands over the
  model's: `"envSecrets": { "GOPROXY": false, "DEPLOY_TOKEN": true }` in `~/.briefy/config.json`, read when the daemon
  starts and each time you open `briefy`. A key Briefy holds, and a credential in its vendor's format, stay secrets
  whatever either says. Base64 and other encodings of a value are not followed. A secret Briefy knows is
  hidden from what the chat and Briefy's own workers read back, and a worker's output that holds one, or a credential
  in its format, taints its task as a read would. Briefy's own worker may not write `[secret hidden]` back over a file
  that holds the secret it stands for; it changes the lines around it instead. These secrets and credentials pasted into what you tell Briefy are
  hidden before your words reach a brief or a review. This is a reading of the command's text: a script can do what its line does not say, and a program written on the
  line runs as a script does. A git push from a line of Briefy's own shell that runs as you (outside the sandbox, or on
  a machine with none) is the exception, where git runs its pre-push hook from that line's environment: git asks at the
  push itself, so one from a script, an alias or another program is read for a secret in what it would publish, and
  takes the card unless its line's card already named the push, naming what it sends and where. A push with nothing to
  send asks nothing. On a git that runs hooks set in its config (git 2.54 and later) your repository's own hooks folder
  is not touched; on an older one, such as Apple's git 2.50, the line's git is pointed at a hooks folder of Briefy's,
  which passes on to the hooks your repository has (what differs there is under "Pushes on an older git" below). `briefy doctor` says on its git
  line where a git asks in neither way, and names any other git on your PATH that does not ask, or that it did not check. It covers
  a push made by the git this line starts, where git runs its hooks. Never from a phone.
- **What you type to the chat on your plan's own CLI runs as you.** On the installed CLI marked ✳ (not the Codex
  chat), a line you type in a terminal at this machine runs its commands outside the sandbox, with your logins, as that
  CLI does by itself. So does a turn the chat takes to go on with work, where all of that work leads back to such a
  line. Your dial sets the CLI's own permission mode: full-auto is its auto mode, auto-edits accepts edits, manual asks,
  and plan plans. A position you set in Briefy's own terminal on this machine, with `/mode` or ↵ on it, holds from your
  next line, not in the answer already running. One nobody has moved is full-auto. A position set anywhere else
  counts as manual for this session (plan stays plan), and what is asked because of it says so. The same is true of
  full-auto set here and switched on from anywhere else. A project Briefy makes for a line you typed here counts as set
  here too; one made for anyone else's line does not. While the chat's newest turn ran as you, the status line shows the
  position that session reads, and that it runs as you. What the CLI's check asks about comes up on a card, on every
  dial.
  - **Everything else stays in the sandbox**: a line from a phone, a script, a program Briefy started, the browser's
    side panel or a `--host` window, a turn about work that did not begin with you, and every worker on such work. The side panel
    and `--host` windows are yours too, but use the sandbox for now. You signed in over ssh with a terminal counts as
    you at this machine.
  - **Work stays yours while only you speak to it.** Once anyone else types something to a task (from a phone, a script or
    another window; a new name counts) or adds a task to its goal, the chat goes on with that task and its whole goal in
    the sandbox, for good. Typed words are said once, on the task and in the chat, with where they came from. Picking one
    of a card's own answers changes nothing, wherever it is picked. A fix that quotes comments on a pull request is
    others' work from the start. A restart of Briefy does not change whose work it is.
    A turn the chat takes by itself as you reads only work that is still yours; other cards are only counted.
  - **Your session reads only what you had Briefy remember.** A rule or fact kept from a phone, a script, a program or
    a worker, or learned by a browser or app goal, is not read there; the sandbox's session and the workers read it as
    before. A browser or app goal of your own work filed where it may run without Briefy's sandbox is planned without
    the facts earlier goals learned; any other goal is planned with them. `/memory` names those lines.
    When you ask the chat to undo the forgetting of one, or to take back a line or a command that was not
    yours, the card quotes it and your session is told only that it was not, and what goes back. To
    have one read, say it yourself in a terminal on this machine. What you keep with
    `/import` counts as yours where you typed it and answered its card there. Answered elsewhere, the lines are kept all
    the same, and a line says they do not count as yours yet. A review finding you dismiss quotes the reviewer, so what is
    kept of it does not count. Your session reads what was kept before this version as yours, and `/import` lists those
    lines on a card of their own, each with what recorded it, so that one answer at a terminal on this machine records
    them as yours. Lines learned from a pull request or a review are not listed there. Your own work filed where it may
    run without Briefy's sandbox is told only the lines that are yours or that the repo's own files state; the first
    task of it says on its row how many lines it was not told, how many of those `/import` can make yours, and which
    tasks of others run beside it. The same holds for the servers of `/context`: that work uses the ones you added at a
    terminal on this machine, and `/import` lists the others beside those lines.
  - **A card from your session is answered at Briefy's own terminal window on this machine.** Anywhere else is told so,
    and the card goes on waiting. So is a permission prompt of a worker, or the
    push of an agent's tab, that runs your own work without Briefy's
    sandbox. A question of such a worker may be answered from anywhere: an answer that did not come from you at this
    machine moves the task to the sandbox, where the worker reads it. The chat that filed the task may answer the
    question first. Where that turn of the chat is not your own session's, its answer moves the task the same way.
    What such a worker asks on its own is settled by the dial, until another client moves it: from then on the worker asks
    you and the card says why, until you set the dial again at a terminal on this machine, with `/mode`, on the dial or on a
    plan's card. An `always` you gave another worker does not answer for it. The sites it
    reaches are not asked about, as in a terminal; its start line says so. Plans, merges, pull requests and the spending
    limit follow the folder's dial, for this work as for any other.
  - **The chat keeps two sessions of that CLI**, one for your lines and one for the others, each with its own saved
    conversation. A line from elsewhere never stops a command your line left running. At your next line, your session is
    told in short what the other was asked, by whom, and what it answered. It is told the news of your own work, what is
    in play and the cards that wait in full, and of other work each task's or goal's number, its state and the `/report`
    command that shows the rest; the chat pane shows you every line of news and every card whole. A turn it takes by
    itself is told only of work that began with you. The first time after this change your session has no conversation
    of its own yet, and starts from a short recap of the chat as it was.
  - **Where it cannot run as you, it runs in the sandbox and one row says why**: the CLI does not take the dial's mode (the
    row gives the CLI's own reason), its session does not start, or your git was not seen to ask at a push (`briefy doctor` says why), or the git your `PATH` finds first
    is on a relative or empty entry, which Briefy does not start to check it. After
    Briefy restarts, or you change the chat's model or key, the chat takes no turn as you until your next line.
  - **What still asks first**: a git push, where git runs its pre-push hook from that session, asked by git itself and
    read for secrets (your yes is for that one push,
    to that place, and no other, with the commits the branch holds when git starts it, and never in a later turn; a push
    that replaces commits on the remote asks again and says so, unless the command you
    said yes to asked for that and the remote still holds there the commit its card named; deleting a branch always asks
    again; a push with nothing to send asks nothing), and a publish, a secret, Briefy's own home, an erased disk or a delete past the project that Briefy reads in the
    command. A publish is also a post that others read, made with `gh`: a comment, a review, a merge, a change to a
    pull request, an issue, a discussion, a gist or a repository, a release, a published skill, or a `gh api` call that writes.
    A coding CLI's own command that Briefy knows by name is asked about too, where it is written out in a line that runs
    outside Briefy's sandbox, and publishes or, as its vendor says, can be billed. Where it pushes commits that Briefy cannot
    read for secrets, the card says so, unless the line is asked about for another reason, such as a secret it reads.
    Everything else is that CLI's own permission mode to ask about, as in a plain terminal: `sudo`, another machine, the
    machine's settings, the clipboard, a remote added or changed, a stash dropped. `^Z` puts
    back the files a command changed; where no copy can be kept, a row says so and the CLI's check still decides. An edit inside the folder may run with no card.
  - **Its cards offer an "always"**, but at a publish, a secret or a delete past the project, and while the chat plans.
    It covers that very command, file or call, or, for a tool of a server of yours, every call of that tool, as the
    answer itself says, in this folder and this session of the chat alone, for a week; `/memory` lists it and takes it
    back.
  - **What is weaker there than in the sandbox**: a script can read your environment and the hidden folders where logins
    are kept; git asks at a push made by the git this session starts, where git runs its hooks, and what else publishes is
    checked by the CLI's own check and by what Briefy reads in the command; once per start of Briefy, a row names any other git on your PATH that does not ask or was not checked; a shell
    command can write git's hooks and settings, and Briefy's own home, so Briefy cannot always tell what such a command
    does from what you do. Use another dial, or give the work to a worker, where that matters.
  - **Pushes on an older git.** Before git 2.54, git runs no hook set in its config, so what runs as you is
    pointed at a hooks folder of Briefy's, for that run alone: nothing in your repository or your git settings
    changes. Your repository's own hooks run from it as before, wherever they are kept. A row in the chat says so once.
    Where the CLI's own sandbox is switched on, in your settings, an organization's, or the project's once that CLI
    trusts the folder, your line runs in Briefy's sandbox instead, and a row says why. The setting is read when the
    chat's session starts, so one changed later counts from the next session. A chat on Codex whose administrator decides
    when Codex asks has Briefy's tools alone on such a git, with a row that says why, where your Codex config, the
    project's or one in `/etc/codex` makes or names a permission profile that is not one of Codex's own. On such
    a git:
    - A command that installs hooks may fail: `pre-commit install` and `lefthook install` stop with an error, and so
      does what runs them, such as an `npm install` whose `prepare` script does. Run it yourself, with `!` before it or in
      your own terminal. Husky's setup works.
    - `git lfs install` and Git LFS itself add no hook files. In a repository that uses Git LFS and has none, Briefy's
      folder runs what Git LFS would have installed, so a push sends the large files.
    - A `reference-transaction` or `post-index-change` hook runs only where the project had it when the session, or the
      line, began, and not in another repository. With a relative hooks path, `git worktree add` looks for `post-checkout` in the new
      worktree.
    - A `push-to-checkout` hook does not run for a git server the chat starts, and `git hook run` finds only the hooks git
      itself names.
    - A program that reads the hooks folder itself finds Briefy's, and git gives no hint about a hook file that is not executable.
    - A commit, a checkout and the like take a little longer: a few short processes for each hook git comes to.
- The chat on your plan's own CLI (not the Codex chat) has the tools that CLI gives by default. What that CLI runs without
  asking, runs here without asking; what it asks leave for, your permission mode answers. An "always" on the card of
  a tool of your own server holds for every call of that tool, and the answer says so. The ones that may act later
  or elsewhere, such as a schedule, a workflow or a message to another session, run only on a line you type at your own
  machine or in the session that runs as you, whose own follow-on turns are told only of work that began with you; never
  on a phone's or a script's line, or on a turn the sandboxed session starts by itself. Its questions come up on Briefy's card,
  one at a time; the card takes one choice, and the chat is told so where a question allowed several. A question one of
  your own tool servers asks comes up there too, a card a field, and the server is told no where you decline or nobody
  is asked. While it is in its own plan mode it changes nothing in your project: Briefy's own tools hold to that mode
  too, handing out no work that changes files. A command that may change something asks first, on a card that says plan
  mode is on, and on full-auto it waits for the plan. Its finished plan comes up on a card, whole: go ahead, keep planning, or type what to change. Full-auto goes ahead with no card, and with your own
  mode at plan it waits for you to change that. Its worktree tools are off in the
  sandbox, and on in the session that runs as you, where the CLI's own permission mode decides about them.
- **A chat on your own Codex login, Cursor or Copilot runs its own shell.** Their CLI holds your own sign-in, which a
  sandbox around the whole process would hand to every command in it, so their commands run as you, as in that CLI;
  Briefy reads each one first and holds one that publishes, reads a secret or deletes past the project for your
  card. That is a reading of the command's text, as above.
  - **Copilot** tells Briefy of each call before its own check, so the card comes whatever Copilot's settings allow;
    ordinary work gets no card from Briefy there. Where the project's settings turn all hooks off, the chat says so
    before your first line, and Copilot's own questions are the only ones: Briefy then starts it without
    `COPILOT_ALLOW_ALL`. A Copilot older than 1.0.129 is started without Briefy's hook, and the chat says so too.
  - **Cursor** reads such a hook from your own `~/.cursor/hooks.json` alone, so Briefy asks once, before a chat on it
    starts or goes on from a line you type at this computer, whether it may keep one entry there while the chat is open:
    **Add the entry**, or **Use it without the entry**.
    With it the card comes whatever Cursor's settings allow. After a no, Cursor's own questions are the only ones, and
    the chat says so. The answer is `hookIn` in `~/.briefy/config.json`. In a Cursor outside Briefy the entry does
    nothing, and it is taken out when the chat closes, at the latest 15 minutes after you leave Briefy or once the work
    still running then has ended; your sign-ins, settings and own hooks stay as they are.
  - **What Briefy does not hear.** Briefy asks about the calls that the CLI reports to its hook. Where Briefy notices that
    a call ran without such a report, the chat says so once, after it.
- **Cursor answers only in a folder you trust.** Where it says that it does not know a folder yet, the first line you type
  there brings its question on a card, before anything else. Where the entry above is still to be asked about, that one card asks
  both: **Use Cursor** agrees to both, **Use it without the entry** to the folder alone, and **Not now** to neither. A yes starts that chat with Cursor's own `--trust`. Cursor
  keeps it for that folder and the folders in it, outside Briefy too, and goes by the project's own settings there. After
  a no, and on a line from elsewhere, the chat says how to decide it in Cursor.
- **A line you run yourself, `!npm test`, reaches the chat too.** It runs at once, as you, with no turn of the model. The
  next line you type carries what you ran and what it printed, so you can ask about it. Keys Briefy knows are hidden in
  it, and very long output keeps its start and end.
- **Your CLI's own slash commands and skills run in the chat.** Where the chat's CLI lists its commands, type
  `/your-command` as you would there. The `/` menu lists them after Briefy's own, each with the CLI's name in front of what
  it does, and so does `/help all`. Where both have a name, such as `/init`, it is Briefy's,
  and your CLI's own is typed `/cli init`; the menu lists it so. `/model`, `/effort`, `/resume`, `/clear` and `/login` are always
  Briefy's, because they act on the chat Briefy holds or on a sign-in; `/cli model` says so. This is for a line typed at your own keyboard: one sent from a phone or a script reaches the chat as words.
  `/logout`, `/permissions`, `/hooks`, `/sandbox` and `/add-dir` are never passed on: they change your CLI's sign-in or
  what guards the chat, so Briefy tells you to run them in the CLI itself. Cursor and Copilot list their commands once a
  session is open, so the menu has them after the chat's first line. Copilot's other names for commands that are kept out,
  such as `/yolo`, are kept out too. Its `/delegate`, `/share`, `/remote`, `/pr` and `/collect-debug-logs` can publish: Briefy asks you on a card first,
  and without your yes the command is not sent. A use that only shows something, writes a file or ends the sharing needs
  no card. If one of their commands changes the session's mode or permissions, Briefy puts them back
  and says so: `/mode` is what changes them here.
  On Codex these are the skills Codex lists for the chat's folder and has enabled, each with where it comes from: you,
  this project, Codex or your administrator. A plugin's skills are not among them: of a plugin, the
  chat runs only the tool servers.
- **The chat reads Briefy's commands from the same table as `/help`.** When it is not sure what a command does, or is
  about to say that none exists, it looks the command up, and it says which commands it can run for you and which only you type.
- **The chat does not wait on its workers.** It hands work out and ends its answer. On full-auto, once all the work it
  handed out has ended, it takes one turn by itself: it goes on with what you asked, or says how the work ended. What
  a turn handed out is every task and goal it filed, so a goal still being planned is waited on too. Work that is
  paused or waits on you gets such a turn too, told so, and one more once it has gone on and ended. So does work
  that was stopped or failed, once you resume it and it ends. A restart of Briefy in between changes none of this.
  Below full-auto the news is shown, and the chat reads it with your next line. `Esc` in that turn stops it.
  What happens while the chat is answering reaches it with the result of its next Briefy tool call, marked as Briefy's
  own words; news no such call carried waits for the next turn.
- **A card holds only the call that raised it.** On an API key, a card you have not answered in 20 seconds leaves the rest
  of the answer free to go on; what the call came to is told to the chat once you answer.
- **A task's branch is named from its line.** It is `<type>/<the line's first words>`: `feat` for work that changes
  code, `fix` for a fix Briefy files against a task, `chore` for a review, a plan or a look. A line that opens with a
  conventional prefix (`fix:`, `docs:`, `refactor:`, `test:`, `chore:`) takes that type. The kind of change is never
  guessed from the words of the task. Where your repo types its commit subjects, a commit Briefy words has a type only
  where one was said, or where all the commits it squashes have the same one: `feat` on the branch alone says none.
- **A card is answered by its own answers.** A line you type is one of a card's answers only when it is that answer's
  exact text or its key (`y`, `a`, `n` on a permission card, or a row's number). Any other words are your words: on a
  permission card they refuse the call and the worker reads them, and typed to the chat or to a task they are a message,
  never a yes or a no.
- **A card takes the composer's place, and gives it back.** It rises from the composer's own box and sinks into it once
  you answer it or put it away with Esc. One that comes while you type waits until you pause for half a second; the bar
  counts it meanwhile. A line you had begun is kept (the card says `draft kept`) and comes back with its caret. While it
  is kept, letters and pastes go to that line and the card waits for your next pause; a number, an arrow, Esc or a click
  still works on the card, and it shows no letters to press. Enter answers only after an arrow has moved to an answer.
  Your own answer is typed in the card's last row: `/` and `!` are plain letters there, and Esc stops the typing with
  its words kept. The bar stays on that row, so Enter goes back in. A word typed on any other answer goes to your line,
  and Enter then answers only after an arrow, too; pressed before one, it says so. A card with set answers only, such as
  yes or no, has no such row: words and pictures you paste there go to your line as well. An answer shows its number,
  not a letter. A letter that is one of a card's keys moves the bar to its answer and sends nothing; Enter then takes it. A number or a click answers at once. If
  you go on typing after the letter, it was the start of a word: the bar goes back and the whole word goes to your line.
  The sign-in card works the same way: `l`, `u` or `n` lights its row, and Enter does what the row says. Keys that only
  show something, `v` and `?`, act at once, and so do `e` and Space, which open the change or your own row.
- **A long conversation stays small.** On an API key, at 60% of the model's window, or at 120,000 tokens where the
  window is not known, the chat stops sending its oldest tool results and goes on. At 85%, or at the same 120,000, it
  starts again: from its own summary, its newest turns as they were with all they read, up to 15% of the window, and a few
  before them in words. A local model's chat does the same. A fuller chat costs more a request on a key.
  A chat on Cursor or Copilot keeps its session at any size: that CLI compacts its own.
- **A task's one command outside the sandbox.** A tool that refuses to run inside any sandbox (SwiftPM, Bazel,
  `xcodebuild`) can be run by a task's worker with `briefy outside "<command>"`: one command, as you, with no sandbox,
  for up to 24 hours, which the card says. It is your card on every dial, full-auto too, even for a command that only reads, and that
  card has no "always": each run is its own card, so the worker is told to give the steps of one build as one command.
  A card nobody answers for 10 minutes is told to the worker as unanswered, not as a no: it goes on, and may ask again.
  If its last card met no answer, its next one stays up with no time limit, after a restart of Briefy too, and the
  task waits there until you answer.
  As the card comes up, Briefy copies the task's whole folder into its own home, where no worker reads or writes
  (`~/.briefy/outside/`), and the card names that copy. A yes runs the command in the copy, so the files in the copy
  are the folder as it was when you were asked, scripts and the files they load by a path inside it included (a
  `Makefile`, `package.json` or `Package.swift`), whatever the worker changes after.
  - Git's own files for the task's folder live in its git dir, which the worker writes, so that is copied beside the
    copy too, and the copy's `.git` names that copy. Your repo's refs, config, hooks and `info` folder are copied with
    it, so a git command the run makes reads them, and the worker's commits, as they were when you were asked. What the
    run changes there (a commit, a tag, a setting) is not kept and moves none of yours. The run's git is shown none of
    your other checkouts. What Briefy does not copy is used where it is: your repo's objects, submodules' git folders,
    Git LFS files, and a hooks folder or config file your config names elsewhere.
  - The run's `TMPDIR` is an empty folder of its own, where no worker writes, removed after it. If something the
    command left running still writes there, Briefy tries again at the next such run of any task.
  - On Linux the command runs in a mount namespace of its own (bubblewrap), with your rights and network. It sees the
    copy at the task folder's own path, so any path into that folder reads the copy, and every place any worker can
    write is read-only to it: a write there, such as to the npm cache, fails. The paths it prints name the task's
    folder. A program that gains rights as it starts (`sudo`, a setuid program) cannot gain them there.
  - On macOS, which has no such namespace, the command runs at the copy's own path, and the paths it prints name the
    copy.
  - Before the card, Briefy follows, as the system would, every link in the copy and in its git dir's copy, git's own
    links (a `.git` file, a `commondir`), and every path the line names. A word is read as a path from each of its
    letters on, so a path glued to a flag (`-f/path`, `-I/path`) counts, and a list such as `PATH=a:b` is read path by
    path. Where one leads to a place a worker can write outside what the command sees as its folder, the command is
    not run and you are not asked, and the worker is told which ones and where. That is any worker's place, not only
    the asking one's: each sandbox Briefy builds records the places it writes (the task's folder, its git dir and its
    corner of the shared store, its temp folders, its goal's files, its CLI home, the package caches and Briefy's tool
    home), and on macOS the task's own folder is one. The folders Briefy makes workers' places in, and the git dirs of
    the checkouts it made, count before any sandbox is built, as after a restart. A place a worker writes counts even
    when its mode says read-only now, since a worker runs as you and can set the mode back.
  - What a program reads from such a place by a path of its own, or by one the shell works out when it runs (`$DIR/x`,
    with `DIR` set to `/tmp`), is read as it is then. The card says what is pinned, what is read live, and names the
    folders workers' places are made in.
  - On macOS the copy is a clone that shares the files' blocks: on this repository's checkout, about 23,000 files, a
    run that does nothing took 4.7 to 6.4 seconds more on a heavily loaded machine. Elsewhere it is
    `cp -a --reflink=auto`, which shares blocks only where the filesystem can and copies them where it cannot. A
    folder with a file Briefy cannot read cannot be copied, and the command is not run, with the file named.
  - What the command changes in the copy is written back to the task's folder with the worker's own sandbox, so it can
    write nowhere the worker could not, and a change that cannot be written back is said with the reason. The copy is
    then removed, read-only folders the command left in it included; what cannot be removed yet is said, and tried again
    at the next such run.

  An "always" you gave for a command in the sandbox never covers it outside. Docker, Podman and other container
  runtimes are refused inside the sandbox, because their daemon runs with the whole machine's rights; the worker is
  told to run them this way instead.
- **The gate's commands can't be edited by the work.** A worker that edits `.briefy.json` changes nothing it is checked
  by (see [How one line becomes a branch](#how-one-line-becomes-a-branch)); the scripts a command calls are its own
  copy, except the files a check names as its `"own"`, which run as the base has them. Git hooks or config a worker
  wrote are ignored.
- **The repo's config kept out.** Wherever a CLI allows it, an agent does not load the repo's own hooks, settings or MCP
  servers.

- **A chat on the Codex CLI you installed, on Cursor or on Copilot keeps two sessions**, one for the lines you type at
  this machine and one for every other line. Both run their commands as you; what differs is whose words each holds. A
  task that a line of yours starts there runs as you too, as from the chat on the CLI marked ✳, and a task that any other
  line starts runs in the sandbox. What the other session answered reaches yours only as a report that names who sent it.
  - On Codex, with your mode at plan, Codex plans in its own plan mode in your session, where the Codex you installed
    offers one. Its questions come up on Briefy's card, one at a time, with its choices; type your own words where it
    takes them. Its plan is shown whole in the chat. Move your mode to have it done. While you plan, Briefy still changes
    no file and asks before a command that may change something. Where a command the agent left running is still going,
    Codex's plan mode starts once it has ended.
  - The CLI starts a process for each session, at the session's first line: in a chat that only you write in, one process
    runs and your tool servers start once. Your saved session is opened again as your terminal connects. On Codex, the
    second session takes about 70 MB of memory on Linux from its first line until the chat closes, and what your tool
    servers take comes on top; a server that did not start is named once in the chat. Where a server you marked
    `required` keeps your Codex session from opening, the other one answers your lines, a note says which server and why,
    and Briefy tries yours again when it restarts or your Codex settings change.
  - A card of a line you typed is answered in Briefy's own terminal window on this machine; everywhere else the card says
    so and has no buttons.
  - Full-auto is set at this computer: a phone can move the mode only toward more asking.
  - Where you have Codex's own memory on, it learns from your session and not from the other one.
  - Both sessions go on with their whole conversation after Briefy restarts, on the folder, model, mode and tool servers
    of today. On Cursor and Copilot this takes a CLI that can open a saved session again, and holds after its process has
    ended too. Where the CLI cannot, has the session no longer, or gives Briefy no way to learn what a new session may do
    today, that session starts new on a summary of the chat's newest turns and a note says so. The summary names the
    pictures of earlier lines and does not send them again: attach one once more if the chat needs it. `/clear` starts
    both new.
  - While a Codex chat is closed, its sessions are in Codex's archive, so they are not in its own list.
  - Where a Cursor or Copilot session that has answered refuses a line before anything came of it, the line is asked once
    more in a new session on the summary, and a note gives the reason. The chat goes on there if the new session takes
    the line, and stays on the old one if it does not.
  - When a command Cursor or Copilot left running ends and the CLI goes on by itself, the chat shows what it says. A call
    it asks about then comes to you as a card in the session of your own lines, and is refused in the other one.
  - A Cursor session goes on in Cursor's `agent` mode, the one its new sessions start in, once Cursor says it is in it. The
    note gives the reason Cursor or Copilot gave where a saved session is not opened.
- **A chat you bring back to a CLI hears what it missed.** Where another CLI or model answered in between, the session
  that goes on is told of those lines before your next one, with who answered each.

### What runs with no sandbox, and why

A sandbox stops what its list does not name: a new language's tools, a mobile or desktop toolchain, a debugger, a login
in your own home. Work you typed at this machine is work you could have typed to the agent's CLI yourself, so it runs
as that CLI would. Everything else may carry somebody else's text, so it stays in the sandbox.

| Work | Where its commands run |
|---|---|
| a line you type at this machine to the chat on your plan's own CLI, on the Codex CLI you installed, on Cursor or on Copilot | as you |
| a task that such a line starts, or that you file yourself: in the new-task form (<kbd>F2</kbd>), with `/race`, or with a line that starts with `delegate:` | as you |
| a task the chat files for you while the chat is on any other CLI, an API key or a local model | in the sandbox; file it yourself, as above, to run it as you |
| a tab you open of the installed CLI marked ✳, Codex, Gemini, Qwen, Copilot, Grok 1, OpenCode 1, Kilo, Crush, Aider, Amp, Pi, Goose or Kimi | as you |
| a tab you open of Cursor, Droid, Grok 2 or OpenCode 2 | in the sandbox |
| a review, and an answer read off your checkout | in the sandbox |
| work from a phone, Slack, Telegram, `briefy say`, MCP, a script, the side panel, an issue, a pull request's comments or a schedule | in the sandbox |
| your own work, once anyone else speaks to it or adds a task to its goal | in the sandbox, for good |
| a task filed before the version that brought this | in the sandbox, unless you had set `no-sandbox` |
| all work, with `/settings own-work sandbox`, or where the settings file cannot be read | in the sandbox |

With `BRIEFY_JAIL=off` nothing is sandboxed, whatever the table says. A machine with no sandbox Briefy can use starts no
worker. Where git cannot ask at a push in the shell a task's commands run in, or a setting of the agent's own CLI keeps
it there, the task runs in the sandbox and its row says why.

**What still asks**, on a card answered at this machine:

- a git push on which git runs its pre-push hook, read for secrets first; on full-auto a task's is held, or a card where
  the agent's own permission mode decides its calls
- a publish, a read of a secret or a delete past the project that Briefy reads in a command. Where the agent's own
  permission mode does not decide its calls, full-auto declines these, and the worker is told why
- a command Briefy could not read whole, on a native Codex worker. On an API key or a local model full-auto declines it
  instead, and tells the worker how to send it so that it can be read
- whatever the agent's own CLI asks in the mode your dial sets; a tab asks in that CLI's own mode. A project
  starts on full-auto, where your tasks run unattended; a mode set before stays as it is. Once another client moves the
  dial, such work runs as at `manual`, so a task you leave alone waits for you, until you set the dial again with `/mode`
  in Briefy's own terminal here

The repository's declared checks and the review hold this work as they hold all other work.

**What such work is told** is what the repository's own files state and what is yours: the rules and facts you had
Briefy remember, the servers you added, and the browser flows your own work left. What others left is not read there.

**The limits:**

- On full-auto your tasks run without asking. A mistake can then change or delete any file you can; in a project you do
  not trust, use `/mode manual` or the sandbox.
- A command can read what your account can: your environment, your files and the folders where logins are kept.
- A command can write outside the task's folder, git's settings and Briefy's own home included, so Briefy cannot always
  tell what such a command did from what you did.
- Its traffic does not go through Briefy's proxy, so no card names the sites it reaches.
- Git's own ask covers the pushes on which git runs that hook. Any other way to publish is checked by the CLI's own
  permission mode, and by what Briefy reads in the command.

To keep your own work in the sandbox: `/settings own-work sandbox`, or `/settings own-work sandbox here` for one project
([the switch](#your-own-work-and-the-sandbox)).

## Honest limits

- **One machine's memory.** One daemon and one SQLite file per machine; `--host` reaches another machine's daemon,
  but there is no shared team memory yet.
- **Exported keys.** A program can read keys `export`ed in the shell that started it; no sandbox stops that. Keep
  secrets out of shells where you run code you don't trust.
- **One CLI runs outside the sandbox.** The other CLI Briefy runs as a worker must read your own login, which only it
  may do, so its own process runs as you run it. On sandboxed work every command it starts is in the sandbox, and its
  file tools are held to the same lines by a hook.
- **What an agent left running without the sandbox.** When its task goes on in the sandbox because another
  sender wrote to it, Briefy stops every program that carries the mark of that agent, its process group, and the
  programs below it whose environment the system hides; any other program keeps running. The agent starts again only
  once those are gone: Briefy keeps trying to stop them, the row says so, and `/kill` ends the wait.
- **Spend ceilings are advisory, and controls differ by route.** No agent route enforces a maximum per action, so a
  ceiling stops new work once reported usage reaches it and a running turn can pass it. Some routes cannot be steered
  mid-turn, and some cannot be stopped mid-turn. [The table](how-it-works.md#what-briefy-can-control-on-each-route)
  says which.
- **Not every CLI can ask you.** Aider and Amp have no hooks Briefy can use: the sandbox is their only wall where they run in it,
  and in their tabs with no sandbox Briefy asks about none of their calls. Some
  others can refuse a call but not ask you about it.
- **Not every CLI keeps a repo's config out.** Crush, Droid and Amp load a repo's own settings and servers, Goose
  its plugins, Aider its `.aider.conf.yml` and Pi its `.pi/settings.json`. Copilot, Cursor, Kimi and Grok load a repo's
  hooks or servers once you trust the folder on their own screen.
- **One model family can grade itself.** The reviewer defaults to your model family's
  *other* model. A family with only one model reviews itself; `/models` says so, and `/role reviewer <model>` crosses
  to another. A CLI on its own default model names no model until its first turn, so `/model` and the welcome card
  name no reviewer for it yet; a worker that never reports its model is reviewed on your reviewer, and a review that
  lands on the writer's own model is marked not independent.
