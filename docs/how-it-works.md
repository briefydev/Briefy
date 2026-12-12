# How Briefy works, in depth

The [README](../README.md) is the short version. This page keeps the detail: what happens when a merge conflicts, and
what runs under the hood.

If advancing planned work throws, its row is held with the original error and `/resume gN` retries from its saved tasks; the same reason is announced to every surface.

Green verification refutes a claimed test failure only when its recorded test files cover the named file or the case's file; missing execution evidence leaves the finding standing.

Tasks-screen titles grow with the drawn width and clip by terminal cells; long branches and reasons clip within the status column, keeping title space, time and spend aligned on resize.

Chat filing recognizes “One task,” as a single task and strips that prefix from titles; investigate, review and run tasks may quote shipping wording, while implement requests to ship separate pull requests still require a goal.

Work the chat hands on starts at once, with no card, on every dial, manual and plan included. What the line left open is
assumed and said on the task's row (`assumed …`), and `/tell` puts it right. The acknowledgement ends `/kill 3 stops it`.
Only where the task's first worker runs on an API key paid per call does one card ask first, below full-auto: "#3 runs
on your API key, which is paid per call. … Start it?" (start / not yet); the row says it waits for your start. `^Z`
takes back the last line you sent in one confirm that names it: every task it filed stops, and no later `^Z` restarts
them. After `/kill 3` on one of them, `^Z` takes that line back too; `/resume 3` starts it again. The confirm comes down when your next line arrives, and if anything newer happened before you answer, nothing is
taken back and it says so. Files the chat changed itself in one turn go back together too: one `^Z`, one confirm that
counts and names them, each as the turn found it, and a file the turn made is removed. A file whose kept copy is gone
is named with why, and the rest still go back.

## Merges and conflicts

