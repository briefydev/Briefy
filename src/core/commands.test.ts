import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { argSlots, commandNamed, COMMANDS, GROUPS, helpText, MENU_COMMANDS, noSuchCommand, requiredArgs, taskSlot, usageOf } from './commands.js';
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
  // `/own-calls` came typed, off the menu, on 2026-10-24 (the no-key handoff's step 1): the switch
  // stays in the settings dialog and as a typed word; its help describes the four jobs it now routes to code rules.
  // `/remove` came typed, off the menu, on 2026-10-28: the row menu's `remove from the crew` for the chat, `briefy say` and
  // an MCP host, which have no row menu (g171 waited on #2348, and only ^A X in the client could take it off the board).
  // `/show` came typed, off the menu, on 2026-11-29: a file or folder of the project in the person's Finder — the chat's
  // jailed shell reaches no app, so its act and a typed line share this one way (`harness/show-file.ts`).
  // `/update` came on the menu on 2026-12-11: what the status line's update pill runs — a check now, and where it stands.
  // `/plan` left on 2026-12-13: Briefy plans nothing itself; the chat lists several pieces as linked tasks on one goal.
  // `/ledger` went from the menu on 2026-12-13, with the chat's ledger: the conversation is the chat CLI's own.
  it('is seventy-three, of which the menu lists fifty-four', () => {
    expect(COMMANDS).toHaveLength(73);
    expect(MENU_COMMANDS).toHaveLength(54);
    // …plus `/exit` and `/clear`, which the client answers itself, for the twenty-five the audit kept.
    expect(COMMANDS.filter((c) => c.menu === false).map((c) => c.name)).toEqual(['/show', '/github', '/use', '/role', '/models', '/pin', '/room', '/remove', '/theme', '/marks', '/context', '/relay', '/chatgpt', '/codex-login', '/own-calls', '/decisions', '/override', '/export', '/dismiss']);
    expect(MENU_COMMANDS.map((c) => c.name)).toContain('/drive');
    // On by default since the owner's decision 1 (2026-11-16); the help says so, and says off is the old way.
    const own = commandNamed('/own-calls');
    expect(own?.help).toBe('Choose where Briefy’s own model calls run');
    expect(own?.more).toMatch(/^For this project\. on \(default\): Briefy’s plan, reviews and final check run in your agents’ own sessions\./u);
    expect(`${own?.help ?? ''} ${own?.more ?? ''}`).not.toMatch(/experimental|off by default/u);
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
// S22: a line that starts with a /command and goes on with sentences runs the command bare and drops the words. Either
// hand the whole line to the chat, or run the command and say the words were not read.
describe('the words a command declares (S22)', () => {
  it('counts a bracketed group as one, however many words it holds', () => {
    const slots = (name: string): number => {
      const c = commandNamed(name);
      return c === null ? -1 : argSlots(c);
    };
    expect([slots('/model'), slots('/context'), slots('/chatgpt'), slots('/browser')]).toEqual([1, 1, 1, 1]);
    expect([slots('/status'), slots('/rename'), slots('/resume'), slots('/again')]).toEqual([1, 2, 2, 3]);
    for (const name of ['/diff', '/merge', '/pr', '/report', '/drop', '/resume', '/pause', '/recheck']) {
      const command = commandNamed(name);
      expect(command, name).not.toBeNull();
      if (command === null) continue;
      expect(requiredArgs(command), name).toEqual(['id']);
      expect(usageOf(command), name).toContain(`usage: ${name} <id>`);
      expect(taskSlot(command), name).toBe(name === '/recheck' ? -1 : 0);
      for (const id of ['7', 'g3', 'limiter']) expect(route(`${name} ${id}`)).toEqual({ kind: 'command', rule: 'slash' });
    }
    for (const name of ['/forget', '/use', '/tell', '/again']) {
      const command = commandNamed(name);
      expect(command, name).not.toBeNull();
      if (command !== null) expect(taskSlot(command), name).toBe(name === '/tell' ? 0 : name === '/again' ? 1 : -1);
    }
  });
});

describe('a name that is not a command', () => {
  it('is still routed here, and answers in one line instead of the whole registry', () => {
    expect(route('/hlep')).toEqual({ kind: 'command', rule: 'slash' });
    expect(route('turn off ultracode')).toEqual({ kind: 'command', rule: 'slash' });
    expect(helpText('all').split('\n').length).toBeGreaterThan(MENU_COMMANDS.length);
    expect(helpText('all')).toContain('/diff <id> — Show what a task changed on its branch');
    expect(COMMANDS.flatMap((c) => [c.args, c.help]).join('\n')).not.toMatch(/\bgoal\b|\bgN\b/u);
    expect(noSuchCommand('/hlep').split('\n')).toHaveLength(1);
    expect(noSuchCommand('turn off ultracode')).toBe('no such command: turn off ultracode — /help all lists every command');
  });

  it('names the command that was meant when it is one edit away, and keeps what was typed', () => {
    expect(noSuchCommand('/hlep')).toBe('no such command: /hlep — did you mean /help?');
    expect(noSuchCommand('/mrege 3')).toBe('no such command: /mrege — did you mean /merge 3?');
    // A near miss on a name that was **cut** must not suggest it: `/boadr` is one edit from `/board`, which is
    // gone, so the answer is the one it would have got for `/board` itself — where the board is now.
    expect(noSuchCommand('/boadr')).toBe('no such command: /boadr — /help all lists every command');
    expect(noSuchCommand('/board')).toBe('no such command: /board — the sidebar is the board; /status says what is running');
    // Nothing invented where nothing is close: `/usage` and `/compact` belong to another CLI.
    expect(noSuchCommand('/usage')).toBe('no such command: /usage — /help all lists every command');
    expect(noSuchCommand('/compact')).toBe('no such command: /compact — /help all lists every command');
  });

  it('reads a switch line off the registry, which spells its own dials out', () => {
    expect(noSuchCommand('turn on full auto')).toBe('no such command: turn on full auto — did you mean /mode full-auto?');
    expect(noSuchCommand('turn on clay')).toBe('no such command: turn on clay — did you mean /theme clay?');
    // The noun a switch line is about is the one it ends on, not the first argument word that happens to match.
    expect(noSuchCommand('turn off review')).toBe('no such command: turn off review — did you mean /review?');
    // …and a switch line naming a command that was cut finds nothing, because the registry is what it reads.
    expect(noSuchCommand('turn on the task board')).toBe('no such command: turn on the task board — the sidebar is the board; /status says what is running');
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
