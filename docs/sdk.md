# Briefy's socket — the SDK

Everything Briefy's own clients do — the cockpit, the phone relay, the browser side panel, `briefy say`,
`briefy mcp` — goes through one local socket. This page is that socket. A program can do anything the cockpit
does with it, in any language that opens a Unix socket and reads JSON.

Three ways in, simplest first:

| Way | For | How |
|---|---|---|
| `briefy say "<line>" --wait --json` | a script, a CI step, a skill | one shell line; the JSON answer is `{text, task, status, branch, sha}` — and `tasks` where it waits on several ([how it ends](#how-briefy-say-ends)) |
| `briefy mcp` | an agent that speaks MCP | tools `say`, `wait`, `board` on stdio (`board` pages with `from` and reads one task whole with `task`); started by Briefy as a chat turn's bridge (with that turn's private owner file), that turn's own registry and permissions instead (see `skills/INSTALL_FOR_AGENTS.md`) |
| the socket (this page) | a tool of your own | every method below, and every event as it happens |

Two checks hold this page to the code, each with a gap. The method tables (`src/harness/handlers.test.ts`) leave out
`memory.import`; the events list (`src/core/sdk-doc.test.ts`) leaves out names with a hyphen or a capital, such as
`task.review-decision` and `worker.modelTime`.

### How `briefy say` ends

The exit code, `status` in the JSON answer, and what it means:

| exit | `status` | means |
|---|---|---|
| 0 | `answered` | the reply; the line filed no task, or `--wait` was not asked for |
| 0 | `done` | the task's work is on `branch` at `sha`, and Briefy's own review of it is no longer out. With no review due, one switched off, one that could not be made or one that waits on the person, it is the checks passing. A review that asked for changes sends the work back first, or leaves its must-fix on the task for `/merge` to ask about |
| 1 | `failed` | the task failed, or the command the line named refused it; `text` says why |
| 1 | `asked` | a card waits on the person: `question`, `options`, and `kind` (`permission`, `question` or `plan`). The person answers it in `briefy` in the repo, or on their phone — never the program that ran `say`. Where the card ended the `say` before the line's turn answered, the daemon has still taken the line: `request` is the id it is kept under and `task` what it has filed by then, and `briefy say --request-id <request>` says what became of it — sending the line again is not needed. A `--task` line is filed at once, so only a card asked after it was sent ends it |
| 75 | `paused` | the task stopped; `text` names the `/resume` that carries it on. A restarted daemon pauses the work it found running (on `full-auto` it then carries it on) and puts a task that only waited for a slot back in its queue; one that waited on a card stays until `/resume`, and so does a task Briefy could not start when it was filed — a `.briefy.json` that does not parse. `briefy say --wait "/resume <id>"` carries it on and waits on it again |
| 69 | `unreachable` | the daemon went and could not be reached again. With no answer at all, 69 is no daemon reached, or one lost before it answered, and the line may have been taken: ask by its `--request-id` before sending it again; why is on stderr |
| 124 | `working` | `--timeout <seconds>` ran out with the task still going, its review included; `--timeout 0` reads where it stands once |

A line sent with `--request-id <id>` is kept under that id. `briefy say --request-id <id>`, with no line, says what
became of it and never sends it again: the id, `taken` (still being answered, exit 75), `answered` (exit 0, with the
task it filed), `refused` or `cut` (a Briefy that took it stopped before it answered; exit 1), then its answer. With
`--json` it is the `action.get` row; with `--wait`, an answered line's task is waited on as above.

A line that set several tasks going is waited on for all of them, and `tasks` names each. `task` is the last, with its
`branch` and `sha`; `done` is said once all are done. The first that failed, paused or stopped on a card ends the wait,
and `task` is then that one. `board.list` has each one's branch. A race is waited on by its last attempt alone, as one
piece of work, and a task dropped, dismissed, stopped or paused in the same turn is not waited on unless it is the last.
From a daemon that names no `tasks`, the last is waited on.

A card raised on finished work after its review — a review out of rounds asks what to do — does not turn a wait that saw
that review out into `asked`: it ends `done`, exit 0, as a wait ended before reviews were waited on. A wait begun with
the card already up ends `asked`. A review that sends the work back starts it again, so the wait then ends however
that work does.

Exit 2 is a line `say` cannot read. In a person's terminal (stdin and stdout both a terminal, no `--json`), a card is
drawn right there with the room's keys and answered with one key — Enter alone does nothing, except on a card that takes several, where numbers tick and Enter sends the ticked ones — and the wait goes on;
^C there exits 130 and leaves the card open. A bare `briefy say y` there answers the one card open in the repo, and
with several open it lists them and answers none; a card open in another project is never answered so, and where only
that one takes the line it says so and sends nothing. While a card that names no folder is open (a
login of yours, or any card of an older daemon's), a bare answer answers none. The wait hears the task's changes as they come, and reads the
board again when a card is raised on the task and at least once a minute, so a daemon that dies or freezes never leaves it hanging: the socket is opened again —
a daemon started, as `say` does — and the board read there says what became of the task.

## Connect

- **Where:** `$BRIEFY_HOME/briefy.sock`; with no `BRIEFY_HOME`, `~/.briefy/briefy.sock`. A Unix socket.
- **No daemon yet:** run `briefy daemon`, or any `briefy` or `briefy say` once — each starts one.
- **Who may:** the socket sits in Briefy's home, which is the owner's alone (mode 700). Whatever opens it drives
  Briefy as you, and that includes answering cards. The exception is a program Briefy itself started: it cannot
  answer one. The socket never listens on the network.
- **Whose lines are yours:** a line counts as typed by you only on the connection of one of Briefy's own windows: the
  terminal client, on this machine or through `briefy --host`, or the browser's side panel. The `hello` names the client; it
  is a label, not proof, and Briefy checks the process behind the connection itself. A line from your own program is a program's line: it is drawn as sent
  from `a program`, its `!` shell line is refused, and an edit or command the chat makes for it asks with a card where your
  own line's would not. `/mode full-auto` moves the dial but does not switch full-auto on, and a command of the chat's
  own CLI is not passed to it. Questions, work and commands that read, such as `/status`, are answered the same.

## Framing

One JSON object per line, UTF-8, each ending in `\n`. A line with no end past 8 MiB is dropped. Three kinds:

```text
request   you → daemon   {"id": 1, "method": "turn.run", "params": {"input": "…"}}
response  daemon → you   {"id": 1, "result": …}    or    {"id": 1, "error": "why, in words"}
event     daemon → you   {"method": "event", "params": {"type": "task.done", "seq": 812, "at": 1790441903189, "repo": "/path", …}}
```

- `id` is a number you pick, unique among your requests still waiting. Answers can come back in any order.
- `cid` (optional, up to 128 characters) names a command, the same however often you send it: a request sent again under its `cid` runs once, for a day and across a daemon restart. One that ran is answered what it said; one still running says so; one its daemon was running when it stopped is not run again — send it anew under a new `cid`. A refusal is forgotten, so the same command may run when sent again.
- If Briefy cannot read a command's run record, chat and phone say “could not tell whether this already ran” and do not execute the request.
- `error` is a sentence for a person, never a code.
- Events carry `seq` (grows, never reused, survives a restart; a live-only event's has a fraction), `at` (ms since 1970) and the `repo` they belong to, where they have one.

## First: attach

A connection is about one repo at a time. Attach first; call again to move.

```text
→ {"id": 1, "method": "repo.attach", "params": {"cwd": "/Users/me/code/app"}}
← {"id": 1, "result": {"repo": "/Users/me/code/app", "folder": "/Users/me/code/app", "note": "", "candidate": "…", "adapters": ["…"], "terminals": ["…"]}}
```

After it, the events that come are that repo's, and the few every repo shares, its cards among them. Calls do not
follow: put the answer's `folder` in each call's `params` as `repo`, or the call goes to the folder the daemon was
started in. Eighteen methods need no attach: `hello`, `daemon.update`, `daemon.held`, `daemon.timers`, `daemon.stop`, `client.frame`,
`repo.attach`, `repos.list`, `folders.list`, `project.roots`, `project.create`, `browser.pair`, `browser.key`, `phone.remove`, and the
first run's four, `tour.offer`,
`tour.start`, `tour.end`, `tour.skip`.

## A task, end to end

```text
→ {"id": 2, "method": "turn.run", "params": {"input": "add a --dry-run flag to deploy.sh, with a test"}}
← {"method": "event", "params": {"type": "task.created", "taskId": "12", …}}
← {"id": 2, "result": {"text": "→ implement #12: add a --dry-run flag …"}}
← {"method": "event", "params": {"type": "question.asked", "questionId": "q3", "text": "git push origin HEAD?", "options": ["allow", "deny"], "taskId": "12"}}
→ {"id": 3, "method": "question.answer", "params": {"questionId": "q3", "answer": "allow"}}
← {"method": "event", "params": {"type": "task.done", "taskId": "12", "branch": "briefy/12-dry-run", "summary": "…"}}
```

`turn.run` takes a line exactly as a person types it in the cockpit: a question, a slash command (`/merge 12`),
or work. The task it files comes back as a `task.created` event. The line above is a program's, not one you typed
(see "Whose lines are yours").
A client with no disk on the daemon's machine sends pictures with the line: `"images": [{"mediaType": "image/jpeg", "data": "<base64>"}]`, JPEG or PNG, at most 4, and at most 600,000 base64 characters together; from Briefy's own side panel, up to what one message of its socket takes, less a megabyte (15 MiB). The daemon keeps them and reads them as it reads a picture dropped on the composer.
An accepted `/merge` keeps its request through restart and reports its outcome as news for each acceptance, including repeated input and work already landed; failed news delivery retries automatically, and unreadable publication receipts postpone delivery to prevent duplicate news.

## Clients in three languages

Node (no package needed):

```js
import { createConnection } from 'node:net';

const socket = createConnection(`${process.env.HOME}/.briefy/briefy.sock`);
const waiting = new Map();
let next = 0;
let rest = '';
socket.setEncoding('utf8');
socket.on('data', (chunk) => {
  const lines = (rest + chunk).split('\n');
  rest = lines.pop();
  for (const line of lines) {
    const m = JSON.parse(line);
    if (m.method === 'event') console.log('event:', m.params.type);
    else waiting.get(m.id)?.(m), waiting.delete(m.id);
  }
});
const call = (method, params = {}) => new Promise((resolve) => {
  next += 1;
  waiting.set(next, resolve);
  socket.write(`${JSON.stringify({ id: next, method, params })}\n`);
});

await call('repo.attach', { cwd: process.cwd() });
console.log((await call('board.list')).result.length, 'tasks');
console.log((await call('turn.run', { input: '/status' })).result.text); // a program's line: `!` lines are refused
socket.end();
```

Python (standard library):

```python
import json, os, socket

s = socket.socket(socket.AF_UNIX)
s.connect(os.path.expanduser('~/.briefy/briefy.sock'))
f = s.makefile('rw')

def call(i, method, params=None):
    f.write(json.dumps({'id': i, 'method': method, 'params': params or {}}) + '\n')
    f.flush()
    for line in f:  # events arrive between answers; keep reading to the answer
        m = json.loads(line)
        if m.get('id') == i:
            return m

call(1, 'repo.attach', {'cwd': os.getcwd()})
print(call(2, 'turn.run', {'input': '/status'})['result']['text'])  # a program's line: `!` lines are refused
```

A shell has `briefy say --json` for this; see the table at the top.

## Methods

Params are JSON objects; `?` marks one you may leave out. A method that names a task takes `{"taskId": "12"}`.

### The conversation

| Method | Params | What it does |
|---|---|---|
| `status` | — | the daemon as it stands: its build, the front model, whether a turn runs (`busy`, also true while a turn the chat's CLI began on its own is at work), the chat CLI's background work as it stands (`work`, the last `chat.work` this daemon said, none from before it started), the cards waiting (`pending`), the lines waiting for the conversation's turn (`waiting`), quota, the theme, the dial, the paired browser, where an update stands (`update`) |
| `turn.run` | `input`, `kind?` (`task`), `door?` (`here`, `remote`), `ref?`, `toolOwner?` | A `!` shell line runs only on the connection of one of Briefy's own windows: the terminal client or the browser's side panel. Returns the reply in `text` and any task IDs in `filed` — and in `tasks` those a wait is on, where they are several. A named request that starts planning before it files a task also returns its `goal` ID. `kind: task` files the line as work. `door: remote` accepts the commands available on a phone and refuses shell commands starting with `!`. `toolOwner` binds the initiating client's MCP bridge as described under `front.tools`. |
| `turn.steer` | `input`, `ref?` | a line for the answer running now, taken into it where the front's path can (`turn.steered` says where it went in, with the `ref` you gave the line); answers `true` when taken, `false` when it waits for the next turn. An answer to a line from a terminal client on this machine takes lines from that machine's terminal clients only |
| `turn.unsteer` | `input` | a line handed over with `turn.steer`, taken back; answers `true` when the answer had not read it, else `false`. Refused, with the reason, where `turn.steer` would not have been taken from you |
| `turn.join` | `ref` | the answer of the line sent under that `ref` (`turn.run`'s `ref?`), waited on while it still runs: a socket that closed mid-line comes back for it and never sends the line again. A `ref` is kept in the store past a restart (`briefy say --request-id`): the same `ref` again on `turn.run` or `turn.join` answers the first answer, on other words it is refused, and a line a stopped daemon took and never answered is refused with where to look; refused when no daemon ever took the ref |
| `action.get` | `ref` | Looks up a saved request in the attached folder. Returns `{ref, input, at, phase, answer, filed, goal?}`. The phase is `taken` while answering, `answered` on success, `refused` with a reason in `answer`, or `cut` if the daemon stopped before answering. `filed` lists the tasks it filed or resumed. When a goal started before a task was filed, pass `goal` to `goal.status`. An unknown `ref` returns an error. |
| `study.get` | `days?` | `/study`'s numbers as data, versioned: `{version: 1, repo, window: {from, to, days}, delivery, slots, reviews}` over the last `days` (1 to 30, default 7). `delivery` is this repo's pieces filed in the window — `filed`, `landed`, `open`, `dropped` — with `lead` (`medianMs`, `p90Ms`, `over`) and `touches` (`median`, `p90`, `untouched`, `total`, `byMachine`, `over`); `slots` is every repo's slot time (`slotMs`, `freeMs`, `waitedMs`, and the gaps it could not count: `downMs`, `unknownMs`, `noCapMs`), and `reviews` the same for the review places, each set against its own tasks' waits. A number that cannot be counted is `{unavailable: why}`, never 0 |
| `action.list` | `limit?`, `after?` | this repo's named lines as `action.get` rows, newest first: `{rows, next}`, at most `limit` (1 to 200, default 20) after the line `after` names, `next` the `after` of the page that follows (`null` on the last); `{rows: [], next: null}` when there are none |
| `turn.cancel` | `turnId` | stops that turn (its `turn.started` names it) while it is still the one running; answers `false` for one that ended or another begun since. A stop that names no turn is refused, `upgrade required`, and stops nothing |
| `front.tools` | `action: list`, optional `owner`, or `action: call`, `owner`, `turn`, `name`, `input` | lists the existing tools; only the capability supplied by the initiating client as `turn.run`'s `toolOwner` (32+ unpredictable characters) reveals its active turn token or permits a call. The stdio bridge reads that capability from the private file named by `BRIEFY_TOOL_OWNER_FILE` (outside worker jails' reach); the capability stays out of command lines and process environments. It reads its current turn for each call; other clients, ended turns and other folders are refused. Arguments reach the chat tool's own validator unchanged. Cards remain the person's to answer |
| `daemon.update` | optional `ifNoCard: true` | a newer Briefy is installed: the daemon pauses implementation tasks at their next checkpoint and restarts once they have, or after 2 minutes, when one still working is cut where it stands; an agent in a room does not hold it by default. Running investigations, reviews, chat requests and accepted commands such as `/merge` finish before it restarts, even past those 2 minutes. Paused tasks go on by themselves after, and a room comes back on its session. With `ifNoCard` (`briefy restart --if-no-card`, the merge queue's after a landing) nothing is asked while a card is up that a restart would lose: it answers `not now — a card waits on you, and a restart would close it: "<card>"` |
| `client.frame` | `{folder, theme, depth, grid}` | keeps the last drawn screen for the next local open; bounded cells only, no links or pictures; a preview, replaced by live state |
| `draft.begun` | — | a line was begun in an empty composer: an agent is warmed for the task it may file (none is held at boot); warming one already up does nothing |
| `chat.usage` | `all?` | what the conversation has used since it started, a row for each model and whose calls they were: `sent` new, `cached` (null where a call did not say), `output`, `costUsd` billed, `listUsd` what the same tokens cost at the model's API price (an estimate, null with no price), and `untold`, the calls that did not report all their tokens; `rows` is null in a folder with no git repository. The newest 2,000 calls are counted, and `newest` says so where there are older ones; `all` counts every call |
| `transcript.tail` | `limit?` (≤ 2000, 400 unset) | the conversation's last rows |
| `transcript.since` | `seq`, `limit?` (≤ 2000, 400 unset) | the conversation after that event, oldest first, and `more` where a resume cannot cover the gap (read the room afresh) |
| `board.since` | `at` | this repo's rows written after that time or in Briefy's hands now (`inHand`), and every id it holds now |
| `hello` | `wire`, `client`, `capabilities`, `topics?` | Returns the daemon's wire version, build and capabilities. `rows` enables `task.row`. `topics` selects events, rows or work by ID with `task:<id>` or `goal:<id>`. `resume` enables the two history calls above. `reviews` says that the whole board carries `reviewing`. A terminal can name `senders` to draw `turn.started.from` itself. Otherwise it receives the sender in the displayed line. A connection without a hello receives each original line. |
| `question.answer` | `questionId`, `answer` | answers a card (`question.asked`) with one of its `options`. A card with `several: true` takes a list: send `picked`, an array of the options picked and any words of the person's own; where `answer` says something else, the list is what counts. A card without `several` refuses `picked`, and nothing is answered. One option sent without `picked` is told on as the only one that could be sent |
| `question.why` | `questionId` | why a card that is no longer up closed, in the daemon's own sentence — answered, withdrawn, its task stopped |
| `undo` | — | takes back the last act that can be taken back |
| `front.list` | — | every front model on offer, which is chosen, each role's model, and your own API keys — each by name, on or off, and where it comes from, never the key |
| `front.select` | `id`, `fresh?` | picks the front model |
| `role.set` | `role`, `id` | picks the model a role (worker, reviewer, supervisor) runs on |
| `profile.get` | — | the dial: `manual`, `auto-edits`, `full-auto` or `plan` |
| `profile.set` | `profile` | moves the dial; for the chat's session with no sandbox and a worker with none, a position moved from anywhere but Briefy's own terminal on this machine counts as `manual` (`plan` stays `plan`) |
| `profile.confirm` | — | switches full-auto on for the repo: the person's own act (↵ on full-auto in the dial), with no card; taken anywhere but in Briefy's own terminal on this machine, those two read the position as `manual` |
| `daemon.held` | — | every task holding a worker or a program on this daemon now, in every repo: `[{id, repo, doing, since?}]` — what a stop would cut. `doing` is `running`, `running its checks`, `waiting on your answer` (parked on a card mid-step) or `agent tab, <state>`; an agent tab whose program is closed holds nothing. `since` is when its worker took it |
| `daemon.timers` | — | the reminders the chats' CLIs set that are still to come, in every repo, by the newest list each chat kept: `[{repo, prompt, when, due}]`, `when` as the user's clock says it; `due` a one-shot's minute in epoch ms, the first its fields match after its chat kept the list, and `null` for a recurring timer or a schedule that names no one minute (absent from an older daemon) — what a stop leaves unrun |
| `daemon.stop` | optional `again: true` | stops the daemon, and says how many Briefy windows are open. Without `again` it first leaves a record in the home (`daemon.stopped`, taken away by the next daemon that listens), which every window reads when its knock finds no daemon: those windows stay stopped until you say so there, and a window over `--host` asks `briefy socket --knock`, which starts none while the record stands; `again` (a restart that starts the next daemon itself) leaves none, and the windows reconnect by themselves |

### Work

| Method | Params | What it does |
|---|---|---|
| `board.list` | `limit?`, `after?` | every task as a short row: `id`, `state`, `brief` (first line, at most200 characters), `branch`, `worktree`, `summary`, `costUsd`, `goalId`, `reported`, …; a row's `review.state` is `none`, `reviewed`, or `failed`; `reviewing` is `true` on a finished row whose review is still out (the whole board only, never a page nor a `task.row`); `inHand` is `true` on a finished row Briefy is deciding on, reading or merging by itself (every read, and `task.row`); no report, checkpoint, spec or review bodies (read one report with `board.report`) — with neither, the whole board as an array; with either, one page of this repo's tasks as `{rows, next}`: at most `limit` rows (1 to 500) after the row `after` names, in filing order, and `next` the `after` of the page that follows (`null` on the last). A row filed or changed between pages is neither repeated nor skipped; a `limit` out of bounds or a cursor not shaped as `next` is an error |
| `board.report` | `id` | one task's canonical saved report JSON string, or `null` if none; a missing task or unreadable store returns an error |
| `prs.list` | — | the pull requests this repo's work opened: `workId`, `number`, `url`, `state` |
| `goals.list` | — | all planned work and its state |
| `goal.status` | `goalId` | Returns `{id, state, text, branch, card}` for a goal in the attached folder, or `null` when it is absent there. A completed browser goal returns the saved browser answer in `text` and an empty `branch`. While the goal is active, `card` holds an open question for that goal or one of its tasks, or `null`. |
| `goal.recheck` | `goalId` | runs failed work's own checks again on its branch, keeping its tasks as they are |
| `plan.file` | — | the plan document waiting for you |
| `task.tell` | `taskId`, `text` | words to a running task; it reads them at its next checkpoint |
| `task.pause` · `task.resume` · `task.kill` | `taskId` | pauses at the next checkpoint · goes on from the last · stops now (its checkout stays) |
| `task.first` | `taskId` | a queued task goes ahead of every rank and starts when the next slot frees (it frees none and stops nothing running); a freed slot otherwise goes to a red-main fix, then a review or a review's fix, then new work, and a review waits only behind other reviews, in places of their own; refused for a task that is not queued |
| `task.switch` | `taskId`, `adapter`, `model?`, `effort?`, `note?`, `hands?`, `key?` | moves the task to another model at that effort: the same adapter live on its session from its next call, another (or a model its client refuses live) at its next checkpoint with the handoff; an agent goes on in the other CLI as the same agent — its number, tab, checkout and branch — on a hand-over of your asks, their answers and its work, or on its own CLI's session at the model chosen. A live model choice survives a daemon restart. A CLI with no login to run on is refused; with `hands`, answered the login it waits on (as `task.room`), and a `key` is kept first. `effort: ""` gives the task back to the dial |
| `task.offers` | `taskId` | what `task.switch` can move this task to: a worker's adapters, or an agent's CLIs each with where it stands on a login — each with its models and each model's efforts |
| `task.rename` | `taskId`, `name` | your name for a task, or why not (one word, at most 24 characters, not a number, not taken here); `""` gives back its number |
| `task.into` | `taskId`, `branch` | the branch a task lands on when it is merged — a branch this repo has, never the task's own — or why not; kept with the task, said as `task.landing`, and told to its agent's CLI |
| `task.pin` | `target`, `adapter?` | always this worker model for a task or the repo; no `adapter` clears the pin |
| `task.remove` | `taskId` | takes a finished row off the crew |
| `task.drop` | `taskId` | stops a task, closes its PR, deletes its branch and checkout, and takes it off the board, asking first (`question.asked`) where the checkout holds files no commit has; its last commit is kept in `refs/briefy/dropped/<id>` |
| `task.diff` · `task.report` · `task.findings` · `task.cost` | `taskId` | what it changed · its report · what the review found · what it cost, by leg |
| `task.image` | `taskId`, `path` | one picture of a task's for a client with no disk here (a phone): `{path, mediaType, width, height, bytes, base64}`, a JPEG or PNG of at most 200,000 base64 characters, made smaller on macOS when it is larger (`bytes` is the file's own size). `path` is inside the task's checkout, links followed, or a picture a phone sent with a line; only png, jpg, jpeg, gif, webp and heic files that really are pictures |
| `task.events` · `task.timeline` | `taskId` | its last events · its calls, turn by turn |
| `task.merge` · `task.pr` · `task.revert` | `taskId` | merges it into the branch kept with it (see `task.into`) · opens or updates its pull request · takes a merge back, a goal's too where `taskId` is a goal id; `task.pr` refuses a task that belongs to planned work and names `/pr <goalId>` to publish that work's branch instead |
| `task.review` | `taskId`, `again?` | reviews it (again) |
| `task.hunks` | `taskId`, `file?`, `all?` | its change, hunk by hunk; `uncommitted` names the files its checkout holds that no commit has, where its branch is what is shown |
| `task.conflicts` | `taskId` | what merging it would meet, for its merge card: `{said}`, in `/merge`'s words and order: a hold, then a red the last merge found on the same two commits, else the files its branch conflicts in against the branch it lands on and what `/merge` would then do (none tried through the merge queue); the card's own review line says the review; `''` where nothing known stands in the way, for one that could not be read, and for a goal's task |
| `task.reject` | `taskId`, `file`, `lines` | takes a hunk back as a commit of yours |
| `task.dismiss` | `taskId`, `at`, `why` | sets a review finding aside, with the reason; `at` counts from 1. A refusal (no reason, no such finding) comes back as a `result` sentence, not an `error` |
| `decision.reverse` | `taskId` | takes back the task's newest answer Briefy gave a worker in your place that is not already withdrawn; a question decided again after its withdrawal can be taken back again |
| `chat.unedit` | `path`, `id`, `kept`, or `files`, a list of those | puts back a file the chat changed itself, as `^Z` does after `chat.edited`; with `files`, a whole turn's, in the order given: one that cannot go back is named with why, and the rest still go |
| `chat.unrun` | `id` | puts the project back as it was before a line the chat ran with an undo snapshot, as `^Z` does after `chat.ran` |
| `line.undo` | `line`, `tasks` | takes back a line you sent, as `^Z` does after its `task.created`: stops every task the log says it filed, however old, emits `line.undone`, and says which stopped, which had already ended, and which still run with why. A task still running keeps the line and what was made for it, so `^Z` tries it again. A key with no line on the log, or a line already taken back, is refused and nothing is written |
| `chat.list` | `limit` (50) | this folder's chats that hold a line sent to them, newest first: `rows` of `id`, `first` (the first line with words, cut past 200 characters), `from` where another client sent it, `at`, `last`, `open`, and `older`, how many the limit left out |
| `chat.open` | `id` | goes on with a chat that `chat.list` gives: the turn in flight stops, the front opens a new thread on that chat's own turns ahead of the lines waiting, `chat.restored` marks it; the answer says what became of the running answer and the waiting lines |
| `chat.clear` | — | a new conversation, as `/clear` starts one: the turn in flight stops, the front opens a new thread ahead of the lines waiting, which are the new conversation's, `chat.cleared` marks the start |

### A worker's own terminal

| Method | Params | What it does |
|---|---|---|
| `task.screen` | `taskId` | the terminal's screen, whole |
| `task.session` | `taskId`, `after?` | an agent's conversation as its own CLI keeps it — your words, its words, each tool with what it was handed and what came back — from entry `after` on |
| `task.frame` | `taskId`, `since` | only the rows changed since the revision you hold |
| `task.attach` · `task.detach` | `taskId` | opens the vendor's own terminal on the task · closes it — a room's is left running |
| `task.room` | `cli`, `model?`, `effort?`, `prompt?` | opens a room: your own agent CLI, named as you type it, on its own terminal in a worktree of its own — starting on `prompt`, at `model` and `effort` where its room passes them (absent: the CLI's own); answers its task id |
| `room.bring` | `cli`, `chat`, `model?`, `effort?`, `prompt?` | opens a room, as `task.room` does, on a copy of a conversation you had with that CLI in this repo: `chat` is its id, as `command.options` lists it for `source: chat` and that `cli`; the original is only read; never a call a phone may make |
| `room.clis` | — | what the `+` form offers: every CLI a room opens on here, as its own check last said (no CLI is run for it), with the models it can start on and each model's efforts |
| `room.signed` | `taskId` | you signed in for an agent whose CLI showed its own login screen: it opens again on that login |
| `task.keys` | `taskId`, and `data` or `bytes` | keys to that terminal: `data` is the bytes as base64, written unchanged; `bytes` is text, written as UTF-8 |
| `task.resize` | `taskId`, `cols`, `rows` | sizes that terminal |
| `cockpit.sizes` | `sidebar?`, `dock?`, `diff?`, `tree?` | the cockpit's edges and splits, kept for the next start |

### Memory and rules

| Method | Params | What it does |
|---|---|---|
| `memory.list` | `kind?` | everything Briefy was told or learned here |
| `memory.why` | `query` | where a rule came from, what corrected it, what it compiled to, when it last fired |
| `memory.forget` · `memory.restore` | `id` · `text`, `kind?` | forgets one thing · puts one back |
| `grants.list` · `grant.revoke` | — · `id` | the "always" answers you gave · takes one back |
| `checks.get` | — | the checks the repo declares and the ones Briefy detects |
| `rules.write` | `dir` | writes a checkout its rules, under the repository's own name |
| `rules.export` | — | writes the managed rules section into the checkout, so your own tools read them too |

### Repos

| Method | Params | What it does |
|---|---|---|
| `repo.attach` | `cwd` | this connection is about that repo from now on |
| `repos.list` | — | every repo this daemon knows whose folder is still there; a repo run in its own host (`BRIEFY_REPO_HOSTS=1`) also carries `host`: `starting`, `up`, `restarting`, `failed` (stopped past its restarts) or `stopped` |
| `folders.list` | — | folders near them that could be repos |
| `project.roots` | — | where a new project may be made, for a client with no disk here (a phone): `[{id, label, files}]`, the folders your repos sit in (`~/code`), or `~/Projects` when there is none. An `id` is only good for `project.create`; `files: true` says this Mac takes files with it |
| `project.create` | `name`, `root`, `files?` | makes a new project: a folder `name` in the place `root` names (an `id` from `project.roots`, asked again as the call runs), `git init` on `main` with an empty first commit, added as `/repo add` adds one. Answers `{repo, name}`, `repo` being its key in `repos.list`. A name is 1–64 letters, numbers, spaces, dots, dashes and underscores, starting with a letter or number and not ending in a dot or space; a folder already there is refused, never taken over. `files` is `[{path, text}]`, what the first commit holds in place of nothing: at most 20, each at most 100,000 UTF-8 bytes and 300,000 together; a path is 1–6 parts by `/`, each starting with a letter, number or underscore and ending in no dot or space, or `.gitignore`, `.env.example` or `.editorconfig` at the top. All are checked before the folder is made, and that commit runs no hook |
| `tour.offer` | — | the first run's welcome card: whether to show it (an install that never ran a task), what is ready (`found`), and who reviews agents' work (`review`: `''` where no reviewer answers) |
| `tour.start` · `tour.end` · `tour.skip` | — | the dry run: one real task on a throwaway repo with a scripted worker, $0 — its repo and task · leave it (the repo is put away) · never offer it again |
| `repo.state` | — | your branch, what is uncommitted, your last commits |
| `repo.files` · `repo.read` | — · `path` | the repo's files · one file's text |
| `repo.restore` | `path`, `chat?` | brings back a repo you removed — and, with `chat` (from its `repo.left`), its conversation |
| `repo.renew.undo` | `path`, `previous` | gives a folder back the tasks and notes a new project set aside |

### Settings

| Method | Params | What it does |
|---|---|---|
| `settings.get` | — | every setting a client does not already hold, for its folder — effort, reviews, fast mode, marks, the ceilings, the doors (connected or not, never a token), the machine's own facts |
| `settings.set` | `line` | runs one settings choice (`/effort low`, `/marks symbols`, …) as the command it is, with no turn in the conversation; only the settings dialog's own choices are taken |
| `ownwork.get` | `repo?` | whether the user's own work runs with no sandbox, as the daemon holds it for that project: `{value, here}`, or null where none is set; the project need not be attached |
| `ownwork.set` | `own` (`sandbox`, `open` or null), `here?` | sets whether the user's own work runs with no sandbox, for every project or, with `here`, for this one; null takes it back to the default; answered only for Briefy's own terminal on this machine, and refused to every other client |
| `command.options` | `source`, `taskId?`, `url?` | current saved choices for guided commands: memory, schedule, ledger, team, site, server, turn, finding, or recording; or `command`, the slash commands the chat's CLI lists as its own; labels and scope, never credentials |
| `command.preview` | `name`, `values?` | reads the targets and effects of a supported action before it runs; returns `valid` and the full preview text without performing the action |
| `schedule.preview` | `when` | validates a schedule and returns its next run and the daemon’s local time zone, without creating it |

Over the phone relay the daemon also answers `push.activity` with `{ticket?, gone?, ask?}`: `ticket` is the push ticket
of the phone's Live Activity, kept; `gone` drops that one ticket; `ask: true` changes nothing; a `ticket` of `""` drops
every phone's. Each answers `{endedAt}`, when the last push that ended an activity was accepted (unix ms, 0 for never). While no phone watches, the Mac sends that ticket counts and nothing else
(needs you, working, ready and rooms, the time, and whether the activity ends) when they change: no title, name,
project, path or id.

Three calls are for a phone that has a signing key of its own, and only the relay carries them; `status` says `phoneKeys: true`
there. Briefy's own phone page does not use them. `phone.key` registers the key: the user types the six digits the phone shows at Briefy's own terminal. `card.whole`
gives a registered phone the whole text of a card of work that runs as the user, its options, its number and whether it
takes several, and its `effects` where the card has them, for the options it offers. `question.answer` then takes
`signed: {keyId, sig}`, a signature over that card and that answer, or over the
`picked` list in its order where the card takes several. `question.answered` names
the phone in `from`.

| Method | Params | What it does |
|---|---|---|
| `phone.remove` | `keyId` | removes a registered phone (`settings.get` lists them in `phones`); answered only for Briefy's own terminal on this machine |

### Your browser

| Method | Params | What it does |
|---|---|---|
| `browser.pair` | — | the extension's state, or the one step that loads it |
| `browser.key` | — | what the extension's host asks for: the port and the token (never a person's call) |

### Your ChatGPT plan

| Method | Params | What it does |
|---|---|---|
| `chatgpt.host` | — | what `briefy login chatgpt` starts from: this machine's host id, kept for good, and, signing in again, the account's client and hints — never a token |
| `chatgpt.keep` | `record` | keeps, sealed, what OpenAI answered that sign-in — Briefy's own token for your plan, never Codex's login file — and says whose it is |
| `chatgpt.signOut` | — | revokes Briefy's token at OpenAI, then clears it here |

## Events

Every event has `type`, `seq` and `at`, and `repo` unless it is the daemon's own. Grouped by what they are about:

- **The conversation:** `turn.started`, `turn.delta`, `turn.done` (never after silence: a chat turn whose answer had no words
  says in a last `turn.delta` what it ran and that the answer is left; no count of tool rounds ends a turn;
  an event's or a task's empty answer stays empty, for its caller to say; its `model` names the model the vendor said
  served the turn, or `asked` the one it was asked to run on where the vendor named none), `turn.error`, `turn.retry`, `turn.unmodeled` (output of the front's model that Briefy does not read, shown as it
  came: its `kind` and `text`), `turn.doing` (what the
  front's model says it is doing — its preamble, a reasoning title — the status row's words, live only, never stored; `before` marks
  what a line waits for before its `turn.started`, in Briefy's words, and an empty `text` says that wait is over),
  `turn.thinking` (the front's model thinking, where its vendor says so: a stretch opening, its running `tokens`
  estimate, 0 where the server gives none, said about once a second, its end as `ended` — the status row's, live only, never stored), `turn.calling` (the call the front's model
  is writing, where its vendor streams one: `callId`, the tool and its `input` as far as it is whole in Briefy's words,
  and the `lines` of a change written so far — the status row's, live only, never stored), `turn.steered` (a line typed while the front answered, taken into that answer where it went in; `ref` is the id its sender gave it as it handed the line over, where it gave one and the front's path says it back), `turn.acted` (what a goal of the turn has pressed so far, on a page or in a phone app, in words as `said`, never what it typed: kept before each run that presses, the newest row of a `goal` in place of its earlier ones, and empty once the goal is done), `task.acted` (the same for a goal of the worker on `taskId`, empty too once an answer named the presses or the worker was told of them), `turn.picture` (a picture sent with a chat line, or given back by the tool call `callId`: a base64 `png` with its `width` and `height`, or `undrawn`, why a terminal is not given it; `since` is when the daemon numbering that `turnId` started — live only, never stored), `front.waiting` (the lines waiting for the conversation's turn, each with its words, `from` when another sender's and `since` — the whole list each time it changes, live only, never stored), `tool.called`,
  `tool.result` (also each call the front's model makes with its own harness's tools — read, search, edit, a command —
  named in Briefy's words; a change's as the lines it `added` and `removed`, a read's or a search's as its count),
  `tool.progress` (a long call's step as it goes, as `text` drawn under its row until the result takes that place; a
  browser goal also sends `job`, all of it so far each time: the `site` it is on and every one of its `sites`, `ms`, its
  `steps` with their `state` and words, `now`, what it does between two steps, `user` in it where that is an answer of
  the user's, and `end` once it is over; live only, never stored), `chat.edited` (the chat changed a file itself: `path`, and `kept`, the copy `^Z` puts back,
  or null where the chat made the file; `run`, the chat's own run, which with `turnId` names the one turn whose files `^Z` takes back together), `chat.unedited` (`^Z` put it back), `chat.ran` (a line the chat ran in the project
  with an undo snapshot instead of a card: `id`, `command`, `root`, and `changed`, how many entries differ), `chat.unran` (`^Z` put the project back), `undo.answered` (`^Z` ran a step whose call leaves no record of its own, such as a memory put back or a task restarted: `step`, that step's `seq`, and `ok`, whether the call answered it; an answered step is not offered again, a refused one is), `chat.repos` (git repositories a line of the chat's shell made below the project's root: `command`, `moved` of them moved aside into `folder`, never deleted, `left` still there, and `said`, the sentence that names them, with why for each one left), `chat.judged` (the judge read a shell line before its card, on the person's own line at auto-edits and above: the typed `line`, `command`, the `door` that answered (`sealed` or `cli`), `verdict` (`ordinary` ran it with no card, in the desk jail or, for a media viewer's AppleScript, with none), `why` the card would have shown in Briefy's own words, `ran`, `error` behind an unknown, and `spent`, the judge's tokens and `ms` where its call on the person's own CLI said them), `line.undone` (`^Z` took back a line
  you sent: `line`, its key, and `tasks`, the tasks it filed, stopped, and `folder` where it took a safety net back; no later `^Z` restarts them; `left`, tasks whose stop was refused and that still run, where the line is not spent), `chat.cleared` (the folder's conversation
  starts again here — `/clear`, or the folder leaving the sidebar; replays and the front read from it, nothing is
  deleted), `chat.restored` (`^Z` after leaving: it reads from `from` again), `chat.followed` (the chat answered on the work it had handed out, by itself: `work`, each task or goal with the state it told), `chat.work` (the background work the chat's CLI runs past its turns — its shell commands, helper agents and the like — all of it each time the list changes: each task's `id`, `kind` as the CLI names it, `line` and `since`; ambient work and work nested under another task are left out, and the list is empty once the chat's session ends), `chat.timers` (the reminders the chat's CLI has set, heard each time that list changes after a turn: `session`, the conversation's id, and `timers`, each with its `schedule` and `prompt`; `left` where the chat went on without that conversation), `chat.timer` (a reminder said where the CLI will not run it: `said` is `left` where the chat went on without the conversation that set it, `missed` where its minute passed while the chat was closed, `unset` where a resumed chat no longer lists it; `prompt` and `when`, its local minute or its cron), `ledger.noted` and `ledger.marked` (the
  chat's old ledger: found only in stores written before 2026-12-13, never emitted now), `front.selected` (`kept`: the open conversation goes on, on another model of its chat), `front.saved` (the id `id` the chat's CLI, `by`, saves this conversation under), `front.restarted` (`whole`: turns carried as they were; `carried`: turns carried in words; `letGo` where older tool outputs had been let go; `lost` where that CLI could not take it up again), `front.suggested` (the chat model's own guess at the developer's next line, drawn
  dim in an empty composer under the answer to its `turnId`), `models.discovered`,
  `theme.changed`, `profile.changed`, `shadow.changed`, `shadow.compared`, `settings.changed` (a setting moved: each client reads its own values again),
  `tour.step` (a dry-run caption, stage `n` of `of` — or, with `of` 0, a one-time tip, with `taskId` where it is about one task).
- **Cards:** `question.asked` (with `callId` where the card asks leave for one of the front's calls: that call's row
  says it waits on you, `turnId` where one of the front's turns raised it: a turn's worked time leaves out only its
  own cards, and `here` where only Briefy's own terminal window on this machine answers it: an answer from any other
  client is refused, and the card goes on waiting; `cliOwn` where a command the chat's CLI began on its own raised it
  while a line of yours waits: the card is not that line's; `effects` on a card that offers "always": under each answer, what it
  does, `does: 'none' | 'once' | 'lasting'`, with `until`, an ISO time, where a lasting grant ends; `cardWords` where the
  card has a plain line or the CLI's own words: `{plain, said: {by, text}}`, either absent, drawn as the card's other text
  is), `question.answered`, `permission.request` (with `cardWords` as a question has it), `permission.decision`,
  `supervisor.decided`, `decision.made`, `decision.reversed`, `task.answered`.
- **Request records:** `request.diagnostic` (a saved failure, correction or owner-needed observation tied to the original request and its committed source event; unknown causes remain unknown).
- **Tasks:** `task.correction` (a saved correction allowance: task creation time, revision, retry counts and recorded cause; it does not start work by itself), `task.placed` (after a refused round's `task.verified`, once the task's starting commit is read: each red check by name with `since`, `new`, `before`, `unread`, `late` where it only ran past its time, or `none` where no verdict was made; `by`, `names`, `run` or `words`, how a `new` or `before` one was told; `apart` where a `before` one was set apart from the worker; kept for the stops report, never drawn), `task.created` (a review's carries `reviewOf`, the id of the task it reviews, and a `task.renamed` with its name comes right after it; one a line you sent filed carries `line`, its key `id` and its `text`, which `^Z` takes back whole; one the chat filed from a line you typed carries `owner`, that line whole, which its worker and its reviewer read above the brief), `task.compiled`, `task.started`, `task.progress` (the declared check's scoped form on what the task changed; a red one carries `excerpt`, its failing tests or first lines capped by `PROGRESS.excerptLines` and `excerptLineChars` — or why it could not start — kept as the task row’s `excerpt`, whose first line the board shows beside the check’s reading; one that did not pass and was killed at its cap, its whole process group with it, carries `timedOut`), `task.told` (`queued` where the words wait for a later leg: the task is not running, or its turn did not take them), `task.heard` (the `words` a worker took into its turn, once it answered; with `again`, words a worker took whose attempt then changed nothing, owed to the session that takes over; a task restarted reads back as told only the words no `task.heard` names), `task.paused`,
  `task.resumed` (a resume taken: the task is queued to start again), `task.verifying`, `task.verified` (`own`, where the task's own `.briefy.json` added checks beside the project's: what each of those said, in the shape of `checks` and never among them — each runs as a project check does, a red one refuses the work where the project declares checks, the task was filed with `/checks` or the check keeps files, and elsewhere carries `once: true` the first time and is a `warning` row the next, named among `checks` by the verifier's own row `the task’s own checks`, and what a green one kept is saved, but none of them ever vouches for the work, so a verdict where only they ran for real is `ungated`, its contract row saying `ungated — none of the project’s checks ran`; absent where the task added none),
  `task.tested`, `task.reviewed` (`inSession` is `true` where its must-fix go back into the session that wrote the work, so no fix task is filed for them; absent otherwise; `unread`, what the reviewer could not read after one retry: the work is then not reviewed, whatever the counts say), `task.unreviewed`, `task.done`, `task.failed` (one a cap or the watch stopped names the commit its uncommitted work was kept as, on its own branch; `noChanges: true` on a saved review that ended because the work had no change to review, which is no failed review; `stop` on a stop, with `by`, who asked for it: `user`, `goal` for a task its goal's stop ended, `undo` for one `^Z` stopped, or `briefy`; absent on a failure and on a stop from before it was kept), `task.merged` (with `submodules`, those the work added or moved, which Briefy does not fetch, and `into`, the branch it landed on; `nothing: true` with `sha: ''` where the landing left the branch's tree as it was, so no commit was made; never for a branch with no commit of its own beyond its base), `task.saved` (what Briefy saved into the project folder: a draft right after a completion whose checks all passed, and the version taken right after `task.merged`; each file is its kept record with `as` — `draft` or `final` — and `saved`, `Exports/Drafts/<name>` or `Exports/Final/<name>` from the project folder, or null with `why` it was not; `already` where the same bytes were there, `gone` where Briefy's own copy is gone too; `folder`, the project folder's own name; `head`, the commit the completion checked — a take's, the commit that landed; `''` where a fix was carried onto a commit no completion of it checked; `passed`), `task.unkept` (Briefy's store is removing its own copy of one of the task's files, written just before its folder goes, 30 days after no task needed it — one event for each folder and task: `fingerprints`, the `sha256` of each, never a path; from then on the task's record says Briefy's copy is gone, until a verdict keeps the same bytes again), `task.reverted`, `task.edited` (your own commit on a landed task's files within a week: its `sha` and `subject`),
  `task.worktree` (`taskId` and `quiet`: `false` when checkout writes resume, `true` when they settle; live only, never stored or replayed),
  `task.change-unavailable` (`taskId` and `detail`: why change totals could not be read; kept on the task's trace while the last known totals stay),
  `task.dismissed`, `task.row` (a row as it now stands, or null once removed; live only, and only to a connection whose `hello` says `rows`), `task.renamed` (your name for a worker; empty is its number again), `task.landing` (its branch and the branch it lands on, as it opens and whenever either changes), `task.alert` (kind `kept` is what git ignores that a task made, moved under `~/.briefy/set-aside` as its checkout went: how many files, their size, the folder and their names, and what was not kept and why, never a file's contents; kind `ceiling` is a worker handed over at its context ceiling: its row and the trace say it, the chat does not; kind `shadow-held` is finished work full-auto, not switched on, holds for your `/merge`: said on its row alone, never in the chat; kind `skipped` is a new site whose card nobody answered in 3 minutes while it was shown: the worker went on without it, and the task's next resume asks again; a wait's alert carries `wait`, its kind — `capacity`, `quota`, `vendor` (a running task waiting for its model, named in `on`, to answer), `dependency`, `card`, `evidence`, `held` — and the event that lifts it (`clock` where time ends it, as for `quota` and `vendor`), and a board row carries the same `wait` while it waits, a running one included), `wip.changed`, `review.priced`, `pr.reviewed`, `pr.replied` (a teammate's reply in a Briefy review thread, done with: answered, nothing to say, or, with `failed`, why the answer failed: tried once more, then never put to the reviewer again), `feedback.proposed`, `feedback.withdrawn` (a proposal taken back unanswered: it came from Briefy's own commit, not your correction), `room.away`,
  `room.state`, `room.input`, `room.round`, `room.race`.
- **Planned work:** `goal.planning` (the old planner at work: found only in stores written before 2026-12-13, never emitted now), `goal.planned`, `goal.approved` (with its immutable accepted-parts receipt for new work), `goal.parts-recorded` (a retained continuation or added requirement),
  `goal.resumed` (`goalId`: work waiting on a stopped or paused task carries on after a task it names resumes, is
  stopped for good or merges, or another task joins; the original `goal.approved` and its task list stay, including on
  reconnect), `goal.dropped` (`by`: `user` for `/kill gN` or the plan card's drop, `briefy` otherwise; absent before it was kept), `goal.landed`, `goal.checking` (its work all landed, its
  own branch is being checked now), `goal.waiting` (a task of it stopped, or every task it has left is paused: the work
  waits on a person, once for each time it comes to wait. `reason` names every paused task, why, and the command or the
  open card that lifts it; `taskId` is the first of them; with the user's own words for the work), `goal.owner` (`goalId`, `owner`: the user's whole words for the work after more were added to
  it, earlier feedback included), `goal.merged` (with `into`, the branch it landed on, where known, `auto` where a disposition merged it rather than the user, `nothing: true` with `sha: ''` where no commit was made, and `carried`, the tasks its landing moved with it), `goal.reverted` (`^Z` undid a goal's merge: `tasks`, those that went back to done with it, each with its own `task.reverted`, and `completion`, its `goal.done` receipt, read again), `goal.done`.
- **Landing:** `merge.red` (a task's merge the project's own checks held back on the merged tree: the work, the branch, the checks that were red, and `tip` and `from`, the commits of the branch and of the work it was red at, where the merge kept them), `merge.conflicted` (a merge into your branch refused on a conflict: the work, the branch, every path that
  conflicts — what files the one fix that brings your branch into the work).
- **Workers:** `worker.text` (it and `worker.tool` carry `thought` where they came right after the worker thought: the
  thought itself is live only, so a pane read back says it is not kept), `worker.unmodeled` (worker output Briefy does not read, shown in the pane as it came: its
  `kind` and `text`; `known` marks the CLI's own bookkeeping, which the pane leaves out), `worker.delta` (the words a worker is writing that no `worker.text` has said yet, all of
  them each time), `worker.thinking` (a stretch of thought opening, what it is about, the vendor's running estimate of
  its tokens, 0 where it gives none, its end; live only), `worker.calling` (the call the model is writing, from its first byte: its tool, its
  input as far as it is whole, the lines of a change so far; live only), `worker.progress` (a running call's latest
  output lines; live only), `worker.tool`, `worker.result` (`refused` where the call was refused before it ran), `worker.usage` (its `model` names the model that served the
  call, or `null` when its vendor named none, never the model asked for; after a live switch it may still name the previous model, without changing the task's
  chosen model; `asked` is what the session was set to run on, where its vendor named none and Briefy chose none), `worker.meter`, `worker.rotated`, `worker.retargeted` (the worker's chosen `model` and `effort`), `worker.parked`,
  `worker.resuming`, `worker.ended` (a chat browse's worker gave its process back for good and leaves the
  crew: it never had a task start, so no task's end retires it), `worker.subagents`, `worker.screen`, `worker.image`, `worker.quota`, `pool.state`.
- **Memory:** `memory.written`, `memory.duplicate`, `memory.expired`, `memory.dropped`, `memory.forgotten` (`by`: `user`,
  or `briefy` for a note Briefy dropped while keeping its own; `^Z` takes back only the user's), `memory.disputed`, `memory.why`.
- **Repos, logins and the machine:** `repo.initialised` (on the folder's own stream; one Briefy set up for a line with
  no card carries `setup`: the line's key and the `.gitignore` it wrote; a project Briefy made for a line
  carries `made`: `place`, the `line` as it goes there, `asked` the line as typed, hashed, and `key`, the line's key, by
  which a later call of that line files there too), `repo.chosen` (a line was filed in a project made for it, or one made
  before: `folder`, `place` in Finder's words, `asked` the line as typed, hashed, and `filed`, so the terminal that sent
  the line goes there after its turn, sending nothing again), `files.copied` (on the project's own stream: dropped
  files copied into a project Briefy made, with no card — `folder`, the `commit` that keeps them, each copy's `at`,
  `source` and `bytes` in `files`, and the `line` (its `id` and `text`, as on `task.created`), by which `^Z` on the line takes back the copies still as they were copied),
  `repo.joined`, `repo.left`, `repo.renewed`,
  `browser.changed`, `update.changed` (where this copy's update stands, as `status` says it in `update`: `shown` is
  `out`, `getting`, `restart`, `updated` or `failed` with its `version` and `how`; `agents`, with what is new for the
  agent CLIs in `version` and the line a press on the pill runs in `how`; or null), `browser.recorded`, `login.kept`, `login.forgotten`, `login.lapsed`, `relay.changed`,
  `store.degraded`, `daemon.up` (the daemon is up, as it has been `since` its process started: at boot and every ten
  minutes, kept and never replayed, so a gap between one life's last mark and the next one's start reads as down).
  A stop you asked for is no event: it is the stop record in the home (the file `<home>/daemon.stopped`), there from
  the stop until a daemon listens again, so a client that was not connected at the stop reads the same fact as one
  that was.

The shape of each is in `src/core/events.ts`, one line per type.
