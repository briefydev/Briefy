import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { commandNamed, COMMANDS, formOf, GROUPS, helpText, MENU_COMMANDS, noSuchCommand, requiredArgs, usageOf, type Known } from './commands.js';
import { route } from './router.js';
import { slashItems } from '../ui/menu.js';

/** Every name pass 4 cut, `/quit` among them: listed here, so the day one comes back the registry test says so. */
/** The longest a command's one line may be: a menu row's help column, and the bound the research suggests. */
const HELP_LINE = 60;
const GONE = ['/commit', '/stash', '/hunks', '/reject', '/open', '/board', '/grants', '/revoke', '/policy', '/sessions', '/adopt', '/rescan', '/cost', '/quit'];

// 2.1c iii: forty-three commands arriving as one flat list stop helping after the name. The menu draws them in
// registry order, so the registry *is* the grouping — and a command appended in the wrong place would quietly
// undo it, which is exactly the kind of rot a gate is for.
describe('the registry is in group order', () => {
  it('keeps every group contiguous, in the order GROUPS states', () => {
    // The **menu's** rows are the ones drawn in registry order. The five typed-only names sit after them in one
    // block of their own and are not part of the grouping, because nothing lists them (pass 4 §1).
    const seen = MENU_COMMANDS.map((c) => c.group);
    const runs = seen.filter((g, i) => g !== seen[i - 1]);
    expect(runs).toEqual([...new Set(runs)]);
    expect(runs).toEqual(GROUPS.filter((g) => runs.includes(g)));
  });

  // Pass 4 cut twenty and hid five. The number is **counted here**, so the day it changes the test says so —
  // this repo has already carried "46 in one registry" in prose while the registry held 47.
  // `/models` came back typed on 2026-09-18 (D18, the owner's word: "`/models` says which and why") — off the
  // menu like its siblings, because the picker is still where a choice is made. `/browser` joined the menu with
  // the paired Chrome (T3, 2026-09-18): pairing is a thing to do, and the row it explains is on every sidebar.
  // `/eye` joined the menu with the local eye (T6, 2026-09-19): turning one on is a thing to do, it costs a
  // gigabyte, and a person who wants no picture of their screen to leave the machine has to be able to find it.
  // `/login` joined with the sealed login (T43, 2026-09-21): keeping a site's password is a thing to do, and the
  // one place the password is typed has to be findable.
  // `/race` and `/every` joined on 2026-09-26: the best of every model at once, and a line on a clock.
  // `/linear` and `/slack` joined on 2026-09-27 (plan step 2c): connecting a door is a thing to do, and the one place
  // its key is typed has to be findable.
  // `/audit` joined on 2026-09-27 (plan step 3): the repo's own dependency audit, on demand, is a thing to do here.
  // `/room` and `/done` joined on 2026-09-27 (rooms task row 4): your own CLI in a room of its own, and its work
  // checked and read by another model, are things to do here.
  // `/turns`, `/undo` and `/again` joined on 2026-09-27 (rooms task row 6): a room's turns read, taken back, and tried
  // in another CLI are things to do here.
  // `/settings` joined on 2026-10-01 (task row 28): every setting in one dialog is a thing to do here; `/marks`, the
  // setting the client used to hold alone, is typed-only like `/theme` beside it — its surface is that dialog.
  // `/failures` joined on 2026-10-01 (task row 32): what keeps going wrong, counted by cause, is a thing to ask here.
  // `/import` joined on 2026-10-03 (task row 52): bringing in what you already taught your own CLIs is a thing to do.
  // `/drive` took `/room`'s place on 2026-10-04 (task row 64: "room" leaves the screen); `/room` stays typed, off the
  // menu, its old name. `/chatgpt` joined, typed, on 2026-10-09 (task row 106): Briefy's own ChatGPT plan, from settings.
  // `/key` joined the menu on 2026-10-09 (task row 109): your own API key, pasted once, is a thing to do here.
  // `/into` joined the menu on 2026-10-10 (task row 123): the branch a task lands on, changed by you, is a thing to do here.
  // `/first` joined the menu on 2026-10-17 (S58): putting a queued task ahead of every rank is the owner's override.
  // `/dismiss` came back typed, off the menu, on 2026-10-17 (S155): the chat, `briefy say` and an MCP host have no review pane.
  // `/ledger` joined the menu on 2026-10-18 (Part D of the owner's 2026-10-17 goal): the owner sees and corrects it.
  // `/recheck` joined the menu on 2026-10-18 (S151/S178): a failed goal's own checks run again is a thing to do here.
  // `/remove` came typed, off the menu, on 2026-10-28: the row menu's `remove from the crew` for the chat, `briefy say` and
  // an MCP host, which have no row menu (g171 waited on #2348, and only ^A X in the client could take it off the board).
  // `/show` came typed, off the menu, on 2026-11-29: a file or folder of the project in the person's Finder — the chat's
  // jailed shell reaches no app, so its act and a typed line share this one way (`harness/show-file.ts`).
  // `/update` came on the menu on 2026-12-11: what the status line's update pill runs — a check now, and where it stands.
  // `/plan` left on 2026-12-13: Briefy plans nothing itself; the chat lists several pieces as linked tasks on one goal.
  // `/ledger` went from the menu on 2026-12-13, with the chat's ledger: the conversation is the chat CLI's own.
  // `/own-calls` left on 2026-12-13: Briefy's own calls always run in workers, code rules and the chat's turn.
  // `/tests` left on 2026-12-16: a worker writes its own tests.
  it('is seventy, of which the menu lists fifty-three', () => {
    expect(COMMANDS).toHaveLength(70);
    expect(MENU_COMMANDS).toHaveLength(53);
    // …plus `/exit` and `/clear`, which the client answers itself, for the twenty-five the audit kept.
    expect(COMMANDS.filter((c) => c.menu === false).map((c) => c.name)).toEqual(['/show', '/github', '/use', '/role', '/models', '/pin', '/room', '/remove', '/theme', '/marks', '/context', '/relay', '/chatgpt', '/codex-login', '/decisions', '/export', '/dismiss']);
    expect(MENU_COMMANDS.map((c) => c.name)).toContain('/drive');
    // `/own-calls` is gone (wave 7): Briefy's own calls run in workers and code rules, with no switch.
    expect(commandNamed('/own-calls')).toBeNull();
  });

  // 2026-12-12, the owner: professional wording in every flow. A command says what it does in one short line, as
  // the leading coding CLIs' and gh's lists do; the options and the why are `more`, which `/help <command>` shows under it.
  it('says every command in one short line, sentence case and no period, and keeps the rest for /help <command>', () => {
    for (const c of COMMANDS) {
      expect(c.help, c.name).toMatch(/^[A-Z][^\n]*[^.;:]$/u);
      expect(c.help.length, c.name).toBeLessThanOrEqual(HELP_LINE);
    }
    expect(helpText('merge')).toBe(`usage: /merge <id> — Merge finished work into its target branch\n${commandNamed('/merge')?.more ?? ''}`);
    expect(helpText('all')).not.toContain('If your checkout has uncommitted changes');
  });

  it('offers nothing that was cut, and knows where each one went', () => {
    for (const name of GONE) {
      expect(COMMANDS.some((c) => c.name === name), name).toBe(false);
      // **The whole point of cutting rather than hiding**: a person who types it is told where it went.
      const said = noSuchCommand(name);
      expect(said, name).toContain(`no such command: ${name} — `);
      expect(said.split('\n'), name).toHaveLength(1);
      expect(said, name).not.toContain('did you mean');
    }
  });

  it('gives every command a group', () => {
    expect(COMMANDS.filter((c) => !GROUPS.includes(c.group))).toEqual([]);
  });
});

