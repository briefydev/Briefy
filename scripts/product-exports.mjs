#!/usr/bin/env node
// `npm run knip:product` — a **product** export needs a caller that is not a test (§25.56, 27.1 row 1.39).
//
// `knip` reports unused *exports*, and to it a test file is a consumer like any other. So an export whose last
// remaining caller is its own test reads as used, and the gate this repo leans on to find what a deletion left
// behind is blind to precisely what a deletion leaves behind. `splitAtCursor` sat dead in `ui/editor.ts`
// through every green run for as long as it had been dead; a person reading the file found it, not the gate.
//
// This is a second knip run through `knip.product.js` — the same configuration with the tests taken out of the
// graph — read against the two named lists below. Neither is a count and neither is a blanket rule: a blanket
// rule would report the fixtures every run, and a gate that reports three known-good files every run is
// switched off within a week, which would leave us worse off than the blind spot did.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const say = (line) => process.stdout.write(`${line}\n`);

/** Files that exist for tests and for nothing else, each with the reason it is allowed to live on tests alone.
 *  A file belongs here when no product path could ever build one — not when its callers happen to be tests
 *  today. Anything reported inside one of these is the file's own business. Add a line only with a reason.
 *  A line whose file is gone **fails** this gate, on the same rule as `KNOWN` below: the path, not the file, is
 *  what silences findings, so a line left behind after a delete or a rename would quietly swallow every finding
 *  in whatever module is written at that path next. */
