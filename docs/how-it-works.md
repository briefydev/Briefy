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
on your API key, which is paid per call. … Start it?" (start / not yet), and says that the done-when and limits on it are
the chat's words, not yours; the row says it waits for your start. `^Z`
takes back the last line you sent in one confirm that names it: every task it filed stops, and no later `^Z` restarts
them. After `/kill 3` on one of them, `^Z` takes that line back too; `/resume 3` starts it again. The confirm comes down when your next line arrives, and if anything newer happened before you answer, nothing is
taken back and it says so. Files the chat changed itself in one turn go back together too: one `^Z`, one confirm that
counts and names them, each as the turn found it, and a file the turn made is removed. A file whose kept copy is gone
is named with why, and the rest still go back. A review changes nothing, so `^Z` passes over one, a task's review that lands in the
middle of a turn included, to what came before it. It passes over what Briefy did by itself too, such as a note it
dropped while keeping its own notes after a merge, and over a merge that landed nothing. It restarts a task only where
you stopped that task yourself: a stop Briefy made, one `^Z` made, a task stopped with its goal, and a stop the task has
since come back from are passed over. `/kill g4` is one step: `^Z` names the goal once, as nothing brings a dropped goal
back (neither `/resume g4` nor `/resume` of one of its tasks), says which step the next `^Z` reaches, and never restarts
one of its tasks alone. A fork from the timeline is a line you sent, taken back as one. A step `^Z` took back is not
offered again, whatever the call answered; one it refused stays, with the refusal saying what to change first.

A goal's merge Briefy made is taken back as a task's is: one confirm that names the goal and how many of its tasks went
with it, a revert commit on top of the branch it landed on, nothing rewritten and nothing pushed. The goal is done again,
back under needs you, and so are the tasks its landing moved, their branches back in your list; a task that merged again by itself since keeps its merge,
and the undo is refused, as the goal no longer stands as it was checked. Nothing lands or publishes it again unasked:
`/merge` does. A refusal says why and the `git revert` that takes it back by hand. A goal merged through its pull
request, or with no commit Briefy made, is named with why, and `^Z` goes no further; one that landed nothing is no step.
A review changes nothing, so reviewing a goal or its tasks, before it lands or after, never stops its `/pr` or its
undo; a fix filed on it is a change, and does.

`^Z` on a merge treats your checkout as `/merge` does: a change the step does not write, tracked or not, stays as it is
and is named on its line, with you there or not. Only a change it would land on is named on a card that offers commit,
stash or cancel, and commit or stash takes only those paths, leaving the rest of what you changed or staged as it was. An
undo commits its revert on top of what is staged, so for `^Z` anything staged is in the way too. A merge, revert or other
git operation of yours in progress is named with git's own ways to end it, with nothing committed or stashed. A full-auto
merge held by one waits, and is made again once it ends. The card is about the branch you stand on when it is asked, and
the branch is read again between your answer and the commit or stash: switch branch while it is open, and nothing is
committed, stashed, merged or undone, and its line names both branches and the way back.

## Merges and conflicts

Stopping Briefy never leaves a merge or an undo half saved. Once a repo stops, no merge or `^Z` starts there, and the
stop waits for one that has already moved a branch until its row says so. Where Briefy ends there anyway, by a kill or a
crash, git keeps a note of it under `refs/briefy/moving/`, and the next start finishes it. A merge whose commit is in
the work's landing branch, and none of what it brought reverted since, is marked merged with that commit, whatever was
changed there after it and whether or not the work's branch is still there; one into any other branch is let go, as
work merged there by hand is. A merge cut while git was writing its files into your checkout, before your branch moved,
is finished where the checkout is still on that branch at the commit the merge began from, the work has not changed
since and no worker is on it: each file is checked against what the merge brings, as git itself would check it out, and
git then finishes the fast-forward. Where some file is proven the merge's but another is missing, empty, staged or holds
something else, or your checkout has a git operation in progress or a held `index.lock`, nothing is written: the start
names those files with the `git stash push` that puts them back and keeps what was in them, and `/merge` of that work
finishes it once they are back. Where no file is proven the merge's, what differs may be your own change: the start says
so once, and `/merge` treats it as any change in your checkout. An undo whose
revert commits all stand, one after another, is saved. Anything else changes nothing. An undo cut between its reverts says how many are in and gives the `git revert` for the rest; the
start after that saves it.

Work you merge yourself, by hand or with the chat's own git, is marked merged after the next turn. No check runs on
such a merge, so where the task's newest verdict holds it, the merged line carries that verdict's words as a note:
`task #3 merged · note: accepted over red checks: test`. Work whose commits are not there counts once every file it
changed, deletions included, reads in its landing branch exactly as on its own branch: a squash by hand, or a merge you
undid and then put back. The note then says `squashed or put back by hand`, and no second merge is made. Briefy closes
a task when its work reaches the branch it lands on. If you merged it into another branch, `/into 3 release` makes that
its landing branch and `/merge 3` then marks it merged, keeping its branch and giving back its checkout as after any
merge.

