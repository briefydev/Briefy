// Every slash command answered from state, never from a model (R1): one table the front reads and `/help` prints.
import { chatgptLine } from './chatgpt-said.js';
import { keySaid } from './key-said.js';
import { contextSaid } from './context-said.js';
import { learnSaid } from '../browser/learn.js';
import { controlCommand } from '../core/router.js';
import { TERMINAL } from './landing.js';
import { readConfig } from '../core/config.js';
import { asTheme, THEMES } from '../core/theme.js';
import { paths } from '../core/paths.js';
import { taskWord as stateWord } from '../core/words.js';
import { notFromAPhone, RELAY_COMMANDS, phoneLine } from '../core/relay.js';
import { overrideText, whyOf, whyText } from './why.js';
import { dismissSaid } from './dismiss.js';
import { argSlots, commandNamed, endpointOf, helpText, noSuchCommand, requiredArgs, taskSlot, usageOf, type Command as Spec } from '../core/commands.js';
import { namedTask } from '../core/task-name.js';
import { renameSaid } from './rename.js';
import { err, orError, type Result } from '../core/result.js';
import { MEMORY } from '../core/budgets.js';
import { compileMemory } from '../memory/compile.js';
import { memoryIdOf } from '../memory/rules.js';
import { asKind, ledgerText, listMemories, memoryHelp, memoryLines, overCapLines, strengthsIn } from '../memory/view.js';
import { roleCommand } from './role-command.js';
import { asProfile, PROFILES, type Profile } from './modes.js';
import { phoneDialRefusal } from './phone-dial.js';
import { asReviewMode } from './review.js';
import { asEffort, EFFORTS, effortLine, FAST_WORDS, fastWordOf } from './effort.js';
import { asTestsMode, TESTS_MODES, TESTS_SAID, testsLine } from './tests-mode.js';
import { asSuggestMode, SUGGEST_MODES, SUGGEST_SAID, suggestLine } from './suggest-mode.js';
import { marksSaid, ownCallsSaid, settingsCommand } from './settings-said.js'; import { githubSaid, publishingDoor } from '../core/config.js';
import { publishRepo } from './publish-repo.js';
import { mergeTask, reportOf } from './results.js';
import { dropTask } from './drop-work.js';
import { removeRow } from './crew.js';
import { diffOf } from './branch-diff.js';
import { traceMarkdown } from './front-format.js';
import { REPO_COMMANDS } from './repo-commands.js';
import { budgetText, modelRowsText, modelsText, modeText, statusText } from './front-self.js';
import { switchSaid } from './switch-door.js';
import { digestText } from './digest.js';
import { COMPAT } from '../providers/catalog.js';
import { fitDiscovered } from './discovery.js';
import { dialSaid, shadowDigestLine } from './shadow.js';
import { githubReview } from './pr-review.js';
import { startRace } from './race.js';
import type { Front, FrontOptions } from './front.js';
import { browserSaid } from '../clients/browser-said.js'; import { updatePill } from '../clients/update-pill.js';
import { recordSaid } from '../browser/sessions.js';
import { replaySaidFor } from '../browser/replay.js';
import { eyeSaidFor } from '../browser/eye-said.js';
import { loginSaid } from '../browser/login-said.js';
import { linearSaid } from './linear-said.js';
import { slackSaid } from '../clients/slack-said.js';
import { slackDepsOf } from '../clients/slack.js';
import { log } from '../core/log.js';
import { prTask } from './pr-open.js';
import { scheduleCommand } from './every.js';
import { folderKey, repoKey } from '../core/same-path.js';
import { ledgerSaid } from './ledger-owner.js';
import { studyText } from './room-study.js';
import { revokeSaid, roomKeys } from './room-keys.js';
import { taskRows } from '../memory/store.js';
import { failuresByDay, failuresText } from './cause.js'; import { sizesText } from './size-reliability.js';
import { importSaid } from './import-said.js';
import { taughtFor } from '../workers/taught.js';
import { intoSaid } from './lands-on.js';
import { watched, withUnread } from './unread.js';

const TRACE_LINES = 20, USAGE_ROWS = 8;