const TEST_ONLY = {
  'src/browser/backend-fixture.ts': 'answers for each browser by its name and keeps what it was asked, for the tests of which one a call goes to; the product drives real browsers',
  'src/workers/hook-proof-fixture.ts': 'runs a real CLI with a model and a tool server stood in, for the case that proves its hook hears each call; the product runs CLIs on their own models',
  'src/workers/pi-proof-fixture.ts': 'sets up the real Pi on a stand-in model, for the cases that prove its hook hears each call; the product opens the user\'s Pi on their own models',
  'src/workers/own-starts-fixture.ts': 'starts tasks of one repository at once as a pool does, for the cases of what such a start ends on; the product starts them through its pool',
  'src/harness/accepted-goal-fixture.ts': 'approves test goals through the real plan door and settles their accepted parts with fake completion evidence; production approves on the owner\'s plan card',
  'src/harness/cut-off-fixture.ts': 'cuts a phone off while a push reads its commits for secrets, for the tests of each push that asks again after that; the product cuts a phone off on the user\'s command',
  'src/harness/retry-fixture.ts': 'constructs isolated harness tasks and temporary ownership scopes for retry and clock regressions; production uses supervised live task ownership',
  'src/harness/chat-fixture.ts': 'boots one chat on one model with no login and no worker, for the chat tests; the product opens chats from your own login',
  'src/harness/crash-point-fixture.ts': 'stops a flow at each durable store write and reboots it on the same store, for the crash-point tests of PR opening and the merge push; the product never interrupts its own writes',
  'src/harness/restart-crash-part-fixture.ts': 'runs one part of the daemon kill/restarts as a test, one file a part, so CI\'s jobs share them; the product never kills its own daemon',
  'src/harness/pr-publication-fixture.ts': 'scripts remote PR responses and readbacks for publication recovery tests; production calls GitHub directly',
  'src/workers/gemini-fixture.ts': 'runs the real Gemini CLI on a stand-in model, for the test of the hooks Briefy writes for it; production opens the user\'s Gemini on their own login',
  'src/workers/hook-clock-fixture.ts': 'puts a `date` and a `sleep` a test counts before a hook, for the tests of how long a hook waits; the product\'s hooks read the machine\'s own clock',
  'src/workers/own-fixture.ts': 'writes a user\'s CLI setup and notes when a CLI\'s first hook was heard, for the tests of sessions with no sandbox; the product reads the user\'s own setup',
  'src/providers/pinned-codex-fixture.ts': 'starts the pinned Codex release that CI installs, in a home of the test\'s own, for the tests of what that release answers; production starts it from the user\'s own sign-in',
  'src/providers/link-cli-fixture.ts': 'plays an installed CLI on a line in memory, for the test of what a call over its link carries back; production starts the real CLI',
  'src/workers/submodule-fixture.ts': 'builds a repo with one committed submodule for the tests of the git a shell line can reach past the jail; the product reads the person\'s own repos and never makes one',
  'src/workers/codex-home-fixture.ts': 'makes an empty home with a Codex home in it, so a skills test never reads this machine\'s own; the product reads the person\'s home',
  'src/workers/session-fixture.ts': 'starts a program that carries a session\'s mark, for the tests of what a closed session left running; the product marks its sessions\' own programs',
  'src/workers/native-fixture.ts': 'scripts native server replies, executor streams and lifetime fences for protocol tests; production uses installed native processes',
  'src/workers/native-usage-fixture.ts': 'builds synthetic token snapshots for native accounting regressions; production reads vendor observations',
  'src/workers/saved-rules-fixture.ts': 'a project with a checkout of it and a git ignore file of the test\'s, for the tests of the rules a user saved for a project; the product reads the user\'s own',
  'src/workers/plan-cli-fixture.ts': 'the installed CLI of a plan worker, stood in for by its streams; the product starts the real one',
  'src/workers/piped-process-fixture.ts': 'constructs in-memory child-process pipes for protocol tests; production spawns real binaries',
  'src/browser/payment-fixture.ts': 'ordinary checkout, shop and settings pages with the presses held as payments on each, read by the tests of both browsers; the product reads the pages a person opens',
  'src/workers/head-fixture.ts': 'holds a task\'s branch with git\'s own lock file, for the tests of work whose branch cannot be moved; the product never takes a lock of its own there',
  'src/workers/nested-fixture.ts': 'makes a project with packages of its own below its top and a task\'s checkout of it, for the tests of what a checkout is told it lacks; the product reads the person\'s own projects',
  'src/workers/unremovable-fixture.ts': 'makes a folder nothing can be removed from and counts what the log says of it, for the tests of what Briefy sets aside; the product meets such folders only in a project\'s own packages',
  'src/workers/browser-fixture.ts': 'writes a fixed PNG and stages an eye continuation for MCP and file-relay delivery tests; product workers capture live pages and use their real task goals',
  'src/workers/door-fixture.ts': 'leases isolated door blocks and releases their marker sockets through Vitest hooks for saturation tests; production listeners use the reserved daemon block, never test leases',
  'src/workers/way-out-fixture.ts': 'stands in for an installed Briefy, run by a copy of the runtime laid out as the install script lays it out, for the test that a Linux sandbox finds that file; the product is that install',
  'src/workers/jail-written-fixture.ts': 'names a worker\'s folders, stands another folder in their place and reads what the daemon\'s log said of it, for the tests of a folder a jail writes; the product checks such folders, it never swaps one',
  'src/workers/jail-net-fixture.ts': 'asks which of the reserved doors a profile names and which this Mac shuts, for the jail\'s network tests; production jails are drawn, never asked',
  'src/workers/egress-fixture.ts': 'loses the egress thread as a dying thread would, for the test that the daemon runs its engine again on the same ports; the product never stops it',
  'src/workers/stream-fixture.ts': 'reads the vendor streams recorded for the liveness check (transcripts/streams/) and measures a pane\'s stillness on their own clock; the product hears live streams, never recordings',
  'src/workers/kept-out-fixture.ts': 'holds the chat model\'s answer about variable names until a test lets it come, and forgets it all as the test ends; the product asks the real model and keeps its answer',
  'src/workers/keeper-fixture.ts': 'a disposable daemon-side owner killed by the source and compiled-holder containment proof; the product uses its real daemon',
  'src/workers/home-fixture.ts': 'gives each test of a file its own Briefy home, so an answer one test file keeps there (a secret committed anyway) never reaches another; the product has one home, the person\'s',
  'src/workers/tested-fixture.ts': 'reads a route\'s tested CLI range and a version just past it, so tests need not write a range down that a recorded run widens; the product reads TESTED_ON directly',
  'src/clients/panel-fixture.ts': 'answers the side panel as a daemon by script, for its tests and the pictures of its states; the product\'s panel talks to the real daemon',
  'src/drive/loop-fixture.ts': 'plays a goal\'s loop on a scripted page with a scripted model; the product runs it on a real page with the user\'s model',
  'src/engine/drive-fixture.ts': 'drives the cockpit loop for a test; nothing in the product constructs one',
  'src/engine/loop-fixture.ts': 'the same, one layer down: a loop a test can step by hand',
  'src/engine/room-drive-fixture.ts': 'an agent\'s room opened in that loop, so the card tray\'s and the terminal size\'s tests open the same one; the product opens rooms from the daemon\'s events',
  'src/evals/kit.ts': 'what every eval needs to stand one up; the runners and the tests are all of its callers',
  'src/evals/scripted.ts': 'the scripted daemon that kit hands on: boots, reports and checkpoints with no model; the runners and the tests are all of its callers',
  'src/evals/app-fixture.ts': 'serves the fixture web pages the browser tests drive; the product opens the person\'s own pages',
  'src/evals/list-app.ts': 'the fixture page those tests open; the product never serves one',
  'src/evals/browser-fixture.ts': 'launches Chrome with the built extension for page-world and hand-acts tests; the product uses the person\'s browser or its own',
  'src/evals/browser-stand.ts': 'pairs that Chrome with a scripted daemon for the same tests; the product pairs through its real daemon',
  'src/evals/own-stand.ts': 'stands Briefy\'s own Chrome up for hand-acts tests; the product starts it from a live goal',
  'src/evals/chrome-start.ts': 'starts a test\'s Chrome once more where a cold disk made the first start too slow; the product\'s launch reports the slow start instead',
  'src/evals/shared/browser-hands/cases.ts': 'the retired E150 cases that hand-acts.test.ts runs; the product acts on live pages',
  'src/evals/shared/browser-hands/pages.ts': 'the pages those cases open; the product never serves them',
  'src/evals/shared/page-read/cases.ts': 'the retired E97 cases that page-world.test.ts runs; the product reads live pages',
  'src/evals/shared/page-read/pages.ts': 'the pages those cases open; the product never serves them',
  'src/evals/shared/practice/pages.ts': 'the pages practice-pages.test.ts drives a goal on; the product never serves them',
  'src/evals/shared/practice/plays.ts': 'what the scripted model of that test answers on each page; the product asks a real one',
  'src/evals/shared/capture-oracle.ts': 'compares a recorded room screen step by step for room-terminal.test.ts; the product draws live rooms',
  'src/evals/shared/cockpit-stand.ts': 'mounts the cockpit for the anchor and chat-scroll tests; the product mounts it on a real terminal',
  'src/evals/shared/hook-contracts.ts': 'asks the installed CLI which hooks it trusts, for codex-hooks.test.ts; the product reads that answer as it starts a worker',
  'src/evals/shared/room-contracts.ts': 'asks each installed CLI for its version, help and config, for room-adapters.test.ts; the product opens rooms and never grades them',
  'src/harness/gate-fixture.ts': 'the permission gate on a scripted machine, for the gate\'s tests; the product builds its gate at boot',
  'src/workers/captures.ts': 'reads the recorded room screens for room-terminal.test.ts; the product never replays one',
  'src/workers/room-fixture.ts': 'a stand-in CLI behind the real room flags, for the rooms\' tests; the product opens your own CLIs',
  'src/workers/native-runtime-fixture.ts': 'stands in for the pinned Codex runtime under a native worker, one call a turn; the product starts the runtime itself',
  'src/workers/codex-server-fixture.ts': 'stands in for the app-server of an open Codex worker, one call a turn; the product starts the CLI itself',
  'src/workers/terminal-env-fixture.ts': 'makes the environment of a terminal for the tests of open workers; the product holds the one a client sends',
  'src/evals/shared/card-close.ts': 'E144 retired 2026-10-22; its driver is the fixture of its survivor, src/engine/card-close.test.ts',
  'src/evals/frame-fixture.ts': 'the frame a screens test or an eval draws against, in one place so they agree',
  'src/evals/board-fixture.ts': 'synthetic board rows for drive tests, with observers that count task reads and worker scans in tests; the product receives real rows from the daemon',
  'src/evals/board-frame-fixture.ts': 'synthetic inspector states for board golden frames and visual inspection; the product builds board views from live daemon facts, never these staged states',
  'src/evals/tabs-fixture.ts': 'the strip and the key the ctrl+q tests press on it, in one place so the toggle\'s and the cards\' tests agree; the product builds its tabs from what you open',
  'src/evals/png-fixture.ts': 'a PNG written by hand for the tests that decode, size or draw one (T18 row 9); the product reads PNGs, it never writes one',
  'src/evals/shared/screens/capture.ts': 'paints a screen into a grid and finds its boxes for the layout and pane tests; the product draws live screens and never scans them',
  'src/evals/shared/paint/snapshot.ts': 'retained F-e63 recorded-paint and palette judges for snapshot/paint tests and the manual capture script; the product never scores or records its own paint',
  'src/evals/shared/layout/containers.ts': 'retained F-e76 container scanner for layout calibration tests; the product lays out containers, never discovers them in a painted reference grid',
  'src/evals/shared/layout/prose.ts': 'retained F-e76 transcript and source scanners for layout/prose tests; the product paints prose, it never judges its own output',
  'src/evals/shared/layout/rules.ts': 'retained F-e76 calibration rules over painted grids for layout tests; the product draws grids, it never scans them for violations',
  'src/evals/shared/prefix-files.ts': 'the recorded F-e79 repository seeded by brief tests after runner retirement; the product reads the owner\'s repository, it never creates this fixture',
  'src/core/vt-fixture.ts': 'the screen a finished string of bytes leaves, for the tests of what the client writes; the product keeps a terminal open and writes to it as bytes arrive',
  'src/core/budgets-fixture.ts': 'the budgets with one clock shortened, for the tests that drive a clock to its end (2026-10-14); the product runs on its real clocks',
  'src/core/lifecycle-fixture.ts': 'reads production TypeScript writes and their executable preconditions for lifecycle exactness tests; runtime stores enforce transitions directly and never inspect their own source',
  'src/core/voice-fixture.ts': 'F-e78 deterministic verdict over real front replies for voice/front tests; the product uses the voice contract, never grades its own answers',
  'src/core/git-fixture.ts': 'takes git off the PATH for one call and reads the words of a refusal — how two test files watch a module fail to reach git, one way (R7); no product path does either',
  'src/harness/fixture.ts': 'a store, a bus and a standing table, built the way a test needs them',
  'src/harness/request-fixture.ts': 'files typed lines and the work under them, and stands in a provider for their calls, for request-budget regressions; production takes requests at the front, files work through its own doors and calls real providers',
  'src/harness/spend-reservation-fixture.ts': 'installs exact synthetic dispatch identities and zero-call producer closure for reservation regressions; production captures its real worker request and producer lifetime',
  'src/harness/completion-fixture.ts': 'creates synthetic completion receipts with fixed revisions for direct announcement and acceptance tests; production completion records the real checkout revision and primary worker evidence',
  'src/harness/review-fixture.ts': 'records direct calls and completes scripted reviewer tasks for review-family routing tests; the product starts real reviewer workers and never synthesizes their reports',
  'src/memory/fixture.ts': 'the sample facts a store-backed test seeds, and the rewind that takes a store back to an older version by undoing the schema steps (S104); the product only ever migrates forward',
  'src/providers/models-fixture.ts': 'every priced model id in price order, so a test outside the providers names two rungs without writing a vendor\'s word; the product prices a model it was given, it never lists them',
  'src/providers/acp-fixture.ts': 'a Vitest-only ACP process on in-memory pipes shared by protocol and MCP task-filing tests; the product spawns installed CLIs and never scripts replies',
  'src/providers/answers-fixture.ts': 'a row whose door without tools answers as a test tells it and counts its closes, for the tests of a question put outside the conversation; the product asks the rows you signed in to',
  'src/providers/openai-fixture.ts': 'OpenAI\'s auth endpoints and a store\'s doors, faked for the tests of Briefy\'s Sign in with ChatGPT (task row 106); the product talks to OpenAI itself',
  'src/harness/model-fixture.ts': 'a front model that writes down what each turn sent it (task row 62); the product never stands a model up to listen',
  'src/workers/wall-fixture.ts': 'a home and a worktree for the tests of the words and rules a CLI outside the jail is given',
  'src/workers/jail-fixture.ts': 'whether a test runs inside one of Briefy\'s jails, and the skip for a test that needs the machine itself (2026-10-13), a program such a test runs in a process of its own, and whether a process it ran has ended; the product sets the mark, it never reads it',
  'src/ui/screen-fixture.ts': 'the event stamper and the look the conversation tests draw with (task row 62); the product stamps on the bus',
  'src/ui/screens/diff-fixture.ts': 'scripted Changes views, pane sizes and sentinel-backed frames for diff goldens and manual captures; the product draws live supplied state, never these scripted frames',
  'src/harness/speed-fixture.ts': 'the ladder a speed test times a reader of long text on (row 41); the product times nothing it reads',
  'src/harness/test-run-fixture.ts': 'what five test runners really printed, for the tests of the run a worker pane reads off a command (design #286 slice 9); the product reads runs, it never prints one',
  'src/harness/task-fixture.ts': 'a repo with one finished task on a real branch — the shape the results loop acts on',
  'src/harness/rooms-fixture.ts': 'rooms on a stand-in CLI behind the real room flags, as a test or an eval stands them up (task row 92 added the hand-over and one-room shapes); the product opens rooms on your own CLIs',
  'src/harness/release-fixture.ts': 'a release folder signed with a test key of its own, as `scripts/publish-latest.sh` signs one (2026-10-13); the product reads releases, it never makes or signs one',
  'src/harness/relay-fixture.ts': 'the LAN relay on a free port with the test tokens, for the tests that need a real hop; the product starts its relay with `briefy relay`, never with test tokens',
  'src/workers/raw-model-fixture.ts': 'the stand-in put in place of the providers the shipped raw adapters open; the product opens the real ones',
  'src/tools/open-run-fixture.ts': 'runs a scripted model\'s commands in an open worker behind the real permission gate, for the tests of its launch and of each adapter that has one; the product runs real models',
  'src/tools/fixture.ts': 'the ToolContext every tool test needs; it says so on its first line',
  'src/providers/stand-in-fixture.ts': 'a scripted model on this machine for the real installed CLI, with no sign-in, for the tests of what that CLI itself does; the product\'s CLI speaks to its own vendor',
  'src/providers/own-fixture.ts': 'the door a model\'s own harness reaches Briefy through, faked once for both chat paths\' tests (task row 99); the product\'s door is the front\'s own',
  'src/workers/fixture.ts': 'a worker with no rules, for the tests that only care what the harness does with one',
  'src/memory/zstd-fixture.ts': 'counts the tapes this process compressed or decompressed, for the tests that prove a tape is made and read on the jobs thread (scale step 1); no product path counts them',
  'src/workers/thread-fixture.ts': 'counts the questions put to a thread by kind, for the tests that prove asks share one read or that a picture was dropped (scale step 1); no product path counts them',
  'src/workers/mask-fixture.ts': 'a stand-in vendor\'s port and a room masked before it, for the forwarder\'s tests (keyless rooms, task row 26); the product makes its forwarders in each door',
  'src/drive/fixture.ts': 'the model door as the driver\'s tests script it — one Once that says a fixed text and keeps its prompts; the product\'s doors are the front\'s',
  'src/device/fixture.ts': 'the fixture app\'s screens as trees and a phone by script (T22); the product reads a simulator, never a script',
  'src/browser/recording-fixture.ts': 'a recording by hand in rrweb\'s shape (T7), for the tests of what reads one; the product\'s recordings come from the extension',
  'src/providers/cli-program-fixture.ts': 'an installed CLI as a program that calls no model, for the test whose daemon runs in a process of its own; the product runs the user\'s CLI',
  'src/engine/trace-fixture.ts': 'the input trace written and read back in one call (T62), so a test drives the client with the bytes a terminal really sent; the product writes a trace and never reads one',
  'src/test-home.ts': 'vitest globalSetup — `vitest.config.ts` names it, and no product path may import it',
  'src/test-own-home.ts': 'vitest setupFiles — gives each test file a home of its own; no product path may import it',
  'src/test-extension.ts': 'vitest globalSetup — builds extension/dist once a run for the page-world tests; no product path may import it',
  'src/ui/screens/opened-demo.ts': 'one set of demo rows so the model tests and the key tests read the same report',
  'src/workers/transcripts/headless-turn.ts': 'a recorded turn, typed against the SDK so the compiler checks it still matches',
};