// bugs.md, 2026-09-05: a name the handler table has no entry for was answered with the whole registry — all
// forty-five lines, none of them saying the name was wrong or naming it back, and the request gone with it.
// The router is right to send these here (`/usage` and `/compact` are commands, E1 e1-080/084); the answer was
// what was wrong.
// S22: a line that starts with a /command and goes on with sentences ran the command bare and dropped the words, and
// `/publish the release notes on the public site` made a public repository named `the`. Every command says what words it
// takes, and a line is the command's only where each word stands in a slot that takes it.
describe('the words a command takes', () => {
  const CREW: Known = { workers: () => ['limiter'] };
  const fits = (line: string, known?: Known): boolean => {
    const [name = '', ...words] = line.split(' ');
    const command = commandNamed(name);
    return command !== null && formOf(command, words, known) !== null;
  };

  // The walk a new command cannot pass without a shape: a row with no form, an empty closed set or free text before
  // another word fails here, as does a row whose hint needs more words than any form holds.
  it('declares a shape for every command, and no shape its hint cannot be typed in', () => {
    for (const c of COMMANDS) {
      expect(c.takes.length, c.name).toBeGreaterThan(0);
      // Free text only ends a form, and a closed set is never empty and holds single lowercase words.
      expect(c.takes.flatMap((form) => form.slice(0, -1).filter((slot) => slot.is === 'text' || slot.is === 'model')), c.name).toEqual([]);
      const sets = c.takes.flat().flatMap((slot) => (slot.is === 'one' ? [slot.of] : []));
      expect(sets.filter((of) => of.length === 0 || of.some((w) => w !== w.toLowerCase() || /\s/u.test(w))), c.name).toEqual([]);
      expect(c.args === '' ? c.takes : [[]], c.name).toEqual([[]]);
      expect(Math.max(...c.takes.map((form) => (form.at(-1)?.is === 'text' ? Infinity : form.length))), c.name).toBeGreaterThanOrEqual(requiredArgs(c).length);
      // The bare name is always the command's: one that needs a word answers its usage.
      expect(fits(c.name), c.name).toBe(true);
    }
  });

  it('takes a task by its number, its goal id, or the name a worker goes by now', () => {
    for (const name of ['/diff', '/merge', '/pr', '/report', '/drop', '/resume', '/pause', '/recheck']) {
      const command = commandNamed(name);
      expect(command, name).not.toBeNull();
      if (command === null) continue;
      expect(requiredArgs(command), name).toEqual(['id']);
      expect(usageOf(command), name).toContain(`usage: ${name} <id>`);
      for (const id of ['7', '#7', 'g3', 'limiter', 'LIMITER']) expect(route(`${name} ${id}`, CREW), `${name} ${id}`).toEqual({ kind: 'command', rule: 'slash' });
      // A word no worker goes by is no task: the line is a sentence.
      for (const word of ['limiter', 'conflicts', 'it']) expect(route(`${name} ${word}`), `${name} ${word}`).toEqual({ kind: 'chat', rule: 'default' });
    }
  });

  it('reads a closed set in any case, a number with its mark, and free text only where a command takes it', () => {
    expect(['/mode PLAN', '/theme Clay', '/budget $5', '/budget 2.50', '/review pr #12', '/replay #3 http://localhost:3000', '/kill ALL'].filter((line) => !fits(line))).toEqual([]);
    expect(['/mode planning', '/budget five', '/budget 5 usd', '/review pr twelve', '/turns 3 two', '/effort fast on', '/pause every'].filter((line) => fits(line))).toEqual([]);
    expect(['/tell 3 use the new endpoint, and keep the old one', '/resume 3 the port is free now', '/race add a dark mode toggle', '/why never push to main', '/every night run the audit', '/dismiss 4 2 it is intended'].filter((line) => !fits(line))).toEqual([]);
  });

  // Every line a client builds for a person has to be its command's still: the forms, the row menu, the keys.
  it('fits every line the client builds', () => {
    const built = [
      '/why m17', '/forget m17', '/repo briefy', '/repo add', '/repo add /Users/me/My Projects/app', '/repo archive briefy', '/repo remove /r/p map', '/publish demo', '/publish demo public', '/record http://localhost:3000', '/record off',
      '/replay http://localhost:3000 #2', '/replay all', '/replay #2', '/export', '/checks write', '/role worker', '/role worker clear', '/role reviewer codex-native', '/kill all', '/drop 4', '/done 4', '/resume 4 the port is free', '/pause 4', '/pause all',
      '/first 4', '/recheck g3', '/trace 4', '/turns 4', '/turns 4 2', '/undo 4 2', '/again codex 4 2', '/race add a dark mode toggle', '/every', '/every day 06:30 run the audit', '/every monday run the audit', '/every off 2', '/failures days', '/failures sizes',
      '/review 4', '/review 4 again', '/review pr 12', '/review prs off', '/dismiss 4 2 it is intended', '/pin repo codex', '/pin 4 codex', '/pin repo', '/pin 4', '/linear connect', '/linear team ENG', '/linear off', '/linear forget', '/slack connect', '/slack off',
      '/browser pair', '/browser open', '/browser close', '/browser always own', '/browser always off', '/login github.com', '/login forget github.com', '/key openai', '/key openai on', '/key openai off', '/key gpt forget', '/key openai pick', '/key off', '/key on',
      '/context add docs https://docs.example/mcp', '/context add local npx -y some-server --stdio', '/context drop docs', '/model add mine http://localhost:8080 MY_KEY', '/model worker', '/model turbo9', '/chatgpt sign in', '/drive codex', '/drive login codex', '/drive keys 4',
      '/drive revoke 4', '/drive revoke all', '/drive race codex gemini fix the flaky test', '/room codex', '/status details', '/memory rule', '/help /merge', '/help work', '/help all', '/update agents', '/settings chat keep', '/settings phone on', '/settings plan-chat off',
      '/settings models', '/settings fast mode', '/effort high', '/effort fast ask', '/suggest off', '/review on', '/theme paper', '/marks symbols', '/github ask', '/eye on', '/eye status', '/learn idle on', '/codex-login native', '/codex-login stop off', '/codex-login stop 80',
      '/codex-login keep-going', '/mode full-auto', '/budget 5', '/budget day 20', '/into 4 release', '/rename 4 auth fix', '/switch 4 codex high keep the tests', '/tell 4 rebase onto main', '/show src/core', '/show My Notes/plan.md', '/use codex-thread:gpt-5.6-luna',
    ];
    expect(built.filter((line) => !fits(line, CREW))).toEqual([]);
  });
});

