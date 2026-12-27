# Contributing to Briefy

This page takes you from a clone to a pull request. [AGENTS.md](../AGENTS.md) holds the rules that every change
follows, for people and coding agents alike. [The README](../README.md) says what Briefy is.

A security problem never goes in an issue or a pull request. Report it in private, as
[the security policy](SECURITY.md) describes.

## Before you start

- **A small fix:** open a pull request.
- **A bigger idea:** open an issue and discuss it there before you build it. The
  [design principles](../AGENTS.md#design-principles) say what fits Briefy and what does not.

Briefy has one maintainer. An answer can take time, and not every pull request is merged.

You can use a coding agent for your change. Read and understand all of it before you send it.

## Set up

You need macOS, Linux or WSL2, with git, Node 24 or later and [Bun](https://bun.sh). CI uses the Bun version that
[ci.yml](workflows/ci.yml) names. Linux also needs bubblewrap; [the guide](../docs/guide.md#install) has the details.

Fork the repository on GitHub, then:

```sh
git clone https://github.com/<you>/Briefy.git
cd Briefy
npm ci
```

`npm ci` also turns on this repository's git hooks, which run on Bun.

## Run it

```sh
npm run dev
```

This opens Briefy from your checkout and restarts it when you save a file. It keeps its data in `~/.briefy-dev`, apart
from an installed Briefy. To try it on another project, give the folder: `npm run dev -- ../my-project`.

## Make the change

Work on a branch named `type/what-it-does`, such as `fix/review-sees-red`. The type is `feat`, `fix`, `refactor`,
`docs`, `test`, `chore` or `cut`. Keep one fix to one pull request.

[Project structure](../AGENTS.md#project-structure) says where things are, and [code style](../AGENTS.md#code-style) how
they are written. Tests sit next to the file they test. A bug fix extends the nearest test, and a change in behavior
updates the README or `docs/`.

## Check it

Run the tests your change affects, the type check, and lint on the files you changed:

```sh
bun --bun node_modules/vitest/vitest.mjs run --configLoader runner src/core/intent.test.ts
npm run typecheck
npx eslint src/core/intent.ts
```

You do not need to run the whole suite. A change to documentation alone needs no tests.

## Send it

1. **Commit.** The subject says what changed, in at most 60 characters, and the body says how you checked it. The hooks
   in `.githooks/` check the message, the files and the name of a new branch, and say why they refuse one. Please fix
   the cause, and do not pass by them with `--no-verify`.
2. **Open a pull request** into `main` and fill in its template.
   - From a fork, tick **Allow edits from maintainers**, so that a small fix can be added to it.
   - For a change that shows on the screen, add a picture from before and one from after.
3. **Sign the agreement.** On your first pull request a bot asks you to sign the
   [Contributor License Agreement](CLA.md) with one comment.
4. **Follow CI.** It runs the static checks and the tests nearest to your change. Fix a red check in the same pull
   request.

A maintainer adds an accepted pull request to the merge queue, which runs the whole suite on the commit that lands.
[Landing and releasing](../docs/releasing.md#landing-on-main) describes the queue.