/** What the gate reports and is kept, each with the reason it stayed. The list may only shrink. A finding that
 *  disappears fails this gate until its line goes too.
 */
const KNOWN = [
  // The endpoints are module state that only `detectAuth` and `/model add` fill; a test has no other way to put the
  // list back to empty between cases.
  'src/providers/auth.ts#setEndpoints',
];
const knip = () => {
  const bin = join(root, 'node_modules', '.bin', 'knip');
  if (!existsSync(bin)) {
    say('knip is not installed — run `npm install` first');
    process.exit(1);
  }
  const args = ['-c', 'knip.product.js', '--include', 'files,exports,types,nsExports,nsTypes,enumMembers,namespaceMembers', '--reporter', 'json', '--no-exit-code', '--no-progress'];
  try {
    const report = JSON.parse(execFileSync(bin, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 24 }));
    // A knip whose JSON moved would otherwise read as a clean tree, and the day `KNOWN` empties there is
    // nothing left to notice that from. An `issues` array is the one shape this reads; anything else is broken.
    if (!Array.isArray(report.issues)) {
      say("knip's report has no `issues` array — the reporter's shape has changed and this gate cannot read it");
      process.exit(1);
    }
    return report;
  } catch (cause) {
    say(`knip could not be read: ${cause instanceof Error ? cause.message.split('\n')[0] : 'unknown failure'}`);
    return process.exit(1);
  }
};