Planned work's tasks collect on its branch and wait for its checks before publishing as one pull request,
with the merge queue on or off. For **Improve uploads** (g1), `/pr 3` is refused if **Add rate limiting** (#3)
belongs to that work; the reply names `/pr g1` for **Improve uploads** instead.
Repeated or overlapping requests for the same work update its existing pull request.
PR creation and updates read git and GitHub afresh each time; nothing is saved before the push to be settled later.
The task proof is read through its full hash/schema/revision/request/report/worker validation; planned work uses
its checked goal-completion proof and current crew/request. The newest goal outcome is read by goal ID; releasing
a completed checkout preserves its recorded delivery request and still requires its exact checked commit. Missing legacy evidence is unknown, not permission to
publish: verify the work again first (`/resume <task>`, then `/pr <task>` for a standalone task). Accepted
red or ungated task work can still be published, with that disposition stated in the PR body;
neither is described as passing verification. The body says the owner accepted a red check only where their own
answer on its card is recorded, and otherwise that Briefy did and by which rule, or that who accepted is not recorded. Goals require their recorded checked branch outcome.
A push names the verified SHA, not a mutable local branch, and runs the repository's own pre-push hook. It is safe to
repeat: the same commit changes nothing. Then GitHub is asked for an open PR of that branch: one into the same base is
adopted, one into another base is named and left, and with none a PR is made. A lost reply is settled the same way, by
asking GitHub what stands. So a refused push, a lost reply or a restart in the middle leaves nothing to clear: the next
`/pr` goes through the same steps. A restart that cut a first `/pr` short says so on the task's row; on full-auto it is
taken up by itself. An update first checks that the PR on GitHub is open and has the kept repository, number and refs;
a push git calls not a fast-forward is refused in git's words, so another person's commits are never overwritten. Where
only the PR's text could not be written, the push stands and the reply says so.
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

Credential-bearing or ambiguous targets are refused. The [documented GitHub update endpoint](https://docs.github.com/en/rest/pulls/pulls#update-a-pull-request)
has no conditional body edit, so a body edited by someone else at the same moment can be overwritten.
A GitHub merge is sent only while the work's completion proof still matches its request and head, read again right
before it is sent. A mark on the PR's row commits before `gh pr merge`, whose `--match-head-commit` names that head. A successful command may only enqueue a merge; the board says
merged only after authoritative REST readback identifies the exact repository, PR, refs and head as merged with
a valid merge SHA. The PR, its work and the goal's carried tasks commit together.
A timeout, lost reply or queue admission is said once and read back, after a restart too, for ten minutes before the PR
is handled as any other open one. A merge GitHub itself refuses — a conflict, a base that moved, a policy — with
the PR read back open at the same head did not happen: the row says GitHub's own words, the PR is read and repaired as
before, and another merge is planned, with its checks, only once the base has moved. A PR closed meanwhile is recorded
closed. While the repo has a CI (workflow files on the base, or a check on any PR watched here), a head no check ran on
is waited for up to five minutes and then said to wait; it is never merged on, or called green on, silence. The PR is
read once more right before a merge is sent. A merged PR, by Briefy or by anyone, is always recorded; its work is marked
merged only where GitHub merged the head Briefy pushed and the work has not changed since. A composed repair commit needs its own complete
matching evidence before unattended merge;
CI green or an earlier fix's completion alone cannot certify another commit. Reverify that artifact first.
An allowed GitHub merge also captures the jail state and automation dial. The trusted dispatcher rechecks that
basis after awaited checks and remote reads, immediately before starting the merge; a changed or unreadable basis
holds the action. Recording an already observed remote merge remains independent of local checkout synchronization.
That separate follow-up rechecks the same basis before each fetch or merge mutation, including after intervening
awaits. A moved dial or a jail-off state leaves an explicit local-sync hold while preserving the remote merged fact.
It does not raise a new approval card for the follow-up.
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
Repeated red PR checks get up to the review loop's three repair rounds, carrying prior commits, diff summaries and
fresh job logs. Still red after the last one, the PR stops and is yours: its row says which checks fail and after how
many repairs, and so does a comment on the PR. A repair that cannot be filed, or whose earlier fixes cannot be read,
says why on the PR's row.
A red CI check stays red whatever step failed: Briefy files its fix, posts nothing about an outage and reruns nothing, and the fix's line offers the run's `gh run rerun <id> --failed` for a cause outside the code only you can tell.
CI failure evidence stays separate from local-check `tail` evidence so fixes still teach missing gate commands; `seen` caches successful reads per head, check name and job URL until the job's state or URL changes. Unreadable logs retry on later polls, one minute apart, at most three times per head and run (`tries`, deadlines in `seen`); exhaustion files a fix explaining that the job log could not be read. GitHub facts stay red.
With the queue off, planned work that asks for a new GitHub repository offers to create it on a card when its first
task finishes, on every dial including full-auto, where the folder has no origin. Only a yes on the card, for exactly
the name and visibility it shows, creates it; a publish you ask for yourself (`/publish`) asks on the same kind of card, naming the repository, its visibility and the folder, whether you typed it or the chat ran it. While there is no repository, or GitHub cannot be reached or `gh` is signed out, full-auto
holds the finished work off main, naming `/publish` and `/merge`. A repository made through Briefy, or Briefy's next start,
has work held this way judged again; only full-auto then opens its pull request, and a lower dial leaves it held. A restart
keeps a no and asks an unanswered card again.

A pull request is not opened, and nothing is pushed, for work whose branch holds no commit that origin's copy of its
base lacks, as last fetched: GitHub would refuse it. The reason says that every commit on it is on the base already,
that a revert of a revert there brings back work it took back, and that `git fetch` comes first where the base has
changed on origin since. An empty
commit, work already on the base by content, a base never fetched and a pull request already open go on as before.

Task and goal pull request titles prefer a plain change summary within 60 characters, then a branch commit subject,
then the summary shortened at a word, and use the ask only without either; reference wording and dangling articles are removed.

A title or commit subject that does not fit is cut at the last word that does, and the cut is always marked `…`, so it
never reads as the whole: `Skip the database migration step in CI unless the schema…`. A bracketed aside goes
first, and the one `…` at the end says that too. A commit Briefy words keeps the whole line in its body.

A merge refused on a conflict holds the task, and its line names the paths and who brings the landing branch into
the work, for example: `Update slug handling (#1) did not merge — it conflicts with main in src/slugify.js · Resolve slug conflicts (#2) brings main into it and keeps
both sides — /merge 2 lands both once it is checked and reviewed`. The unattended merge tries such a conflict once and
says it once, across daemon restarts too: while the task's branch and the branch it lands on are unchanged at the tips
it conflicted on, a restart on full-auto neither merges the task again nor adds a line, and its row keeps the first one.
It is tried again once either tip moves, the task is set to land on another branch, or that conflict's fix lands on
the branch the task lands on, even with both tips where they were.

After a restart on full-auto, Briefy takes up only the work it meant to take and had not yet. A take that the restart
cut short is tried once more, at that start only. A take that the merge refused in words, such as uncommitted changes
in your checkout or a conflict, is tried again, a conflict as described above. Other finished work is not taken on its
own. Once its review is over and nothing is on its way for it, its row says once `finished earlier, and full-auto
does not take it on its own — /merge 4 lands it, /diff 4 reads it`, and one line of news names every such task.
Where `/merge` would meet something known, the row says that in place of `/merge 4 lands it`: what would hold it, the
review findings it would ask about, a red on the same two commits, or a conflict, in that order.
Turning the dial to full-auto while Briefy runs does the same. A row that already says why it was not taken keeps its
own line.

Before you merge, the merge card says the same when the task's branch would conflict with the branch it lands on, as
your checkout has it: `it conflicts with main in src/slugify.js · /merge 1 files a task that brings main into it and
keeps both sides`, or the rebase or `git merge` that is yours where that is what the merge would leave you. Before
that it says what would hold the merge, such as a task that is not finished. If the last `/merge` was red on the same
two commits, it says `the last try was red on these same two commits: test — /merge 1 tries it again`; that red means
the trial merged, so no conflict is tried. It says nothing about checks that have not run on the merged tree. Briefy works
it out in the background without touching your checkout, and the card says nothing while it does. It says nothing
either for a clean merge, for a git older than 2.38, for a goal or a goal's task, or where
the merge queue decides against origin's branch, which Briefy does not fetch for a card. It is read again when either
branch's tip moves under a merge Briefy makes or when the terminal takes focus back; a commit made beside Briefy is seen
from then.

When the task lands without its fix (you resolved the conflict yourself, or its pull request merged), the fix ends: a
running one is stopped, a finished one no longer waits on a merge, and its row says which task landed. Its branch is
kept, so `/diff` and `/report` still open it, and `/resume` takes it up again. A fix that is merging, waits in the merge
queue or has an open pull request of its own is left alone.

## Reports

At a task's report, whatever it was filed to do, Briefy first commits its uncommitted work under the repository's Git identity and the
owner's attribution preferences. A file with a secret-looking name, and a file of any name that holds a secret Briefy
knows by where it came from (a value of your environment that no worker in the sandbox is given, as it is, percent-encoded or
JSON-escaped, unless the chat model, asked by the variable's name alone, or you in `envSecrets` called it a setting; a value with spaces only once either said its variable holds a secret, and one under 16 characters never) or a credential in its vendor's published format (`docs/guide.md` lists them), are left out unless you say otherwise: one card names
them and why, and asks whether to commit them too. Each file is read a piece at a time, a link by its own text and
never what it points at. Leaving them out is the answer when nobody answers, the card's clock runs
out or the dial is at full-auto; a stop while the card is up commits nothing at all. A file that has a key's name but
holds only public content is treated as any other file: PEM public keys and certificates that parse, OpenSSH public key
lines, a `.key` that is a zip archive, as a Keynote document is, and an `.npmrc` that holds only settings Briefy knows
to be public (`save-exact=true`, a registry's bare address); a variable, a registry address with a path or a login, or
any key it does not know keeps the `.npmrc` a secret. One left out is named in the
commit's body and on the task, and the report is refused while one is staged, with the file named. A secret-named file
that is gone from the worktree is no secret to commit, so its removal is kept without asking. A task whose worker died
keeps its uncommitted work the same way, card included, and its end note names any such file left in its worktree,
also when those were all it changed. The worker can still be writing while the card is up, so the files it cleared are
read again once the card is answered, and one that took a secret meanwhile is left out without a second card. A file
that holds a key Briefy holds is never committed: a secret-named one is left out with no choice on the card, and one of
any other name stops the save with the file named. A file you said to commit lands with the task, and is read where it
leaves only for a key Briefy holds; once it changes after your answer it is read as any other file. A secret Briefy knows, or a credential in its format, in the
worker's commit message or summary is hidden in the message Briefy commits, as in the landing's own message. So it is in
the words Briefy posts: a pull request's title and body, a comment, a reply, a review, a merge's message, and what goes to
Slack or Telegram. Each is posted with `[secret hidden]` where the secret stood, and is never held for it.

A worker's own `git commit` reaches its task's branch with no card, so what would leave is read first: before a merge
moves your branch (or the merge queue's), and before any push Briefy or its chat makes (a pull request's branch, a fix
to one, the chat's git tool, and a push git starts from the chat's shell line, where git was seen to ask at one),
each commit's message and the lines it adds are read for a secret Briefy knows or a credential in its format. A line
that was already there is not read again; a merge of two is read for what it adds past the merge git would make itself,
and a merge of more parents against each parent in turn, for every line none of its parents holds. Replace refs are
not followed, and a first commit is read whatever your git config says. The commits are read in batches, a batch git
cannot show in one read is read again in halves down to one file of one commit, and any part that still cannot be read
stops the merge or the push, named with git's reason. A merge of more parents too large to show against all of them at
once is read against one parent at a time, in the files that differ from every parent: a clean one adds nothing past
its message. A push
reads every commit past the branches the remote itself lists (`git ls-remote`), fetching the ones this repo lacks as
objects alone, never past `refs/remotes`, which any fetch writes. One that holds one stops the merge or the push,
naming the file and the commit; nothing lands. A file git takes for binary is read as text too, in a merge as in any
other commit, so a NUL byte hides nothing after it; a file git still shows only as binary is a part that cannot be
read, and stops the merge or the push. A file whose name git quotes is read as any other. A push you typed yourself
is yours and is not read.
A key from your shell counts as held only in its vendor's key format,
so a placeholder such as `OPENAI_API_KEY=ollama` for a local server is no key. It runs no checkout hooks. Worker-created commits still work; a clean tree adds no commit.
A review and an answer session may not write their checkout, so they save nothing. A failed save leaves the files in the worktree and holds
a build task's report; an investigate, run or browse task's answer stands, and its row says how many files are left and why.
Such a task that ends without a report has nothing committed for it. Wherever a worktree holds files no commit has, `/diff`
and `/merge` name them, and `/drop` names them and asks before it deletes them; staged excluded files must be resolved before saving. Generated rules stay out while edits to the
repository's own rules text are kept. Checkpoints and interrupted turns retain their worktree; cap/watch salvage is unchanged.
For every report, Briefy reads the changed files, their kinds and line counts from the task's commits; the worker's
few words about each file ride along, and a path it named that matches no file or folder the commits changed is said on the verdict. On a
task with a spec the report lists only the acceptance lines the worker did not meet or that do not apply, each with
why: Briefy runs the repo's checks itself and keeps their output.

## A folder that is not a repo yet

A line asking for work in a folder git has never seen sets up its safety net with no card, on every dial, and the line
is filed on the repo it became in the same call: "… is a repo now — 3 files in the first commit, and a .gitignore". Only
on a disk inside this machine (apfs or hfs marked local in `mount`; on Linux ext4, btrfs, xfs or zfs), up to 2 GB, and
outside `/Users/Shared` and an iCloud-synced Desktop or Documents. A network share is refused in words, with nothing
written; a FAT or exFAT disk, a folder over 2 GB, a repo you `git init`-ed yourself with no commit, `/init`, and a folder
whose safety net a `^Z` took back keep the card. On full-auto nobody is asked: the first task makes the first commit
and says so. A secret that would be committed, by its name or by what the file
holds (a secret Briefy knows by where it came from, or a credential in its vendor's format), keeps its ⚠ card on every dial,
and so does a file too large to read for secrets in time: the files are read smallest first up to 256 MiB in all, and
the card names the largest left unread; Esc
takes it down as a no. A failed first commit is one line with the reason and the fix. `^Z` takes the line back: its
tasks stop, and the `.git` Briefy made and its `.gitignore` go, while the safety net holds only Briefy's first commit,
no remote or stash, and no task's copy holds work; your files stay as they are.

## Files you drop

Drop files on the terminal, or send pictures from the phone, and say what to do. A drop is the `@` mention it puts in
your line; a path you type in prose, or one only the chat writes, is a reference and is never copied. Only your own
lines copy files or start a project: an issue, a schedule or the supervisor filing work does neither.
A path with a space in it is mentioned in quotes (`@"~/Downloads/my clip.mov"`). The installed CLI marked ✳ shows its
worker a picture that the line mentions with `@`.

A chat on your own API key can open a PDF itself: name one, and the model is sent it whole, up to 4.3 MB. It counts as
ordinary tokens on your key, and stays in the conversation. One that is too big, has more pages than the model takes in a
request, or meets a local model or another compatible server is not sent: the model is told so, and to read its text with
the shell.

Where the open folder is no project (home, Downloads, Desktop, Documents, Movies, a whole disk, or a folder Briefy keeps
projects in), work asked for makes its project with no card, on every dial: Briefy makes the folder, never over one that
is there (`Spring Sale 2`), copies the files in, sets up its safety net with the same first commit as any folder, and
files the line there in the same call. It says so in one line: "Made the folder Spring Sale in Briefy and copied your
3 files (32.9 MB) into its Files folder. Your originals stay where they are. ^Z there takes it all back." Every
call of that line, a later round too, is filed in that one project, and a line from the phone too; another line makes its
own. The terminal it was typed in moves there once Briefy has answered, and nothing is sent again. Stopped before the line
is filed, Briefy takes back the folder it made and files nothing. Drops over 2 GB, or ones that would leave the disk
under 10 GB free, ask once, naming the size and what it takes of the disk; not now, or Esc, makes nothing, and ↑ brings
the line back. A project made for a line you typed at this machine keeps the settings of the folder it was typed in: the
dial (and full-auto switched on), the effort, the worker model, each role's model (the chat's CLI among them), the pin
and the window's edges, so the chat answers there on the CLI you chose, with no card asking which. One made for any other
line, from the phone or a script, keeps none of these: it starts on the default dial and models, and the answer says so.
A folder you set to the sandbox for your own work gives that to every project made from it. If its first commit fails for
good, Briefy takes back what it made there — the safety net, its ignore file and the copies — and says so. `^Z` in the
project takes the line back in one confirm: its tasks stop, and the folder goes — only what Briefy made, while nothing
else was made there and no copy is the only one left of a file whose original is gone, changed or in Briefy's drops;
otherwise the folder stays, and why is said. Every project goes in `~/Briefy/<Project>`, whatever the work is, named as
the chat named it (below), or `Project <date>` where it named none. The welcome card and `briefy doctor` say this in home
too: "no project here yet — say what to make (drop files in too) and Briefy starts one in your Briefy folder".

The chat may name where a line belongs (the delegate's `project`): a project Briefy made before, by name, files the line
there from any folder, its drops copied in, and makes nothing; `new: <name>` makes a project of its own for the line,
its folder called that name, even inside another project (a reel for another client typed in this one's folder), as
above; a bare `new` names it by the date. `new` for a line that names the project
it was typed in, or a name Briefy never gave a project, is refused in words and files nothing.

In a project Briefy made (one of its own, or a folder whose safety net it set up), a line with drops from outside it
copies them in with no card, on every dial, commits them and starts the work. Over 2 GB, or leaving the disk under 10
GB free, asks once: "These 4 files are 2.4 GB. Copying them … Copy them?" (copy them / not now); not now copies nothing
and puts the line back in the composer. In a repo you made yourself nothing is copied or committed: the worker reads
each file where it is, and a picture kept in Briefy's own drops, which it cannot read there, is said. One copy-in runs
at a time per project, and a second line waits for it. The copies are committed before the task forks,
so its checkout has them, even where the project's ignore file matches the name (a crash's `app.log`), and the commit
holds those files and nothing else. A commit that fails takes back the copies it made and leaves nothing staged. Every
file goes in `Files/`, whatever it holds, a phone's pictures included. Each copy is a clone on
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

A login or a key is never copied: what the jail keeps from every sandboxed worker (your home's dot-files but what tools need,
`~/.ssh` and `~/.npmrc` among them, and the keychains) and what a first commit would name a secret (`credentials.json`, a `.pem`). The line is refused with the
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
(`--plugin-dir`). Its skills are listed to the worker as the CLI lists any skill: the builder and the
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
- Where the repo declares no checks, the checks a task's own `.briefy.json` declares that keep files gate that task.
  The task that sets up a Reel declares the render that keeps it, so its first Reel is rendered, measured and kept
  before the task can finish. Any other check it adds goes back once when red and is then a note, unless the task was
  filed with `/checks`. They never count as checks declared: the merge says `no checks declared` and names them apart, as
  `checks this task added itself, not counted as declared: render`. Where the repo declares checks, those are yours: a task's change to them gates the next task, not
  itself. A task's own new checks, under names yours do not use, run beside yours on that task: a second film's task
  declares `render-short` beside your `render`, so its Short is rendered, measured and kept too. A task's checks can
  only add proof; they never change, replace or remove one of yours, and they never vouch for the work: where none of
  yours ran for real, the task is `ungated`, however green its own checks are, and full-auto's merge says so.
- A pack carries no general advice. On a public test of 87 tasks hand-picked skills raised agents' pass rate from
  33.9% to 50.5%, focused ones most; the skills an agent wrote for itself lowered it; and on a test of video agents
  1,909 words of editing advice made no real difference.

Not there yet: packs on the other vendor's CLI on your key and on a key or local model worker; packs inside the compiled binary (a checkout has them, an installed binary has none yet); a line on the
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
- A check whose `scoped` form takes `{tests}` runs only the tests beside the changed files, and only where every
  changed source it covers has one. Where one has none, the check runs whole, unless it declares a
  `wider` form or a `select` of its own. A merge never runs `wider`. A test named after a Go or Python source does not
  show that no other test reaches it, so those are narrowed only where every changed file the check covers is a test
  file: the packages of the changed `*_test.go` files, for a module at the repository's root, or the changed pytest
  files whose names no other tracked file shares or mentions. Any Rust change runs the check whole.
- A task's own new checks run beside the project's: a check the task's `.briefy.json` declares under a name the
  project's does not use is run the same way, in the same sandbox, and keeps and measures its own files. It is the
  task's own evidence and never the gate until it lands, also where the project declares no check: only the checks
  declared on the branch the task lands on vouch, and a verdict none of them ran for is `ungated`. A red one sends its
  task back where the project declares checks, the task was filed with `/checks` or the check keeps files; elsewhere
  it goes back once and is then a note. In a goal that forked from a project with no checks, an earlier part's checks are not the
  project's for the later parts: they reach the project only through the goal's card. The checks
  contract line says so: `.briefy.json: render · the branch added render-short, run as the task's own: no gate until it lands`. A
  check under one of the project's names is the project's, however the task rewrote or removed it, and a
  `.briefy.json` that does not read adds nothing.
- A check's own files are the project's too: `"own"` lists the globs of the scripts, config and specs that make the
  check (`"own": ["scripts/**", "tsconfig.json"]`), read on the landing branch, and each simple command of a check's
  lines owns the file it runs, unlisted: its program where that is a path to a file in the repo (`scripts/tsc.sh`,
  `./scripts/check.sh`), past `NAME=value` words and wrappers that run a command (`env`, `cross-env`, `nice`, `nohup`,
  `time`, `exec`, `npx`, `bunx`), or the operand of a runtime that runs a file, as each one's usage says (`node`, `sh`, `bash`,
  `python3`, `bun`, `bun run`, `deno run`, `tsx`, `ts-node`), also behind a package manager (`npm exec tsx x.ts`, `yarn tsx x.ts`). A word right after one of its flags may be that flag's value, such as the
  module `node --import` loads, so it is owned and the next word too; a flag that makes the operand something else
  (`node --test`, `node -e`, `sh -c`, `python3 -m`) ends it. The other operands are what the program reads, such as a
  linter's sources, and stay the work's. A command that runs a package script by npm's or bun's own form (`npm run
  [flags] <name>`, its aliases, `npm test`, `bun run <name>`, `bun <name>`, `bun run --parallel` with several names)
  reads every word after the runner up to `--` as a name it may run, a flag's value such as `npm run -w app lint`'s
  among them (pnpm's, yarn's and `node --run`'s forms are read alike), and owns the files the definitions it runs run the same way, with their `pre` and `post` scripts and the scripts
  they run in turn, read from `package.json` at the base; it owns `package.json` only where those definitions differ
  between the base and the work. A workspace's scripts and a makefile's recipes are read the same way. It owns the config its runners and runtimes read by themselves from where they run, as
  each one documents its lookup: npm's per-project `.npmrc` (`npm help npmrc`), which `npx` reads too; bun's
  `bunfig.toml` and `tsconfig.json`, the defaults `bun --help` gives `--config` and `--tsconfig-override`, and the
  `.env` files it loads unless `--no-env-file`; deno's `deno.json` and `deno.jsonc` (`deno run --help`);
  yarn's `.yarnrc.yml`, `.yarnrc` and `.npmrc`; pnpm's `.npmrc`, `pnpm-workspace.yaml` and `.pnpmfile.cjs`; the
  `tsconfig.json` of `tsx` and `ts-node`; and the makefile `make` finds. node reads
  none unless a flag names it. A word the shell looks up on `PATH` that is no such runtime is not read. The task's gate
  reads, beside what the task committed, every file its checkout holds under a check's own globs that git does not
  track, ignored ones too, so a `.env` a worker left there is an own file the task changed. Git is asked only where
  the globs reach, so files ignored elsewhere, however many, are never listed. What Briefy put in the checkout is not
  the task's: its own files, the installs it links, and a copy `.worktreeinclude` made that still holds your file's
  bytes, read never through a link. Where the base holds only dotfiles, dot folders and the texts about a
  project, the task wrote what the command runs (its program, the `package.json` of a package script, or a makefile), and
  the check is red on the untouched base too, the own files the base lacks stay as the task made them, those it has are
  laid as it has them, and that run decides. The modules those files import are read as the base
  has them. A file a check runs may be the very program it tests (boot's `src/cli.ts`), so only the project can say
  which modules make the check, and lists them under `own`. Where the task changed one `own` does not list, its gate
  runs the check once more with that module as the base has it, and a red there is a note to you and the reviewer,
  never a hold. An import that is no relative path is read where the base's own config leads it to a file of the repo:
  the `paths` and `baseUrl` of the nearest `tsconfig.json` or `jsconfig.json` and what it extends, the `imports` of the
  nearest `package.json`, and the name of a package the `workspaces` of a `package.json` or `pnpm-workspace.yaml` takes,
  through its `exports` or `main`. Each target a manifest gives by condition is read, but `types`, since a check may be
  run by any runtime. The config is read as text and nothing of the project is run. An import that leads to no file the
  base holds, such as an installed package or a build's output, changes nothing. At most 10,000 modules and 10,000 config
  files are read for a check, and its row says where that ended the search. Only JavaScript and TypeScript are read: a
  module a Python, Go or other program imports counts only where `own` lists it. The config a test or lint runner finds
  by itself gets the same second run and note, by the lookup in each one's source (`src/workers/check-configs.ts`):
  `vitest` (`vitest.config.*`, `vite.config.*`, its workspace files), `jest`, `mocha`, `eslint` (`.eslintrc*` too), `tsc`
  and `pytest` (each `conftest.py` too), also behind `npx`, `python -m` or a package manager and in the package scripts
  and recipes a check runs. A `--config`, `-c` or `-p` takes the lookup's place. A tsconfig brings those it `extends` or
  references, and a config in JavaScript or TypeScript what it imports. A runner's section of `package.json`,
  `pyproject.toml`, `tox.ini` or `setup.cfg` counts where that section differs between the base and the work. A file an
  ignored or uncommitted copy adds counts where the runner looks first, not further down, where installs keep their own.
  A check run from a folder by `cd` is read as run from the top. This repo lists every module its test runner and `scripts/near.mts` load
  before any test file, and `src/workers/check-files.test.ts` fails where one is missing. Where a task
  changed one, the verifier first runs the check as the task left it, as it would any other: a red there is red, so a
  check whose command runs the very program the task changed still runs the task's program. Where that passed, it cuts
  a throwaway checkout of the task's commit, lays those files there as the task's base has them, a file the task
  added taken away and one it deleted put back, runs the check whole in it, and removes it. The task's own checkout is
  never written, so a daemon that stops mid-run leaves nothing in it to be saved as the task's work. A red is red; a
  pass of both runs is a note that names the files, so it is never kept as proof of the tree as committed. The progress watch
  leaves such a check to the verifier. The merge gate does the same on the merged tree, with the files as the commit
  it lands on has them, and the chat's turn-end check runs in your checkout, then in a throwaway of it as it stands, those files
  as `HEAD` has them and a new, untracked file among them taken away. The merge line and the reviewer are told which files changed, and the reviewer reads that part
  of the diff.
- A task adds three checks at most, the first three it declares, and each runs for the `minutes` it declares, or five
  where it gives none. One that may run longer than any of the project's own checks says so on the line,
  `emulator (may run 90 min)`. The line says how many more were not run:
  `; it declared 2 more, not run: a task adds 3 checks at most`. It says each name on one line, 40 characters at most.
- A task's own check only adds proof: a red one refuses the work, and a green one keeps its files, but it never vouches
  for the work. What it says is kept apart from the project's checks, in the verdict's `own` list, so nothing that
  reads the project's checks as proof reads it: not what vouches for the work, not the tests a review is told passed,
  not a goal's tested files, not the deliberate-break runs. A red one is named for the refusal by the verifier's own
  row, `the task’s own checks`. One that only ran past its time is the owner's to run again or take, as a project
  check's timeout is, never a failure for the judge; and on full-auto it holds the work for the owner.
  Where none of the project's checks ran for real (a `covers` the task's change missed), the verdict is `ungated`, its
  line says `ungated — none of the project’s checks ran`, and full-auto's merge says the same; what a green check of
  the task's own kept is still saved as a draft.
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
lines say how likely code is to hide a bug, not whether a film is what was asked. Where you ask the chat to have the
work reviewed carefully, it says so when it files the work, and a reviewer session reads it however small it is, a
trivial change too. The quick read, one call on another model, is for changes that made no file and moved 250 lines or
fewer, every line counted, tests and docs too; where the request asks for a thorough review, or the diff alone cannot
settle it, or it could not read part of the change, the quick reviewer asks for a session, which then reads the branch. The task's row says why, and promises only what the reviewer can do: it opens
the picture Briefy drew (a film's frames, a PDF's pages) —
`review: full · it made a film — a reviewer opens its picture and checks it against what was asked` — or, for a file
Briefy draws no picture of (a workbook, a .pptx deck), checks what Briefy measured of it. A fix filed as its own task is
re-checked in one call; that call is shown what the fix made, in the same words, after what the review had found.

Every review checks each thing the request asks for, in its own words, beside the spec's Accept and Omission lines,
and names each ask the change leaves undone or only partly done as a must-fix that quotes it. A plain-words request
with no `Done when` line is read the same way. The must-fix goes back once in the review's fix round; on full-auto what
is still left after it merges as a note on the merge.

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

`/race <what to build>` asks on a card that names the work and the models, then files the same work once per worker model signed in, and the evidence picks the winner: a
failed attempt is out, then the most attempts' tests passed (each attempt is held to the tests it wrote as well as
to its rivals'), the fewest must-fix left, the faster, the cheaper. That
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

A finding is its severity and its claim. One that names no file or line, such as "it does not do what was asked", counts
like any other and is shown as being about the whole change. A list with an item that has no claim or no known severity
is no verdict: the row says what it held.

Where a quick review had to run on the model that wrote the change, what it found is no verdict. The task says it as a
note, with the `/report` that holds it whole, and a reviewer session reads the branch.

## What Briefy can control on each route

Each way Briefy runs or opens an agent declares, in its own code, what Briefy can do to its work while it runs. A
control a route lacks is stated here rather than silently doing nothing.

| Route | Stop | Steer | Permissions | Usage | Spend cap |
| --- | --- | --- | --- | --- | --- |
| Codex worker | turn | none | at-spawn | after-turn | advisory |
| Codex worker, native session | turn | none | at-spawn | after-turn | advisory |
| The other vendor's CLI worker, on its plan | turn | mid-turn | none | after-turn | advisory |
| The other vendor's CLI worker, on your key | turn | mid-turn | none | after-turn | advisory |
| Key and local model workers | none | none | per-call | during-turn | hard |
| The fourteen CLIs that open only as yours | none | none | none | none | advisory |

- **Stop**: `turn` means Briefy can end the turn that is running; `none` means it cannot: a key or local
  model worker stops when its turn ends, and stopping one of the fourteen CLIs closes that CLI at once.
- **Steer**: `mid-turn` means what you tell a running task goes into the turn it is running, as a line typed into
  that CLI while it works does. Where it cannot — the CLI is too old to cancel a waiting line, the task is between
  turns or waits on a card, or a stop cancels the line — it reaches the next turn, as it does on every `none` route.
- **Permissions**: `per-call` means every tool call passes Briefy's permission gate and cards; `at-spawn` means one approval
  covers the whole session. On `manual` that approval is one card. On `auto-edits` and `full-auto` the dial grants it
  with no card and says so once, for a build task and for a task filed to investigate, browse or run alike; a review is
  never given an editing session. A task filed to investigate, browse or run that changes files the repository had says so
  once on its row: how many, and that its commits are on its branch with no check run on them and can land with its
  planned work or on `/merge`.
  `none` means no universal Briefy permission gate. The other vendor's CLI still applies Briefy's forbid hook and file
  walls, and can ask permission, but allowed reads and vendor auto decisions bypass those permission prompts. This
  declaration does not change its sandbox or permission mode. A worker's shell command that only reads (no write, no
  redirect into a file, and only programs with no way to write a file or run another: `cat`, `grep`, `ls`, `diff`,
  but not `sed`, `sort`, `find`, `rg`, `printf` or git, whatever their flags) is never called
  irreversible on its card, and one that reads past the worktree says it reads there.
- **Usage**: when spend reaches Briefy's ledger. `after-turn` means a long turn is counted only once it ends;
  `none` means Briefy does not meter the CLI at all.
- **A tab you drive** (`/drive`) is your own CLI in its own terminal, and Briefy controls it as it does the fourteen
  CLIs: it cannot end a turn, and stopping the tab closes its CLI. You steer it there, and its permission questions
  are its own. Briefy does not meter it: its calls reach no ledger, so its report says its usage is not counted,
  never that none was recorded. Briefy reads only its context size and what it says it has left.
- **Spend cap**: on an API key, `hard` means Briefy makes each model call itself and checks it before sending it: every
  byte of its input plus its output maximum must fit what the day has left, or the call is not sent and the task pauses
  with its work kept. `advisory` means the day's limit stops new work once reported usage reaches it, and a turn already
  running can pass it. Dollar ceilings are advisory on every route. On a plan with nothing billed, no count of tokens
  stops anything. A task the day's limit pauses says the command that lifts it: `/budget day` with a whole dollar past
  what holds the day, its tokens counted in dollars as Briefy scales them: what it already spent, and on a key the
  tokens other work has reserved and not yet settled, and calls that never said all they spent, plus what the paused
  work asks. The pause a task meets before it claims, its claim and each call it makes read one token line, said in the
  same words. The lift the first two offer leaves room for a leg's whole share of the day, so the leg's calls fit in
  it too; a call's own pause offers room for that call.

Headless workers keep missing cache counts marked as unknown, including when a turn is interrupted. Reports
show those totals as partial. Missing
counts hold no work. Known zero cache counts remain zero.
Both headless routes count the difference between cumulative per-model totals, including auxiliary query calls.
A resumed worker seeds its first total from saved history without booking that history again; interrupted
requests already counted are deducted from later totals. Calls outside the vendor query pipeline remain uncounted.
Successful and failed headless results carry their source session and result IDs into the ledger. Their receipt and usage
row are saved together, so replaying the same result after reopening does not charge it twice. Interrupted
request estimates keep a saved source turn, so late results deduct the saved booking after reopening.

Each route also declares how much of it Briefy's jail holds while the daemon has one; `briefy doctor` names it.
With `BRIEFY_JAIL=off` nothing is confined or held to the proxy, whatever this table says: the Codex worker falls
back to Codex's own sandbox, and the native Codex session does not start. A worker that runs your own work without
Briefy's sandbox is not confined or held to the proxy either.

| Route | Confinement | Egress |
| --- | --- | --- |
| Codex worker | jail | proxied |
| Codex worker, native session | commands | commands |
| The other vendor's CLI worker, on its plan | commands | commands |
| The other vendor's CLI worker, on your key | commands | commands |
| Key and local model workers | commands | commands |
| The fourteen CLIs that open only as yours | jail | proxied |

- **Your own work** starts with no sandbox of Briefy's and no proxy, with `/settings own-work` at `no-sandbox` or never
  set, on every worker and in a tab of the installed CLI marked ✳, Codex, Gemini, Qwen, Copilot, Grok 1, OpenCode 1, Kilo, Crush, Aider, Amp, Pi or Goose
  (`src/workers/sandbox-for.ts` decides it at each start). Codex's own sandbox stays as you set it on the worker of the
  Codex you installed and in a Codex tab. A tab of any other agent runs as other work does. So does your own work where
  its git could not ask at a push, for a review or an answer read off the checkout, and once another sender's input
  reached it: its worker then closes, and the task goes on in the sandbox.
  [The guide](guide.md#what-runs-with-no-sandbox-and-why) has the whole table and the limits.
- **Confinement**: `jail` means the agent and everything it starts run inside the jail. `commands` means the
  commands it runs do, and the agent itself does not: the other vendor's CLI runs outside it, the native session's
  shared Codex server holds Briefy's Codex login outside it, and a key or local model's loop is Briefy's own.
- **Egress**: `proxied` means every process reaches the network only through Briefy's egress proxy or a login
  forwarder, and a host not on the list is asked on a card. A host on the list, or one an "always for this repo" or
  an "any site for this task" covers, goes through without a card but not unrecorded: each worker's first reach of each site and port is a task
  alert, one your answer covers shown in the conversation and the list's kept in the trace. A process that calls the proxy without
  its worker's password reaches the list alone, nothing a card or a grant gives. For any other site it is asked for the
  password (407), so a client that sends one only when asked, as git and Java do, sends it then and the site's card comes
  up. On the list it is let through, and its first reach of each site and port is kept in the trace the same way, as a
  caller without its worker's password, on no task.
  On Linux the forwarder inside each sandbox, its only way out, gives that sandbox's own password to a call that carries
  none, on each request of a kept connection too, so such a call is its worker's; a password a program sends is kept, a
  wrong one too, and that caller is held as above.
  While the store cannot be written, a reach is said in the daemon's log and written at a later reach once it can be;
  a restart before then leaves the log line alone. A room kept by the holder process answers the list itself and
  records none of it yet. On macOS the jail also leaves this machine's own local ports open: all but Briefy's reserved
  ports, of which a worker reaches only its own proxy port and the login forwarders — or all of them too, where
  `scale.pinLocal` is off. On Linux the jail has a local network of its own, and Briefy's own program carries the
  proxy into it. The first task after a start checks that this works, beside its worker and never in its way: where it
  does not, the task's row says that its sandbox has no network and which file it could not run, and the next task
  checks again. `commands` means only the commands are held: to the proxy, or for key and local model workers to
  nothing past loopback. The agent's own calls leave directly.
- **What the daemon does with what a worker wrote**: Briefy's own git in a task's checkout, or in a throwaway copy a
  check ran in, goes by the git folder Briefy recorded when it cut that checkout, and runs no hook, filter or
  file-watcher program the checkout names. A checkout under Briefy's worktrees whose git folder was never recorded,
  or no longer matches, is refused with the reason. A worker on an API key or a local
  model lists files inside its jail, as it reads and writes them. A worker's hook requests
  and browser asks are read only from its own folder, as plain files of at most 32 MiB: while that folder or its
  home is a link, nothing there is read or answered, and the daemon's log says so. A call the login forwarder
  cannot read is closed and noted, and the forwarder carries the next one. An answer its host cuts
  short is ended as cut for the caller too, never left waiting. A task's own browser reaches the network
  only through a proxy of Briefy's, loopback included, which holds every request and every hop of a redirect to the
  task's hosts and refuses Briefy's reserved ports.
- **Delivery with the jail off**: while `BRIEFY_JAIL=off`, Briefy does not merge, open a pull request, push or
  deploy on its own. Full-auto's merges and pull requests, a waiting pull request taken up after a restart, and the
  PR watch's merges and repair pushes stop with `the jail is off (BRIEFY_JAIL=off)` on the row. The same command
  typed yourself still runs. Every task started meanwhile says `no jail (BRIEFY_JAIL=off): this worker runs
  unconfined` on its worker line.

### The CLI versions each route was tested on

The controls above were tried only on the CLI versions each route was tested on, as the CLI's own `--version`
says them, and not every control on every version. A new CLI can change how it stops, reports usage or asks permission. When a task's worker runs a
version outside its route's range, or one that does not say its version:

- **On manual**, where you are asked before each command: the task runs, and its worker line says once that the
  version is untested.
- **On every dial but manual**, where a worker's commands run with no card: Briefy first checks the route's controls on
  that version itself, once. One worker of the route, in a checkout of its own, is given two small turns: a write the
  check forbids must be refused, a command must stay inside its sandbox, usage must be reported, and a stop must end
  the turn and the command it started. What happened is read off the disk and the turn's events, never off what the
  model says. It takes about half a minute and about 30k tokens of your plan, and its usage is filed under a row of
  its own. Proved, the version is kept in `proven-cli.json` in Briefy's home and the task starts. Three tasks that
  verified on the version with you there to answer prove it too. Where the check does not pass, or a step could not
  be checked, the task is paused before its first turn, with its work kept, and the row says why and how to go on:
  `/mode manual` asks you before each command, and `/resume` carries the paused task on. A control that
  did not hold is not checked again for a day; a check that proved nothing either way (the model skipped a step, a turn
  did not end) is made again after a quarter of an hour; one cut short because Briefy stopped, or that could not
  start, is kept against nothing. A Codex worker first looks for an installed codex inside
  its range, such as the one bundled with Briefy. If it finds one, it runs on it and its worker line says which one
  ran and why. It is paused only when no installed codex is inside the range.

The native Codex session runs one pinned build and no other. Its server takes control only from the Briefy that started
it: a second Briefy running on the same sign-in is refused, and says which one holds it.

The native Codex sign-in has a Codex home of its own. Settings in that home's `config.toml` stay, and Briefy's
own come before them. What nothing can come before, such as a rule for commands, another address for the sign-in or a file
Codex cannot load, is moved to a `.set-aside` name in the same folder and said once.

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
| Programs in your user data folder (`~/Library/Application Support`, `~/.local/share`) | private data, narrowly: only files every user may run, with the names beside them, read and never written | — |
| Folders you name in `workerReads` | private data | You name them in your own config, never a repository: every worker and the chat's commands read all of one, and naming it lets none of them write it. A folder that is, holds or lies in a place Briefy keeps closed for logins or keys is refused; one that holds a browser's profile or a password app's store opens without it |
| Browser `open`, `text`, `console`, `network`, `screenshot` on a page not on this machine | untrusted input | The page can only be loopback or a host the brief names |
| Browser `click` on a page not on this machine | a change outside | Judged by what the worker declares the click does, never by its words: one declared to change the site, remove something or pay, or one that declares nothing, asks on a card, and one that submits a card field is money; full-auto refuses it |
| Browser `type` or `select` on a page not on this machine | a way out (a page can send as you type) | Judged before it acts, as a press is: it asks on a card; full-auto refuses it |
| Web fetch | untrusted input and a way out (the URL carries data) | Codex worker: the proxy's card. The other vendor's CLI worker, headless: the same egress policy is asked in its hook (the list, a grant for this repo, or a card). Its attach terminal: you are at it, and the CLI's own prompts are yours |
| Context servers (`/context add`) | untrusted input and a way out (its queries reach its server) | Allowed without a card. A server started by command by a worker in the jail runs in that jail on every route (on the other vendor's CLI through its command prefix, `jail-prefix.ts`), so a new site is the proxy's card; a worker that runs with no sandbox starts it with none, and is given only the servers you added at this machine. A server named by URL is reached at that URL alone, which you chose when you added it; on the other vendor's CLI routes that call leaves outside the proxy |
| Hosts on the egress list, and hosts allowed always for this repo | a way out | The list is never asked: model APIs, package registries and code hosts are on it. An "always for this repo" answer lasts 7 days or until you revoke it, then the host is asked again; the card says so before you answer. It also answers yes on a card of the chat's already open for that site in the same repo |
| Any other host, on every dial, full-auto too | a way out | A card: allow once (for this worker's life, and for the checks of its work), always for this repo, no, or, on a task's card, any site for this task. That last lets through every site the task asks for by name, its other waiting cards with it, until the task's work lands, it fails or is stopped or removed, it reads a secret, or you revoke it among the grants in `/memory`; it covers the checks of that work before it lands, the merged tree's included; it is kept through a restart for that task alone, unless the task's log then shows it closed or read a secret since or cannot be read, and never for an agent in a tab; the task could send project files to any of those sites, and each one reached this way is said in the conversation. An address by number, or a name with no dot, still asks. Moving the dial to full-auto leaves a card up. A host's card nobody answers for 3 minutes while it heads the queue (a check's: from when it was raised, and for the task's checks alone; also behind a card that has been up for more than 10 minutes, which no clock will close) closes as not answered: the worker is told that nobody answered and goes on without that host, nothing pauses, the row says so, and the worker's next command that wants the host asks again (a check's: the task's next resume) |
| A site a declared check reaches | a way out | What its task may reach, through a proxy of the run's own: the two rows above, the new-site card on an unfinished task included. A goal's branch and finished work raise no card: a site not already allowed is refused (a finished task's any-site answer still counts for its own work until that lands), and named where the check is red |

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
| Codex worker | no | works | passes through | no | works | no | works |
| Codex worker, native session | no | works | works | no | works | no | no |
| The other vendor's CLI worker, on its plan | works | works | works | no | works | works | works |
| The other vendor's CLI worker, on your key | works | passes through | works | no | works | works | works |
| Key and local model workers | no | no | no | no | no | no | no |
| The fourteen CLIs that open only as yours | unknown | passes through | no for most | unknown | works for thirteen | no | unknown |

- **Plan mode**: on the other vendor's CLI the plan setting of Briefy's dial becomes the CLI's own plan mode when
  the worker starts, and the worker cannot leave it while the dial is there. On any other setting the worker may plan first
  on its own: it raises no card, its calls are still asked about as before, and its report names the plan's file. Neither Codex route has a plan mode to set; a Codex worker without Briefy's sandbox reads only while the dial says plan. A key or local
  model worker has no CLI mode, and Briefy's permission gate reads each of its tool calls instead.
- **Slash commands and skills**: a worker receives Briefy's brief as plain text, so nothing you type is read as the
  CLI's command. The worker on the CLI that reads `SKILL.md` skills loads your skills, commands and agents, and each
  plugin you enabled as its skills, commands, agents, output styles, hooks and servers alone, the plugin's folder they
  name being the one it is installed in, on its plan and on your key alike; on its plan it is also handed Briefy's own
  packs, all of them or those the repo names ([Packs](#packs)). A plugin's language servers start inside the worker's
  sandbox, where the program each needs is installed. The Codex worker reads your skills, those of your Codex home and
  of `~/.agents/skills`, where they live, through links in its private home, read-only in its sandbox, and is handed
  Briefy's own packs the same way. The native Codex
  worker is told of Briefy's packs and of those same skills of yours, each by its name, when to use it and its file, as
  its thread opens, and reads the file in its sandbox. The fourteen CLIs
  keep their built-in commands; most do not carry your own.
- **MCP servers** (on sandboxed work): `works` means the servers you added with `/context`. The worker on the CLI that reads `SKILL.md` skills also starts the
  servers your own CLI starts in that folder: your user-scope ones, and in a folder you trusted, the folder's own and
  the `.mcp.json` ones you approved, each inside the sandbox. The Codex worker also
  reads a copy of your own Codex `config.toml`, so the servers named there reach it. The first row of its first turn
  names each server that reads a variable the worker does not have. What the copy leaves out, and what
  the agent can read of it, is in [Safety](guide.md#safety). Key and local model workers
  have a fixed tool list and take no servers. Of the fourteen CLIs, one reads a copy of your own configuration, one
  is not established, and the others start with a configuration that is the room's, not yours.
- **Images**: every worker is sent text. An image you drop into the chat reaches the chat's own turn; in a line that
  asks for work it is copied into the project's `Files/` ([Files you drop](#files-you-drop)), where the worker reads
  it. Inside the jail the clipboard is not reachable, so pasting an image into a jailed CLI is
  blocked; a typed file path has not been tried. A copy a CLI asks its terminal for (OSC 52) is passed on to your
  own terminal only from the pane you are typing in, so your terminal's setting decides whether it reaches the
  clipboard. Each one is said in one line, and one over 65,536 characters is not copied. Pictures a worker's CLI draws in its own terminal (the kitty graphics protocol, iTerm2's
  inline images, sixel) stay on its pane: Briefy reads each one, keeps it on the row it was drawn at as that row
  scrolls back, and draws it again with your terminal's own picture protocol, or as one line with its size where your
  terminal draws none. A pane keeps at most 8 MB of pictures; past that the oldest becomes a line saying it was let go.
  A picture that would cost more to read than its own size allows, or that Briefy cannot read, becomes a line with the
  reason, and the pane goes on.
- **Output Briefy does not model**: a message or content block from a worker's CLI that Briefy has no row for is shown
  plainly, as its kind and its text, never dropped. The chat does the same for its own CLI: one row per kind in the
  turn, counted (`×2`) when the kind comes again. Briefy counts these by CLI and version, and when a version sends
  some the update note and `briefy doctor` say so once: "<CLI> <version> sends N kinds of output Briefy shows only
  plainly". The note never holds work.
- **Session resume**: a paused or restarted task reopens its own session on both Codex routes and on the other
  vendor's CLI. Key and local model workers keep their history in memory only, so a restart starts them fresh. One
  of the fourteen CLIs has no session a room can name.
- **Hooks**: on sandboxed work the other vendor's CLI worker runs your own hooks inside the sandbox, beside Briefy's own check before
  each tool call. It keeps each command hook its CLI runs through its shell, which is how a command enters the
  sandbox, and each prompt hook, which starts no program; their scripts in the `hooks` folder of your CLI's config
  folder are opened to the sandbox to read. A hook with `args`, a PowerShell, http, agent or MCP tool hook would run outside the sandbox, so it
  is left out, and so are the repo's own hooks; the log and `briefy doctor` name each one. The native Codex session
  has hooks switched off; where an administrator turns them on for every Codex on the computer, the repo's own stay off,
  and the task says once which hooks of the computer run there. A chat on Codex does the same.
- **Codex features an administrator turns on**: where an administrator turns apps or plugins on for every Codex on the
  computer, a chat and a native Codex task turn them off for their own session, with the plugins' tool servers, and say so
  once. A plugin that the administrator's own file turns on by name stays on: Briefy names it, and may not be asked about
  every call of it.
- **Codex workers' hooks**: the Codex worker runs only Briefy's own check before each call, from a hook written into
  its private home; your hook files are not copied there.
- **Codex's helper program**: a Codex worker's sandbox reads the one helper file that lies beside the Codex program, since
  newer versions run no command without it. Nothing else in that folder is opened.
- **Sub-agents**: the other vendor's CLI worker starts its own when its work asks for them; each runs inside the worker,
  in its jail, and every call it makes meets the same rules. `fanOut` in your limits sets a lower count, 0 for none. The
  Codex worker starts its own the same way; what each spends is read from its own session log and booked to the task,
  and one still at work when the turn ends is said as usage unknown, never zero. The native Codex session has them
  switched off.

An administrator can set Codex up for everyone on a computer, in `/etc/codex`. The native Codex session runs there.
Where those settings change how Codex runs, the task or the chat says what they change and names the file. The tool servers of Briefy's Codex profile and of the computer run in the worker's sandbox,
so what one can reach is what the task can reach, and the credentials its settings hold are inside that sandbox too, as they are
for a worker on the Codex you installed ([Safety](guide.md#safety)). A server you signed in to through OAuth is not signed in there, and Briefy cannot sign
it in for this worker. A token that `bearer_token_env_var` names, and the variables in `env_vars`, are read from an environment
that does not hold them, or holds few. A server that does not start there is named on the task, with what Codex said of it; one
that starts and then fails its calls is not. A server whose request headers come from a program (`http_headers_helper`), or that
the settings place outside that sandbox, is off for the task, by name, and so is an app whose calls would not come to Briefy. A tool server those settings let nobody move or turn off runs beside your own work only: a task from another sender goes
to the installed Codex, or says what to do where there is none.

A native Codex worker may run your own work without Briefy's sandbox. The sandbox and approval settings of your own Codex
are not used there: it asks Briefy before every command, edit and call of a tool server, the dial decides each one, and no
sandbox of Codex's is behind a yes. Its sub-agents are off, as in the sandbox. Where an administrator's settings keep a
command from asking, or git from asking at a push, the task runs in Briefy's sandbox and its row says which.

The Codex worker may run your own work without Briefy's sandbox too. It then runs on your own Codex settings, and on Codex's
defaults where you set none: its approval policy and its own sandbox decide each call. What Codex asks goes to Briefy's
permission dial, and to you on a card with its reason where the dial asks. A yes may stand for the worker's session where
Codex offers that; one that stands longer you give in your own Codex, whose command rules the worker reads as it starts.
There is no card for the whole session. Before whatever Briefy asks about itself its card comes first, and your yes there
answers Codex's own question about the same call, once: the card says so. Where Codex then asks for a host, for more access
or a second time, you are asked again. A command that a rule of the computer's lets a person alone allow (Codex 0.177.1) is
yours to answer each time. The dial's plan setting lets a turn change nothing, and `manual` has each call ask. The first row
of the task names the sandbox mode Codex runs in, and a tool server of yours that did not start is named as above. Where an
administrator's settings keep Briefy's own check or git's ask from the worker's commands, or the Codex picked is older than
0.166.0, the row says which and the task runs in Briefy's sandbox, and so does later work in that repository until Briefy
restarts. What a turn left running, its sub-agents included, ends with the turn.

A chat on Codex asks Briefy about every call. Where an administrator's settings decide when Codex asks, what you type at this
machine runs on Codex's own tools as the computer sets them, and git asks you at a push; `^Z` does
not cover the edits Codex makes with those tools. A line from a
phone, a script or another agent, and a turn the chat takes by itself, get Briefy's tools alone.

When you open a CLI yourself, more of it is yours:

| Opened by you | Plan mode | Slash commands and skills | MCP servers | Images | Session resume | Hooks | Sub-agents |
| --- | --- | --- | --- | --- | --- | --- | --- |
| The other vendor's CLI as a room, on its plan | passes through | passes through | passes through | unknown | works | passes through | passes through |
| The other vendor's CLI, attached to a running worker | works | passes through | passes through | unknown | works | passes through | works |
| Codex as a room | unknown | passes through | passes through | unknown | works | passes through with no sandbox, else no | passes through |

- In these three the MCP servers are your own, not the ones from `/context`.
- Attached to a running worker you share that worker's sub-agent limit, where you set one.
- In the sandbox a Codex room trusts only the hooks the room itself writes, so your own do not run. With no sandbox the
  hooks your own Codex trusts run beside them.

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
- **Workers are peers.** Two agent CLIs (one runs its installed binary on your plan login, or its SDK on your key), plus Briefy's own loop on an API key from either of two vendors or a local model, all
  behind one adapter. Every sandboxed worker's commands go out through the same proxy, with the same cards; where no proxy
  runs, the commands of Briefy's own loop reach nothing. One warm spare per adapter, in the repo that last had a task, hides the boot for a task that fits
  it. A spare a crashed daemon left unclaimed is removed at
  the next start; one a task holds, or one with uncommitted work, stays.
- **A worker's git writes its own checkout and none of your `.git`.** Each task's checkout has a common folder
  of its own: its objects go to the checkout's own store, which reads your store behind it, and every other entry links
  to your `.git`, so your branches, config, hooks and remotes stay live in it. Briefy takes the worker's objects into
  your store, checking each one's hash, before it reads the checkout, and before it removes one, a checkout a stopped
  Briefy left behind included, and one whose folder is gone before git prunes its git folder. A checkout whose git
  folder no longer names it back, or whose objects cannot be taken in, is removed all the same with what its own store
  held, and the daemon log names what that was. Your `.git` is held read-only as one folder, with only the
  checkout's own git folder open in it, wherever your repo lies, and so is the checkout's `.git` file. Git you run yourself in a task's folder still reads what its worker wrote: its files, its index and
  the checkout's own store before yours. Read a task's work from your repo (`/diff`), not through git in its folder. A
  commit you make there on a branch of your own is taken into your repo while the task runs, and otherwise when Briefy
  next reads the checkout. A goal's checkout is on its branch and keeps your store, so a commit you make
  there by hand moves the branch to a commit your repo holds. The throwaway checkout a gate runs in keeps your store
  too, and its commands write none of it. A worker writes no branch, not even its task's
  (Briefy moves that one to the worker's commits), and no remote-tracking ref: a `git fetch` there brings the commits
  in, says it could not update `origin/…`, and `git fetch --refmap= origin main` fetches into `FETCH_HEAD` alone. Its
  `config.worktree` is read-only, so `git config --worktree` and `git sparse-checkout set` are refused in a repo with
  `extensions.worktreeConfig` on. Briefy writes that file again from yours, as `git worktree add` copies it, each time
  it sets a checkout up, including a checkout from an earlier version when Briefy restarts. A restart waits for those
  checkouts to be set up before it starts any worker. No lock in your `.git` is writable to a worker, so each of its
  commits prints git's `error: Unable to create '…/packed-refs.lock'`; the commit lands, and the worker's rules file says
  so once.
- **Each work folder gets the packages its own lockfile names.** A task or an agent tab runs in a checkout of its
  own. Where your main folder's install is current for that checkout's lockfile (`package-lock.json`,
  `pnpm-lock.yaml`, `yarn.lock` or `bun.lock`), its packages are linked in. Otherwise Briefy installs them once with
  the package manager's own clean install, inside the sandbox, keeps that install under its home, and gives every
  later checkout on the same lockfile a copy that takes no disk until something is written into it. The three newest
  installs of a repo are kept. A repo that tracks its packages, or has no such lockfile, is left as it was. Briefy
  never installs into your own folder: after a merge that changes the lockfile, run your package manager there. The
  checks of a merge run on your main folder's install where it is current, else on one Briefy made for checks alone.
  The first install for checks downloads its packages again and takes disk under Briefy's home. The line with the
  results of a check names the packages it ran on: your main folder's, or the ones the task installed. Where a check
  fails with no packages to run on, the line reads `not checked`, for want of packages: the merge waits, and no repair
  starts. A failed install is tried again after ten minutes. A merge, a pull request and a finished goal are checked on
  Briefy's own run: a check that passed while the task worked runs once more there.
  Only the packages at the top of the repo are given, so a command run in a folder below it (a workspace member, a
  nested project) can get another version than in your main folder. Briefy looks up each such folder's packages in both
  and names the folder and the two versions in the worker's rules, on the task's start line, and on the verdict as
  `△ nested packages`; the merge's checks and a goal's say it too. It is a note and holds nothing back.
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
  Supervisor recall context and browser planner memory use stored task membership; callers without a task receive only broad facts.
  A worker's question is never answered from memory by shared words: the work's rules are already in its brief.
  It goes first to the chat, where the chat filed the work: the chat takes a turn of its own, and what it tells that
  task is the answer. Where it does not know, or has not answered in two minutes, the question goes on to you as a
  card, and only then to the default the worker is told of. On full-auto no card is raised: the default answers.
  When it hands over, a worker lists what only you can settle in `needs_answer`, and each entry is asked that way. What
  it assumed or left open goes in `open_questions`: it is noted on the task and under "Left open" in the report, and
  nothing waits on it. The worker decides which is which; Briefy does not read the wording. An entry from a session or
  report older than `needs_answer` counts as left open.
  Default-loop task briefs use stored membership and inherit that work's instructions
  without keyword overlap, including implementation, fix and review tasks. Unrelated tasks receive only broad rules.
  The existing memory store provides the shared applicability decoder and stored task context for these readers.
- **Capacity recovery covers every task turn.** The task runner handles it for builders and
  checkpoint asks, keeping completed work, token accounting and task limits across retries and live model changes.
  A full or unreachable model gets a two-minute cooldown; once you have said a task may move off a model that is
  down, new tasks start on its listed next model during that time, still limited to the same two models.
- **A chat reply whose connection drops says so.** When a model's API answers nothing at all (the connection was cut
  on the way), the same request is sent once more if no word of the reply had arrived, with the reason shown; cut a
  second time, it says the connection dropped and how to send it again. A reply cut after it began is not sent again
  by itself, since it cannot be picked up where it stopped: it says `The reply was cut off`, with the resend as your
  step. A host that was never reached (no address, no route, nothing listening) says `Can't reach the model`. These
  are read from the error's own code and status, never from its words.
- **An API's 429 holds its route.** A worker on an API key whose API answers 429 holds that route as a usage refusal;
  the same digits or the words "rate limit" in a failed task's error hold nothing.
- **A plan's usage limit holds a task, never fails it.** When a worker's CLI says its included usage is unavailable
  or its plan's limit is hit (session, weekly or a model's own), while its worker starts or mid-turn, the task waits
  on the login you chose, never another one or a key. Its row says `quota: waiting 42 min — resumes 2026-11-02 13:54`
  when the CLI named its reset, in your local time; where it named none, the first try comes after 15 seconds and the wait doubles up to
  5 minutes. Then the row says `quota wait ended — carrying on` and the same start or turn runs again; `/kill`
  ends the wait.
- **The native weekly heads-up keeps your answer through reset-time corrections and restarts.** Its saved week identity follows the nearest provider week; the meter and reopening time still show the latest reported reset.
- **Native workers ask Briefy before each command, file change and context tool.** Each one is checked against Briefy's
  rule against moving the checkout's HEAD, and a refused one does not run; the model is told
  it was rejected and the turn goes on. A browser or device goal is a command, so it
  is checked the same way. Not checked per action: Codex's own web search, which runs on the vendor's side, and
  `view_image`, which only reads; sub-agents are switched off on this route, and typed input reaches no running
  command. A command's own child processes are not checked one by one, on any route.
- **Native workers check their task before each turn.** On continuation and resume a session goes on only while its
  task is there and not stopped; kept rules reach it as text in its brief, never as a hold. Missing task state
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
  completion and requires an ordinary resume. A message to a working native task does not end its assignment: its turn is stopped, and the task reads the
  message on the same session and goes on by itself; its report is checked against the request that holds the message.
  A changed brief, goal, rules or card, or a stop, still ends the assignment; continuation then requires confirmed
  retirement.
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
  `slowed: <why>` — `slowed: memory 12% free`. The board's row for a waiting task names what holds it — `plan 85% used`,
  `4 of 4 running`, `after 15` — in place of its age where the pane is narrow; its details say the whole line. The reason
  changes when the limit does, whether or not a task started or ended. Load does not cut every adapter alike: once Briefy has measured an
  adapter's workers (its CPU watch reads each running task's processes every minute, keeping the most one was seen to
  spend), each start of that adapter books those cores against the worker cores the load leaves, so light workers keep
  their slots while a heavy kind waits — `slowed: CPU 4.0 cores a worker`. Each start of an adapter not measured yet
  books one core, a build and a review alike; its measurement replaces the one core when it comes. Two limits hold them:
  builds between them never pass the machine's cores less one, and builds and reviews together never pass its cores. So a
  review still starts beside builds that fill their share, and the next review waits. The load does not shrink the cores
  such a start meets, and its held row says `slowed: CPU budget in use`. With `scale.countFollowsMemory` on, memory
  alone holds it. One start always runs, on the smallest machine too. Running workers and your answers are not held back. A plan's window slows
  only work placed on that plan: work moved to a billed key runs at your cap, held by the machine and the day's budget.
  Its sub-agents fan out under the cap their task met. A start that names no adapter meets every plan's window.
- **A task that holds the machine says so.** A running task whose processes hold `workerCores` (half the machine's cores
  unless you set it) at each of ten looks a minute apart says once on its row what ran and how much it held, and goes on:
  `/pause` or `/kill` is yours. Only processes over half a core count. A task you drive yourself — a room, or a worker
  whose terminal you opened — is not said. These worker readings do not feed start admission.
- **The machine sets how many run at once.** Unless a setting or the repo names a number, the daemon runs as
  many workers as this machine holds: the smaller of what its memory share holds and its cores less one.
- **Reviews have places of their own.** As many reviews may run at once as workers may, counted apart: a review never
  waits for a worker's place, and a repo's own worker limit counts only its workers. Reviews and workers still share
  the machine's memory, its cores and a login's sessions, so a review on a full machine waits, ahead of
  every new build, and its row says `memory budget in use` or `slowed: CPU budget in use`. `/status details` says both
  counts: `fleet · 3/4 running · 1 queued` and `reviews · 1/4 running · 0 queued`. Where the screen is too short for
  every task, its last row says how many are left out, as in `4 more below`. The
  tasks screen's header draws the review places beside the workers' while a review runs or waits: `slots ▰▰▰▱ 3/4    reviews ▰▱▱▱ 1/4`. On a screen too narrow for the gauges it says the
  numbers alone, `slots 3/4  reviews 1/4`, and where those do not fit beside the title either they wrap onto the next
  row. `/study` counts the review places' time apart from the workers', on a `review place time` line of its own.
- **Settings are keys, not sentences.** The settings dialog keeps its choices — the co-author line, how and where
  work merges, where new memory is kept, the worker counts and the two spend limits — under `prefer` in
  `~/.briefy/config.json`, by project (`""` for every project). A rule that names one of these is
  told to agents as text and sets nothing. With the co-author line allowed, the chat is told Briefy's line with each message
  and a worker as its task starts, beside whatever line the agent's CLI adds; a project whose `.briefy.json` `attribution`
  is `none` keeps it out, and the row says so. The dialog once kept
  its choices as rule lines; each such line it wrote moves to its setting once, at the next start.
- **A task that waits on you holds no slot.** Once a worker has waited on your card long enough for Briefy to end its
  process, the row says `waiting on you · parked` and its slot goes to the next task, in any repo. Once you
  answer, the task goes on in the same session at once, ahead of everything waiting, even where that makes one more
  than your limit. Its new process needs memory and cores as any start does: where the machine has none left, its row
  says so until it has. While the process is still there, the slot stays taken, except for a browser or phone goal the
  chat started: its worker only waits for the goal, so its place goes to the queue while the goal's card is open, and is
  taken again at the answer, even one over the limit. Its memory and cores stay booked all the while.
- **The queue goes by need.** Of the waiting tasks that can start now, a freed slot goes first to one you put ahead
  with `/first`, then to a review or a review's fix, filed as its own task or sent back into the task's own session,
  then to build work. A review waits only behind other reviews, for a review place:
  `queued · review · next for a slot · 4 of 4 reviews running`. Reviews and workers still share the machine's
  memory and cores: where they are short, the freed bytes go to the better rank in either lane, and a new build takes
  none a waiting review needs. It starts beside the review only where both fit, so a review never waits behind new
  builds. A heavier task that four lighter starts went past while only memory held it keeps that memory, from a review
  too, and starts first once it fits: so one heavy task never waits for ever, and two waiting tasks never each wait
  for the other's memory.
  Waiting moves a task up: for every four slots that went past it to a better rank while it could have started, it
  climbs one rank, as far as a review's and never to `/first`. So reviews, by rank alone, delay build work
  but never hold it back for ever: a task that has climbed goes before newer work of its repo in that rank. Its row
  keeps its own rank's name, and its place counts the climb. The count starts again when the daemon restarts. A queued row names its rank, and its place counts
  every better rank ahead of it: `queued · review · 2nd for a slot · 1 of 1 running`. `/pause g3` holds **Improve checkout** (g3) and its
  queued tasks where they stand, with a notice naming **Improve checkout** as paused, while other work takes the slots, until `/resume g3`.
  You can pause planned work before it has tasks. A plan that arrives during the pause stays saved until you resume;
  it does not start tasks, even on full-auto. The hold survives a daemon restart.
- **The queue takes every start.** `queued` in the `limits` of `~/.briefy/config.json` sets a bound of your own: a new
  build start past it ends with `the slot queue is full`, and `/resume 7` starts it again once some have started. Work
  you put first, a repair, a review or its fix, and a task that had its place always queue. Stopping,
  steering and `/status` never wait in this queue.
- **Heavy checks wait for room.** Repo hosts share the daemon's machine-wide check queue. It runs a fixed number of
  heavy checks at once: one lane for every two CPU cores beyond the one Briefy keeps for itself, never fewer than
  one. A new heavy check waits for a free lane; running checks continue. The load average does not hold a check. During
  verification, a task with a queued check says `checks waiting for room in the machine’s check queue`; a free lane
  says nothing, and the message clears after that task's last parallel wait ends. Waiting uses none of the check's
  execution timeout or its remaining related-pass budget. A check runs for the `minutes` it declares, from 1 to 1440
  (a day), or five where it gives none. One that runs beside other work of Briefy's gets two threads and a 2 GB Node.js
  heap, so several fit on the machine; one that starts with no other checkout's check and no other worker running has
  neither limit. A check that always needs more says so in its own command, which wins over both:
  `"run": "NODE_OPTIONS=--max-old-space-size=8192 GOMAXPROCS=8 make check"`. This queues checks; your answers do not wait on machine
  load. Workers' own test-run load constraints remain worker instructions.
- **Timed-out cases get a run alone.** When a completed verification batch names only
  test-case timeouts, those cases run alone directly, without repeating the batch. Every named failing file gets
  its isolated runs, one after another, even when more than 20 files failed. A declared scoped runner keeps isolation from selecting nearby files
  again; Vitest and Jest use the full case name as a literal filter when available. Only timeout failures that all
  pass alone recover as a `load, not the change` warning, retaining the red-run counts and last red evidence in
  scoped and related passes. Other named failures get a confirmation run and isolation; an assertion keeps the check
  red even if every isolated run passes, including a file with both an assertion and a timeout. For a worker's task
  one more question is asked of that red, below: was it there before the task began. A failure alone, a run
  with no tests, or missing isolation evidence cannot establish timeout recovery. A whole-check execution timeout
  is not retried through this recovery path.
- **A branch with no change is never done on its word alone.** Where the report lists changed files and the branch
  changes none beyond its base, or the checkout holds uncommitted files, the task is sent back at once without running
  any check. Where the report lists no change, each declared check runs once on the tree as it stands. Only where
  every one passes, or none is declared, does the task end `nothing to do here`, its note naming the checks that
  passed. A check red there as it was before the task began, and not asked to pass (below), holds the task for you,
  on full-auto too: a card says `finished with no change — test failed the same way before this task began`, and
  **retry** sends it back to the worker with what failed while **accept** takes it as done with that said. A red check
  that is the task's own, below, goes back to the worker. A check that only ran past its time limit raises the same
  card any timed-out check does.
- **A check reaches what its task may.** Each run of one is given a proxy of its own, shut with the run. Through it go
  the hosts on Briefy's list and those you allowed always for the repo; for a task's check, also what you answered that
  task's worker: a site allowed once, or any site for this task while that answer holds, which is until its work lands. A code host or package
  registry is read, never written to. A new site while the task is unfinished raises the same card on that task, and
  the wait is not charged to the check's time limit, up to 3 minutes in all for one run: past that, or once the tool that
  asked has given up, the site is refused for that run. A check of a goal's branch, or of work that is over, asks nobody:
  a site allowed once counts there only where every task of the goal was allowed it. A check run on somebody else's
  pull request, or one that compares two attempts at a task, reaches nothing past this machine. Each site let through
  without a card is recorded on the task. A changed answer means a check runs again rather than reuse a saved pass, and a red
  that was refused a site is never given to another task asking the same.
- **A red check says what it was refused.** The red goes the way of any other, back to the worker or into the goal's one
  gap task, with the hosts its run was refused named beside what failed. This reads what the proxy refused, never the
  check's words. A tool that ignores the proxy variables reaches nothing; a red check that had one says that it had no
  direct network here and what was tried, read from the system's own record of the run: the sandbox's refusals in the
  system log on macOS, the counters of the run's own network on Linux. It is a fact beside the red, never the cause, and
  is left out where that record cannot be read, as by a macOS account that may not read the system log. Where all of
  Briefy's proxy ports are taken, the run has this machine alone, and a red one says so.
- **A check that was already red is not the task's, unless the task asked for it to pass.** When a check refuses a
  report, Briefy runs that check once more on the commit the task started from, on the failing files alone where the
  check names them. Every failing case failing there too, by its full name, or the same words and the same exit status
  from a run that names no case or never started, means the failure was there before the task began. Where a run
  names its failing cases and some are new, the agent is told which cases are new since the task began and which
  failed before it too and are not its to fix; where the two runs cannot be told apart (different words and no names,
  a different exit status, or a run cut short), it is told that, with the reason and the last ten lines the check
  printed on the starting commit. Where nothing new is known of any red left (each cannot be told apart, or only ran
  past its time, and one at least cannot be told apart), the work goes back once in the
  task's life, asked to fix only what its change caused and to say so where nothing is its own; after that it waits on a
  card for you (**retry** or **accept**), whatever the dial, and never fails the task. A report that claims no change,
  with nothing else red but its empty branch, waits on the card at once. A check the task's own done-when names
  is the task's to turn green and is never set apart this way: when the chat files a task whose ask is to make a
  failing check pass, it gives that check's name or command as a done-when entry of its own, exactly as `.briefy.json`
  has it (`test`, `npm test`), and Briefy compares the entry with the declared name and command. For any other such
  check, Briefy asks the judge whether the task asked for that check to pass. The judge reads the task as it was filed
  and everything you have said to it since (your `/tell` and `/resume` words and your answers on its cards, which win
  over the filed words). It is one call on your chat's model, through that model's door with no tools, booked on the
  task as the chat's own calls are, held while your plan's usage limit is reached, and on a local model sent in its
  turn, as any conversation on it is. Briefy asks once for each such
  check and keeps the answer for the task's later rounds. Once you say more to the task, it asks again. Where the task
  asked, the red is the task's and goes back to the agent like any other (below), and the row says
  `test failed the same way before this task began, and the task asked for it to pass — the worker’s to answer`.
  Where it did not, the report is taken, not sent back, and the row says
  `still red, as before: 2 tests already failing on main`. It is still red, so full-auto does not merge it;
  where the run counts no cases, or was stopped at its time limit, it says
  `accepted over red checks: test — the verifier: test failed the same way before this task began`. Work a red check
  holds is yours to land: its done line says `/merge N checks it again and lands it if green, /drop N discards it`,
  never that Briefy lands it next, and a check that never ran says so in its row's own words, not as a red taken over.
  `/merge` runs the declared checks on the merged tree (or the merge queue runs the suite) and lands only on green; to
  land such work, make the check pass, change what the repo declares, or merge it by hand. Where the judge
  gives no answer, the check stays red and goes back to the agent like any other, and the row says why. That happens
  when the chat is not up yet, when its model has no door without tools (an agent chat such as Cursor or Copilot, or
  integrated plan chat, `/settings plan-chat on`), when the call fails, or when the answer is neither yes nor no. The
  row then says `test failed the same way before this task began, and the judge could not say whether the task asked
  for it to pass (test: …) — the worker’s to answer`. The next round asks again. Where no model is set up for the
  judge at all, nobody can be asked: the check is set apart as red before, and the row adds `no model is set up for
  the judge, so none could be asked whether the task asked for test to pass`.
  A check the task was filed to turn green is never set apart this way, and the judge is not asked about it. When the
  chat files a task whose ask is to make a failing check pass, it names that check in the `checks` field of its
  hand-over, on the task or on the one piece of planned work that is to fix it. A name `.briefy.json` does not declare
  where the work lands is refused, with the names it does declare. The names are kept with the task: each of those
  checks runs whole on every report, whatever files the change touched, and a red one goes back to the worker however
  long it has been red. A `Done when` line that names a check is a line of the brief like any other.
- **Any other red goes back to the agent that did the work**, with the check's own output, for at most two more tries:
  a new failing case, a failing test the task itself changed, a check the task was filed to turn green, a check red
  before that the task asked to pass, or a run on the starting commit that could not be read.
  The tries are counted on the new failures alone: a check that failed the same way before spends none, nor does one
  that cannot be told apart, whose one send-back is free. The same new failure twice ends the tries: where the run
  named its new failing cases, each is compared by name and all the run printed under it, so a count moved by the old
  failures is not progress and the same test failing another way is; otherwise the two outputs are
  compared with only their clock masked (times of day, durations, decimals), so a failing count that changed, in any
  runner's words, is progress and not a repeat. Then a card comes up where you can be asked:
  **retry** sends the work back again and **accept** takes it as done; with nobody to ask the task ends with what the
  check said, its branch kept. Briefy files no other task to find whose fault a failure is, and repairs no branch on its own.
- **A chat's own change is checked at the end of its turn.** Where the chat's model changed code in your checkout, with
  its editing tools or through the shell, Briefy runs one declared check that fits the change once the model has answered,
  on any model and any CLI, and shows the run as a row. A check the model already ran on those very files is not run
  again. The line under the turn says which check passed or failed and marks one the chat ran itself. It also names
  the declared checks that cover the change and that Briefy has no result of. A check the chat ran inside a longer
  command is one of those: that command's end is not the check's. In your folder the check may write only ignored build folders, so one that fails there is run once more in a
  copy of the same files, where it may write, and passes if it passes there; the row says so. The copy holds what git
  tracks and new files, not files git ignores such as `.env`, which are never copied. Where the check fails there in
  another way than in your folder, the copy lacks ignored files your folder has, and the files from before the change
  did not pass in such a copy either, the row says that it could not be checked here and names those files. The model is
  told once what was printed and that those files may be the cause, and judges for itself. Where no copy can be made, the row says that the check
  could not run and why, never that it failed. A red goes back to the model once, with what it printed, for one more go in the same turn; it is never sent back twice. A red
  the files already had when the turn began is said to be from before and is not sent back.
- **A report with a field missing or wrong is asked for once.** Everything else in it is kept, and the worker is told
  which field could not be used and why, in the same session. Its second report is laid over the first, so what it
  leaves out is not lost. A task makes this ask once; a report still wrong after it, or none, leaves the first as it
  was, its notes naming what was dropped.
- **A refused worker route holds its tasks together.** A sign-in or usage refusal pauses the affected tasks on
  their selected login and billing route, with one shared card for the incident. **Check again** rechecks the
  diagnostic; settings changes and recovered usage also trigger a recheck. Tasks resume when their route is ready.
  The holds and shared card survive daemon restarts. **Keep paused**, an explicit task pause and a paused goal
  remain under your control; recovery does not override them. Failed diagnostics and failed resumes show their
  reason on the task.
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
  task's tokens, as the leg's own do.
- **A silent start has a deadline.** Any activity from the worker at the start of a turn,
  including thinking, ends the startup wait; a card waiting on you holds its clock, and so does a wait for the first word
  of a local model, which says nothing while it loads. With no activity for five
  minutes, Briefy interrupts the turn and reports the last observed startup stage, where available, without claiming a cause.
  Before the task has done work, its available routes get an initial silent attempt and at most one durable startup correction. After two, the failure
  says `startup recovery stopped after two silent attempts`; if the routes run out, it stops sooner. The task is then
  paused, and `/resume` starts it again with new attempts.
  A task that has already done work keeps its checkout for recovery, its row saying why the session was ended,
  including when the turn asking for a checkpoint never starts.
- **A stalled turn keeps its work.** After a turn's first activity, its clock counts silence, not its age:
  a tool call still running or a card waiting on you holds it, and so does a wait for its turn on a local model or for
  that model's first word;
  the silence after any of them is counted from its end, not from before it. A turn whose first 5 minutes bring only the
  vendor's retries, or a later silence of 15 minutes, says so on its row —
  `vendor: waiting for <model> — <why>; goes on from its checkout if it stays silent`.
  After 15 minutes of silence the session is not asked for a checkpoint it cannot write:
  it is ended, its row says so, and the next worker takes up its conversation, told what happened, on the same CLI. Where that CLI cannot
  take it up, refuses it, or is silent again before it did anything, a fresh session takes the task up from its worktree's
  diff and commits. That hand-over is not counted as a leg.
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
  owner words with the exact original request reference. A goal's finish also reads original task filing events,
  including removed and carried parts, rather than treating a shortened replacement plan as the request.
  Owner steering changes the requirements; removing a task records its disposition without claiming its work
  was delivered. Missing legacy originals are disclosed, unreadable or replaced bound references hold, and
  input overflow holds instead of dropping protected goal words. The completion basis includes these references
  and filing records; older goal completion proofs require a fresh check. A goal finishes on its tasks' declared
  checks and its branch's, with no model judging it, so this does not establish semantic coverage of every requirement.
  On the goal's combined branch, the tests that reach every file the goal changed run, however its tasks' own runs
  went: a task's passing run says nothing of how its change works with another's. A failing test there is the declared
  check's red: the goal files one task to fix it, and fails if it is red again. Only a run cut at its time limit
  before it named a failure is unknown, and is left to the merge's full run.
- **Accounting parents persist with work.** Direct front inputs and stateless tool calls carry their durable
  request into task/goal filing; compiler calls and existing review bills resolve that parent.
  The parent is bound atomically and cannot be replaced when work resumes. Legacy work receives one explicitly
  labeled accounting root, with its original front request unknown; historical usage is not reassigned.
  Worker supervision captures the parent and creation stamp before preparing a model call, then rechecks them
  before dispatch; replacements and restarts preserve it. Child publication and execution wait for the outermost commit; rollback starts neither and resolves
  the waiting caller with an error. Task-less eager spec drafts and managed provider callbacks still need original
  parent propagation; direct background entries remain explicitly legacy/unattributed. They never borrow a mutable
  current turn. These remaining callers do not establish full original-parent coverage.
- **Worker admission requires a readable ledger.** A ledger that cannot be read holds new worker turns. Usage that
  came back incomplete holds nothing: it stays marked unknown, and on an API key its reserved tokens stay counted in
  the day. A reviewer refused by spend ends the review with its
  reason on the task row, without a fallback session or an endless wait; temporary route-capacity waits remain.
  Spend is checked again after a queued worker gets capacity, before acquiring its
  worker, and immediately before sending a turn. Known native input with unknown cache subdivision is counted
  without a cache discount. Billed worker turns also acquire a positive durable token reservation bound to their
  exact dispatch, worker and request. Unresolved reservations remain held across restarts and day boundaries.
  Recovery never refunds from a missing local worker, elapsed time or stream EOF. Raw OpenAI settlement requires
  the installed producer to close, every exact invocation to persist terminal usage and consumer closure, and
  explicit single observed SDK fetch coverage with no redirect. Hidden or repeated transport attempts and missing
  usage keep a key worker's claim held; a CLI turn's claim closes on the usage it booked, or as unknown and still
  counted. A key worker's claim that no call ever opened under, its leg ended or its process gone, is settled at
  nothing, since a call installs its producer before it is sent and an ended leg refuses one, so the task's next leg
  can claim and the day counts nothing for it. A daemon's start closes what the process before it left open, once; attaching another
  repo leaves the claims of the work already running alone. For a CLI turn this is advisory admission, not a finite per-action cap, and none of it is a statement of all
  remote billing. Chat replies and Briefy's own side calls on a key reserve their most tokens, which the day counts until
  their usage is in; they are never refused for it. A key worker's call the day cannot hold is not sent.
- **Correction limits belong to one start of a task.** Verifier retries, report/headline rewrites,
  proven startup repairs and silent-start recovery keep durable counters across a restart and a model rotation, and are
  charged before dispatch. `/resume` always starts a stopped task again, whatever ended it. A correction charged but
  never made is taken up as it stands, charging nothing again, and its worker is told again what it said; any other
  start has new counters, and a worker whose checks refused its last report is told what they said, with your words
  after it where you gave some. Nobody's turn resumes a task by itself more than twice,
  and a goal's planner settles one task's conflict once: met again, the goal waits for you. Timeouts remain unresolved
  checks, not code defects, while an owner-requested recheck still spends retry allowance. A failed pre-dispatch marker
  starts no worker turn. The one review follow-up a request has stays spent.
- **Briefy's own checks send work back once.** A file left uncommitted
  beside the commits goes back to the worker with the reason. A test file of the base that the work deleted, moved or modified at all is a note at once, with git's own
  line counts (`a.test.ts -270 +270`: lines out, lines in); Briefy does not read what the lines say. Found again, it is a note on the verdict, for you and the reviewer. Only the project's checks, or a branch
  with no work on it, can end a task at its verdict.
- **Only money stops a task's work.** How many tokens or legs a task uses, a failure it repeats, the words its worker
  uses and a session that keeps going silent (replaced each time from its checkout) never stop it. The limits are
  dollars of billed money: per planned work and per day. `/budget <usd>` sets the first and `/budget day <usd>` the
  second, as settings, and a task a limit holds names the command that lifts it. The board's details show a task's
  tokens over every run it has had, once a leg has spent: `Tokens 1.2M`. A browser goal the chat holds in a session
  on your API key checks the day before each request: a limit you set ends the goal, and at the default one a card asks once for
  that goal. The request under way still ends, so a goal can pass the limit by one request. A chat on the installed Codex
  asks it before each turn what it is signed in with: on an API key the turn is booked at its model's price, or by its
  tokens where the price is not known, and counts toward the day; where Codex does not say, it is booked without a price
  and counts toward nothing. A chat on your plan's own CLI is booked as that CLI's workers are: nothing on the plan, and
  the CLI's own dollars where it says that an API account pays or that the plan draws its extra usage. A turn cut off
  before its end is booked at the price of the requests it made. A browser goal held in a session of its own on that CLI
  is booked the same way, once, when it ends. So is a question the chat asks that CLI once, outside its conversation,
  such as a task's judge: it is booked as the chat's, under the task it is asked for, and the one question a model you
  pick is asked first is booked as the chat's on every row, with no task. The chat says once which of the
  two pays, and those dollars count toward the day.
- **Planned work with nothing left but paused tasks waits on them.** When every task it has left is paused, or queued
  behind one that is, the planned work waits: its row and one notice name each paused task, why it is paused, and the
  `/resume`, or the open card, that lifts it. Until then it does not finish, its spending
  limit is not asked, and it does not hold the machine awake. Resuming, answering or stopping any task it names
  carries it on. No clock does, and no restart: a restart says nothing again. Tasks paused for an update go on by
  themselves in the next daemon, and planned work you paused yourself waits for your own `/resume`.
- **A resumed task reopens its own session.** When a task stops short of its end (paused for an update or by you,
  or stopped), its row keeps where its worker's session is. The next `/resume`, or the daemon after an update,
  copies that transcript into the new worker's home and starts the worker CLI on it in the same checkout. The
  session is told why it stopped and what to do now. Reviewers also receive their full saved request,
  checkpoint and your steering, even when reopening a session. A shortened continuation needs saved evidence
  of the request actually delivered to that same session; missing evidence sends the current full request.
- **A paused task gives its checkout back after a week untouched.** A task paused for 7 days with nothing changed on
  its row, and no run of it under way, loses its checkout on the next sweep (when the repo attaches, and when work
  merges). Its branch stays at the last commit, and `/resume` cuts a checkout from that branch again. A checkout
  holding uncommitted work is never removed. Rooms keep their checkouts as before.
- **A merge does not fetch submodules.** Where the work adds a submodule or moves one to another commit, your checkout has
  it empty or at its old commit after the merge, as after git's own. Briefy does not fetch it, since where it comes from is
  written in the work itself: the merge line and the news of the merge name each one and give the command that fills them,
  `git submodule update --init -- <paths>`. A task's checkout that holds submodules is kept, never forced away, because
  commits made in them may exist nowhere else; the task's row says where it is.
- **The chat adds a submodule with its git tool.** A command the chat runs in the sandbox adds no git repository
  below the project's root, a submodule among them: it is refused, or what it made is moved aside after it. Nor does one move or
  replace a submodule's folder; the git tool switches branches and updates submodules. The chat is told so, with the way that works: its git tool
  adds the submodule and pins it to a commit. That tool runs git in a submodule only where its store is one this repo
  made for it, and holds that submodule's settings to the same rules as the project's own.
- **Files git ignores that a task made outlive its checkout.** Git deletes ignored files with a checkout without a
  word, and they are not uncommitted work: an `.env` a task was asked to write, an `out/` folder, a video. So when a
  checkout is cut, Briefy records what git ignores in it (the installs it linked in, its rules files, what
  `.worktreeinclude` copied), each file with a stamp of its size and times, where no worker can write. When the
  checkout goes (the task ended, merged, was dropped, or a sweep after a restart gave it back) or becomes the next warm
  spare, everything else git ignores, and every recorded file the task changed (an `.env` it was asked to edit), is moved into a
  folder of its own under `~/.briefy/set-aside/`, readable by you alone, and the task's row says how many files, their
  size, and where they went; past eight it names the first and says where all of them are. A link is moved as a
  link, never followed, and no file is read; a checkout whose own folder is a link is not looked into, and stays. Three
  kinds are left, and the note names each: a dependency install with the lockfile that makes it again beside it,
  committed (`node_modules` beside npm's, pnpm's, yarn's or bun's lockfile, `.venv` beside `uv.lock` or `poetry.lock`), and a folder that marks
  itself a cache with a `CACHEDIR.TAG` (cargo's `target/`, pytest's and mypy's caches), both made again by the tool
  that made them (where the repo is gone, a lockfile the checkout holds and git does not ignore counts); and a bulk
  folder, one git ignores whole that holds more than 1,000 files and folders, such as a build's `.next/`. A smaller
  folder (`out/`, `dist/`, `venv/`, `__pycache__/`) and a single file of any size are kept, each time a checkout goes. A git
  repo of its own the task made in its checkout (a clone, a `git init`) is kept there whole too, whatever its size: git
  commits only a pointer to one, so its files and its own commits are on no branch. The same happens when `^Z` takes back a line's project with its tasks' checkouts, when
  `/repo remove` gives back a project's checkouts (the answer names what was kept), when you answer `delete` for a
  deleted folder's checkouts (said in each task's note), and when a sweep removes checkouts whose repo is gone or that
  git no longer knows (read by their own `.gitignore` files and the repo's exclude list as it was at the cut, said in the
  daemon's log). A checkout whose removal
  stopped partway, its `.git` already gone, is still found by Briefy's record of its cut. Where something cannot be
  moved, or git then refuses to remove the checkout (you locked it, say), the checkout stays with everything put back
  in it, and the note says what and why. Nothing removes the kept folders; delete them yourself when you are done with
  them.
  Reopening needs the same CLI that
  wrote the session, one whose sessions Briefy can reopen (both Codex routes and the other vendor's CLI), and the same checkout.
  The context must also be under the 60% / 200k line above; anything else starts a fresh session
  from the checkpoint. The worker's start line says `reopened its session`, or `fresh session:` and why.
- **The chat keeps no ledger of its own.** A chat turn is one model request: Briefy adds no record-keeping call after
  the answer and no call beside it. The conversation is the chat CLI's own, with its own memory as your settings have
  it; a standing rule is kept with `remember`, and the repo's AGENTS.md holds what every agent should know.
- **A restart keeps what was said.** A new chat thread is handed the old thread's account of itself and the newest
  turns: as they were, with what they read, where Briefy keeps the conversation itself, and else in words, inside 8k tokens.
  The chat says so in one line: `new thread · the old one held 850k · carried the last 9 turns whole, 3 before them in
  words · older tool outputs were let go before that`. Asked what was said, the chat recalls every word said in this repo's chat, by words or by date, and quotes it
  with its date, its turn and who sent it, or that the record does not say who.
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
  Briefy keeps no worker lessons and hands none to a task: what the next task should know goes in the repo's
  AGENTS.md, and each worker CLI keeps its own memory. Only an automatic PR fix is asked for lessons; a report that
  carries any shows them under "learned", and from an automatic PR fix's lessons Briefy offers a
  `check <name>: <command>` for the local gate on a card, never unasked. Lessons
  kept before this change stay in the store, off the card and out of every brief. Worker decisions stay stored and
  readable, off the settled project card; owner-authored instructions and decisions retain their existing authority.
  A standing-rule or command change requires an actual owner answer.
- **A default-loop brief says where the worker runs.** The daemon reads its host's OS and shell and the jail the worker was given —
  BSD or GNU tools, zsh's globs, the network the jail lets out — and the brief says so, never assumed. A jailed worker
  is told to keep its `BRIEFY_JAILED` mark, to report a check the jail cannot run as host-only rather than rewrite what
  it expects, and, on macOS, that the jail refuses a sandbox started inside it. The same brief carries the habits
  reviews kept asking for: rerun a red under load in isolation rather than rerun the suite; default-loop verification
  recovers timeouts only when they pass alone, while assertions still block; look at the code, the log and the card
  before asking; run a command you add, once, and quote it; no assertion that could not fail; and save each finished part
  to disk before a slow step. Briefy makes the commit when the worker reports.
- **Owner words have a finite budget.** The words you gave planned work, its settled decisions included, travel
  whole in a worker's brief; where they do not fit its budget, the brief is refused and that turn does not start. What
  you said to one task (card answers, `/tell` and `/resume` words) is repeated in later briefs and its review whole,
  each on one line, from its newest 200 answers and messages; where it had more, a line says that older ones are not
  carried. A message the chat worded for you is carried as the line you typed, with the chat's wording after it.
- **A brief is signed** by a key that never leaves your machine, so a worker cannot claim it answered a different one.
- **Every feature has a key or a command**, and every daemon method is in [docs/sdk.md](docs/sdk.md): unit tests keep
  the live methods, terminal paths, command and key registries, and SDK tables in step.

</details>

A finished change gets one review, started once its checks have passed. A small change is read in one call; a bigger one, or one that made a file, by a reviewer's own session. Its must-fix get one fix round: in the session that wrote the work, or in one fix task where that session cannot take them. Then Briefy runs the check each came with, and one still red, or with no check to run, is a note on the work. Where no fix task can be filed either, they are notes at once, with why. No second review reads the fix.

A repair of a conflict, whether it brings your branch into work or a goal's task into the goal's branch, is reviewed too, and its review reads only how it resolved the conflict, not the work it brings in, which had its own review. A repair whose merge no longer met a conflict when it ran had nothing to resolve: it ends not reviewed and says so, and the goal goes on, counting it as not reviewed. A merge that git says met a conflict, where the read shows no resolution, holds with that reason.

A review that could not finish says so on its task: `review: task #26 gave no verdict — …`, with the command that asks for another. It is never shown as a review that found nothing, and it never holds the work.

A reviewer that could not read part of the change, such as a binary file, names that part in its report. Briefy then asks once more for a full review, which is told what could not be read. It does not where everything missed was for sites the reviewer names and you said no to on that review's card: a second one would only ask you again. A card nobody answered is no such no. Where that one cannot read it either, the work goes on, and the chat, the board, `/report`, the merge's note and the pull request say `not reviewed: the reviewer could not read …`. It is never counted as reviewed or as having no blockers; what the reviewer did find in the rest is handled as any finding is. A must-fix it found is kept on the task at once, and only a full reading that no longer finds it takes it back. Where the full reviews end without a verdict, full-auto still gives it the one fix round. Where a restart cut a review off, the next start asks it again from the work as it stands, for work that finished within the last day; a review you paused waits for its `/resume`. The reviewer is shown what the repo decided, with its numbers.

Request diagnostics accompany `/failures days`. The denominator is unique retained original front requests currently bound to work in this repository, using the existing request reference and creation time. It excludes chat-only requests, deleted work with no remaining binding, and legacy/unbound work; it is not a lifetime request success rate. Failure, correction and owner-needed observations overlap. Owner-needed counts only observed waiting review holds, not all owner interventions. Failed goal settlement or planning events count alongside task failures; a completed crew alone does not establish goal success. A waiting review decision establishes a review hold; a retry grant records a correction only after its durable charge. Labels use a fixed MAST-derived vocabulary. Verification labels identify an observed failed-check correction, not a human-validated root cause; other runtime failures remain unknown. Sampled independent human agreement is still required before treating these labels as validated.

False completion and semantic outcomes remain unassessed: green checks, done rows, owner acceptance and reversals do not establish whether the original outcome was delivered. Missing annotations, uncertain correction history, truncated reads and read errors are displayed explicitly rather than reported as complete zeros. Diagnostic write failures never replenish allowance or turn a spent grant into a caller failure. Diagnostics retain the original request identity, task incarnation and concrete source event; they introduce no new execution or permission authority.

Headless request receipts commit with interrupted and completed usage bookings. A reopened worker suppresses
already-booked request observations before changing its active usage, model or context. Source-session identity
keeps an equally named request in another session separate. Receipt failures roll back the booking together;
old rows without request identities remain unidentifiable rather than acquiring invented source evidence.

A usage row's served model is only ever the one the vendor named. Where it named none, the row keeps the model
the call was asked for apart from it, and every screen says that one followed by `(asked for)`. Codex's app-server
names no model for a turn, except where it says it moved the turn to another; a thread's own `model` is its setting, and so is the one in the session log
`codex exec` leaves.

- **The hidden-edit guard works at any repo size.** The verifier lists the index to find files marked skip-worktree or assume-unchanged. The process thread keeps only those marked records, so a repository of millions of files does not cross to the daemon. A listing that cannot be read fails the `committed` check with its reason; it is never read as a clean tree.
