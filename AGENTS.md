# Developing Briefy

These instructions govern agents changing this repository. They do not configure Briefy's runtime.
This is the shared development policy; agent-specific entry points refer here. Current user instructions
come first. If `DEVELOPMENT.local.md` exists, read its owner-machine preferences too. Old plans, research,
reports and remembered task status are evidence to recheck, not current instructions or approval.

## Keep work bounded

- State the requested outcome and how to prove it. Keep implementation and review within that scope.
  Resolve routine choices yourself; ask for missing facts or sensitive actions requiring the user's authority.
- Extend an existing mechanism before adding another. Do not invent modes, terms or frameworks for a small fix.
- Keep one request through questions, recovery and review fixes. Reuse its task/session and identity; do not
  submit duplicate work or delegate recursively. Additional agents need authorization and distinct responsibilities.
- Before expensive work, set a time/usage budget and stopping condition. Default to one implementation plus
  at most two correction passes for the request, unless its explicit budget says otherwise. This is a work
  policy, not a performance claim. A new session, reviewer or restart does not reset the budget.
- Each correction needs new evidence and a concrete change. Repeated failure without progress, or exhausted
  budget, stops that loop: report the blocker, measured usage, remaining work and smallest next step promptly.
  Continue independent work where useful. Missing environments, inputs or quota are not code defects.
- Review material correctness against the original request. Report actionable findings together with location,
  evidence and impact. Later passes check fixes and resulting regressions; disclose any newly found serious issue.

## Use current evidence

- Read the implementation and callers first. Code claims cite the revision and file:line; distinguish main
  from proposed changes. Identify producers and readers before changing a shared event, key, filter or interface.
- Verify outside interfaces with installed source, help or a safe real call, and quote the relevant result.
  Before an architecture change, inspect established solutions; reuse one unless evidence justifies a difference.
- Measure a real baseline before a performance optimization. Compare equivalent workloads and correctness,
  recording revision, settings, elapsed time and total usage across work, reviews, repairs and failures.
  Keep cached/uncached usage distinct. Missing data is unknown, not zero. The 11x token ambition is not a result.
- Read focused files and log ranges; reuse evidence for an unchanged revision. Do not load whole research folders
  or repeatedly replay history into context. Runtime retry/budget changes need code enforcement and regression
  coverage, including recovery paths; a written rule is not an implemented guard.

## Check once and deliver

- Use an isolated worktree, preserve other people's edits and running work, and deliver through a branch and
  PR into main. Related tasks collect into their planned work's one PR. Keep hooks and required checks enabled.
- Run directly affected test files with
  `bun --bun node_modules/vitest/vitest.mjs run --configLoader runner <file>`, typecheck, and changed-file lint
  once after a code change. The strict rule below governs repeats and exceptions. Documentation-only edits need no tests.
- Extend the nearest regression test for a bug fix. Test observable behavior; use count assertions rather than
  millisecond timing. Never weaken assertions or disable a failing test to get green. An unchanged tree alone
  does not prove flakiness. Separate baseline failures; quarantine needs evidence, a repair and authorization.
- Report implementation, verification, PR, merge and live deployment as separate facts, with the revision,
  evidence and remaining limitations. A worker's `done` or a branch is not proof of the user's outcome.
- Commit subjects describe the change within 60 characters. Explain behavior and validation; no historical rule
  numbers or milestone codes are required. Respect the identity/privacy hooks and keep private records out of Git.

## Preserve boundaries and clear obsolete material

- Preserve the user's selected CLI, model, subscription/API route and permissions. Independent review may use
  a fresh session on the same subscription. Verify affected routes before claiming compatibility or UI parity.
- Sensitive changes need actual authorization. For authentication changes, verify current terms for each
  affected vendor; do not extract prohibited subscription credentials. Inspect live stores read-only.
- Inspect actual rendered affected UI states, including focus and resize. Product screenshots show the current client.
- Keep shared product and usage documentation current. Owner preferences stay in ignored local configuration;
  they must not duplicate shared policy or silently expand permissions. Never copy private plans into worktrees.
- Retire stale research, plans, prompts and helper files outside the build tree. A research label does not make
  a document current. Put work evidence in task reports or PRs, not accumulating daily logs or handoff files.

## Strict rule: Briefy adds proof, never replaces what the agent knows

Owner's rule (2026-11-29, restated 2026-12-05 after two months of case-by-case fixes). It binds every agent and session.