Planned work's tasks collect on its branch and wait for its judge before publishing as one pull request,
with the merge queue on or off. For **Improve uploads** (g1), `/pr 3` is refused if **Add rate limiting** (#3)
belongs to that work; the reply names `/pr g1` for **Improve uploads** instead.
Repeated or overlapping requests for the same work update its existing pull request.
PR creation and updates save the request, repository, refs, exact commit and completion evidence before effects.
The task proof is read through its full hash/schema/revision/request/report/worker validation; planned work uses
its checked goal-completion proof and current crew/request. The newest goal outcome is read by goal ID; releasing
a completed checkout preserves its recorded delivery request and still requires its exact checked commit. Missing legacy evidence is unknown, not permission to
publish: verify the work again first (`/resume <task>`, then `/pr <task>` for a standalone task). Accepted
red or ungated task work can still be published, with that disposition stated in the PR body;
neither is described as passing verification. The body says the owner accepted a red check only where their own
answer on its card is recorded, and otherwise that Briefy did and by which rule, or that who accepted is not recorded. Goals require their recorded checked branch outcome.
A push names the captured SHA, not a mutable local branch. An update also retains its exact PR number, URL and
body before editing. Update readback checks both repositories, refs, commit, lifecycle and expected body; creation rechecks its bound
marker and remote identity.
Only then do the local pushed value and confirmed intent commit together. A lost reply is reconciled by reads;
a dispatched ambiguous push, create or body edit is not automatically repeated. Closed/merged or mismatched
results remain unresolved rather than becoming open/successful local state. Pending update reconciliation uses
the same `/pr` path, including after restart, and preserves newer watcher/review progress instead of overwriting it.
Recovery tests use separate runtime processes sharing one store, a local bare Git remote and a simulated PR
service. They cover competing initial push/create claims and update push/body-edit claims. A lost update reply
leaves the receipt unconfirmed; reopening reads back the one existing result without another push or edit.
A concurrent claimant may be refused by the saved-intent comparison or a database write lock. These checks do
not establish live hosting-service availability or remove the dispatch-before-send limitation below.
Recovery limitation: a crash after recording `pushing` or `creating` but before sending the push or body edit
can leave the update held indefinitely. An old remote SHA or body cannot prove that the original dispatch will
never arrive. `/pr` reads the outcome again; it does not grant another dispatch. There is currently no supported
command to abandon or retry that unresolved intent. This case needs owner-assisted reconciliation and is not
automatic recovery to completion.
Accepted goal parts are retained independently of the current working plan. Actual plan approval commits
its complete accepted text, task creation identities, original request reference and approval notice with all
of the filed tasks. A later working-plan edit does not replace that history. Automatic near-cap continuations
and goal additions append records without claiming another owner approval. The original part remains visible.
A part needs current completion evidence, or completed linked continuation parts. Briefy removing a crew
row itself does not waive its requirement, and generic owner steering cannot waive one. A task blocked by a stopped prerequisite keeps its own requirement; stopping one task does not waive the work that depends on it.
Two acts of yours waive a part: stopping its task (`/kill`, or stop on the board) and removing its row (`/remove`).
A worker cannot record either, and resuming the task makes the part required again. Evidence's semantic meaning still needs review.
Goals approved before parts were kept are not silently reconstructed from their mutable current plan. Their
completion and every join onto them hold, and the goal raises one card on every dial, full-auto too: it lists the
goal's current work tasks beside your words for it, and "record these parts" keeps them as its required parts.
An answer to a card whose goal or tasks changed since it was shown records nothing; `/recheck` asks again.

Unresolved intent survives receipt-cache pruning. A changed work creation timestamp detects a reused ID and holds
its older intent; timestamps are not a universal proof of process or work incarnation.
Credential-bearing or ambiguous targets are refused. The installed CLI and [documented GitHub update endpoint](https://docs.github.com/en/rest/pulls/pulls#update-a-pull-request)
do not describe an atomic conditional-body edit; this implementation does not assume one. Consequently, checking before editing and reading back cannot prevent every
concurrent external body overwrite. Confirmation records an observed result, not a promise that external state
will never change. This is not a remote duplicate-prevention contract or general stop/owner fencing.
GitHub merges retain the request, full completion proof, owner/stop controls, exact PR progress and head before
approval and merged-tree checks can wait. A protected merge intent commits before `gh pr merge`, whose
`--match-head-commit` names that captured head. A successful command may only enqueue a merge; the board says
merged only after authoritative REST readback identifies the exact repository, PR, refs and head as merged with
a valid merge SHA. Readback and local confirmation also commit the intent, PR, work and carried goal tasks together.
A timeout, lost reply or queue admission stays unconfirmed, is said once and is reconciled by reads after restart;
Briefy does not send that merge again. A merge GitHub itself refuses — a conflict, a base that moved, a policy — with
the PR read back open at the same head did not happen: the row says GitHub's own words, the PR is read and repaired as
before, and another merge is planned, with its checks, only once the base has moved. A PR closed meanwhile is recorded
closed. While the repo has a CI (workflow files on the base, or a check on any PR watched here), a head no check ran on
is waited for up to five minutes and then said to wait; it is never merged on, or called green on, silence. The PR is
read once more right before a merge is sent. Changed requests, controls or PR progress hold local
confirmation. An externally merged PR can be recorded as a GitHub fact while changed or unverified current work
remains unmerged. Legacy confirmed publication receipts without a captured PR number/URL cannot certify local
work from an external merge; they record only the remote PR fact. A composed repair commit needs its own complete
matching evidence before unattended merge;
CI green or an earlier fix's completion alone cannot certify another commit. Reverify that artifact first.
An allowed GitHub merge also captures the current rule table, effective ruling, jail state and automation dial.
The trusted dispatcher rechecks that basis after awaited checks and remote reads, immediately before starting the
merge. Changed or unreadable policy holds the action; the recheck does not spend a one-shot override again.
Recording an already observed remote merge remains independent of local checkout synchronization. That separate
follow-up requires current standing permission before each fetch or merge mutation, including after intervening
awaits. A deny, ask rule, unavailable policy or jail-off state leaves an explicit local-sync hold while preserving
the remote merged fact. It does not raise a new approval card or consume another override for the follow-up.
The captured base SHA is an observation, not an atomic expected-base condition at GitHub; the base can advance
between checks and merge. Repair publication, repository creation, deployment and multi-service delivery retain
their separate guarantees.
When a standalone task's local merge leaves a gated push due, boot checks the actual origin for the newest
merged task on each landing branch in that repository. A newer merge in another repository or on an independent
branch cannot hide that notice. Cached remote-tracking refs do not establish that origin still holds the commit;
an unreadable origin leaves the push explicitly unresolved. Boot records the hold and the `/merge` command that
can reconcile it; it does not push automatically. This boot scan covers standalone task merges, not goal merges.
Sibling review fixes publish in order, merging each with the current PR head so every follow-up's commits reach the branch; conflicts and push failures are reported on the task. Landing a sibling keeps the running fix and its unanswered threads until that fix lands.
This repo's pre-push hook checks commit messages and changed paths only for commits absent from the target branch and its remote refs, so merging remote main does not recheck its commits.
The PR watch records a ready head as handled after its outcome; a daemon restart during the pre-merge check retries that head through the same ready path.
Before starting a PR code repair, Briefy sets aside failures matched to an open main repair and names the repair
it is waiting for. Independent failures in the same run still get repaired; the checks remain red on GitHub.
Repeated red PR checks get up to the review loop's three repair rounds, carrying prior commits, diff summaries and
fresh job logs. At the bound, each incident gets one root-cause repair, named on the PR. A shared incident across
files or checks reuses one repair; independent causes stay separate, even when their error text matches.
Matching root-cause tasks or goals are reused, keeping their original owner, repository and landing branch.
When a shared repair finishes, Briefy applies only its changes since its recorded base to each linked PR.
Repair links survive daemon restarts, including repairs that finished while Briefy was stopped.
If Briefy cannot apply or publish the repair, the PR stops with the reason visible.
An escalation that cannot read the prior fixes or file their root cause stops the PR with a visible error; background root-cause filing failures are logged and can retry when another ending arrives.
Setup-action and download-service failures wait one minute and retry failed CI jobs at most three times per head and run, with PR comments; the watch persists retry counts in `tries` and wait deadlines in `seen`, separately from code fixes.
CI failure evidence stays separate from local-check `tail` evidence so fixes still teach missing gate commands; `seen` caches successful reads per head, check name and job URL until the job's state or URL changes. Unreadable logs retry on later polls, with one-minute waits charged to the same three-attempt per-head/run budget as outside-service reruns; exhaustion files a fix explaining that the job log could not be read. GitHub facts stay red.
With the queue off, planned work that asks for a new GitHub repository offers to create it on a card when its first
task finishes, on every dial including full-auto, where the folder has no origin and no rule refuses the push. Only a yes
on the card, for exactly the name and visibility it shows, or a publish you ask for yourself (`/publish`) creates it; under
"never ask me" no card goes up. While there is no repository, or GitHub cannot be reached or `gh` is signed out, full-auto
holds the finished work off main, naming `/publish` and `/merge`. A repository made through Briefy, or Briefy's next start,
has work held this way judged again; only full-auto then opens its pull request, and a lower dial leaves it held. A restart
keeps a no and asks an unanswered card again.

Task and goal pull request titles prefer a plain change summary within 60 characters, then a branch commit subject,
then the summary shortened at a word, and use the ask only without either; reference wording and dangling articles are removed.

A merge refused on a conflict holds the task, and its line names the paths and who brings the landing branch into
the work, for example: `Update slug handling (#1) did not merge — it conflicts with main in src/slugify.js · Resolve slug conflicts (#2) brings main into it and keeps
both sides — /merge 2 lands both once it is checked and reviewed`. The unattended merge tries such a conflict once and
says it once, across daemon restarts too: while the task's branch and the branch it lands on are unchanged at the tips
it conflicted on, a restart on full-auto neither merges the task again nor adds a line, and its row keeps the first one.
It is tried again once either tip moves, the task is set to land on another branch, or that conflict's fix lands on
the branch the task lands on, even with both tips where they were.

## Reports

At an implement task's report, Briefy first commits its uncommitted work under the repository's Git identity and the
owner's attribution preferences. Files with secret-looking names are left out, and the report is refused while they
stay uncommitted. It runs no checkout hooks. Worker-created commits still work; a clean tree adds no commit.
Review, answer, run, investigate and browse tasks do not save changes. A failed save leaves the files in the worktree and holds
the report; staged excluded files must be resolved before saving. Generated rules stay out while edits to the
repository's own rules text are kept. Checkpoints and interrupted turns retain their worktree; cap/watch salvage is unchanged.
For every report, Briefy reads the changed files, their kinds and line counts from the task's commits; the worker's
few words about each file ride along, and a file it named that the commits do not hold is said on the verdict. On a
task with a spec the report lists only the acceptance lines the worker did not meet or that do not apply, each with
why: Briefy runs the repo's checks itself and keeps their output.

## A folder that is not a repo yet

A line asking for work in a folder git has never seen sets up its safety net with no card, on every dial, and the line
is filed on the repo it became in the same call: "… is a repo now — 3 files in the first commit, and a .gitignore". Only
on a disk inside this machine (apfs or hfs marked local in `mount`; on Linux ext4, btrfs, xfs or zfs), up to 2 GB, and
outside `/Users/Shared` and an iCloud-synced Desktop or Documents. A network share is refused in words, with nothing
written; a FAT or exFAT disk, a folder over 2 GB, a repo you `git init`-ed yourself with no commit, `/init`, and a folder
whose safety net a `^Z` took back keep the card. A secret that would be committed keeps its ⚠ card on every dial; Esc
takes it down as a no. A failed first commit is one line with the reason and the fix. `^Z` takes the line back: its
tasks stop, and the `.git` Briefy made and its `.gitignore` go, while the safety net holds only Briefy's first commit,
no remote or stash, and no task's copy holds work; your files stay as they are.

## Files you drop

Drop files on the terminal, or send pictures from the phone, and say what to do. A drop is the `@` mention it puts in
your line; a path you type in prose, or one only the chat writes, is a reference and is never copied. Only your own
lines copy files or start a project: an issue, a schedule or the supervisor filing work does neither.

Where the open folder is no project (home, Downloads, Desktop, Documents, Movies, a whole disk, or a folder Briefy keeps
projects in), work asked for makes its project with no card, on every dial: Briefy makes the folder, never over one that
is there (`Spring Sale 2`), copies the files in, sets up its safety net with the same first commit as any folder, and
files the line there in the same call. It says so in one line: "Made the folder Spring Sale in Movies › Briefy and copied
your 3 clips (32.9 MB) into its Footage folder. Your originals stay where they are. ^Z there takes it all back." Every
call of that line, a later round too, is filed in that one project, and a line from the phone too; another line makes its
own. The terminal it was typed in moves there once Briefy has answered, and nothing is sent again. Stopped before the line
is filed, Briefy takes back the folder it made and files nothing. Drops over 2 GB, or ones that would leave the disk
under 10 GB free, ask once, naming the size and what it takes of the disk; not now, or Esc, makes nothing, and ↑ brings
the line back. The new project keeps the settings of the folder the line was typed in: the dial (and full-auto switched
on), the effort, the worker model, Briefy's own calls, each role's model (the chat's CLI among them), the pin and the
window's edges, so the chat answers there on the CLI you chose, with no card asking which. If its first commit fails for
good, Briefy takes back what it made there — the safety net, its ignore file and the copies — and says so. `^Z` in the
project takes the line back in one confirm: its tasks stop, and the folder goes — only what Briefy made, while nothing
else was made there and no copy is the only one left of a file whose original is gone, changed or in Briefy's drops;
otherwise the folder stays, and why is said. Films and Reels go in `~/Movies/Briefy/<Project>`: a dropped file is video,
or the line asks for a film, a Reel or a video. Everything else goes in `~/Briefy/<Project>`. The welcome card and
`briefy doctor` say this in home too: "no project here yet — say what to make (drop files in too) and Briefy starts one
in Movies › Briefy or Briefy".

The chat may name where a line belongs (the delegate's `project`): a project Briefy made before, by name, files the line
there from any folder, its drops copied in, and makes nothing; `new` makes a project of its own for the line even inside
another project (a reel for another client typed in this one's folder), as above. `new` for a line that names the project
it was typed in, or a name Briefy never gave a project, is refused in words and files nothing.

In a project Briefy made (one of its own, or a folder whose safety net it set up), a line with drops from outside it
copies them in with no card, on every dial, commits them and starts the work. Over 2 GB, or leaving the disk under 10
GB free, asks once: "These 4 clips are 2.4 GB. Copying them … Copy them?" (copy them / not now); not now copies nothing
and puts the line back in the composer. In a repo you made yourself nothing is copied or committed: the worker reads
each file where it is, and a picture kept in Briefy's own drops, which it cannot read there, is said. One copy-in runs
at a time per project, and a second line waits for it. The copies are committed before the task forks,
so its checkout has them, even where the project's ignore file matches the name (a crash's `app.log`), and the commit
holds those files and nothing else. A commit that fails takes back the copies it made and leaves nothing staged. Video
goes in `Footage/`, sound in `Music/`, everything else in `Sources/`, a phone's pictures included. Each copy is a clone on
the same disk, or a real copy with its progress on the call's row from another disk; never a move, and never over a file.
Each is made whole under a hidden name beside its place and only then given its name, so a stop mid-copy leaves no part
of a clip under its name. A copy that fails takes back only what it made. A file is not copied again when its bytes are in
the project's safety net as they are (committed and unchanged); the same bytes found there uncommitted are committed with
the new copies. Before anything is copied, Briefy checks the size against the disk's free space and says the numbers:
git keeps a whole copy of every file, so each counts once for that; a copy from another disk counts again; and the task's
own checkout writes each file once more, on the disk Briefy keeps its work on. Nothing is copied when it does not fit. A
copy cut short by a quit or a crash leaves its hidden temporary; the next copy into that folder removes it, and a project
folder that holds nothing else is taken back, so the next line gets its name again. From the copy on, the line, the brief and the commit name each file by its place in the
project; before it, a drop under home is mentioned as `~/…`. In a folder git has never seen that would become its own
repo, a file inside it keeps its short name. At full-auto both are done without a card.

A login or a key is never copied: what the jail keeps from every worker (`~/.ssh`, `~/.config/gh`, `~/.npmrc`, the
keychains) and what a first commit would name a secret (`credentials.json`, a `.pem`). The line is refused with the
file's name, and nothing is copied.

Not there yet: a dropped folder is left as written, not copied; the phone does not follow a project made for its own
line, so its line is not sent again there (a terminal's is), and the chat says so; and macOS's privacy prompt is not
explained before it appears.

## Packs

A worker reads none of your settings and none of the repo's, so it starts with no skill for work that is not code: a
film, a workbook, a deck. A pack is that know-how as a folder Briefy ships: short steps, the limits the work is held
to, and the words it is refused in. Every worker is handed every pack Briefy ships, so a person who opens Briefy in a
folder of clips and asks for a Reel needs no setup. A repo narrows the list in `.briefy.json`, or turns packs off
with `"packs": []`:

```json
{ "packs": ["video"], "checks": [{ "name": "render", "run": "npm run -s render", "keeps": ["out/final.mp4"] }] }
```

Briefy lays each pack out under its home (`~/.briefy/packs/<name>`) as that CLI reads a plugin, and every
worker it starts in that repo on the other vendor's CLI, on its plan login, is started with that folder
(`--plugin-dir`). Its skills are listed to the worker as the CLI lists any skill: the builder, the tester and the
reviewer alike. The worker's sandbox may read that folder and never write it. The declaration is read before the repo's first worker starts and again
at every start, so a change to it reaches the start after next.

- A pack is Briefy's own: shipped with it as plain files in `packs/<name>/` (`pack.json` and its skills), never
  fetched, and never written by a worker. A name it does
  not ship is said once in the daemon's log and left out. A name is small letters, digits and dashes, so it cannot
  name a folder outside `packs/`.
- Shipped so far: `video`, `excel` and `presentations`. `video` has five skills. `start-film` sets up a film project in a repo that has none: a web
  page with a timeline, the command that renders it, and the check that keeps the film and says what it must be.
  `make-film` changes a film that is there. `cut-footage` cuts existing clips into one film from a cut list
  (`cuts.txt`: clip, start, length) that one script builds, every piece alike in size, rate and colour.
  `record-demo` films a web app being used: a script of steps (open, type, press) run in a browser with no window,
  with a drawn pointer, kept as a film by a check whose `covers` names the app's files — so a task that changes
  the app is filmed again, and one that does not leaves the film as it stands. `make-reel` makes a Reel from clips
  and a music track, as Instagram asks for one: 1080 by 1920, 30 frames a second, sound at 48 kHz, the file's index
  at its front. Its shots fade into each other, its captions stay inside the part of the frame Instagram leaves
  clear, it ends on a card, and its check holds it to its length, size and sound.
- Inside the sandbox a browser cannot start its helper processes on macOS (the service it registers is denied), so
  there the demo's browser runs as one process. The browser build Briefy's own driver installs does not start in
  the sandbox at all; the demo uses the one the film tool keeps (`npx hyperframes browser ensure`, once).
- `excel` has one skill, `build-workbook`. A workbook is built by a script from a description of its sheets: every
  number a person may change stands on an inputs sheet, and everything else is a formula over it. The build works
  each formula out the way Excel does and stores the value, so the file opens right in any program and its errors
  can be counted. It fails by itself where a formula comes to an error (`Model!B6 comes to #DIV/0!`) and where an
  input moves nothing: each input is moved a tenth, and one that changes no formula is not wired into the model.
  It then prints every formula's value, for the worker to read against the request. The engine that works the
  formulas out is IronCalc (`@ironcalc/nodejs`), under the MIT or Apache-2.0 licence; it runs only in the build. npm
  fetches its program for the machine it runs on: macOS, Windows and Linux with glibc have one, Alpine's Linux has
  none.
- `presentations` has one skill, `build-deck`. A deck is one web page, a slide to a section at 1920 by 1080, built
  into a PDF with one page a slide by the same browser as the demo's. The build fails where a slide's content runs
  past its edge or holds more than 60 words, naming the slide. The page itself is the deck to present from. It
  builds a PDF and a web page, not a PowerPoint file.
- Where the repo declares no checks, the checks a task's own `.briefy.json` declares gate that task. The task that
  sets up a Reel declares the render that keeps it, so its first Reel is rendered, measured and kept before the task
  can finish. Where the repo declares checks, those are yours: a task's change to them gates the next task, not
  itself. A task's own new checks, under names yours do not use, run beside yours on that task: a second film's task
  declares `render-short` beside your `render`, so its Short is rendered, measured and kept too. A task's checks can
  only add proof; they never change, replace or remove one of yours, and they never vouch for the work: where none of
  yours ran for real, the task is `ungated` and full-auto does not take it, however green its own checks are.
- A pack carries no general advice. On a public test of 87 tasks hand-picked skills raised agents' pass rate from
  33.9% to 50.5%, focused ones most; the skills an agent wrote for itself lowered it; and on a test of video agents
  1,909 words of editing advice made no real difference.

Not there yet: packs on the other vendor's CLI on your key, on either Codex route and on a key or local model
worker; packs inside the compiled binary (a checkout has them, an installed binary has none yet); a line on the
task's row that says which packs its worker was handed; and scripts inside a pack, since a command that names a
folder outside the checkout is declined to a worker nobody answers for. A skill gives the exact commands to run on
the checkout's own files instead.

## Files a check keeps

Briefy saves a task's work as commits, and a finished video, workbook or deck is not one: it is built from the
commit, too large for Git, and gone with the task's worktree. A check declared in `.briefy.json` may therefore name
the files a green run leaves in the checkout:

```json
{ "checks": [{ "name": "render", "run": "npm run -s render", "minutes": 20, "keeps": ["out/final.mp4"] }] }
```

Briefy runs that command itself, in the checks' sandbox, as it runs every check; the worker's word that a file was
made is never read. After a green run each named file is copied to `~/.briefy/artifacts/<first two letters>/<SHA-256>/<name>`
and recorded on the check in the task's `task.verified` event as `kept`: its path, its SHA-256 and its size. The
verdict so names that exact file, and the same bytes are stored once however many tasks make them. A check that
passed on the same committed tree before is not run again, and still says what that run kept.

- A named file the run did not make turns the check red: `render passed, and it made no out/final.mp4`.
- The file is the worker's code's word, read by the daemon outside the sandbox, and a process the check left behind
  can change what a path names between one look and the next. So the file is opened once, never through a link, and
  everything after is asked of that one open file: a path that leaves the checkout, a link, a folder or a pipe, a
  file with a second name elsewhere (a hard link), and a file whose real place is outside the checkout are refused,
  and nothing is copied. Its bytes are read once, fingerprinted and written as they are read, so what is stored is
  what the fingerprint names. An output that is itself a hard link (a build cache's, `cp -l`) is refused the same
  way: write the file itself.
- The copy is made in a room of its own under the store, measured there, and moved to where its fingerprint puts it
  only once it is accepted. A file refused leaves the store exactly as it was.
- A check that passed on the same committed tree before is reused only while every file it kept is still in the
  store; where one is gone it runs again and keeps it anew.
- One kept file may be 8 GB at most (a guess, not a measurement).
- A check that keeps files runs whole: it takes no `scoped`, `wider` or `select` form. `covers` still decides whether
  it runs at all, so a task that touched none of the files it covers builds nothing and keeps nothing.
- A task's own new checks run beside the project's: a check the task's `.briefy.json` declares under a name the
  project's does not use is run the same way, in the same sandbox, and keeps and measures its own files. The checks
  contract line says so: `.briefy.json: render · the branch added render-short, run beside the project's checks`. A
  check under one of the project's names is the project's, however the task rewrote or removed it, and a
  `.briefy.json` that does not read adds nothing.
- A task adds three checks at most, the first three it declares, and each runs no longer than the longest of the
  project's own checks may (its `minutes`, or five where it gives none). The line says how many more were not run:
  `; it declared 2 more, not run: a task adds 3 checks at most`. It says each name on one line, 40 characters at most.
- A task's own check only adds proof: a red one refuses the work, and a green one keeps its files, but it never vouches
  for the work. What it says is kept apart from the project's checks, in the verdict's `own` list, so nothing that
  reads the project's checks as proof reads it: not what vouches for the work, not the tests a review is told passed,
  not a goal's tested files, not the deliberate-break runs. A red one is named for the refusal by the verifier's own
  row, `the task’s own checks`. One that only ran past its time is the owner's to run again or take, as a project
  check's timeout is, never a failure for the judge; and on full-auto it holds the work for the owner.
  Where none of the project's checks ran for real (a `covers` the task's change missed), the verdict is `ungated`, its
  line says `ungated — none of the project’s checks ran`, and full-auto does not take the work, saying the same; what
  a green check of the task's own kept is still saved as a draft.
- The board shows a task's own checks on a line of their own under the project's, `the task’s own  ✓ render-short …`,
  and the chat's report in a section of their own, `the task’s own checks:`, each name on one line.
- A file the project's check and the task's own both kept is saved once, by its path and bytes. The offer leads with
  the file a check of the task's own made, by its bytes: where the project's render writes the old Reel to the very
  path the task's own check writes the new Short to, the Short leads.
- Keep the built file out of Git (`.gitignore`), or the task's tree is not clean after the run.

### What a kept file is declared to be

A worker that renders a video says it is done whatever it rendered, and a green render proves only that a file was
written. So an entry of `keeps` may be the path with what the file is declared to be, and Briefy measures the file
itself:

```json
{ "name": "render", "run": "npm run -s render", "keeps": [{ "file": "out/final.mp4", "seconds": [2.5, 3.5], "width": 1920, "height": 1080, "sound": false }] }
```

A video (`.mp4`, `.m4v`, `.mov`, `.webm`, `.mkv`) is read by `ffprobe`: its length in seconds, its picture's width
and height, and whether it carries sound. What is read is Briefy's own copy, the bytes its fingerprint names, in a
sandbox whose whole checkout is that copy's own room, with no network: the reader may write there and may read the
copy, never write it. `ffprobe` is found by the daemon on its own `PATH` and run by its full path, never from a
folder a worker can write (Briefy's home, a scratch folder). The check's line then says them after
the fingerprint: `✓ render kept out/final.mp4 43 KB 35f20732 3.0 s 1920×1080 no sound`.

- A measure outside the declaration turns the check red in the file's own numbers, and nothing is stored:
  `render passed, and out/final.mp4 is 10.0 s, where it is declared 2.5 to 3.5 s`.
- A declared measure nobody can take here is the check's failure too, since nothing stood behind it: no `ffprobe` on
  the machine (`could not be measured: ffprobe is not installed`), a file that does not read as a video, a kind
  of file Briefy has no measure for, or a measure its kind does not have (a deck's length, a film's slides).
- A file that declares no measure is kept as before; where `ffprobe` is there its measures are still said.
- A film with no length written in it (a recording cut while still open) says its picture and sound alone, and meets
  no declared length.
- A measure the entry does not name (`secs` for `seconds`) makes the declaration unreadable, where any other unknown
  key of `.briefy.json` is dropped: it would otherwise declare nothing and hold nothing.
- This reads numbers only. Whether the film is a good one is the reviewer's and yours to say.

A workbook, a deck and a PDF are measured the same way, each by the tools every Mac and most Linux machines carry,
and a count is declared as a number or as a span:

```json
{ "name": "workbook", "run": "npm run -s workbook", "keeps": [{ "file": "out/model.xlsx", "sheets": 2, "errors": 0 }] }
{ "name": "deck", "run": "npm run -s deck", "keeps": [{ "file": "out/deck.pdf", "pages": [8, 12] }] }
```

- A workbook (`.xlsx`, `.xlsm`) is read by `unzip`: its `sheets`, its `formulas`, and its `errors`, the cells that
  hold an error value (`#DIV/0!`, `#REF!`). Its line says `2 sheets 5 formulas no errors`. What is counted is what
  the file stores. A formula stored with no worked-out value is worked out by whichever program opens the file, so
  Briefy cannot say what it comes to: the line says `4 not worked out`, and a declaration of `errors` is then not
  met (`has 4 formulas with no worked-out value, so its errors cannot be counted`).
- A deck (`.pptx`) is read by `unzip` too: its `slides`. Its slides are counted and not drawn.
- A task is held to its check as the branch it lands on has it, so a task cannot change what it must itself meet. A
  declared count that the work is meant to change stops that task and asks you (`has 7 pages, where it is declared
  6` · retry, accept, kill). Declare what stays true as the work changes: a span of pages, no errors. The shipped
  skills do.
- A PDF is read by `pdfinfo`: its `pages`. Its first pages, twenty-five at most, are drawn on one sheet by
  `pdftoppm` and `ffmpeg` and kept beside it, as a film's frames are. Pages that differ in size get no sheet.
- Nothing here opens a file in an office program: on macOS none runs in the sandbox, where it needs the window
  server. So a number is right as far as the program that wrote the file worked it out, and a deck meant to be
  looked at is built as a PDF.

### Where a kept file is, and a sheet of a film's frames or a PDF's pages

Nobody reviewing a change sits through the film, and a worker's own look at its render is for faults, not for the
film. So where a video was measured, Briefy also makes one picture of it with `ffmpeg`, in the same room: nine
frames, three to a row, spread evenly over its length (one a second where no length is written), kept beside the
film as `sheet.png`. The kept record in `task.verified` says where the copy is (`at`) and where the sheet is
(`sheet`), as paths under the store, and a task's `/report` lists both under **Kept**:

```
Kept
out/final.mp4 → artifacts/f8/f83ee2a0…794d/final.mp4
its frames → artifacts/f8/f83ee2a0…794d/sheet.png
```

`artifacts` is the folder of that name in Briefy's home on the daemon's machine (`~/.briefy` unless `BRIEFY_HOME`
says otherwise). The verdict holds no machine's own path: an event reaches every client, and a home folder's path
names its owner. No `ffmpeg`, or a sheet it could not make, leaves the film
kept with no sheet; that is not a failure of the check. Nine frames of a long film are far apart: a first cut.
The sheet is made with ffmpeg's filters never restarted mid-film: a film joined from pieces whose colour tags
differ otherwise loses the frames before the change, and its sheet reads as another film.

The checks Briefy runs on a merged tree keep files the same way, so a file the merged tree does not make is red
there too.

**A reviewer session reads it, and is shown it.** A change whose result is a film or a deck is not reviewed by reading
its diff: a slide's diff is markup, and whether the slide reads is seen. So a task that made a file — a film, a deck,
a workbook, a PDF — is always read by a reviewer session, whatever its size and however few code lines it moved: the
lines say how likely code is to hide a bug, not whether a film is what was asked. The quick read, one call on another
model, is for changes that made no file. The task's row says why, and promises only what the reviewer can do: it opens
the picture Briefy drew (a film's frames, a PDF's pages) —
`review: full · it made a film — a reviewer opens its picture and checks it against what was asked` — or, for a file
Briefy draws no picture of (a workbook, a .pptx deck), checks what Briefy measured of it. (A folder that turned own
calls off and set `/effort low` keeps the one quick read it chose for every change.) A fix filed as its own task is
re-checked in one call; that call is shown what the fix made, in the same words, after what the review had found.

The reviewer's brief leads with what the task's checks kept, right after the owner's own words: each file's path, its
measures, its fingerprint and where its sheet is. It asks the reviewer to compare the two first, then to read the
picture and judge what it shows against the request:

```
Briefy built the result of this change itself, measured it and kept it: out/deck.pdf (162 KB, 7 pages, sha256
fd4c…3058), its pages drawn on one picture at …/artifacts/fd/fd4c…3058/sheet.png. First, before the diff, compare
this file — its measures and what it shows — with what the owner asked, in the request and their own words in this
brief: each way it is not what they asked is a finding on the file and line that make it. Read each picture and judge
what it shows against the request: the diff does not show how the result looks. Each picture lies outside your
checkout, in a folder your sandbox lets you read: read it there.
```

The reviewer's sandbox may read that one folder of the store and nothing else of it: not another task's kept files,
not another repo's. A command of the reviewer's that only reads, and reaches past its checkout only into that folder
or the shard folder above it (whose listing the sandbox limits to that folder), is carded no more than the same look
inside its checkout: on auto-edits and full-auto it runs with no card, and manual asks as it does for any look it
cannot prove plain. A write, a redirect or a delete there is treated as anything else past its checkout. A card that
still asks for a read says so: "only reads: changes nothing, but what it reads is seen", never "can be undone". The brief names the sheet by its path on the daemon's machine, as a task's start
names its work folder. Only a passed verdict's files are said; a review of a task whose checks kept nothing reads as
before.

Not there yet: a command to list or open kept files, the picture put inside the call itself for a reviewer that has
no tools (it is told the measures and told not to guess at the look), and pictures drawn in the terminal. How long
the store keeps a file is said [below](#how-long-briefys-store-keeps-a-file).

### Where Briefy saves what it makes

People who make films, workbooks or decks want the finished file on their own disk, in a folder they can find, and
need no GitHub for it. So Briefy copies each file a task's checks kept into one folder at the top of the project you
opened Briefy in, `Exports`, with drafts and finals apart (Briefy's own store keeps its copy for a while too, as
"How long Briefy's store keeps a file" below says):

```
Spring Sale/
  footage/                 your clips
  cuts.txt  cut.sh         what the film is built from
  Exports/
    Drafts/
      Spring-Sale_9x16_2026-11-29_v01.mp4
      Spring-Sale_9x16_2026-11-30_v02.mp4
    Final/
      Spring-Sale_9x16_2026-11-30_v02.mp4
```

**When each copy is made.** A draft is saved in `Exports/Drafts` right after a completion whose checks all passed — a
task's, a goal's task's, a room's `/done` — never from the progress watch or the merge gate's own runs. The task says
it is done once its draft is saved, so a big film on a slow disk delays that word by its copy. The version you
take — `/merge`, `m` on its offer, a room's "take it", a race's winner once taken, full-auto's own take — is saved in
`Exports/Final` under its draft's name. It is the version whose completion checked the commit that landed: where a
review's fix was carried onto the branch, it is the fix's; where work that conflicted landed through the fix that
merged your branch into it, it is that fix's, one file for both. Every place that says what a task made says the
version its branch holds: a fix's draft becomes the task's when the branch takes the fix, never before, and a take that
was undone is not said to be final, even where its final's copy finished after the undo. A landing that no completion
checked keeps nothing as final, and says so; its drafts, where it has any, stay in `Exports/Drafts`. A task finished
before 2026-11-09 has no record of which commit its checks ran on, and its take says that. Work that made no file
waits on no save. Where Briefy's own copy is gone (the store keeps a file at least 30 days after its task ends, as
below), the final is copied from your draft, checked against the same fingerprint; a task finished before drafts were
saved has none, and its final is what the completion that checked the landed commit kept, copied from Briefy's own copy,
and says so. A take through the merge queue saves its final when it lands. Briefy's store keeps its own copy too, for as
long as the section below says. Every take of a task that made a file says where its final went, or why not.
- A save gives up rather than wait on a disk that has stopped answering: a minute, and a second more for each 10 MB.
  Past it the line says `not saved to your folder: the disk did not answer in time — Briefy's store keeps it at least
  30 days after the task ends`, and the next save of the project goes ahead.

- A name says the project (the folder's own name, its spaces and marks made `-`), what the file is (its own name, left
  out where that only says how far along it is — `final`, `render`, `out`, `draft` and the like — or is only a number),
  a film's shape from the size Briefy measured (`9x16`, `16x9`, `4x5`, `1x1`; the pixel size, `2560x1080`, where a
  term would be over 21), the day, and a version: `Q4-Budget_model_2026-11-29_v01.xlsx`. "Final" is a folder, never a
  word in a name. The version is the highest one in either room for that name, plus one, whatever its day.
- Briefy never replaces, moves or deletes a file of yours in `Exports`. A name that is taken, by your own file, an earlier
  version or a second Briefy on the same repo, makes it take the next. The same bytes already there are not copied again.
  The only files it removes there are its own: a name it made a moment after its save's time ran out, the empty file
  it made for a name where its rename then failed, and its own hidden copies a stop cut short.
- The folder is kept out of git by one line, `/Exports/`, in the repo's own `.git/info/exclude`, written before anything
  else; where that cannot be written, nothing is saved. A folder git tracks (`Exports` or `exports`) is yours, and
  Briefy writes nothing there; nor where `Exports` or one of its rooms is a link or a file.
- A copy goes to a hidden file first, is checked against the fingerprint its check recorded, is flushed to the disk, and
  gets its name by a hard link, which cannot replace a file. On a disk with no hard links (exFAT, FAT) the name is first
  taken by an empty file made only where none is, and the whole copy is renamed onto it at once; on one that keeps no
  file modes it is saved without one. A copy cut short by a stop stays hidden, is never counted as a version, and the
  next save in that project removes it. A stop in the moment between the empty file and the rename leaves that empty
  file under its version's name: nothing can tell it from a file of yours, so it stays, and counts as a used version.
  An undo (`^Z`) is refused, in words, until a merge's own line is in, as its final may still be copying.
- Git replaces an ignored file from a merge without a word (git-merge(1): "Silently overwrite ignored files from the
  merge result"). So a branch that writes under an ignored `Exports` does not merge, nor one git cannot answer for, and
  nothing lands. A `git clean -X` you run yourself deletes ignored files, the ones in `Exports` among them.
- With iCloud's Desktop & Documents on, a project inside Documents uploads its `Exports` too.

**What you see.** One record says what a task made (`task.saved` and its checks' verdict, read the same way everywhere),
and every place says it in the same words:

- the conversation: `✓ saved a draft in your Spring Sale folder: Exports/Drafts/…`, `✓ kept as final in your Spring Sale
  folder: Exports/Final/…`, `already in your folder: …`, or `✗ not saved to your folder: <why> — Briefy's store keeps it
  at least 30 days after the task ends · /report 12` (a row stays after its moment, so it says the store's rule, never
  that the copy is there still);
- the offer for finished work that made a file: `Your film is ready — 18.0 s · 1080×1920 · sound — saved as a draft:
  Exports/Drafts/…. Keep it as final?`, whose `m` keeps it as final; where the task made more than one file it leads
  with one a check of the task's own made, by its bytes, else the one it saved new, not one whose bytes were in your
  folder already, and counts the rest (`(and 1 more file)`), each file once. Where every file it kept has the very bytes of one already in your folder,
  it made nothing new and says so, never that anything is ready: `No new film was made: its checks kept the one already
  in your folder, Exports/Drafts/… — 15.0 s · 1080×1920 · sound. Keep the work anyway?`;
- the board row: `draft in your folder`, `final in your folder`, or `not in your folder`;
- `/report`'s **Kept** and the chat's own report and board: each file with Briefy's measures, Briefy's copy and the
  sheet of its frames, and your draft and final, or why not — `not saved to your folder: <why> — Briefy still keeps it`
  while its copy is there, and `Briefy's copy is gone from its store`, with no place in it, once the store let it go;
- the merge line: `· kept as final in your Spring Sale folder: Exports/Final/…`;
- full-auto's word where it does not take work: `main has no checks yet, so this project's first check came with this
  task, and keeping it as final is yours: m on its offer, or /merge 12` — beside where its draft is;
- a reviewer's brief and a race's pick card: each file with Briefy's measures and where its sheet is — and, in the brief,
  that no new film was made, with the earlier file each one is, where that is so.

A rule test holds it: outside the one record and the code that writes or measures its facts, no part of Briefy reads
a check's kept files or a save's record itself.

Footage you commit is copied whole into every checkout Briefy makes: one for each running task, one for each warm
spare, one for each room, and two more at each merge, its trial and its gate (three where a red check runs again).
Leave it committed for now: the `cut-footage` skill reads `footage/` from the checkout, and an ignored folder never
reaches one.

Not there yet: saving for a goal's own take and for a PR merged on GitHub; a way to save again after a save failed (the
file stays in the store while its task is done or taken and you have no copy of it, as below); a setting of yours to
move `Exports` or to turn saving off; and a command to open the folder.

### How long Briefy's store keeps a file

A film is tens of megabytes, and every fix round and every try of a race keeps another, so the store does not keep
everything for ever. Once shortly after the daemon starts, and every day after, Briefy looks at each folder of its
store, `artifacts/<first two letters>/<SHA-256>/`, and removes the ones nothing needs any more:

- A file stays while any task whose record names it is unfinished: queued, running, verifying, paused or blocked.
  A task's record of what it made names every file its verdicts kept and every file it saved: a draft at each
  completion, a final at the take.
- Once every such task has ended (done, failed, dropped or merged), the folder goes 30 days after the last of them
  ended: its merge, for a task that was taken, else the last change to its row.
- A file of a task that is done (waiting for you to take it) or taken stays for good while the task's record shows no
  copy of it in your folder, no draft and no final saved or already there: a draft the disk refused or did not answer
  for, an `Exports` that is a link, a completion accepted over a red check, a task finished before drafts were saved.
  Until then the store's copy is the only one there is. The task's row says whether it is done or taken, so this holds
  for a goal's tasks too, which the goal's landing takes with no take of their own.
- A done task's file whose draft was saved goes 30 days after the task was done. A take after that copies its final
  from your draft in `Exports/Drafts`, checked against the same fingerprint.
- A folder no task names (the checks Briefy runs on a merged tree keep files too) goes 30 days after it was written.
  A check's receipt that names it does not hold it: a pass is reused for a week at most, and one whose files are gone
  runs its check again and keeps them anew.
- A folder is never removed within 30 days of its own time, whatever its records say. Keeping the same bytes again
  makes the folder new, so a task that keeps a file again is not swept from under before its verdict is written.
  Just before a folder goes, its time and the row of each task that names it are read again, under the same lock a
  check that keeps those bytes takes. A folder whose time is new stays, and so does one whose task started again, or
  was taken or undone, meanwhile. A check that keeps those bytes while the folder goes finds it gone, and keeps them anew.
- Only a folder of exactly that shape is removed, at the store's real place and never through a link; anything else
  in the store is left as it is. Where a record cannot be read, the sweep removes nothing, and says why in the daemon's
  log, once until the reason changes. A sweep that removed anything says one line there, for example
  `kept files: removed 3 folders (78.0 MB) from Briefy's store, none needed for 30 days`.
- Just before a folder goes, under its lock, its fingerprint is written on each task whose record names it: one
  `task.unkept` for each folder and task, with no path. A folder whose word cannot be written stays for the next
  sweep. A save that finds Briefy's copy missing from the store marks that file `gone`, and the record reads that
  mark the same way. From then on that task's report, its board line and the chat's report say
  `Briefy's copy is gone from its store` and name no place in it, and so does its offer where no draft of it is in your
  folder, in the daemon and in every client, which reads the event on attach, until a check keeps the same bytes for it
  again.

### Two results to look at, and you pick

`/race <what to build>` files the same work once per worker model signed in, and the evidence picks the winner: a
failed attempt is out, then the most rivals' tests passed, the fewest must-fix left, the faster, the cheaper. That
says nothing of which of two films is the better one. On one finished video, model judges and human editors agree
at 0.10 to 0.15, where 0 is chance, and two humans agree no better.

So where every finished attempt's checks kept a file Briefy drew a sheet of, the race asks you instead: one card,
each result with its measures, its review's must-fix and where its sheet is, and your answer is the winner.

```
race r5: each result passed its checks, and each is drawn on a sheet. Which is the better one is yours to say:
open each sheet, then pick.
#16 (worker model) — out/deck.pdf 7 pages · its pages → artifacts/c7/c71e…4253/sheet.png · 0 must-fix left
#15 (worker model) — out/deck.pdf 7 pages · its pages → artifacts/af/afb1…63a4/sheet.png · 0 must-fix left
```

- The other attempt is told `lost to #15 — you picked #15`, the winner `won — you picked it`, and the winner goes
  out as a lone task does: on a dial that does not merge by itself it says `ready to take, /merge lands it`.
- The card has no clock: it waits for you, and nothing of the race is taken meanwhile. A card that comes down
  unanswered (the last window closed, the dial moved to full-auto, a restart) leaves the evidence's pick standing,
  said as `nobody picked, so the evidence did`. On full-auto no card is raised: it asks nobody, and the evidence
  decides as before. An attempt that made nothing Briefy drew (a workbook, code) leaves the race to the evidence.
- After your answer each attempt is read again. One that stopped being done while the card stood is not taken,
  whoever picked it.
- A machine with one worker model signed in races two tries on it, so there are two results to pick from. The
  command's confirmation says so before anything is spent.
- A race waits for an attempt its review sent back into its own session. Done again on the commit its review read,
  it changed nothing, no review follows, and its must-fix stands. Done again on another commit, that count is of
  work that is gone: the race forgets it and waits for the fresh review. A session that could not be continued
  settles the race on what stands.
- `/drive race <cli> <cli> <prompt>`, two CLIs of your own in their tabs, asks the same card where both pass their
  checks and both made a result Briefy drew, each with the must-fix its review left. The two may be the same CLI:
  two tabs of the one you have are two tries.

Not there yet: both sheets on one picture, the pick on your phone, and your pick kept as your taste for the next
request. A race still costs every attempt's usage.

## Review findings

Every blocking review finding either names its automatic fix task or gets a one-line task notice explaining why no fix was filed, including host-only findings that require a host run.

When existing assertion lines change but the test cases remain, the reviewer sees their exact before and after
text with file and line numbers. A request line that cites the old location appears beside them; otherwise the
warning says the request clause is unknown. Whole changed blocks fit within the existing test excerpt limit,
with an “and N more” count for omitted assertions. This is evidence for review: a requested change can require
rewriting an assertion, so the warning does not block the work by itself.

## What Briefy can control on each route

Each way Briefy runs or opens an agent declares, in its own code, what Briefy can do to its work while it runs. A
control a route lacks is stated here rather than silently doing nothing.

| Route | Stop | Steer | Permissions | Usage | Spend cap |
| --- | --- | --- | --- | --- | --- |
| Codex worker | turn | none | at-spawn | after-turn | advisory |
| Codex worker, native session | turn | none | at-spawn | after-turn | advisory |
| The other vendor's CLI worker, on its plan | turn | mid-turn | none | after-turn | advisory |
| The other vendor's CLI worker, on your key | turn | none | none | after-turn | advisory |
| Key and local model workers | none | none | per-call | during-turn | hard |
| The fourteen CLIs that open only as yours | none | none | none | none | advisory |

- **Stop**: `turn` means Briefy can end the turn that is running; `none` means it cannot: a key or local
  model worker stops when its turn ends, and stopping one of the fourteen CLIs closes that CLI at once.
- **Steer**: `mid-turn` means what you tell a running task goes into the turn it is running, as a line typed into
  that CLI while it works does. Where it cannot — the CLI is too old to cancel a waiting line, the task is between
  turns or waits on a card, or a stop cancels the line — it reaches the next turn, as it does on every `none` route.
- **Permissions**: `per-call` means every tool call passes Briefy's rules and cards; `at-spawn` means one approval
  covers the whole session. On `manual` that approval is one card. On `auto-edits` and `full-auto` the dial grants it
  with no card and says so once, for a build task and for a task filed to investigate, browse or run alike; a review is
  never given an editing session. A task filed to investigate, browse or run that leaves tracked files changed says so
  once on its row: how many, that its report commits and lands none of the files left uncommitted in its checkout, and
  that its own commits are on its branch with no check run on them and can land with its planned work or on `/merge`.
  `none` means no universal Briefy permission gate. The other vendor's CLI still applies Briefy's forbid hook and file
  walls, and can ask permission, but allowed reads and vendor auto decisions bypass those permission prompts. This
  declaration does not change its sandbox or permission mode. A worker's shell command that only reads (no write, no
  redirect into a file, no delete, move, push or install, and no program Briefy cannot tell only looks) is never called
  irreversible on its card, and one that reads past the worktree says it reads there.
- **Usage**: when spend reaches Briefy's ledger. `after-turn` means a long turn is counted only once it ends;
  `none` means Briefy does not meter the CLI at all.
- **A tab you drive** (`/drive`) is your own CLI in its own terminal, and Briefy controls it as it does the fourteen
  CLIs: it cannot end a turn, and stopping the tab closes its CLI. You steer it there, and its permission questions
  are its own. Briefy does not meter it: its calls reach no ledger, so its report says its usage is not counted,
  never that none was recorded. Briefy reads only its context size and what it says it has left.
- **Spend cap**: `hard` means Briefy makes each model call itself and checks it before sending it: every byte of its
  input plus its output maximum must fit what the request (and, on a key, the day) has left, or the call is not sent
  and the task pauses with its work kept. `advisory` means the token ceiling stops new work once reported usage
  reaches it, and a turn already running can pass it. Dollar ceilings are advisory on every route.
- A request keeps 160k tokens of its allowance for its review, checks and delivery repairs; other work stops short of
  it. Chat replies and Briefy's own side calls for a request are checked against its allowance the same way before
  they are sent, and one that cannot fit is not sent.

Headless workers keep missing cache counts marked as unknown, including when a turn is interrupted. Reports
show those totals as partial. When the route reports cached input separately from its other input, missing
cache counts hold new spending until complete usage is available. Known zero cache counts remain zero.
Both headless routes count the difference between cumulative per-model totals, including auxiliary query calls.
A resumed worker seeds its first total from saved history without booking that history again; interrupted
requests already counted are deducted from later totals. Calls outside the vendor query pipeline remain uncounted.
Successful and failed headless results carry their source session and result IDs into the ledger. Their receipt and usage
row are saved together, so replaying the same result after reopening does not charge it twice. Interrupted
request estimates keep a saved source turn, so late results deduct the saved booking after reopening.

Each route also declares how much of it Briefy's jail holds while the daemon has one; `briefy doctor` names it.
With `BRIEFY_JAIL=off` nothing is confined or held to the proxy, whatever this table says: the Codex worker falls
back to Codex's own sandbox, and the native Codex session does not start.

| Route | Confinement | Egress |
| --- | --- | --- |
| Codex worker | jail | proxied |
| Codex worker, native session | commands | commands |
| The other vendor's CLI worker, on its plan | commands | commands |
| The other vendor's CLI worker, on your key | commands | commands |
| Key and local model workers | commands | commands |
| The fourteen CLIs that open only as yours | jail | proxied |

- **Confinement**: `jail` means the agent and everything it starts run inside the jail. `commands` means the
  commands it runs do, and the agent itself does not: the other vendor's CLI runs outside it, the native session's
  shared Codex server holds Briefy's Codex login outside it, and a key or local model's loop is Briefy's own.
- **Egress**: `proxied` means every process reaches the network only through Briefy's egress proxy or a login
  forwarder, and a host not on the list is asked on a card. A host on the list, or one an "always for this repo"
  covers, goes through without a card but not unrecorded: each worker's first reach of each site and port is a task
  alert, a grant's shown in the conversation and the list's kept in the trace. A process that calls the proxy without
  its worker's password reaches the list alone, nothing a card or a grant gives; it is not refused there, and its first
  reach of each site and port is kept in the trace the same way, as a caller without its worker's password, on no task.
  While the store cannot be written, a reach is said in the daemon's log and written at a later reach once it can be;
  a restart before then leaves the log line alone. A room kept by the holder process answers the list itself and
  records none of it yet. On macOS the jail also leaves this machine's own local ports open: all but Briefy's reserved
  ports, of which a worker reaches only its own proxy port and the login forwarders — or all of them too, where
  `scale.pinLocal` is off. On Linux the jail has a local network of its own. `commands` means only the commands are
  held: to the proxy, or for key and local model workers to nothing past loopback. The agent's own calls leave
  directly.
- **Delivery with the jail off**: while `BRIEFY_JAIL=off`, Briefy does not merge, open a pull request, push or
  deploy on its own. Full-auto's merges and pull requests, a waiting pull request taken up after a restart, and the
  PR watch's merges and repair pushes stop with `the jail is off (BRIEFY_JAIL=off)` on the row. The same command
  typed yourself still runs. Every task started meanwhile says `no jail (BRIEFY_JAIL=off): this worker runs
  unconfined` on its worker line.

### The CLI versions each route was tested on

The controls above were tried only on the CLI versions each route was tested on, as the CLI's own `--version`
says them, and not every control on every version. A new CLI can change how it stops, reports usage or asks permission. When a task's worker runs a
version outside its route's range, or one that does not say its version:

- **Someone can answer** (the dial below full-auto, no "never ask me" kept): the task runs, and its worker line
  says once that the version is untested.
- **Nobody is asked** (the dial at full-auto, or "never ask me" kept): Briefy first checks the route's controls on
  that version itself, once. One worker of the route, in a checkout of its own, is given two small turns: a write the
  check forbids must be refused, a command must stay inside its sandbox, usage must be reported, and a stop must end
  the turn and the command it started. What happened is read off the disk and the turn's events, never off what the
  model says. It takes about half a minute and about 30k tokens of your plan, and its usage is filed under a row of
  its own. Proved, the version is kept in `proven-cli.json` in Briefy's home and the task starts. Three tasks that
  verified on the version with you there to answer prove it too. Where the check does not pass, or a step could not
  be checked, the task is paused before its first turn, with its work kept, and the row says why and how to go on:
  `/mode auto-edits` puts the dial where you can be asked, and the paused task carries on by itself. A control that
  did not hold is not checked again for a day; a check that proved nothing either way (the model skipped a step, a turn
  did not end) is made again after a quarter of an hour; one cut short because Briefy stopped, or that could not
  start, is kept against nothing. A Codex worker first looks for an installed codex inside
  its range, such as the one bundled with Briefy. If it finds one, it runs on it and its worker line says which one
  ran and why. It is paused only when no installed codex is inside the range.

The native Codex session runs one pinned build and no other.

| Route | Tested on |
| --- | --- |
| Codex worker | 0.157.1 to 0.177.1 |
| Codex worker, native session | 0.163.0 |
| The other vendor's CLI worker, on its plan | 2.1.310 to 2.1.331 |
| The other vendor's CLI worker, on your key | 2.1.296 |

### What each worker tool adds, by the Rule of Two

Meta's Rule of Two says a session should hold at most two of three things without supervision: untrusted input,
private data, and a way to change things or send data out. Every worker holds the checkout, which is private data,
so any tool that brings in untrusted input and also sends data out needs a person's answer. Read from code, not
measured.

| Tool | Adds | Asked before the third |
| --- | --- | --- |
| The checkout | private data | — |
| Browser `open`, `text`, `console`, `network`, `screenshot` on a page not on this machine | untrusted input | The page can only be loopback, a host the brief names, or a host you permitted |
| Browser `click` on a page not on this machine | a change outside | Judged by the control's own words: a look ahead, else a card. With own calls on there is no look ahead: such a press, a submit among them, asks on a card; full-auto refuses it, and "never ask me" may let it through and lists it |
| Browser `type` or `select` on a page not on this machine | a way out (a page can send as you type) | Judged before it acts, as a press is: a look ahead, else a card. With own calls on it asks on a card; full-auto refuses it, and "never ask me" may let it through and lists it |
| Web fetch | untrusted input and a way out (the URL carries data) | Codex worker: the proxy's card. The other vendor's CLI worker, headless: the same egress policy is asked in its hook (the list, a grant for this repo, or a card). Its attach terminal: you are at it, and the CLI's own prompts are yours |
| Context servers (`/context add`) | untrusted input and a way out (its queries reach its server) | Allowed without a card. A server started by command runs in the jail on every route (on the other vendor's CLI through its command prefix, `jail-prefix.ts`), so a new site is the proxy's card. A server named by URL is reached at that URL alone, which you chose when you added it; on the other vendor's CLI routes that call leaves outside the proxy |
| Hosts on the egress list, and hosts allowed always for this repo | a way out | The list is never asked: model APIs, package registries and code hosts are on it. An "always for this repo" answer lasts 7 days, then the host is asked again |
| Any other host, under full-auto really switched on | a way out | No card: the task's row and `/decisions` say the site once per worker. No "always" is written. In shadow, below full-auto, or for a task that has read a secret, the host's card comes as before. A card up when full-auto is switched on comes down as allowed. "never ask me" does not let a new host through. A host's card nobody answers for 3 minutes while it heads the queue closes as not answered: the worker goes on without that host, nothing pauses, the row says so, and the task's next resume asks again |

## What each route keeps of the CLI you know

A worker Briefy starts is not the CLI you open yourself. This table says, for each route, which of that CLI's own
features still reach you. It is read from the code that starts each route; nothing here was measured by running the
CLIs.

- **works**: Briefy sets it up itself.
- **passes through**: Briefy does nothing special, and the CLI it starts loads your own configuration.
- **no**: Briefy turns it off, or the route has no such thing.
- **unknown**: the code does not settle it and it has not been tried.

| Route | Plan mode | Slash commands and skills | MCP servers | Images | Session resume | Hooks | Sub-agents |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Codex worker | no | unknown | passes through | no | works | unknown | no |
| Codex worker, native session | no | no | works | no | works | no | no |
| The other vendor's CLI worker, on its plan | works | Briefy's packs | works | no | works | no | no |
| The other vendor's CLI worker, on your key | works | no | works | no | works | no | no |
| Key and local model workers | no | no | no | no | no | no | no |
| The fourteen CLIs that open only as yours | unknown | passes through | no for most | unknown | works for thirteen | no | unknown |

- **Plan mode**: on the other vendor's CLI the plan setting of Briefy's dial becomes the CLI's own plan mode, fixed
  when the worker starts; the worker cannot switch it. Neither Codex route has a plan mode to set. A key or local
  model worker has no CLI mode, and Briefy's own rules judge each of its tool calls instead.
- **Slash commands and skills**: a worker receives Briefy's brief as plain text, so nothing you type is read as the
  CLI's command. The other vendor's CLI worker loads none of your settings, skills or commands; on its plan login it is handed
  Briefy's own packs, all of them or those the repo names ([Packs](#packs)). The native Codex
  session lists no skills. For the Codex worker it is not established whether your skills load. The fourteen CLIs
  keep their built-in commands; most do not carry your own.
- **MCP servers**: `works` means the servers you added with `/context`, and only those. The Codex worker also
  reads a copy of your own Codex `config.toml`, so the servers named there reach it. Key and local model workers
  have a fixed tool list and take no servers. Of the fourteen CLIs, one reads a copy of your own configuration, one
  is not established, and the others start with a configuration that is the room's, not yours.
- **Images**: every worker is sent text. An image you drop into the chat reaches the chat's own turn; in a line that
  asks for work it is copied into the project's `Sources/` ([Files you drop](#files-you-drop)), where the worker reads
  it. Inside the jail the clipboard is not reachable, so pasting an image into a jailed CLI is
  blocked; a typed file path has not been tried.
- **Session resume**: a paused or restarted task reopens its own session on both Codex routes and on the other
  vendor's CLI. Key and local model workers keep their history in memory only, so a restart starts them fresh. One
  of the fourteen CLIs has no session a room can name.
- **Hooks**: your own hooks do not run in a worker. The other vendor's CLI worker reads no settings and runs only
  Briefy's own check before each tool call; the native Codex session has hooks switched off. The Codex worker runs
  only Briefy's own check before each call, from a hook written into its private home; your hook files are not
  copied there.
- **Sub-agents**: the other vendor's CLI worker is started without its agent tools, and Briefy's limit of sub-agents
  per worker is 0 unless a repo raises it. The native Codex session has them switched off. On the Codex worker,
  Briefy's check is asked before each call, so your rules hold there, and a sub-agent's start is always refused,
  whatever the limit: what it spends would not reach Briefy's ledger.

When you open a CLI yourself, more of it is yours:

| Opened by you | Plan mode | Slash commands and skills | MCP servers | Images | Session resume | Hooks | Sub-agents |
| --- | --- | --- | --- | --- | --- | --- | --- |
| The other vendor's CLI as a room, on its plan | passes through | passes through | passes through | unknown | works | passes through | passes through |
| The other vendor's CLI, attached to a running worker | works | passes through | passes through | unknown | works | passes through | no |
| Codex as a room | unknown | passes through | passes through | unknown | works | no | passes through |

- In these three the MCP servers are your own, not the ones from `/context`.
- Attached to a running worker you share that worker's sub-agent limit, which is 0 unless a repo raises it.
- A Codex room trusts only the hooks the room itself writes, so your own do not run.

## Under the hood

<details>
<summary><b>Under the hood</b> — processes, context, memory</summary>

- **Two processes.** The daemon owns the conversation, the store and the events. The cockpit talks to it over a unix
  socket with JSON-RPC. A second client — or your phone — sees the same session.
- **Saved status changes are guarded.** Tasks, planned work and pull requests reject invalid status changes before
  saving any accompanying details. Unknown saved statuses stay intact; a pull request with one shows
  `unknown (<status>)` on the board.
- **Shutdown waits for work already finishing.** A normal daemon stop stops taking new reviews and PR polls,
  waits for active reviews and their feedback handling, and lets active PR reads and repair publication settle.
  It then finishes saving checkpoints and pending task and conversation records before closing storage.
  PR polling failures are logged after pending work settles, allowing shutdown to finish.
- **Benchmark scores require model usage.** A harness benchmark arm whose tasks all report zero tokens exits
  non-zero instead of printing a score. Its error points to the task errors and daemon log.
  Partial usage totals show the known sum and the number of known and unknown runs. Per-pass and per-run token
  figures use only runs with reported tokens, with the same coverage note; a passed run with unknown usage is
  excluded from that cost denominator. Unknown usage is never counted as zero. Paired comparisons still require
  complete measurements on both sides of each task.
  E162 samples also retain each touched task’s existing six-part timing reading: queue, startup to first action,
  worker, review, checks and waiting for the owner, plus unattributed time and total milliseconds. The runner
  includes its task even when no events were recorded. These snapshots are captured before shutdown closes the
  store; earlier and current chat sessions are labeled separately. Missing parts remain null and failed log
  reads remain explicit. Old samples and routes without this capture report timing as unrecorded. Parent and
  review-task intervals can overlap, so these readings are never summed into a request total. They do not measure
  all chat or post-task delivery time, establish latency targets, or demonstrate a performance improvement.
  E162 also captures worker route, task, worker and session provenance before shutdown. Native Codex runtime
  version and SHA-256 come only from validated, event-referenced assignment receipts with observed startup;
  startup intent alone records no runtime. Other worker versions, front runtimes and missing receipts remain
  unknown. Host paths, owner tokens and launch identities are excluded from samples. Reported worker windows
  retain their window-derived ceiling separately from the active checkpoint policy, which is null because
  the current events do not expose activation. This does not observe provider
  compaction or tool-output clearing. Old samples default this metadata to null. Runtime or checkpoint-policy
  gaps keep comparisons and removal tests unconfirmed; one worker's version never becomes the whole tool's
  version. This evidence does not establish equivalent native/CLI routes or a measured performance gain.
- **Workers are peers.** Two agent CLIs (one runs its installed binary on your plan login, or its SDK on your key), plus Briefy's own loop on an API key from either of two vendors or a local model, all
  behind one adapter. One warm spare per adapter, in the repo that last had a task, hides the boot for a task that fits
  it. A spare a crashed daemon left unclaimed is removed at
  the next start; one a task holds, or one with uncommitted work, stays.
- **Each work folder gets the packages its own lockfile names.** A task or an agent tab runs in a checkout of its
  own. Where your main folder's install is current for that checkout's lockfile (`package-lock.json`,
  `pnpm-lock.yaml`, `yarn.lock` or `bun.lock`), its packages are linked in. Otherwise Briefy installs them once with
  the package manager's own clean install, inside the sandbox, keeps that install under its home, and gives every
  later checkout on the same lockfile a copy that takes no disk until something is written into it. The three newest
  installs of a repo are kept. A repo that tracks its packages, or has no such lockfile, is left as it was. Briefy
  never installs into your own folder: after a merge that changes the lockfile, run your package manager there.
- **Cleanup counts forced stops.** The daemon log's `ignored the ask and were killed` count includes processes killed
  together as a group.
- **One closing report per worker run.** The pane combines structured report deliveries and their streamed echoes,
  keeping earlier fields when an echo contains only a summary. It refreshes from the saved report after the run ends
  and when you reopen the pane. Earlier runs' reports and surrounding prose stay, even when the prose repeats the
  summary. Unfinished report-like text returns to prose when the worker ends or rotates; an invalid report says
  `Report could not be read.`.
- **Memory scope is inspectable.** Memory listings name the planned work a stored fact applies to and show a scope error for
  malformed or conflicting scope tags. New proposals with those errors are refused before any remembered instruction
  is written or corrected. Compiled memory prefixes admit facts scoped to particular work only when that work is explicitly supplied.
  Reported fact use is checked against the stored task's planned work and repository before renewal or dispute.
  Duplicates and corrections stay within that work; conflicting rules with broader applicability are refused before
  either instruction is removed.
  Existing scope tags are indexed in the memory scope table on upgrade, preserving their text and provenance.
  Recall without a work selection searches all planned work for inspection; explicit selections apply scope before its limit.
  Worker answers, supervisor recall context and browser planner memory use stored task membership; callers without a task receive only broad facts.
  Default-loop task briefs use stored membership and inherit that work's instructions
  without keyword overlap, including implementation, fix and review tasks. Unrelated tasks receive only broad rules.
  Goal planners also use stored task membership to keep other goals' task decisions out of their project card,
  including older decisions saved without a goal tag. Standalone task decisions remain available; without a goal
  selection, the project card still includes task decisions across goals.
  The existing memory store provides the shared applicability decoder and stored task context for these readers.
- **Capacity recovery covers every task turn.** The task runner handles it for builders, testers, disputes and
  checkpoint asks, keeping completed work, token accounting and task limits across retries and live model changes.
  A full or unreachable model gets a two-minute cooldown; once you have said a task may move off a model that is
  down, new tasks start on its listed next model during that time, still limited to the same two models.
- **A plan's usage limit holds a task, never fails it.** When a worker's CLI says its included usage is unavailable
  or its plan's limit is hit (session, weekly or a model's own), while its worker starts or mid-turn, the task waits
  on the login you chose, never another one or a key. Its row says `quota: waiting 42 min — resumes 2026-11-02 13:54`
  when the CLI named its reset, in your local time; where it named none, the first try comes after 15 seconds and the wait doubles up to
  5 minutes. Then the row says `quota wait ended — carrying on` and the same start or turn runs again; `/kill`
  ends the wait.
- **The native weekly heads-up keeps your answer through reset-time corrections and restarts.** Its saved week identity follows the nearest provider week; the meter and reopening time still show the latest reported reset.
- **Native workers ask Briefy before each command, file change and context tool.** Each one is checked against your
  never-rules, the task's Constraint files and Briefy's rule against moving the checkout's HEAD, and a refused one
  does not run; the model is told it was rejected and the turn goes on. A browser or device goal is a command, so it
  is checked the same way. Not checked per action: Codex's own web search, which runs on the vendor's side, and
  `view_image`, which only reads; sub-agents are switched off on this route, and typed input reaches no running
  command. A command's own child processes are not checked one by one, on any route.
- **Native workers check explicit standing action restrictions before each turn.** The current project's global,
  project and planned-work rules are read again on continuation and resume. A stored ask-first action rule holds the
  native session, because the route raises one permission card for its session and none per action. A deny rule
  does not hold it: each action is checked against it instead. Whole-session consent does not override the
  restriction. Ordinary sessions with advice, checks and supervisor preferences continue on the selected model and
  login. Missing task or policy state also
  prevents a new turn. Browser and device file requests start only after admission and recheck current policy
  before dispatch; already-dispatched browser or device work is not cancelled by this check. A policy refusal
  during startup retires the opened executor. The private executor also rechecks that policy after configuration
  preparation and immediately before forwarding each incoming protocol frame. A missing or failed policy reader
  refuses new frames. Revocation closes that connection and executor; later frames cannot revive it, and an
  expected policy refusal does not trigger a login repair or repeated-failure repair task. Normal teardown also
  stops accepting frames immediately. These frame checks do not classify shell commands (the per-action check above
  does), inspect effects within an already-forwarded frame, provide durable owner/stop ordering, or undo external
  effects already accepted.
  Already-running children remain subject to the existing process shutdown and jail. If the remote turn’s
  interruption cannot be confirmed, the existing native-owner safety halt still applies; remote completion and
  already-accepted effects remain unresolved. This is not comprehensive
  action supervision and does not extend enforcement to restrictions expressed only in task prose or implicit defaults.
- **Native shutdown reports unresolved closure to its caller.** Worker close and pool park reject when native
  thread retirement fails; worker park returns the same failure. Close also drains an already-pending thread
  open and its late cleanup before succeeding. Local executor cleanup still runs. A failed
  close does not prove remote work ended and must not authorize a successor.
- **Supervised native tasks keep one durable execution owner.** Claim and release commit with their events.
  Each assignment captures that run’s generation and rechecks it before native forwarding, browser/device
  dispatch and progress publication. Delayed predecessor writes cannot overwrite the successor, even when
  a worker id is reused. Native retirement includes confirmed thread/executor closure and the existing marked
  child-process cleanup; pending retirement is joined, while failed or unattempted retirement keeps the claim held.
  Native cleanup captures tracked processes and group members before closing the worker, then checks fresh
  absence after cleanup, including children that changed group or dropped their mark. An unreadable original
  snapshot still attempts close and containment but cannot release ownership. Native success waits for that
  retirement, then commits done and owner release in one transaction. Failed
  release publishes no done event. Held claims also keep their checkouts out of reclamation. The artifact and
  durable request are checked again before done; steering received during final retirement refuses that old
  completion and requires an ordinary resume. Native steering also revokes the old assignment’s future dispatch; continuation requires confirmed retirement.
  A crash-left claim is held for reconciliation rather than taken over on a timer or automatically resumed.
  The one exception is proven from its own record: at boot a claim under which no agent start was ever attempted (a task
  waiting for its plan window when the daemon died) is released, and its task resumes as any other. Every other such task
  is paused saying why; `/resume` answers the same and queues nothing, and `/kill` drops it with its work kept.
  To go on with a held one, file the work again in different words: the same words can be answered with the held task
  instead of a new one.
  CLI rooms are outside this supervised-task claim; other adapters retain their existing process-local admission.
  This does not implement spending reservations, remote duplicate prevention
  or reconciliation of already-accepted external effects.
- **Supervised native dispatch is bound to its first request.** The trusted renderer captures the
  durable request after startup metadata, before native session preparation. The executor checks that immutable
  basis before every forwarded frame; browser/device requests check it before dispatch. A changed or unreadable
  request permanently holds that worker, including later sends offering a new basis. Unchanged turns continue
  on the same assignment. Rotation from native waits for its existing native and local retirement proof
  and rechecks stop and owner authority before spawning its successor. Rotation into native from another route
  is explicitly held: non-native predecessors lack durable failed-retirement tracking in this path. This slice does not prove that an old
  API call had no remote effect. Each native leg gets a separate worker home
  and facts directory even when a worker id is reused; old files are retained under their original namespace. This slice does not automatically rebind a steered
  conversation: explicit continuation may require a fresh worker, with the selected CLI, model and login retained.
  Already dispatched actions are not cancelled or proven absent by these checks. CLI rooms keep their separate lifecycle.
- **Supervised native startup keeps durable assignment evidence.** Before native preparation, the captured
  task owner records startup intent and the immutable request fingerprint; before its first explicit turn it records the pinned route/version, canonical
  profile, worker/leg and private worker-home namespace, environment/thread and authenticated host-launch identity. Each host launch gets a new
  nonsecret UUID. This identifies Briefy’s launch receipt, not OS process birth or a vendor incarnation guarantee;
  recorded process ids and daemon birth remain observations. Legacy owners without that UUID refuse supervised
  task dispatch until explicitly reconciled, without automatically restarting or killing the existing owner.
  Unresolved evidence survives receipt-cache pruning. Closure is recorded only after this assignment’s existing
  native and verified local retirement succeeds; a missing observation or failed evidence write keeps ownership
  held. A crash gap, another server’s `notLoaded`, or a UUID alone never proves old work absent or authorizes
  takeover. CLI rooms retain their existing separate lifecycle.
- **Interrupted headless usage keeps a saved source turn.** Interrupted request IDs and booked counters commit with the ledger row. A late completed result deducts saved bookings for every consumed user message after reopening, including auxiliary model totals when a pre-interruption baseline is known. Batched results answer any send named in the consumed-message list; older producers still use the last-message ID. All batch members are settled together and fence later replays. Repeated results and late interrupted deliveries cannot charge that source turn again. Unknown cache evidence stays unknown. Older unlinked rows cannot be reconciled this way; results that report failure use the same accounting and saved settlement as successful ones. Their usage is booked before the error is reported; an unsolicited failed turn books usage without failing the active send. Within a running headless session, repeated result or source-turn IDs reuse the original usage event without changing cumulative baselines or the active turn. A legitimate clear with new source IDs still resets the counters. Reopened workers check saved result receipts and completed source turns before moving live usage baselines or consuming the active send. A receipt read failure stops that delivery before accounting changes. Old unlinked results remain unidentifiable; the original in-memory event cache is not reconstructed.
- **Received native worker usage keeps its source identity.** The canonical profile, thread and source turn
  survive event normalization. Received observations, compatible cumulative deltas and checkpoints commit
  together; duplicate delivery and reopening
  do not add another charge. One ledger row remains one source turn, including interrupted and late observations.
  Unmapped notices are retained without assigning them to the current worker. Missing resumed baselines,
  regressions, conflicting attribution and unknown cache counts remain visibly incomplete beside known totals;
  affected usage comparisons are unavailable. Storage failure interrupts the active native turn and leaves the
  observation retryable. Shutdown retries retained failed observations once without dispatching more work;
  persistent failure keeps park/close unresolved and prevents done publication. There is no vendor usage replay
  guarantee: lost telemetry and failed writes across a crash still need reconciliation. This covers the
  supervised native worker path, not front accounting, spending
  reservations, hard caps or complete remote billing reconciliation.
  The receipt and ledger writes use the existing synchronous store transaction so replay cannot commit a
  checkpoint without its charge, or charge without its checkpoint. Source-turn reconciliation is indexed;
  unresolved-issue reporting still enumerates matching evidence. This adds no measured latency guarantee.
- **User stops on supervised task workers survive restart.** Briefy saves the stop and its generation
  before cancelling a queued start or interrupting a worker. Queued admission, subsequent worker turns and native
  admission refuse stopped work; automatic retry and restart cannot clear it. A typed `/resume` or the board’s
  resume command clears only the stop generation it read. Earlier waiting attempts and old native connections
  remain refused after that resume. If the stop cannot be saved, that process holds new starts and reports the
  failure; restore storage and retry stop before resuming. An uncommitted stop cannot survive process loss. This does not undo already accepted
  external actions, establish general owner fencing or budget reservations, or extend these guarantees to
  resident CLI rooms and their separate close/reopen lifecycle.
- **A worker report keeps the request it ran against.** Supervised task turns capture the durable request
  fingerprint with the input handed over at dispatch. Changes covered by that fingerprint, including a changed
  task brief or durable steering, refuse stale acceptance and ask for a fresh leg;
  an update's saved report can skip that leg only when its captured request still matches. Legacy saved reports
  have no such proof and resume normally. Missing steering that exceeds the existing replay/privacy bounds is
  refused instead of being certified as a complete request. Steering is acknowledged only after its task event
  is saved; resume words and stop clearance commit together. These
  checks bind acceptance; they do not revoke tool actions already accepted or establish a spending limit.
- **An executor's end stays on its task.** When the jailed executor behind Briefy's own Codex login ends, its task
  row keeps how: exit code, signal, who closed it (`health-timeout`, `bridge-disconnected`, `lease-retired`, …, or
  `external` when the process ended on its own), which side closed its bridge first and with what code, and the last
  lines it wrote. The daemon log has the same line, and the task says `Executor ended · health-timeout · code null ·
  signal SIGKILL`. A task that fails on it keeps the old first line, `Briefy’s jailed Codex executor stopped`, with
  that evidence under it. Where the store cannot save it, the alert still reaches every open client.
- **Starts slow down, work never stops.** When a plan window's spend runs ahead of its clock, the machine's load is
  high, or its free memory is under 30%, fewer new workers start (never fewer than one). Briefy's own Codex login (the
  native session, off until you choose it) has two more limits, on a calm machine too. However high your worker limit
  is, a new start placed on that login waits while four tasks placed there are running:
  `slowed: codex-native login holds 4 sessions at once`. And each time the vendor closes the streams of two or more of
  its tasks within 2 seconds of each other, new starts there are held for 15 minutes to at most half your worker
  limit, rounded down, with every running worker counted; a second time within those minutes halves it again, never
  below one. A held row says
  `slowed: <why>` — `slowed: memory 12% free`. Load does not cut every adapter alike: once Briefy has measured an
  adapter's workers (its CPU watch reads each running task's processes every minute, keeping the most one was seen to
  spend), each start of that adapter books those cores against the worker cores the load leaves, so light workers keep
  their slots while a heavy kind waits — `slowed: CPU 4.0 cores a worker`. An adapter not measured yet still meets
  the load cap. Running workers and your answers are not held back. A plan's window slows only work placed on that
  plan: work moved to a billed key runs at your cap, held by the machine and the day's budget.
  Its sub-agents fan out under the cap their task met. A start that names no adapter meets every plan's window.
- **One task never takes the machine.** A running task whose processes hold `workerCores` (half the machine's cores
  unless you set it) at each of ten looks a minute apart is paused at its next checkpoint, and its row says what ran;
  `/resume` takes it up. Only processes over half a core count, so a long test run or build can be what pauses it. The
  watch itself stops no process, and that stays off until the owner says so; the pause ends what the worker left
  running, as `/pause` does, its files and branch kept. A task you drive yourself — a room, or a
  worker whose terminal you opened — is not paused. A pause refused while its tester writes is said once and asked
  again at the next looks, ten in all. These worker readings do not feed start admission.
- **A worker limit you say in chat holds.** *Run at most 2 workers globally and at most 2 workers in this repo* is
  kept as a rule and caps new starts from the next one, across restarts too. A rule kept for one repo sets the count
  for all, higher or lower, only where your own words say the number is for every repo: *globally*, as above, *in
  total*, *overall* or *across all repos*. The newest rule for every repo wins, never past what this machine holds.
  Any other rule kept for one repo never raises that count: *workers 2, here 2* may lower it, and a plain *run at most
  2 workers* counts for that repo alone. A line that means a limit but does not read as one is refused out loud, not
  kept as advice.
- **The queue goes by need.** Of the waiting tasks that can start now, a freed slot goes first to one you put ahead
  with `/first`, then to a fix for a red main or planned work's branch, then to a review or a review's fix, filed
  as its own task or sent back into the task's own session, then to build work.
  Waiting moves a task up: for every four slots that went past it to a better rank while it could have started, it
  climbs one rank, as far as a repair's and never to `/first`. So repairs and reviews, by rank alone, delay build work
  but never hold it back for ever: a task that has climbed goes before newer work of its repo in that rank. Its row
  keeps its own rank's name, and its place counts the climb. The count starts again when the daemon restarts. A
  repair's queued row says
  `fixes a red branch`. A queued row names its rank, and its place counts
  every better rank ahead of it: `queued · review · 2nd for a slot · 1 of 1 running`. `/pause g3` holds **Improve checkout** (g3) and its
  queued tasks where they stand, with a notice naming **Improve checkout** as paused, while other work takes the slots, until `/resume g3`.
  You can pause planned work before it has tasks. A plan that arrives during the pause stays saved until you resume;
  it does not start tasks, even on full-auto. The hold survives a daemon restart.
- **The queue has a bound.** At most 200 starts wait for a slot at once, across every repo; `queued` in the
  `limits` of `~/.briefy/config.json` changes it from the next start (200 is a guess, not a measured depth). A new
  build start past it ends failed with `the slot queue is full: task #7 was not queued behind 200 starts already
  waiting…`, and `/resume 7` starts it again once some have started. Work you put first, a repair, a review or its
  fix, a task resumed from its checkpoint and a wait carried over a restart always queue (except a carried review of
  a branch that names no task, which counts as new work), and nothing already waiting is turned out. Stopping,
  steering and `/status` never wait in this queue.
- **Heavy checks wait for room.** Repo hosts share the daemon's machine-wide check queue. It runs a fixed number of
  heavy checks at once: one lane for every two CPU cores beyond the one Briefy keeps for itself, never fewer than
  one. A new heavy check waits for a free lane; running checks continue. The load average does not hold a check. During
  verification, a task with a queued check says `checks waiting for room in the machine’s check queue`; a free lane
  says nothing, and the message clears after that task's last parallel wait ends. Waiting uses none of the check's
  execution timeout or its remaining related-pass budget. This queues checks; your answers do not wait on machine
  load. Workers' own test-run load constraints remain worker instructions.
- **Timed-out cases get a run alone.** When a completed verification batch names only
  test-case timeouts, those cases run alone directly, without repeating the batch. Every named failing file gets
  its isolated runs, one after another, even when more than 20 files failed. A declared scoped runner keeps isolation from selecting nearby files
  again; Vitest and Jest use the full case name as a literal filter when available. Only timeout failures that all
  pass alone recover as a `load, not the change` warning, retaining the red-run counts and last red evidence in
  scoped and related passes. Other named failures get a confirmation run and isolation; an assertion keeps the check
  red even if every isolated run passes, including a file with both an assertion and a timeout. For a worker's task
  that red is not the last word: the trace below starts by running each failing file alone once more, in a fresh
  checkout of the task's own commit, and a file whose tests pass there counts as load, an assertion too. When the
  trace clears every failing file and no other check is red, the task finishes and says, for example,
  `accepted over red checks: test — the throw-probe: accepted as load: src/cart.test.ts green alone, 7 passed`.
  Full-auto does not merge work on such a finish; it waits for your `/merge` or `/drop`. In a session you `/drive`
  there is no such second look: `/done` is refused while the check is red. A failure alone, a run
  with no tests, or missing isolation evidence cannot establish timeout recovery. A whole-check execution timeout
  is not retried through this recovery path; existing base-red attribution still applies.
- **A test already red on the base is traced.** A failing test file that runs the task's
  changed code also runs alone on the task's base commit. Red there too, with every case that fails with the change failing there as
  well (by file and full case name), it is a red that was already there: unrelated, both case lists kept. A new
  failing case is attributed to the change; failing cases the run does not name leave it unresolved.
  A test file the task itself changed is the task's own only by the cases it wrote. A failing case that reads the
  same on the base as with the change runs on the base too, once, and counts as already red only when it fails there
  under the same full name with the same first error line. A case the task added or edited stays the task's,
  whatever the base says of that name, and so does every case of a file the base does not have.
  With the dial at full-auto, in a repo that publishes (its `origin` is on GitHub, `gh` is signed in, and no rule of
  yours refuses a push), files proven already red on the base get their own fix, started from that base, even when
  other files introduce regressions. On any other dial, or in a repo that does not publish, no new fix is filed and
  the task only says the red, for example
  `feat/cart is red at 1a2b3c4d before this change: src/cart.test.ts — /pr of a fix, or full-auto heals it`; on
  full-auto in a repo that does not publish, that line ends
  `/pr of a fix: this repo does not publish, so nothing heals it on its own`. When Briefy checks a new tip of main, a
  check that ran out of time twice and printed no failure is neither red nor green: Briefy says so, files nothing for
  it and leaves it to the next tip. No dial files a fix for a red whose
  output says the sandbox refused it, or a tool or service it needs is not there; the task calls that an environment
  limit to check on the host. Nor is a new one filed for a red whose latest fix on that branch failed, while its
  failing cases, first error and file have not changed since. A repo files at most four fixes of red branches in any
  24 hours; past them, Briefy files none and says of each red, once, that it needs you. The worker retry carries only the regressions and their
  original diagnostics;
  the task keeps the evidence and repair links for the old failures separately. Naming a file in the task's
  brief does not by itself make its failure the worker's to fix. The alert and repair
  brief name the branch that is red — `Fix feat/cart: it is red at 1a2b3c4d …` for **Improve checkout** on `feat/cart`. The repair
  gets priority for a red branch and lands where the task lands, using its planned work's branch if no destination is saved
  on the task. If Briefy cannot determine a repair's destination, the task says `cannot file heal: <reason>`
  and no repair is filed. The task's row names a filed repair first, for example: `accepted over red checks: test — the throw-probe: Repair cart tests (#12) heals
  src/cart.test.ts: red on the base 1a2b3c4d too, no new failing case — …`. A matching unfinished fix is reused
  across affected files, whichever task or watch found it. Verification, branch watches, PR repair and automatic
  root-cause filing share that decision, so repeated observations and restarts do not file another repair for the
  same incident. Independent failures in the same run still get their own fixes.
  A failure proven to have begun on the work's own branch
  follows its tasks' ownership instead, as below.
- **A refused worker route holds its tasks together.** A sign-in or usage refusal pauses the affected tasks on
  their selected login and billing route, with one shared card for the incident. **Check again** rechecks the
  diagnostic; settings changes and recovered usage also trigger a recheck. Tasks resume when their route is ready.
  The holds and shared card survive daemon restarts. **Keep paused**, an explicit task pause and a paused goal
  remain under your control; recovery does not override them. Failed diagnostics and failed resumes show their
  reason on the task.
- **A recheck that cannot run says so.** If packages, permissions or setup prevent Briefy
  from rechecking a failing test, the task keeps `could not check` and the reason. That missing recheck holds the task
  even when every other check passes: it ends `held: test unresolved — …`. Where you can be asked, a card comes up
  first: **retry** sends the work back within its correction limit, while **accept**, or no answer, still ends held.
  If something else is red too, that can still go back to the worker, but accepting it does not lift the hold.
- **Tests that cannot start are compared with the base.** With own calls on (the default), a test check
  that fails while starting — a setup error, a missing package or module, a runner refused permission — runs again
  on the task's branch and base, even when no failing file is named. The same startup error on both is not the change's: the check
  stays red but does not hold the task by itself, the remaining checks decide it, and the done card says `tests could
  not start here: <error>`. If tests start on the base but not with the change, the worker gets one startup retry
  within its normal budget, with `tests started on the base 1a2b3c4d, but could not start with the change: <error>`;
  still failing after that, it is held as `held: test unresolved — …`.
- **Progress checks confirm a red.** The check a task's row runs as the worker writes reruns named failing files
  alone before a red counts toward a streak. A streak (green once, then red for three runs) is a note on the task's
  row and nothing more: it never interrupts the worker or stops the task, since a change half made across files is
  red along the way. A check still red when the worker reports is the verifier's to send back. It never runs — or
  keeps a run — while a call the worker made is still open; it runs again once that call returns.
- **A repo nobody uses lets go of its memory.** An attached repo with no client in it, no planned work or worker running, no
  task waiting for a slot and no schedule due within the wait is released after 15 minutes: its chat session finishes
  its turn and stops, and `daemon.log` says *stopping its attachment until it is attached again*. The next attach, or
  the next call naming that folder, boots it again. A client leaving the repo, or work starting or ending in it,
  starts its 15 minutes over.
- **Fresh context by default.** At 60% of a model's window — and never past 200k tokens — a worker
  saves a checkpoint and a fresh session takes it up from a handoff. The context is the worker's own last request; a
  sub-agent's tokens are booked to the task but never count toward it. The handoff fits in 1,500 tokens and keeps
  the places the last leg found as `file:line — claim`, cut only after what is already in git, so the next leg
  does not read its way back to them. The turns that ask for the checkpoint count once toward the leg's and the
  task's token limits, and a limit they cross stops the task as the leg's own would.
- **A silent start has a deadline.** Any activity from the worker at the start of a turn,
  including thinking, ends the startup wait; a card waiting on you holds its clock. With no activity for five
  minutes, Briefy interrupts the turn and reports the last observed startup stage, where available, without claiming a cause.
  Before the task has done work, its available routes get an initial silent attempt and at most one durable startup correction. After two, the failure
  says `startup recovery stopped after two silent attempts`; if the routes run out, it stops sooner. The task then stays held;
  ordinary `/resume` does not create a fresh allowance or replay a correction whose outcome is unknown, so its row and
  the resume door say to ask for the work again, which files it as a new task.
  A task that has already done work keeps its checkout for recovery,
  including when the turn asking for a checkpoint never starts.
- **A stalled turn keeps its work.** After a turn's first activity, its clock counts silence, not its age:
  a tool call still running or a card waiting on you holds it. A turn whose first 5 minutes bring only the
  vendor's retries, or a later silence of 15 minutes, says so on its row —
  `vendor: waiting for <model> — <why>; resumes from its checkout in a fresh session`.
  After 15 minutes of silence the session is not asked for a checkpoint it cannot write:
  a fresh session takes the task up from its worktree's diff and commits. That hand-over is not counted as a leg.
- **Front input is saved before dispatch.** Named requests, unnamed inputs and direct `front.run` calls use
  one durable intake boundary. An unnamed call receives one UUID; an existing named request joins or replays
  its original result, and a request interrupted before answering is not dispatched again. Existing replay
  compares the input words; callers changing task/chat intent, context or other options must use a new request ID. Failed reads,
  insertion, readback or commit start no front model or tool call. Pending and cut-filed identities survive
  answered-history pruning, including future-clock rows. This records intake, not per-call usage settlement,
  child-task accounting, spend reservations or a strict spend cap. Internal background calls are separate.
- **Observable model invocations have durable accounting identities.** Front chat rounds, fallback calls,
  sealed asides and compaction save a UUID intent before `Provider.stream`. Usage observations are saved before
  their event is forwarded, independently of the caller's success, error, cancellation or session-close result.
  Exact repeated observations do not add another charge; conflicting observations hold accounting unresolved.
  Missing totals, unfinished streams and unknown retry coverage stay incomplete across restart and time windows.
  Known partial counts are retained without claiming the unknown remainder is zero. Existing aggregate front
  ledger writes are replaced by these per-invocation writes.
  An OpenAI invocation records single-fetch coverage only when its unchanged SDK transport saw one fetch and no
  redirect; retries and redirects retain unknown aggregate coverage. Hidden vendor attempts remain unknown.
  This is not a universal physical-request count or a native spend cap.
- **Goal requirements survive summaries.** Workers and reviewers receive the stored goal line and full current
  owner words with the exact original request reference. Goal judgment also reads original task filing events,
  including removed and carried parts, rather than treating a shortened replacement plan as the request.
  Owner steering changes the requirements; removing a task records its disposition without claiming its work
  was delivered. Missing legacy originals are disclosed, unreadable or replaced bound references hold, and
  input overflow holds instead of dropping protected goal words. The completion basis includes these references
  and filing records; older goal completion proofs require a fresh judgment. This does not establish semantic
  coverage of every requirement, or prevent a model from misjudging the supplied evidence.
- **Accounting parents persist with work.** Direct front inputs and stateless tool calls carry their durable
  request into task/goal filing; goal planning, compiler calls and existing review bills resolve that parent.
  The parent is bound atomically and cannot be replaced when work resumes. Legacy work receives one explicitly
  labeled accounting root, with its original front request unknown; historical usage is not reassigned.
  Worker supervision captures the parent and creation stamp before preparing a model call, then rechecks them
  before dispatch. Goal planner/judge short jobs bind that parent with their own row; replacements and restarts
  preserve it. Child publication and execution wait for the outermost commit; rollback starts neither and resolves
  the waiting caller with an error. Task-less eager spec drafts and managed provider callbacks still need original
  parent propagation; direct background entries remain explicitly legacy/unattributed. They never borrow a mutable
  current turn. These remaining callers do not establish full original-parent coverage.
- **Worker admission requires readable spend evidence.** Unreadable usage, invalid counters or unresolved source
  identity holds new worker turns and resumes. Missing native usage or an unproven resumed-turn boundary stays
  unknown and keeps its reserved tokens charged to the request; the next leg may use the remaining allowance.
  A real request limit still stops new work on every dial. A reviewer refused by spend ends the review with its
  reason on the task row, without a fallback session or an endless wait; temporary route-capacity waits remain.
  Spend is checked again after a queued worker gets capacity, before acquiring its
  worker, and immediately before sending a turn. Known native input with unknown cache subdivision is counted
  without a cache discount. Billed worker turns also acquire a positive durable token reservation bound to their
  exact dispatch, worker and request. Unresolved reservations remain held across restarts and day boundaries.
  Recovery never refunds from a missing local worker, elapsed time or stream EOF. Raw OpenAI settlement requires
  the installed producer to close, every exact invocation to persist terminal usage and consumer closure, and
  explicit single observed SDK fetch coverage with no redirect. Hidden or repeated transport attempts and missing
  usage keep a key worker's claim held; a CLI turn's claim closes on the usage it booked, or as unknown and still
  counted. For a CLI turn this is advisory admission, not a finite per-action cap, and none of it is a statement of all
  remote billing. Key and local model calls, chat replies and Briefy's own side calls each reserve their most tokens
  before they are sent, and one its request cannot hold is not sent; already accepted work can remain in flight.
- **Correction limits belong to the original task.** Verifier retries, report/headline rewrites, tester disputes,
  proven startup repairs and silent-start recovery keep durable counters across resume, restart and model rotation.
  Corrections consume their existing allowance before dispatch; changing requirements does not reset the counters.
  A live supervised run may continue its committed correction. After an orderly end (an update, a restart, your pause
  or its goal's, an allowance hold) with no native owner left, the next run takes over that same charged correction,
  charging nothing again, and its worker is told again what that correction said; one whose words no record keeps
  stays held. A report whose checks an update cut is checked first. Any other fresh runner cannot replay
  an issued grant: unknown correction outcomes stay held. A task that ended waiting on your word (its checks held or
  refused its report, or it named a conflict nobody settled) goes on with `/resume N <what holds>`: your words, or its
  goal's settlement, count as one correction while one is left, and its worker is told them once, even when a restart
  pauses it before the worker starts; a bare resume or Briefy's own words never settle it. Every other held task says
  `nothing can carry it on from where it stopped`: ask for the work again, and it is filed as a new task. Every door
  says so before a resume starts, and a goal waiting on such a step names `/remove N` (or `/kill N` for a paused one)
  to go on without it. Timeouts remain unresolved checks, not code
  defects, while an owner-requested recheck still spends retry allowance. A failed pre-dispatch marker starts no
  worker turn; a failed later counter write retains the original attempt marker across restart. Normal logical
  checkpoint/finish clears only that marker, never remote ownership, spending holds or historical counters.
  Tasks predating these records have unknown historical usage: ordinary work may continue, but automatic
  corrections cannot assume a fresh allowance. This does not implement automatic reconciliation of unknown work.
- **A task's budget holds for its whole life.** A task's 3M weighted tokens count every run it has had:
  a resume, a restart, a fresh session or a move to another worker carries on from what it spent, never from zero.
  The board's inspector shows the spend as its Budget once a leg has spent: `1.2M of 3M tokens`. A task also has
  a 12-leg cap. Two legs short of either cap, or on its first turn back if it resumes that near, the worker is told to
  save what it has on disk and end there: unless it reports done on that turn, the task stops as `handed on near its
  task cap`. It keeps its commits, and Briefy files what is left as fresh tasks: smaller ones for planned work, one for
  a lone task, which it also starts. Down one chain that happens twice at most, and then planned work waits on the task. Nothing resumes a task over its budget by itself: not a stall, a restart or the queue,
  and its row says why. Resuming **Update slug handling** (#1) with `/resume 1` names
  the task carrying it on, or offers `/plan` to split the rest where there is none.
- **Planned work with nothing left but paused tasks waits on them.** When every task it has left is paused, or queued
  behind one that is, the planned work waits: its row and one notice name each paused task, why it is paused, and the
  `/resume`, or the open card, that lifts it. Until then it is not judged and its docs are not written, its spending
  limit is not asked, and it does not hold the machine awake. Resuming, answering or stopping any task it names
  carries it on. No clock does, and no restart: a restart says nothing again. Tasks paused for an update go on by
  themselves in the next daemon, and planned work you paused yourself waits for your own `/resume`.
- **A resumed task reopens its own session.** When a task stops short of its end (paused for an update or by you,
  or stopped), its row keeps where its worker's session is. The next `/resume`, or the daemon after an update,
  copies that transcript into the new worker's home and starts the worker CLI on it in the same checkout. The
  session is told why it stopped and what to do now. Planners and reviewers also receive their full saved request,
  checkpoint and your steering, even when reopening a session. A shortened continuation needs saved evidence
  of the request actually delivered to that same session; missing evidence sends the current full request.
- **A paused task gives its checkout back after a week untouched.** A task paused for 7 days with nothing changed on
  its row, and no run of it under way, loses its checkout on the next sweep (when the repo attaches, and when work
  merges). Its branch stays at the last commit, and `/resume` cuts a checkout from that branch again. A checkout
  holding uncommitted work is never removed. Rooms keep their checkouts as before.
  Reopening needs the same CLI that
  wrote the session, one whose sessions Briefy can reopen (both Codex routes and the other vendor's CLI), and the same checkout.
  The context must also be under the 60% / 200k line above; anything else starts a fresh session
  from the checkpoint. The worker's start line says `reopened its session`, or `fresh session:` and why.
- **The chat keeps a ledger.** After every turn, each folder's conversation keeps what it decided: your decisions and
  answers in your own words, the facts you stated, what Briefy said it would do (open until it is done or dropped), each
  with its date and turn, and an item a later one replaced marked as superseded by it. Card answers, commands that act,
  filed tasks and already planned work cost no call; with own calls on (the default) the chat model records a chat line's
  items in its own turn, and with them off the line gets one call on the cheapest model. Either way a fixed daily budget
  holds, and only words found as you said them are kept. Nothing in it becomes a rule. `/ledger` shows it.
- **A restart keeps what was said.** A new chat thread is handed the open ledger first — each item dated, and a
  decision that replaced another names the old words and their date — then the newest turns whole, inside 8k tokens
  (the ledger takes at most half). The chat says so in one line: `new thread · the old one held 121k · carried 7
  decisions, 2 open asks, the last 6 turns`. Asked what was said, the chat recalls every word said in this repo's
  chat, by words or by date, and quotes it with its date and turn.
- **Memory is SQLite with full-text search**, one file, one writer (the curator). It keeps where every fact came from.
  The task store maintains board rows, repository counts and placement outcomes as tasks are written, moved or
  removed, so reading them does not rescan historical task bodies. It rebuilds that state when the store opens,
  reading bodies one at a time by task key. Retained rows keep a brief's first line, at most 200 characters;
  summaries, last actions, check excerpts and waiting lists up to 4,096 characters each, and other strings up to 200.
  Full task text stays in SQLite. Reading an omitted or longer field loads the full row through one indexed task-key
  read, done again for the next such field. The board uses the retained title and report-presence flag; full reports are read separately
  when asked for.
- **Instructions stay with their work.** An instruction or reference kept for particular planned work reaches its
  plan, implement, fix and review tasks in the same repo, regardless of their wording. Briefy uses the task's stored
  membership in that work to choose these instructions. Keeping the same words for other planned work preserves each scope;
  instructions kept without that scope continue to be recalled by topic.
  A task receives up to three lessons matching its work. Popularity alone does not select a lesson; when none match,
  the brief carries no past lessons. Worker lessons remain **unverified candidates**, not instructions. A passing
  check proves its recorded artifact/check outcome, not a lesson's explanation or semantic truth. A candidate can
  be shown as uncertain context only while its original task creation, completion receipt, request, report and
  scanned repository context still match; missing or unreadable evidence withholds it. A later passing rerun
  cannot refresh an old candidate. Cached specs recheck known worker-memory citations too; ambiguous legacy citations
  are labelled unverified with provenance unavailable. Owner-authored and nonmemory notes stay intact. Its situation
  and conditions for reuse must be checked against current evidence.
  Repeated wording, even in another project, is not independent corroboration: candidates stay repo-local and no
  automatic cross-project promotion occurs. Worker decisions stay stored and readable, off the settled project
  card; owner-authored instructions and decisions retain their existing authority. Automatic PR fixes likewise
  keep inferred lessons as worker candidates, not owner rules or new gate commands. A non-automatic standing-rule
  or command change requires an actual owner answer. Per-lesson semantic endorsement, independent accepted
  compatible bases and comparative learning evaluation remain future work; this is not a claim of verified learning.
- **A default-loop brief says where the worker runs.** The daemon reads its host's OS and shell and the jail the worker was given —
  BSD or GNU tools, zsh's globs, the network the jail lets out — and the brief says so, never assumed. A jailed worker
  is told to keep its `BRIEFY_JAILED` mark, to report a check the jail cannot run as host-only rather than rewrite what
  it expects, and, on macOS, that the jail refuses a sandbox started inside it. The same brief carries the habits
  reviews kept asking for: rerun a red under load in isolation rather than rerun the suite; default-loop verification
  recovers timeouts only when they pass alone, while assertions still block; look at the code, the log and the card
  before asking; run a command you add, once, and quote it; no assertion that could not fail; and save each finished part
  to disk before a slow step. Briefy makes the commit when the worker reports. The tester's and a dispute's briefs carry them too.
- **Owner words have a finite budget.** The words you gave planned work, its settled decisions included, travel
  whole in a worker's brief; where they do not fit its budget, the brief is refused and that turn does not start. What
  you said to one task (card answers, `/tell` and `/resume` words) is repeated in later briefs as its newest six lines,
  each cut to 240 characters.
- **A brief is signed** by a key that never leaves your machine, so a worker cannot claim it answered a different one.
- **Every feature has a key or a command**, and every daemon method is in [docs/sdk.md](docs/sdk.md): unit tests keep
  the live methods, terminal paths, command and key registries, and SDK tables in step.

</details>

A new clean code-review verdict requires one positive behavioural check supplied in the verdict’s own reviewer session, in the report’s `review_check` field beside `findings`. Briefy saves and runs that source in the existing isolated scratch checkout; it opens no separate check-writer session. The reviewer aims at an input the worker did not test, in the form callers really send it, and never writes into the reviewed checkout. Older check JSON in notes, summary or earlier messages from that same reviewer is also read. A clearing code verdict with no check and no stated reason gets one follow-up in that same reviewer session. A second omission holds the verdict on the row; neither a restart nor a replacement task for that same saved review request replenishes the follow-up. Stopping review releases both fresh reviewer waits and waits rejoined after recovery. The reviewer can return `review_check: {"reason":"why no check can run"}` instead of source, which holds the code verdict with that reason and buys no follow-up. A malformed check holds the verdict with the invalid or missing key named. Must-fix findings do not buy a missing-check follow-up. An unloaded check also holds the verdict without a crash. A check that runs and fails becomes one must-fix, with its source and output sent back into the same worker session. The receipt binds the captured task request, creation, reviewed head and reviewer identity; steering or a changed head requires another review. Admission requires recorded test-case execution for the exact new check file and a nonempty runner test count. Unsupported runners or plain scripts without that evidence stay unknown and hold; syntax checks, echoed file names and an empty suite do not certify execution. This establishes observed runner execution, not semantic completeness: a passing generated check can still miss a defect. Prose-only changes do not buy this extra execution. Historical clean verdicts remain history. Default-loop code review reuse and automatic delivery hold until a current executed-check receipt exists; no historical proof is reconstructed. Prose bypass uses the actual full changed-path list, and an unsettled recheck cannot publish a new zero-blocking clearance. Captured review inputs also bind the active goal-scoped decision ledger and the original base commit. Every new verdict, including batches, fix rechecks and recovery, recomputes deterministic decision citations over that base and the exact reviewed head; a missing ledger, failed diff read or changed decision basis holds publication. Older input receipts without this basis need a fresh review.

Request diagnostics accompany `/failures days`. The denominator is unique retained original front requests currently bound to work in this repository, using the existing request reference and creation time. It excludes chat-only requests, deleted work with no remaining binding, and legacy/unbound work; it is not a lifetime request success rate. Failure, correction and owner-needed observations overlap. Owner-needed counts only observed waiting review holds, not all owner interventions. Failed goal settlement or planning events count alongside task failures; a completed crew alone does not establish goal success. A waiting review decision establishes a review hold; a retry grant records a correction only after its durable charge. Labels use a fixed MAST-derived vocabulary. Verification labels identify an observed failed-check correction, not a human-validated root cause; other runtime failures remain unknown. Sampled independent human agreement is still required before treating these labels as validated.

False completion and semantic outcomes remain unassessed: green checks, done rows, owner acceptance and reversals do not establish whether the original outcome was delivered. Missing annotations, uncertain correction history, truncated reads and read errors are displayed explicitly rather than reported as complete zeros. Diagnostic write failures never replenish allowance or turn a spent grant into a caller failure. Diagnostics retain the original request identity, task incarnation and concrete source event; they introduce no new execution or permission authority.

Headless request receipts commit with interrupted and completed usage bookings. A reopened worker suppresses
already-booked request observations before changing its active usage, model or context. Source-session identity
keeps an equally named request in another session separate. Receipt failures roll back the booking together;
old rows without request identities remain unidentifiable rather than acquiring invented source evidence.

- **The hidden-edit guard works at any repo size.** The verifier lists the index to find files marked skip-worktree or assume-unchanged. The process thread keeps only those marked records, so a repository of millions of files does not cross to the daemon. A listing that cannot be read fails the `committed` check with its reason; it is never read as a clean tree.