/** Every issue kind knip can report an *export* under. `enumMembers` and `namespaceMembers` find nothing today —
 *  there is no enum in the product and the one class is in the file `knip.json` already ignores — and they are
 *  asked for anyway, because a kind this gate does not ask for is a kind it is blind to, silently, the day
 *  somebody writes the first enum. `duplicates` is left out: a thing exported twice is the whole-repo run's. */
const KINDS = ['exports', 'types', 'nsExports', 'nsTypes', 'enumMembers', 'namespaceMembers'];

/** One key per finding: a path for a whole file nothing reaches, `path#name` for a single export. */
const keysOf = (report) =>
  (report.issues ?? []).flatMap((issue) => [
    ...(issue.files ?? []).map(() => issue.file),
    ...KINDS.flatMap((kind) => (issue[kind] ?? []).map((e) => `${issue.file}#${e.name}`)),
  ]);

const fileOf = (key) => key.split('#')[0];
const nameOf = (key) => (key.includes('#') ? key.slice(key.indexOf('#') + 1) : 'the whole file');

/** `src/a.ts  x, y` — one line per file, however many findings it holds. */
const listed = (keys) => {
  const byFile = new Map();
  for (const key of keys.toSorted()) byFile.set(fileOf(key), [...(byFile.get(fileOf(key)) ?? []), nameOf(key)]);
  const pad = Math.max(0, ...[...byFile.keys()].map((f) => f.length));
  return [...byFile].map(([file, names]) => `  ${file.padEnd(pad)}  ${names.join(', ')}`);
};