describe('a name that is not a command', () => {
  it('goes to the chat model, and a slash line no handler takes answers in one line', () => {
    for (const line of ['/health is down', '/tmp is full', 'turn off ultracode', 'Turn off the feature flag in settings.ts']) expect(route(line), line).toEqual({ kind: 'chat', rule: 'default' });
    // Only an exact name is a command: a cut one, for `noSuchCommand` to answer. A near miss is a chat line.
    for (const line of ['/board', '/quit']) expect(route(line), line).toEqual({ kind: 'command', rule: 'slash' });
    for (const line of ['/hlep', '/mrege 3', '/boadr', '/marge the two lists']) expect(route(line), line).toEqual({ kind: 'chat', rule: 'default' });
    expect(helpText('all').split('\n').length).toBeGreaterThan(MENU_COMMANDS.length);
    expect(helpText('all')).toContain('/diff <id> — Show what a task changed on its branch');
    expect(COMMANDS.flatMap((c) => [c.args, c.help]).join('\n')).not.toMatch(/\bgoal\b|\bgN\b/u);
    expect(noSuchCommand('/hlep').split('\n')).toHaveLength(1);
  });

  it('is a command when the command reads every word after it, and chat when more follow than it reads', () => {
    expect(route('/export endpoint returns 500, fix it')).toEqual({ kind: 'chat', rule: 'default' });
    for (const line of ['/merge 3 and then deploy it', '/kill 3 processes still hang after tests, fix it', '/status page returns 500', '/again codex 3 2 more']) expect(route(line), line).toEqual({ kind: 'chat', rule: 'default' });
    for (const line of ['/merge 3', '/kill 3', '/status details', '/again codex 3 2', '/effort fast yes', '/undo 4 2']) expect(route(line).kind, line).toBe('command');
    expect(route('/export')).toEqual({ kind: 'command', rule: 'slash' });
    expect(route('/model add mine http://localhost:8080 MY_KEY').kind).toBe('command');
    expect(route('/review 4 again').kind).toBe('command');
    expect(route('/tell 3 use the new endpoint and keep the old one for a week').kind).toBe('command');
    expect(route('/settings plan-chat on').kind).toBe('command');
  });

  it('says where a cut name went, and guesses no command for any other', () => {
    expect(noSuchCommand('/hlep')).toBe('no such command: /hlep — /help all lists every command');
    expect(noSuchCommand('/mrege 3')).toBe('no such command: /mrege — /help all lists every command');
    expect(noSuchCommand('/boadr')).toBe('no such command: /boadr — /help all lists every command');
    expect(noSuchCommand('/board')).toBe('no such command: /board — the sidebar is the board; /status says what is running');
    for (const name of ['/logout', '/permissions', '/hooks', '/sandbox', '/add-dir']) expect([route(name).kind, noSuchCommand(name)]).toEqual(['command', `no such command: ${name} — it changes your CLI’s own sign-in or guards: run your CLI in a terminal of its own and type it there`]);
    expect(['/cli model x', '/cli resume', '/cli logout'].map((line) => [route(line).kind, noSuchCommand(line)])).toEqual([
      ['command', '/cli model is not passed on — it changes the chat Briefy holds, so only Briefy’s own runs here: type /model'],
      ['command', '/cli resume is not passed on — the chat goes on with the conversation Briefy holds; /resume <id> goes on with a task'],
      ['command', '/cli logout is not passed on — it changes your CLI’s own sign-in or guards: run your CLI in a terminal of its own and type it there'],
    ]);
    expect(['/cli init', '/cli', '/clip model'].map((line) => route(line).kind)).toEqual(['chat', 'chat', 'chat']);
    expect(noSuchCommand('/usage')).toBe('no such command: /usage — /help all lists every command');
  });
});

