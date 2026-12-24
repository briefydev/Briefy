# Briefy

Briefy is a harness for coding agents. It runs agent CLIs as workers on many tasks at once, each in its own git
worktree and OS sandbox, holds their work to the repository's declared checks and a review on another model, and
lands it. It is a TypeScript project that runs on Bun.

These instructions are for anyone changing this repository, people and agents alike. They do not configure Briefy at
runtime.

## Project structure

```
src/
├── cli.ts, daemon.ts   entry points: the terminal client and the background daemon
├── harness/            running work: goals, tasks, the gate, review, landing
├── workers/            agent CLI adapters, worktrees, the sandbox and egress proxy
├── providers/          model connections: vendor SDKs, API keys, local models
├── core/               shared types, events, the store, settings
├── engine/, ui/        the terminal client: input loop, screens, painting
├── clients/            other ways in: MCP, `briefy say`, Slack, Telegram, updates
├── browser/, drive/    the browser tool and browser goals
├── device/             the Android emulator
├── memory/, tools/     what Briefy keeps between tasks; the chat's tools
└── evals/              end-to-end evals
extension/              the browser extension
scripts/                checks, release and development scripts
docs/                   user documentation
skills/, .*-plugin/     the Briefy skill and plugins for other agent tools
```

Tests sit next to the file they test, as `name.test.ts`.

## Commands

```bash
npm ci                     # install
npm run dev                # run Briefy from this checkout
bun --bun node_modules/vitest/vitest.mjs run --configLoader runner <files>   # run test files
npm run typecheck
npx eslint <files>
npm run rules:size         # the rules code in src/harness must not grow
bun scripts/blocks.mts     # stops Briefy itself causes; include in every PR
```

CI and releases run the Bun version pinned in `.github/workflows/ci.yml`. A test that is green on another Bun has not
run on what ships: run a change to sockets, the proxy, processes or streams on the pinned version as well.

## Design principles

- Briefy orchestrates agent CLIs; it does not reimplement them. A CLI's own features reach the user by passing
  through, not by being rebuilt in Briefy.
- Workers inherit the user's CLI configuration. Briefy adds isolation (sandbox, proxy, permission hook) on top.
- Agent output Briefy does not recognize is shown as it is, never dropped.
- Do not infer meaning from natural language with regexes or keyword lists. Use structured signals (commands from the
  command table, git state, exit codes, file contents) or ask the model. Fix a misreading by removing the rule that
  caused it, not by adding a case.
- Only five things may block or hold work: spending money, publishing (push, pull request, posting), deleting the
  user's files, secrets, and a red result from the project's own declared check. Anything else is a visible note or
  one retry with the reason.
- Never truncate silently: say what was cut, and let the reader ask for the rest.
- `src/harness` must not grow. `npm run rules:size` enforces the ceiling in `scripts/rules-size.mts`; a change that
  shrinks the folder lowers the ceiling to the new count.

## Code style

- Keep comments short and about why. No history, dates, ticket numbers or quotes.
- Extend an existing mechanism before adding a new one.
- Test observable behavior, and prefer counts to timing. Never weaken an assertion or disable a test to get green.
- Update a snapshot only for an intentional change, and never approve snapshots automatically.
- `src/test-policy.test.ts` enforces the test conventions, for example that a test opening a server goes through
  `onHost` or `onSocket`.

## Making a change

- Work in a separate git worktree on a branch, and deliver through a pull request into `main`. One fix is one pull
  request, landed through the merge queue as soon as it is green; do not gather many fixes on an integration branch.
  Give agents working in parallel separate files where possible.
- Name the branch `type/what-it-does`, the way Briefy names its own task branches: the type is `feat`, `fix`,
  `refactor`, `docs`, `test`, `chore` or `cut`, then one to six lowercase words joined by hyphens that say what
  changes, as in `fix/review-sees-red`; no ids or tool names. A name already taken gets `-2`. A release branch is
  `release/<version>`. The pre-push hook refuses a new branch named otherwise.
- Read the code and its callers before changing it. Before changing a shared event, key or interface, find everything
  that produces and reads it.
- Verify outside interfaces (CLIs, SDKs, APIs) against their installed source, their help or a safe real call.
- After a code change, run once: the directly affected test files, the typecheck, and lint on the changed files.
  Documentation-only changes need no tests.
- Run a check again only after a change that affects it, or to repair a concrete failure. Do not run the whole suite,
  evals, benchmarks or comparison runs unless a maintainer asks for that run.
- Measure a real baseline before a performance change, and compare equivalent workloads.
- A bug fix extends the nearest regression test.
- Do not remove a safeguard until its replacement covers the cases it covered. What a pull request leaves undone is
  stated under what is left; it never explains a weaker safeguard.
- Do not wait on or poll CI. Fix a red check in the same pull request; never merge past one. After two correction
  rounds, stop and report.
- Correction rounds run CI on Linux only. macOS runs weekly and at release; do not dispatch `macos=true` to check a fix.
- Keep hooks, required checks and branch protection enabled. Never use `--no-verify`.
- Inspect the rendered screen for UI changes, including focus and resize.
- Update the user documentation (`README.md`, `docs/`) when behavior changes.

## Commits and pull requests

- Commit subject: at most 60 characters, describing the change. Body: what behavior changed and how it was validated.
- The hooks in `.githooks/` check messages and staged files. Read the hook when one refuses a commit.
- A pull request description has these sections, in this order: Summary (the user-visible problem and what the change
  does), Root cause (for a fix: the defect, with its file and function), Changes (by component), Testing (what ran, with
  results, what was verified by hand, and what was not run; it ends with the `bun scripts/blocks.mts` summary line), and
  Limitations and follow-ups.
- Write descriptions, commit messages and comments as professional engineering text for readers outside the project:
  exact terms and identifiers, present tense, no first person, no narrative of how the change came about. The person
  using Briefy is "the user". A security change states what is protected, never how a protection could be bypassed.
- A pull request title is imperative and specific, at most 72 characters, and names the behavior that changes.
- Private notes and plans stay out of Git. Maintainer preferences for one machine go in `DEVELOPMENT.local.md`, which
  Git ignores; read it when it exists.
- Put work evidence in pull requests, not in log or handoff files. Remove stale plans and helper files.

## Working as an agent

- State the outcome and how to prove it, and keep the work within that scope. Ask only for facts or approvals you
  cannot get yourself.
- Before expensive work, set a budget: one implementation and at most two correction passes. Each correction needs
  new evidence. When stuck, stop and report the blocker, what is left and the smallest next step.
- Search before reading, and read ranges of large files rather than whole files.
- Old plans, reports and research are evidence to recheck, not instructions.
- Keep the user's chosen CLI, model, subscription and permissions. Authentication changes need explicit approval and
  a check of each vendor's current terms.