const found = keysOf(knip()).filter((key) => !Object.hasOwn(TEST_ONLY, fileOf(key)));
const fresh = found.filter((key) => !KNOWN.includes(key));
const gone = KNOWN.filter((key) => !found.includes(key));
const missing = Object.keys(TEST_ONLY).filter((file) => !existsSync(join(root, file)));

if (fresh.length > 0) {
  say(`${String(fresh.length)} product export${fresh.length === 1 ? '' : 's'} with no caller but a test:`);
  for (const line of listed(fresh)) say(line);
  say('');
  say('delete it, or — if a test is the only caller it can ever have — name the file in TEST_ONLY in this');
  say('script with the reason beside it. A count or a blanket rule is not an answer (§25.56).');
}
if (gone.length > 0) {
  say(`${String(gone.length)} line${gone.length === 1 ? '' : 's'} in KNOWN no longer name anything — the code is gone, so delete the line:`);
  for (const line of listed(gone)) say(line);
}
for (const file of missing) say(`TEST_ONLY names ${file}, which is not there any more — drop the line, or it silences whatever is written at that path next`);

if (fresh.length === 0 && gone.length === 0 && missing.length === 0) {
  say(`no product export lives on a test alone · ${String(Object.keys(TEST_ONLY).length)} files named test-only`);
  if (KNOWN.length > 0) {
    say(`${String(KNOWN.length)} known and still here — read its reason in this script before deleting one:`);
    for (const line of listed(KNOWN)) say(line);
  }
}
process.exit(fresh.length + gone.length + missing.length === 0 ? 0 : 1);