/** **A command's answer, either way** (2026-09-22 row 7): the words, or a `Result` whose `err` is a **refusal** —
 *  the line was read and nothing happened. Every handler below used to be wrapped in `orError`, which flattens
 *  the two into one string right here, at the door; past it the one fact that decides where an answer belongs —
 *  did it work — is gone, and the client is left to guess the surface from the line that was *typed*. That guess
 *  is right for "merged #1 into main" and wrong for "merge failed and was aborted", which is precisely the answer
 *  you come back to after the corner it was said in has expired. So the refusal is carried, and `front.ts local`
 *  puts it on the wire as the `turn.error` a turn that did not work has always had.
 *
 *  A handler with nothing to refuse still answers with a plain string: most of this table reads state and cannot
 *  fail, and making all forty-five of them wrap an `ok` would be ceremony for the few that can. */
/** The words before the prompt: `/room race <cli> <cli> <prompt>`, and `/room spec <cli> <prompt>`. */
const RACE_WORDS = 3, SPEC_WORDS = 2;

export type Answer = string | Result<string, string>;

type Command = (o: FrontOptions, front: Front, rest: readonly string[]) => Promise<Answer> | Answer;

/** A diff read as markdown is a mess — "+ x" is a bullet, "---" is a rule. The terminal has to see code, and
 *  the fence is what says so; the RPC keeps the raw text for any client that colours it itself (R27). */
const asDiff = (r: Result<string, string>): string => (r.ok ? ['```diff', r.value, '```'].join('\n') : r.error);