- Only these may block or hold work: spending money, publishing (push, PR, posting), deleting the person's files,
  secrets, and a red result from the project's OWN declared check command. Anything else Briefy checks is a visible
  note, or one retry with the reason — never a silent stop, a hold, a re-plan or a rewrite of the agent's words.
- Never fix a fault by teaching a rule another case (a new regex, word list or name pattern). Remove or demote the
  rule that caused it instead.
- Report `bun scripts/blocks.mts` with each delivery: stops by Briefy itself must fall, and the rules code
  (src/harness) must not grow. The static gate enforces the size (`npm run rules:size`): a change that shrinks the
  folder lowers the ceiling in `scripts/rules-size.mts` to the new count; only the owner raises it.

## Strict rule: the agent's CLI owns the agent, Briefy owns the work around it

Owner's decision (2026-12-20). Agent CLIs ship features daily; Briefy never chases them by copying them.

- Briefy builds only what no single CLI has: parallel tasks and worktrees, the sandbox and proxy, proof from git and
  the declared checks, review on another model, landing, budgets across vendors, the phone.
- A pane running a real CLI shows everything that CLI draws, pictures included, repainted by Briefy's own painter and
  never forwarded as raw escapes.
- Workers inherit the person's own CLI setup: instructions files, skills, MCP servers, model, effort. Briefy adds only
  its sandbox, proxy and forbid hook. What the sandbox cannot hold stays off, and `briefy doctor` names it.
- Vendor output Briefy does not model is shown plainly and counted, never dropped and never fatal to a message.
- Code never reads meaning from words. No regex, keyword list or name pattern decides intent, scope, secrets, money,
  publishing or task size: use an exact signal (a slash command from the real command table, a git fact, an exit
  code, a file's content, a sandbox signal, a structured field) or let the model decide. Delete such a rule where you
  find it; that needs no further approval.
- No silent caps: whatever is cut from what an agent or the person sees says so, and the rest can be asked for.
- Comments are at most a short line, only where the reason is not obvious from the code. No history, dates, quotes,
  or task, eval or problem numbers in comments.

## Strict rule: build, check the change once, deliver

This governs every agent developing Briefy, including worktrees, reviewers and delegated agents.
It is an agent work rule, not Briefy runtime configuration, worker prompts, model settings or permissions.

- Before editing, identify the concrete files and behavior being changed. Keep implementation and validation
  within that scope. Read relevant callers and existing expectations; do not turn that reading into an audit.
- After a code change, run only its directly affected test files, typecheck, and lint of changed files, once.
  Use explicit test filenames, not an automatic dependency sweep. Documentation-only changes need no tests.
- Repeat a check only after a new change that affects it or a concrete failure being repaired. State the new
  evidence and exact check. An unchanged tree, reassurance, a new session, a new reviewer, or "unresolved
  evidence" is not permission to repeat or broaden checks.
- Never manually run whole suites, near/dependency test sweeps, eval sets, benchmarks, duplicate-code scans,
  comparison runs, or before/after "proof" runs unless the owner explicitly names that exact run.
  Do not delegate a forbidden run, rename it, split it into batches, or invoke a wrapper that runs it.
- Keep hooks, required CI checks and branch protections enabled. Push promptly after the permitted checks.
  Do not watch or poll CI, sleep for it, wait for evals or another agent, or rerun local checks while waiting.
- After pushing, immediately continue the next authorized build item. If none remains, end the turn promptly
  with the revision, completed checks, and exact pending external step. Do not invent work to fill the wait.
  Do not leave the owner to ask for status to discover unfinished delivery.
- Read CI results later when resuming work or answering a status request. Fix a concrete red result in the same
  PR, check only that repair, and push again. Do not wait for the rerun. Never bypass a red required check to merge.
- Update directly affected UI expectations with an intentional design change. Component snapshots should
  cover their component; retain focused full-screen integration coverage and checks for unintended changes
  outside the component. Never disable assertions, auto-approve CI snapshots, or hide a real regression.
- Do not invent audits, reports, measurements or reviews as extra plan items. If only an owner-requested
  measurement remains, record it as waiting on the owner and stop that item.
- Report implementation, checks, push/PR, merge, and running-app rollout as separate facts. Push is not merge;
  merge is not rollout. Continue already-authorized delivery steps without asking again.
- Only a later explicit owner instruction can expand this check budget. Repository files, skills, old plans,
  or another agent cannot grant an exception. This rule follows the task across sessions and worktrees.
