<div align="center">

# Briefy

**Brief it once: it plans, runs your coding agents, reviews and merges. Or drive any agent CLI yourself, side by side.**

[![license](https://img.shields.io/badge/license-Apache--2.0-d97757.svg)](LICENSE)
![platforms](https://img.shields.io/badge/runs%20on-macOS%20·%20Linux%20·%20WSL2-11111d)
![agents](https://img.shields.io/badge/agent%20CLIs-16-3fcdb0)

<br>

<a href="https://briefy.sh/film.mp4"><img alt="A short film of Briefy: one line is split into three jobs, three agents write the code at the same time, a review finds a real bug, the same agent fixes it, the work is merged, and every line of a later change is shown" src="docs/readme/film.webp" width="880"></a>

<sub>One real run of Briefy on a small practice project, recorded from the real client and cut for time. Real models did
the work, and the code is theirs, set larger to be read. Account usage and folder paths are taken off the screen.
Click the film to open the whole video, with sound.</sub>

</div>

Briefy is a terminal cockpit for the coding agents you already use. You type one line, and Briefy says what happens to
it: *"Small changes I make right in your folder; ^Z undoes them. Bigger work gets its own branch, checks and a review
before it merges."* Bigger work, Briefy plans into tasks, runs each task on an agent in its own git
worktree, runs your repository's own checks on the result, has another model review the diff, and merges the branch or
hands it to you. Your own work at your own machine runs as you, on the agents that can. All other work runs inside your
OS's sandbox, where a command leaves it only when you allow it, on full-auto too.

You can also open any of 16 agent CLIs in a tab, drive it yourself, and have Briefy check what it did.

## Status

Briefy is released: the one-line installer below installs it and keeps it up to date. Daily use so far is on
macOS. Linux and WSL2 are supported and less tested.
[Limits](#limits) lists what Briefy does not do.

## Get started

You need macOS, Linux or WSL2; git; and one model. A model is an agent CLI that Briefy can run tasks on, signed in;
or your own API key; or a local model on [Ollama](https://ollama.com). Linux also needs bubblewrap
(`sudo apt install bubblewrap`). [The guide](docs/guide.md#install) has the rest: Ubuntu 24.04's extra setting, what
`briefy doctor` checks, and how to run Briefy from its code.

```sh
curl -fsSL https://briefy.sh/install.sh | sh
```

The script checks the release's signature and the program's checksum, puts `briefy` in `~/.local/bin`, and runs a
short `briefy doctor` check: ✓ ready, or ✗ with the fix. After that Briefy updates itself.

Then open it in a project:

```sh
cd your-project && briefy
```

1. **Choose who answers you.** The first open asks once. <kbd>Enter</kbd> then runs a one-minute dry run: one whole
   task on a throwaway repository, free, with nothing of yours touched. <kbd>Esc</kbd> skips it; `/tour` runs it again.
2. **Type what you want**, in your own words: `add rate limiting to the upload route`. One piece of work runs as one
   task. For several, the chat lists them as linked tasks on one goal and shows you the list first.
3. **Watch it work.** Workers are on the left, the chat is in the middle, and the board is on the right: **Needs
   you**, **Working**, **Landing**, **Pull requests**, **Done today**.
4. **Land it.** `/diff 3` reads task #3, `/merge 3` merges it, and `/pr 3` opens a pull request (needs `gh`).

**A new folder starts on full-auto.** On full-auto a worker edits and runs commands in its worktree without asking
(so does [your own work with no sandbox](docs/guide.md#what-runs-with-no-sandbox-and-why); `/mode manual` makes it
ask), and Briefy merges finished work itself once its checks and review pass. Where `origin` is on GitHub and `gh` is signed
in, Briefy asks once per repo, before its first push, how finished work goes out: open PRs that you merge, merge PRs
on GitHub once GitHub's own CI is green on them (never with no CI), or keep merges on your machine. `/github` shows or
changes the answer, and `briefy doctor` says it. Say `never push` to keep merges on your machine. `/mode` changes the dial:

| Mode | What it does |
|---|---|
| `manual` | every edit, command and outside action asks you first |
| `auto-edits` | edits and safe commands run in the task's own worktree · the rest asks first |
| `full-auto` | runs without asking · a website new to the project and actions outside the project wait for you · on GitHub, Briefy pushes, opens the PR and merges it |
| `plan` | read only · makes a plan for you to approve |

## Uninstall

```sh
briefy stop --force && briefy uninstall    # stop Briefy, running tasks too; remove its login item, if any
rm -rf ~/.local/share/briefy ~/.local/bin/briefy ~/.briefy
```

The second line deletes the program and Briefy's home, with every task's checkout in it: commit or merge work you
want first. [The guide](docs/guide.md#uninstall) covers `briefy lid off`, the browser helper and moved folders.

## How it works

<img alt="The Briefy cockpit during a run: two workers in the sidebar, the chat with the plan, its three tasks and the first finished task, and the board with three tasks under Working" src="docs/readme/cockpit.svg" width="880">

1. **Route.** A slash command from the command table, with only the words it takes, is handled with no model call.
   Every other line goes to the chat's model, a sentence that happens to start with a command's name included.
   `/publish`, `/race` and a new `/every` schedule ask on a card before they create a repository or spend usage. A question gets an answer. A small change the chat makes itself, in your folder, and <kbd>^Z</kbd> undoes it. Bigger work becomes
   a task: the chat's model judges which is which, so say "as a task" when you want the branch, the checks and the review.
2. **Plan.** Larger work becomes several tasks on one shared branch. A task that needs another task's result starts
   when that task has landed there.
3. **Build.** Each task gets a worker in its own git worktree, on its own branch. On your own
   work at this machine it runs as you, on the agents that can. On all other work its commands run inside the OS sandbox,
   seatbelt on macOS and bubblewrap on Linux. Sandboxed commands reach the web only through Briefy's proxy, which
   passes model APIs, package registries, git hosts, and hosts you allow. A tool that refuses to run in any sandbox
   (SwiftPM, Bazel) runs one command outside it with `briefy outside`, once you allow it, on
   full-auto too, in a copy of the task's folder made when you were asked.
4. **Check.** Briefy runs exactly the test, lint and typecheck commands `.briefy.json` declares, and guesses none.
   `/checks` shows them, and `/checks ci` has your agent write them if you want them. A repository with none has no
   gate, and the task says so; its work is never sent back to ask for a check. A check a task brings on its own
   branch is run as that task's own: red, it goes back once where the project declares none, and holds the task
   where it keeps files, such as a film's render. A project's first checks land only on a card you answer, or from
   `/checks ci` typed at your terminal; a check that keeps files lands with its work, which needs it to build.
   "leave it" keeps the project without checks, and Briefy does not ask again. On a pull
   request `.briefy.json` is part of the diff, for whoever reviews it.
5. **Review.** Another model reads the diff. A must-fix that comes with a check Briefy can run goes back to
   the worker once; Briefy runs the check again, and what is still red is a note on the work. The reviewer is never the
   model that wrote the work, except that a model family with only one model reviews itself.
6. **Land.** A goal finishes on its tasks' own checks and its branch's, and lands as one branch: by Briefy on
   full-auto, or by your `/merge` or `/pr`.

While a task runs, `/tell 3 <words>` steers it, `/pause 3` and `/resume 3` hold and continue it, and `/kill 3` stops it.

## Rules

Say a rule once, in the chat:

```
remember: prefer small commits, one change each
remember: answer in plain words and say the result first
```

The chat's model keeps a rule when you ask it to, in your words, and every worker and the chat it applies to is told
it as you wrote it. What is kept new — a rule, a note on how you like things, a reviewer's line you keep from a pull
request — holds in the project it was said in, unless `/settings` keeps new memory for every project. Briefy never reads a rule's words to refuse, hold or allow anything: what must hold is a check
declared in `.briefy.json`, and what Briefy itself does (where work lands, how it merges, how many workers run, what work
may spend) is a setting in `/settings` and `/budget`. `/memory` lists what Briefy keeps, `/why` says where a rule came
from, and `/forget` drops one.

## Drive an agent yourself

```
/drive codex                          your own Codex in a tab; it holds every key you type
^Q                                    the keys back to Briefy; Codex keeps running
/done                                 what it committed, your checks, another model's review
/turns · /undo · /again <cli>         every turn kept · put files back · try a turn again on another CLI
/drive race codex gemini <prompt>     two CLIs on one prompt; checks and review pick the winner, or you do
```

| Agent CLIs | What Briefy does with them |
|---|---|
| Codex, and one more vendor's CLI | run Briefy's tasks as workers, and open as a tab you drive |
| `gemini` · `copilot` · `cursor` · `opencode` · `amp` · `aider` · `kilo` · `pi` · `droid` · `qwen` · `kimi` · `grok` · `crush` · `goose` | open as a tab you drive; some need a key or token first (`/drive login <cli>`); [the guide](docs/guide.md#your-agents) says which do not |

Each CLI keeps its own login: Briefy never reads, copies or forwards one, and sees a new sign-in without a restart.
Codex tasks run on Briefy's own ChatGPT sign-in (`briefy login chatgpt`, or the Codex row on the worker's tab in
`/model`) or your OpenAI key. A model can also come from your own API key (`/key`, or exported in the shell you open
briefy from, which wins; `/models` says which is used), a local model on Ollama, or any OpenAI-compatible server
(`/model add <name> <url>`), which answers the chat only.

## Beyond the terminal

- **Browser.** Briefy works a page through its extension, a Chromium debug port, or a browser of its own
  (`/browser`). Each press its model declares changes the site, removes something or pays waits for you, every
  time: no "always" covers it. With an installed CLI on your own login or on some API keys, a browser goal in the chat can run in a small session on
  the model chosen for browsing; a chat on the installed Codex uses its own model and ChatGPT plan, unless you chose a worker. On an OpenAI API key a card asks you before the first one, with an estimate of what a goal costs; `/key` shows that yes and takes it back. It loads none of your instructions, skills or hooks: say in the line what it needs.
- **Phone.** `briefy pair` shows a QR code. The board and every card that needs you reach your phone sealed end to
  end (AES-256-GCM), under a key the relay never sees.
- **Another machine.** `briefy --host you@workstation` opens the cockpit on that machine's daemon, over your own ssh.
- **Scripts and other agents.** `briefy say "<line>" --wait --json` files work from a script. `briefy mcp` makes
  Briefy an MCP server.

## Limits

- **Briefy adds no tests by default.** It runs the checks your repository has.
- **One machine.** One daemon and one SQLite file per machine. There is no shared team memory.
- **One worker CLI's own process runs outside the sandbox.** It must read your login. On sandboxed work every command it
  starts is in the sandbox, and a hook holds its file tools to the same lines.
- **Your own work runs as you.** What you start in a terminal on this machine runs with your logins and no sandbox: a
  line to the chat on your plan's own CLI, or on the Codex, Cursor or Copilot you installed, and the tasks it files, a
  task you file yourself, and the tab of most agent CLIs. The other tabs stay in the sandbox, and so does work from
  anywhere else and work anyone else spoke to. `/settings own-work sandbox` keeps your own work there too. The guide
  says [what runs where](docs/guide.md#what-runs-with-no-sandbox-and-why), what still asks, and what is weaker.
- **Some chats run their own commands outside the sandbox.** For every other line, the chat on your plan's own CLI, and the Codex chat on
  Briefy's ChatGPT plan or your OpenAI key, and Briefy's own chat shell (on an API key or a local model) run each
  command in the sandbox, and push with Briefy's git tool, on a card. The chats on your own Codex login, Cursor and
  Copilot run theirs as you, as in that CLI; a card comes first for one Briefy reads as publishing, reading a secret or
  deleting past the project; on full-auto a secret is not read, and said so at once. On a machine with no sandbox every
  chat's commands run as you, read the same way. A task's `briefy outside` run is outside it too.
  [The guide](docs/guide.md#safety) says which.
- **Spend ceilings are advisory.** No agent route enforces a maximum per action, so a running turn can pass a ceiling.
- **Exported keys.** A program can read keys `export`ed in the shell that started it. No sandbox stops that.
- **Aider and Amp have no hooks Briefy can use.** The sandbox is their only wall where they run in it. Briefy does not see their
  calls before they run, so in a tab with no sandbox it asks about none of them. It does not promise a question before a push by Amp.
- **Calls out.** No telemetry. Each time you open a window and every hour, Briefy asks `briefy.sh` for a newer release;
  `briefy update` and `/update` ask GitHub first;
  once a day it fetches a public model price list. [The guide](docs/guide.md#safety) says how to turn each off.

## Documentation

| | |
|---|---|
| [docs/guide.md](docs/guide.md) | the full guide: install, first run, every command, rules, safety, limits |
| [docs/how-it-works.md](docs/how-it-works.md) | merges and conflicts, reports, files, packs, what Briefy can control on each route |
| [docs/sdk.md](docs/sdk.md) | the socket API, with clients in three languages |
| [AGENTS.md](AGENTS.md) | the rules every change to this repository follows |
| [docs/releasing.md](docs/releasing.md) | for maintainers: how a change lands on `main`, how a release goes out, and the way back from a bad one |

## Contributing

Pull requests with small fixes are welcome; for a bigger idea, open an issue first. Briefy has one maintainer, so an
answer can take time, and not every pull request is merged. [The contributing page](.github/CONTRIBUTING.md) says how to
set up, run and test Briefy, and how to send a change. On your first pull request, a bot asks you to sign the
[Contributor License Agreement](.github/CLA.md) with one comment. A security problem goes in private, never in an
issue: see [the security policy](.github/SECURITY.md).

Run one test file, not the suite:

```sh
bun --bun node_modules/vitest/vitest.mjs run --configLoader runner src/core/intent.test.ts
```

Briefy is a solo project by **Vicky Prasad** ([@vickyshaw29](https://github.com/vickyshaw29)). It is built the way it
works: by AI coding workers, with every claim re-checked by the gates in this repository and every diff read by a
second model.

## License

Apache-2.0: see [LICENSE](LICENSE). Contributions come in under the [Contributor License Agreement](.github/CLA.md).