/** A task as typed: `7` or `#7`; none is ''. */
const taskWord = (word: string | undefined): string => (word ?? '').replace(/^#/u, '');

/** `/model add <name> <url> [KEY_ENV]` (D18): a server of the developer's own, written and asked for its models
 *  now. Words that are not one (`core/commands.ts endpointOf`) are the usage line, never a guess. */
const ADD_USAGE = 'usage: /model add <name> <url> [KEY_ENV] — an OpenAI-compatible server; KEY_ENV names the variable holding its key, none for a server that takes none';
const listedSaid = (name: string, url: string, models: readonly string[]): string =>
  models.length === 0 ? `endpoint ${name} added · ${url} · it listed no models` : `endpoint ${name} added · ${url} · ${String(models.length)} model${models.length === 1 ? '' : 's'} · /models lists them, /use ${COMPAT}:${name}:<model> makes one the chat model`;
const addSaid = async (o: FrontOptions, rest: readonly string[]): Promise<Answer> => {
  const e = endpointOf(rest);
  if (e === null) return ADD_USAGE;
  const added = await o.addEndpoint(e);
  return added.ok ? listedSaid(e.name, e.url, added.value) : err(added.error);
};

/** `/drive <cli>` typed outside the cockpit: the CLI opened, and what it says where it will ask you to sign in. */
const openedLine = async (o: FrontOptions, cli: string): Promise<string> => {
  const opened = await o.tasks.room(cli);
  if (!opened.ok) return opened.error;
  const signIn = await o.tasks.roomSignIn(cli);
  return `#${opened.value} is open for you to drive — ^A a on its row takes you in, ^Q back to Briefy leaves it running${signIn === '' ? '' : ` · ${signIn}`}`;
};

/** `/drive` (task row 64) — `/room`, its old name, still typed: the cockpit opens one itself and hands you its keys
 *  (`engine/lines.ts`); typed anywhere else, it opens one. Its words: a key, the agent keys in use, a cut, a race, a spec. */
const drive: Command = async (o, _front, rest) => {
  if (rest[0] === 'login') return o.tasks.roomLogin(rest[1] ?? '');
  if (rest[0] === 'keys') return roomKeys(taskRows(o.store), taskWord(rest[1]));
  if (rest[0] === 'revoke') return revokeSaid(taskRows(o.store), taskWord(rest[1]));
  if (rest[0] === 'race') return o.tasks.roomRace(rest.slice(1, RACE_WORDS), rest.slice(RACE_WORDS).join(' '));
  if (rest[0] === 'spec') return o.tasks.roomSpec(rest[1] ?? '', rest.slice(SPEC_WORDS).join(' '));
  return openedLine(o, rest[0] ?? '');
};

/** `/effort fast ask|yes|no` (the settings dialog, 2026-10-01): the fast-mode card's one answer, changed afterwards. */
const FAST = 'fast';
const fastSaid = async (o: FrontOptions, word: string): Promise<Answer> =>
  FAST_WORDS.some((w) => w === word) ? o.tasks.setFast(word) : err(`usage: /effort fast ${FAST_WORDS.join('|')} — fast mode is ${fastWordOf((await readConfig(paths.config)).fastMode)} now`);

const COMMANDS: Readonly<Record<string, Command>> = {
  '/model': (o, front, rest) => (rest[0] === 'add' ? addSaid(o, rest.slice(1)) : modelRowsText(o, front, rest[0] ?? '')),
  '/models': (o, front) => modelsText(o, front),
  // Your own API key (task row 109): pasted once on a card, kept sealed, switched off and on, forgotten — no restart.
  '/key': (o, front, rest) => keySaid({ ...o, front, chosen: () => (o.tasks.ownCalls() ? o.roles().front : undefined) }, rest),
  // The paired Chrome (T3): the daemon's one link, read here so the room can say it and pair it (the front is the
  // only channel); the sidebar draws the same fact off `browser.changed`.
  '/browser': (_o, _front, rest) => browserSaid(rest),
  '/update': (_o, _front, rest) => (rest.length === 0 ? updatePill()?.answer() : updatePill()?.choose(rest[0] ?? '')) ?? 'updates are the daemon\'s: run briefy update', // the pill pressed; a word, the Updates row
  // The local eye (T6 row 5, D18): off until it is asked for, one card before a byte, gone on `/eye off`.
  '/eye': (o, _front, rest) => eyeSaidFor(rest, (what, options) => o.asker.ask(what, options)),
  // Learning (2026-09-24): idle search discovery and the planner's decisions kept — both off until turned on here.
  '/learn': (_o, _front, rest) => learnSaid(rest),
  // A site's login kept sealed (T43): two cards here, the password's a secret one; the planner never sees it.
  '/login': (o, _front, rest) => loginSaid(rest, { store: o.store, bus: o.bus, ask: (what, options, extra) => o.asker.ask(what, options, extra), now: Date.now }),
  // The Linear door (plan step 2c): the key on a card that echoes dots, sealed; this folder bound to a team.
  '/linear': (o, _front, rest) => linearSaid(rest, { store: o.store, ask: (what, options, extra) => o.asker.ask(what, options, extra), folder: repoKey(o.cwd) }),
  // The Slack door (plan step 2c): its app in one link, its two tokens sealed, a direct message typed in this folder.
  '/slack': (o, _front, rest) => slackSaid(rest, { store: o.store, ask: (what, options, extra) => o.asker.ask(what, options, extra), folder: repoKey(o.cwd), door: slackDepsOf(o.store, log) }),
  // The user's own browsing as the test suite (T7, D13): recorded under this repo, replayed on its app.
  '/record': (o, _front, rest) => recordSaid(rest, o.repo),
  '/replay': (o, _front, rest) => replaySaidFor(rest, o.repo),
  '/mode': async (o, _front, rest) => {
    const wanted = asProfile(rest[0] ?? '');
    if (rest.length === 0) return modeText(o);
    if (wanted === null) return `no such mode: ${rest[0] ?? ''} · ${PROFILES.join(' · ')}`;
    o.tasks.setProfile(wanted);
    // **Typed by the person, full-auto is switched on in the same act** (the owner, 2026-11-30): no card. Anyone else's
    // line only moves the dial (`front.ts onlyYou`), and is told so.
    if (wanted === 'full-auto' && o.tasks.shadow().state === 'shadow') {
      const taken = await o.tasks.confirmFullAuto();
      // A refusal says the move it made first, then where the repo stands: the dial moved, and full-auto is not on.
      return taken.ok ? taken.value : dialSaid(taken.error, o.tasks.shadow());
    }
    // Read after the move: the state is derived from the dial, so this is where the repo stands now.
    return dialSaid(`Mode: ${wanted}`, o.tasks.shadow());
  },
  '/budget': (o, _front, rest) => budgetText(o, rest[0] ?? ''),
  // **What `/board` and `/cost` folded into** (pass 4 §1). The board's own listing is gone with the command: the
  // sidebar *is* the board, and on a repo with a hundred tasks behind it the old answer was a hundred and forty
  // rows where a person wanted a sentence. What is left is what is **running**, and what it has cost.
  '/status': (o, front, rest) => statusText(o, front, rest[0]),
  '/role': roleCommand,
  // A pick waits for the daemon's one ask where the kept list is old or lacks it, as `/role` does (2026-11-16).
  '/use': async (_o, front, rest) => {
    await fitDiscovered([rest.join(' ')]);
    const r = await front.select(rest.join(' '));
    return r.ok ? r.value : r.error;
  },
  '/plan': (o, _front, rest) => {
    const planned = o.tasks.plan(rest.join(' '), undefined, o.parentRequest);
    return planned.ok ? planned.value.ack : err(planned.error);
  },
  '/memory': (o, _front, rest) => {
    const kind = asKind(rest[0] ?? '');
    if (rest.length > 0 && kind === null) return `no such kind: ${rest[0] ?? ''} · ${memoryHelp()}`;
    const rows = listMemories(o.store, { repo: o.repo, ...(kind === null ? {} : { kind }) });
    const lines = memoryLines(rows, Date.now(), strengthsIn(o.store));
    const shown = lines.slice(0, MEMORY.listPageSize);
    const more = lines.length - shown.length;
    // Which rules and feedback do not currently fit the brief's cap — what a worker is never told (A3, row 53). Asked of
    // the same compile the brief uses, so `/memory` and the worker cannot disagree about what reached it.
    const overCap = overCapLines(compileMemory(o.store, o.repo).dropped);
    if (lines.length === 0) return `nothing kept yet · ${memoryHelp()}`;
    return [...shown, ...(more > 0 ? [`… ${String(more)} more`] : []), ...overCap].join('\n');
  },
  // A theme is the developer's, not a repo's: it goes through the daemon's live config (never the file directly,
  // so a test boot writes nothing and `status` cannot disagree with it) and the event repaints every client of this
  // repo's bus in the same breath (R29). Answered from state; no model is asked what colour the room is.
  '/theme': async (o, _front, rest) => {
    const wanted = asTheme(rest[0] ?? '');
    if (rest.length === 0) return `theme ${o.theme()} · ${THEMES.join(' · ')}`;
    if (wanted === null) return `no such theme: ${rest[0] ?? ''} · ${THEMES.join(' · ')}`;
    const kept = await o.chooseTheme(wanted);
    o.bus.emit({ type: 'theme.changed', theme: wanted, ...(kept > 0 ? { kept } : {}) });
    return `theme ${wanted}`;
  },
  '/marks': (_o, _front, rest) => marksSaid(rest), '/own-calls': (o, _front, rest) => ownCallsSaid(o.tasks, rest), '/github': (o, _front, rest) => githubSaid(publishingDoor(folderKey(o.cwd, o.repo)), rest),
  '/settings': settingsCommand,
  '/relay': async () => {
    const { relay } = await readConfig(paths.config);
    if (relay.url === '') return 'no relay: `briefy pair` pairs your iPhone through the relay Briefy hosts; `briefy relay` runs one on this machine';
    return `relay: ${relay.url} as ${relay.id}\n${phoneLine(relay, relay.id)}`;
  },
  // Briefy's own ChatGPT plan (task row 106): whose, where its usage is managed, how it is signed in and out — never a token.
  '/chatgpt': (o) => chatgptLine(o.store, o.tasks.roles(), o.auth, o.tasks.ownCalls()),
  // The other half of "never ask me" (P12): no card was ever raised, so this is the only place the owner sees
  // what was decided in their name — and which parks are still waiting on a rule being written.
  // …and, while full-auto is still in shadow, the rate that says whether briefy is ready to be trusted with it
  // (part E item 3, split 3) — the same sentence the dial dialog offers the switch with, off the same number.
  // …under the repo's own ledger (T27): what was decided with numbers, newest first, before what briefy decided.
  '/decisions': (o) => `${ledgerText(o.store, o.repo)}\n\n${digestText(o.store, o.repo, Date.now(), shadowDigestLine(o.store, o.repo, o.tasks.shadow().state))}`,
  // Typed, off the menu: the card that was to carry it does not exist yet (`core/commands.ts`).
  '/override': (o, _front, rest) => overrideText(o.store, o.curator, memoryIdOf(rest[0] ?? '') ?? 0, rest.slice(1).join(' ')),
  // Typed, off the menu (S155): `x` in the review pane, for the chat, `briefy say` and an MCP host, which have no pane.
  '/dismiss': (o, _front, rest) => dismissSaid({ store: o.store, curator: o.curator }, rest),
  '/forget': (o, _front, rest) => {
    const typed = rest[0] ?? '';
    const id = memoryIdOf(typed);
    if (id !== null) return o.curator.forget(id);
    // A bare number is a task's as much as a memory's: say both forms and forget nothing (walk 7).
    const bare = /^#?(\d+)$/u.exec(typed)?.[1];
    return bare === undefined ? 'usage: /forget <id> — the id /memory shows, as m17' : `nothing forgotten: ${typed} names no memory — a kept line is m${bare} (/forget m${bare}); task #${bare} goes with /drop ${bare}`;
  },
  // What you taught your own CLIs, on one card first (task row 52): read off this machine only once it is asked.
  '/import': (o) => importSaid({ repo: o.repo, store: o.store, curator: o.curator, asker: o.asker, taught: () => taughtFor(o.repo) }),
  // `/review 6` used to file a *second paid review* over three `must-fix` already in the store — the one command
  // whose own event line reads "`/review 6` reads them" was the most expensive way not to (row 2). It reads the
  // record now; `again` is the word that spends.
  // The effort dial (the owner, 2026-09-25): the word, what it buys, and the fast-mode question the first time it is low.
  '/effort': async (o, _front, rest) => {
    if (rest.length === 0) return effortLine(o.tasks.effort());
    if (rest[0] === FAST) return fastSaid(o, rest[1] ?? '');
    const wanted = asEffort(rest[0] ?? '');
    return wanted === null ? `usage: /effort ${EFFORTS.join('|')} — ${effortLine(o.tasks.effort())}` : o.tasks.setEffort(wanted);
  },
  '/review': async (o, front, rest) => {
    const wanted = asReviewMode(rest[0] ?? '');
    if (rest.length === 0) return `automatic review is ${o.tasks.reviewMode()} · ? for the rest`;
    if (rest[0] === 'pr' || rest[0] === 'prs') return githubReview({ cwd: o.cwd, rungs: () => front.ladder(), bus: o.bus, repo: o.repo, store: o.store, start: o.tasks.start }, rest);
    if (wanted === null) return o.tasks.review(rest[0] ?? '', (rest[1] ?? '') === 'again');
    await o.tasks.setReviewMode(wanted);
    return `automatic review ${wanted}`;
  },
  '/suggest': async (o, _front, rest) => {
    if (rest.length === 0) return suggestLine(o.tasks.suggestMode());
    const wanted = asSuggestMode(rest[0] ?? '');
    if (wanted === null) return `usage: /suggest ${SUGGEST_MODES.join('|')} — ${suggestLine(o.tasks.suggestMode())}`;
    await o.tasks.setSuggestMode(wanted);
    return `suggest ${wanted} · ${SUGGEST_SAID[wanted]}`;
  },
  '/tests': async (o, _front, rest) => {
    if (rest.length === 0) return testsLine(o.tasks.testsMode());
    const wanted = asTestsMode(rest[0] ?? '');
    if (wanted === null) return `usage: /tests ${TESTS_MODES.join('|')} — ${testsLine(o.tasks.testsMode())}`;
    await o.tasks.setTestsMode(wanted);
    return `tests ${wanted} · ${TESTS_SAID[wanted]}`;
  },
  '/pin': (o, _front, rest) => {
    if (rest.length === 0) {
      const pins = Object.entries(o.tasks.pins()).map(([where, id]) => `${where} → ${id}`);
      return pins.length === 0 ? 'nothing is pinned' : pins.join('\n');
    }
    return o.tasks.pin(rest[0] ?? '', rest[1] ?? '');
  },
  '/resume': async (o, _front, rest) => o.tasks.resume(rest[0] ?? '', rest.slice(1).join(' ')),
  '/tell': (o, _front, rest) => o.tasks.tell(rest[0] ?? '', rest.slice(1).join(' ')),
  '/why': (o, _front, rest) => {
    const record = whyOf(o.store, rest.join(' '), o.repo);
    if (record !== null) {
      const { repo: scope, ...rest } = record;
      o.bus.emit({ type: 'memory.why', ...rest, scope, corrections: [...record.corrections] });
    }
    return whyText(o.store, rest.join(' '), o.repo);
  },
  // `write` is the same move the first task makes on its own (front.ts `contracted`): detect, write, commit.
  '/diff': async (o, _front, rest) => asDiff(await diffOf(o.store, o.cwd, rest[0] ?? '', 'shown')),
  // The asker is what turns a dirty checkout into a card instead of a refusal (pass 4 §1) — and what lets a
  // standing rule about merging ask rather than refuse (`judge.ts`). `task.merge` has passed one since P11; the
  // typed command never did, so the same merge behaved differently depending on whether you typed it or took it
  // from the row's menu.
  '/merge': (o, _front, rest) => mergeTask({ store: o.store, bus: o.bus, asker: o.asker, reviewing: o.tasks.reviewing }, o.cwd, rest[0] ?? ''),
  '/every': (o, _front, rest) => scheduleCommand(folderKey(o.cwd, o.repo), rest, Date.now(), repoKey(o.cwd)),
  '/context': (o, _front, rest) => contextSaid(o.context, rest),
  '/race': (o, _front, rest) => {
    const r = startRace({ store: o.store, bus: o.bus, tasks: o.tasks, parentRequest: o.parentRequest }, rest.join(' '));
    return r.ok ? r.value : r.error;
  },
  '/pr': (o, _front, rest) => prTask({ store: o.store, asker: o.asker, bus: o.bus }, o.cwd, rest[0] ?? ''),
  '/publish': (o, _front, rest) => publishRepo({ store: o.store, asker: o.asker }, o.cwd, rest),
  '/report': (o, _front, rest) => reportOf(o.store, rest[0] ?? ''),
  '/done': (o, _front, rest) => o.tasks.done(taskWord(rest[0])),
  // A room's turn ledger (task row 6): a turn is its number, after the room's task; none is the one room open.
  '/turns': (o, _front, rest) => o.tasks.turns(taskWord(rest[0]), rest[1] ?? ''),
  '/study': (o) => studyText({ store: o.store, repo: o.repo }),
  '/failures': (o, _front, rest) => (rest[0] === 'days' ? failuresByDay(o.store, o.repo, Date.now()) : rest[0] === 'sizes' ? sizesText(taskRows(o.store), o.repo) : failuresText(taskRows(o.store), o.repo)),
  '/undo': (o, _front, rest) => o.tasks.undo(taskWord(rest[0]), rest[1] ?? ''),
  '/again': (o, _front, rest) => o.tasks.again(rest[0] ?? '', taskWord(rest[1]), rest[2] ?? ''),
  // Row 50: a task on another model and effort — live on its session where it can; a room handed to another CLI.
  '/switch': (o, _front, rest) => switchSaid(o.tasks, rest),
  '/drive': drive,
  '/room': drive,
  // `/agents` (2026-10-05): the agents form the cockpit opens itself (`engine/lines.ts`); typed anywhere else, `/drive`'s.
  '/agents': drive,
  // Task row 66: your name for a worker, Briefy's or an agent's — written and said in one call (`rename.ts`).
  '/rename': (o, _front, rest) => renameSaid({ store: o.store, bus: o.bus }, rest),
  // Task row 123: the branch a task lands on when you merge it — kept with it, changed only here (`lands-on.ts`).
  '/into': (o, _front, rest) => intoSaid({ store: o.store, bus: o.bus, repo: o.cwd }, rest),
  // Part D of the owner's 2026-10-17 goal: this folder's ledger, shown, struck and corrected (`ledger-owner.ts`).
  '/ledger': (o, _front, rest) => ledgerSaid({ store: o.store, bus: o.bus, folder: folderKey(o.cwd, o.repo) }, rest),
  // `/remove` is the row menu's `remove from the crew` (`task.remove`), said in the chat (2026-10-28: g171 waited on
  // #2348 and no line could take it off the board — only ^A X in the client could).
  '/drop': (o, _front, rest) => dropTask(o, rest[0] ?? ''), '/remove': (o, _front, rest) => removeRow({ store: o.store, bus: o.bus, ...(o.tasks.roomClose === undefined ? {} : { close: o.tasks.roomClose }) }, (rest[0] ?? '').replace(/^#/u, '')),
  '/pause': (o, _front, rest) => eachOpen(o, rest[0] ?? '', (id) => o.tasks.pause(id)), '/kill': (o, _front, rest) => eachOpen(o, rest[0] ?? '', (id) => o.tasks.kill(id, '/kill')),
  '/first': (o, _front, rest) => o.tasks.first(rest[0] ?? ''), '/recheck': (o, _front, rest) => o.tasks.recheck(rest[0] ?? ''),
  '/trace': (o, _front, rest) => { const events = o.store.events(rest[0] ?? '', TRACE_LINES); return events.ok ? traceMarkdown(rest[0] ?? '', events.value) : events.error.message; },
};

/** What could stand where the missing argument goes, read off the board and the pool — never guessed. */
const choicesFor = (o: FrontOptions, arg: string): readonly string[] => {
  if (/adapter|model/u.test(arg)) {
    const ids = o.tasks.adapters();
    return ids.length === 0 ? ['no models are ready in this repo yet'] : [`models: ${ids.join(' · ')}`];
  }
  if (!/task|goal/u.test(arg)) return [];
  const rows = o.store.tasks();
  const open = rows.ok ? rows.value.slice(-USAGE_ROWS).map((r) => `  #${r.id} ${stateWord(r)} · ${r.adapter ?? '-'} · ${r.brief.split('\n')[0] ?? ''}`) : [];
  return open.length === 0 ? ['no tasks yet'] : ['tasks:', ...open];
};

/** A command that needs an argument is completed, never run: it used to reach its handler and answer with an
 *  error about the empty string it was handed (§13, complaints 2 and 3). */
const usage = (o: FrontOptions, spec: Spec): string => [usageOf(spec), ...requiredArgs(spec).flatMap((a) => choicesFor(o, a))].join('\n');

/** One task by id, or `all`: every task that is not over, one answer line each — "stop all tasks" means them all.
 *
 *  **One id carries its refusal; `all` is a report** (row 7). Asked about one task there is one answer, and its
 *  `ok` is the whole of what happened, so it is handed on as it stands. Asked about every open task the answer is
 *  a roll-call that is routinely part yes and part no, and a roll-call is words. */
const eachOpen = (o: FrontOptions, target: string, act: (id: string) => Result<string, string>): Answer => {
  if (target !== 'all') return act(target);
  const rows = o.store.tasks();
  if (!rows.ok) return rows.error.message;
  const open = rows.value.filter((r) => !TERMINAL.has(r.state));
  return open.length === 0 ? 'nothing is running, paused or queued' : open.map((r) => orError(act(r.id))).join('\n');
};

/** "stop all tasks" arrives as words (the router's task-control rule); it runs as the command it means. */
const saidAs = (input: string): string => (input.trim().startsWith('/') ? input : (controlCommand(input) ?? input));

/** A turn from the relay or Telegram runs only the commands a phone may (security pass 2026-09-25), its name read
 *  as `command` reads it; null where it may run. `dial`: where this project's dial stands, which `/mode` moves only
 *  toward more asking from a phone (`phone-dial.ts`); not known, it moves nowhere. */
export const phoneRefusal = (input: string, dial: Profile | null = null): string | null => {
  const [name = '', first = ''] = saidAs(input).trim().split(/\s+/u);
  // Fast mode bills usage credits machine-wide and is the owner's to agree to at this machine, on its own card
  // (`effort-dial.ts`): a remote door turns the dial, never that (R20 review, 2026-10-01).
  if (name === '/effort' && first === 'fast') return notFromAPhone('/effort fast');
  if (name === '/mode') return phoneDialRefusal(first, dial);
  return RELAY_COMMANDS.has(name) ? null : notFromAPhone(name);
};

/** The commands whose answer can move a setting the settings dialog shows: after each one that worked comes
 *  `settings.changed` (R29), whichever door the line came in by — typed, the phone, or the dialog's own. A bare name
 *  only reads, and says nothing. */
const MOVES: ReadonlySet<string> = new Set(['/effort', '/review', '/tests', '/suggest', '/theme', '/marks', '/own-calls', '/github', '/settings', '/browser', '/learn', '/eye', '/linear', '/slack', '/context', '/login', '/model']);
const moved = async (o: FrontOptions, name: string, answer: Promise<Answer> | Answer): Promise<Answer> => {
  const said = await answer;
  if (typeof said === 'string' || said.ok) o.bus.emit({ type: 'settings.changed', what: name });
  return said;
};

/** The commands whose handler rules on a short line itself once anything follows the name: a word missing there is a
 *  refusal the operation owns, never a usage answered as though it worked — `/dismiss <task> <n>` with no reason is
 *  `dismiss.ts`'s reason rule refusing it (S155). The bare name is still completed. */
const OWN_RULES: ReadonlySet<string> = new Set(['/dismiss']);
const shortLine = (spec: Spec, given: readonly string[]): boolean => !(OWN_RULES.has(spec.name) && given.length > 0) && given.length < requiredArgs(spec).length;

/** **A worker's name where a command takes a task** (task row 66): swapped for its number once, here, where every command
 *  is read — so `/tell`, `/kill`, `/diff` and every command after them take a name, and no handler reads one. The place is
 *  the registry's own (`taskSlot`); the names are this repo's crew's (`forRepo`). A word that names none is left as typed. */
const byNumber = (o: FrontOptions, spec: Spec, rest: readonly string[]): readonly string[] => {
  const at = taskSlot(spec), word = at < 0 ? undefined : rest[at];
  const rows = word === undefined ? null : o.store.tasks();
  const id = word === undefined || rows?.ok !== true ? null : namedTask(rows.value.filter((r) => r.dismissedAt === 0), word);
  return id === null ? rest : rest.map((w, i) => (i === at ? id : w));
};

export const command = (o: FrontOptions, front: Front, input: string): Promise<Answer> | Answer => {
  const said = saidAs(input);
  const [name = '', ...rest] = said.trim().split(/\s+/u);
  const own = REPO_COMMANDS[name];
  // The repo group takes `front` only to file work (`/checks ci`), so it is adapted here.
  const handler = own === undefined ? COMMANDS[name] : (opts: FrontOptions, f: Front, args: readonly string[]) => own(opts, args, f);
  // `/help` is the one name with no handler of its own: its answer *is* this list. Every other name rode the same
  // branch and got all forty-five lines — `/hlep`, the `/usage` and `/compact` typed here out of habit, and every
  // "turn on …" line — with nothing saying the name was wrong and the request gone (bugs.md, R27, 2026-09-05).
  if (handler === undefined) return name === '/help' ? helpText(rest.join(' ')) : noSuchCommand(said);
  const spec = commandNamed(name), given = rest.filter((r) => r !== '');
  if (spec !== null && shortLine(spec, given)) return usage(o, spec);
  const args = spec === null ? watched(rest, 0) : watched(byNumber(o, spec, rest), argSlots(spec));
  const answered = async (): Promise<Answer> => withUnread(await handler(o, front, args.words), name, args.unread());
  return MOVES.has(name) && given.length > 0 ? moved(o, name, answered()) : answered();
};


