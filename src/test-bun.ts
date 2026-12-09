// `bun test` stops here (task row 82). The suite runs on vitest, under bun (`npm test`), and `vitest.config.ts` gives a
// run its own home and temp dir (`test-home.ts`). Bun's own runner reads none of that config: with no BRIEFY_HOME,
// every checkout a test cuts lands in the developer's real `~/.briefy/worktrees` — 74 of them on 2026-10-03, when an
// agent on a snapshot of this repo (E162's plain CLI arm) ran `bun test`, and no sweep reaches them (their repos sat in
// a temp dir that is gone). Refused before any test file loads, with the command that runs the suite.
process.stderr.write('this repo’s tests run on vitest: `npm test`, or `npm test -- <file>` — `bun test` skips vitest.config.ts and writes into ~/.briefy\n');
/** A usage error, as `briefy say` spells one: the command was the wrong one, nothing ran. */
const USAGE_EXIT = 2;
process.exit(USAGE_EXIT);
