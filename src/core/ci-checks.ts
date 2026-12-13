// **The checks your repo runs, declared by your agent** (outside first-run test, 2026-12-11: in pallets/click Briefy found
// only pytest, while its CI also ran typing and pre-commit). Briefy reads no CI or project file to guess a check — every
// repo says it differently, and the agent reads them as well as you do. `/checks ci` (and `/checks write`) files this as
// a task; the task's own gate then runs each check it adds (`harness/checks.ts`: a branch's checks run as the gate where
// none is declared, beside the declared ones where some are), which is the proof, and a merge lands a declaration that
// only adds checks. A check that would fix files is kept in its
// check-only form, never dropped (the owner, 2026-12-11), so its signal stays.

/** What the agent is asked, with what Briefy runs here now. */
export const ciChecksBrief = (now: string): string =>
  [
    'Declare in .briefy.json the checks this repo runs (its CI, task runner or project files), so every task here is held to them.',
    `Briefy runs these now: ${now}.`,
    'Read the CI and task-runner config this repo has, and its project files. For each check they run, add {"name": ..., "run": ...} to "checks", running it the way they do.',
    'Declare each in a form that only reports and never changes files, such as `ruff check --no-fix`, `ruff format --check` or `prettier --check`: a check that fixes files is kept in its check-only form, not left out.',
    'Where CI runs a matrix, use one version installed here. Leave out installs, deploys, publishing and anything that needs a secret.',
    'Run each check once here before you declare it, keep the ones that run, and say which already fail on the current code.',
  ].join(' ');