/** Every string a person could be shown: each string literal and each piece of a template, read by the compiler
 *  in every source file but the tests and the evals — never a key in a table, which names a thing to look up and
 *  not a thing to type (`WENT` keys every name that was cut, on purpose). */
const shown = (): readonly { readonly at: string; readonly text: string }[] =>
  ts.sys.readDirectory('src', ['.ts', '.tsx']).filter((file) => !/\.test\.tsx?$|^src\/evals\//u.test(file)).flatMap((file) => {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const found: { readonly at: string; readonly text: string }[] = [];
    const visit = (n: ts.Node): void => {
      if ((ts.isStringLiteral(n) || ts.isTemplateLiteralToken(n)) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) {
        found.push({ at: `${file}:${String(source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1)}`, text: n.text });
      }
      ts.forEachChild(n, visit);
    };
    visit(source);
    return found;
  });

/** `/name` where a person reads a command: at the start, or after a space, a backtick or a bracket, and ending
 *  the word — never a path (`src/board.ts`, `~/.briefy/open`), a URL, a closing tag or `/briefy:video`. */
const NAMED = /(?<=^|[\s`(])\/[a-z][a-z-]*(?=$|[\s`),;.])/gu;

// "/board lists them" ended the line that says what is running, months after `/board` was cut, and three more
// sentences still sent a person to a cut name: `/switch` on a pin, `/open` on a diff too big to show, `/commit`
// in the review pane (2026-10-01). The registry knew each one was gone; the sentences were never asked.
describe('every sentence names a command there is (2026-10-01)', () => {
  const named = shown().flatMap(({ at, text }) => [...text.matchAll(NAMED)].map((m) => ({ at, name: m[0], sentence: /\s/u.test(text) })));
  /** Where each name the rule refuses was said, as `file:line /name`. */
  const refused = (rule: (n: (typeof named)[number]) => boolean): readonly string[] => named.filter(rule).map((n) => `${n.at} ${n.name}`);

  it('names no command that was cut', () => {
    expect(refused((n) => GONE.includes(n.name))).toEqual([]);
  });

  // The wider rule, held because it costs nothing: every `/name` a sentence offers is one the composer knows —
  // the registry's, or the client's own (`/exit`, `/clear`). A string with no space in it is a path or a piece of
  // a route (`/comments`, `/proc`), never a sentence, so only sentences are read.
  it('and no /name in a sentence that the composer does not know', () => {
    const known = (name: string): boolean => slashItems(name).some((i) => i.label === name);
    expect(refused((n) => n.sentence && !known(n.name))).toEqual([]);
  });
});


describe('short text help', () => {
  it('offers a short entry point and preserves command and group details', () => {
    expect(helpText().split('\n')).toHaveLength(7);
    expect(helpText()).toContain('/help all');
    for (const command of COMMANDS) expect(helpText(command.name)).toBe([usageOf(command), ...(command.more === undefined ? [] : [command.more])].join('\n'));
    expect(helpText('status')).toBe(helpText('/status'));
    for (const group of GROUPS) expect(helpText(group)).toBe(COMMANDS.filter((c) => c.group === group).map(usageOf).join('\n'));
    expect(helpText('unknown')).toBe('No help topic named unknown. /help shows the common commands, and /help all every one.');
  });
});
