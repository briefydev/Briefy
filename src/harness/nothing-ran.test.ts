import { expect, it } from 'vitest';
import { ranNothing, type Ran } from './nothing-ran.js';

const ran = (exit: number, stdout: string, stderr = ''): Ran => ({ exit, stdout, stderr });

/** What `go test ./...` prints when no package has a test, and `cargo test` when no target has one — each exits 0
 *  (measured, go 1.26 and cargo 1.98). `-v` adds go's warning and PASS; `-q` marks cargo's ignored test `i`. */
const GO = '?   \texample.com/calc\t[no test files]\nok  \texample.com/calc/sub\t0.61s [no tests to run]\n';
const GO_VERBOSE = 'testing: warning: no tests to run\nPASS\nok  \texample.com/calc\t0.24s [no tests to run]\n';
const CARGO = '\nrunning 1 test\ni\ntest result: ok. 0 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\nrunning 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n';
/** What it says in a module with no package at all, all on stderr, and exits 1 with (measured, go 1.26.4). */
const GO_NO_PACKAGES = 'go: warning: "./..." matched no packages\nno packages to test\n';
/** What a check's jail says where it cannot start — seatbelt nested in a seatbelt, behind the wrapper's `nice` — and
 *  exits with: 71 (measured, macOS 26.5). */
const JAIL_REFUSED = 'nice: setpriority: Operation not permitted\nsandbox-exec: sandbox_apply: Operation not permitted\n';

it.each([
  ['go’s own word', ran(0, GO)],
  ['go’s own word under -v', ran(0, GO_VERBOSE)],
  ['cargo’s own word', ran(0, CARGO)],
  ['go’s word for a module with no package', ran(1, '', GO_NO_PACKAGES)],
  ['the word of a jail that refused to start, behind nice', ran(71, '', JAIL_REFUSED)],
])('takes %s for a run of nothing', (_what, run) => {
  expect(ranNothing(run)).toBe(true);
});

it.each([
  ['a go package that ran its tests', ran(0, 'ok  \texample.com/calc\t0.55s\n?   \texample.com/calc/sub\t[no test files]\n')],
  ['a cargo target that ran one', ran(0, 'test result: ok. 1 passed; 0 failed; 0 ignored\n\ntest result: ok. 0 passed; 0 failed; 0 ignored\n')],
  ['a line that is not go’s own', ran(0, `${GO}3 passed in 0.02s\n`)],
  ['a package go could not set up', ran(1, '# .\nno Go files in /r\nFAIL\t. [setup failed]\n')],
  ['go’s word for no package beside a line that is not its own', ran(1, '', `${GO_NO_PACKAGES}panic: boom\n`)],
  ['go’s word for no package on an exit go does not give it', ran(2, '', GO_NO_PACKAGES)],
  ['the jail’s word beside a line that is not its own', ran(71, '', `${JAIL_REFUSED}1 failing\n`)],
  ['the jail’s word on an exit seatbelt does not give it', ran(1, '', JAIL_REFUSED)],
])('never takes %s for a run of nothing', (_what, run) => {
  expect(ranNothing(run)).toBe(false);
});
