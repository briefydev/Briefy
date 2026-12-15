import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { typedRule } from '../memory/fixture.js';
import { openStore } from '../memory/store.js';
import { fixtureRepo, tempDir } from '../workers/fixture.js';
import { FEATURES, notesChanged, segments } from './prefix-segments.js';
import { KILL } from '../core/budgets.js';
import { KEPT_DAYS } from '../core/made.js';
import { untested } from '../evals/e167/cases.js';
import { delegate } from '../tools/delegate.js';
import { act } from '../tools/act.js';
import { tools } from '../tools/index.js';
import { shell } from '../tools/shell.js';
import { ownWords } from './tell-card.js';

const store = (): Parameters<typeof segments>[1] => {
  const s = openStore(':memory:');
  if (!s.ok) throw s.error;
  return s.value;
};

// Task row 95: the chat answered "the strategy for today" from three slices of a notes file it was never given; the
// vendor's own CLI answered from the whole file in 7 s.
describe('the front prefix', () => {
  it('ends with the repo’s own notes, under their file names, after the project card', async () => {
    const dir = await fixtureRepo({ 'AGENTS.md': '# plan\nThe draft is ready at line 732.\n' }, 'notes');
    const parts = segments(dir, store(), dir);
    expect(parts.map((s) => s.name)).toEqual(['profile', 'contract', 'rules', 'settings', 'feedback', 'project', 'notes']);
    expect(parts.at(-1)?.text).toMatch(/^The project's own notes[\s\S]*\n\n## AGENTS\.md\n# plan\nThe draft is ready at line 732\.$/u);
  });

  it('names a notes file edited, or added, since the prefix was built: a daemon lives for days', async () => {
    const dir = await fixtureRepo({ 'AGENTS.md': 'replies 18:00-20:30\n' }, 'notes');
    const built = segments(dir, store(), dir);
    expect(notesChanged(built, dir, dir)).toEqual([]);
    writeFileSync(join(dir, 'AGENTS.md'), 'replies 18:00-20:30\nposted the bun check post\n');
    writeFileSync(join(dir, 'GEMINI.md'), 'new notes\n');
    expect(notesChanged(built, dir, dir)).toEqual(['AGENTS.md', 'GEMINI.md']);
  });

  // Walk 3, 2026-11-28: refusing a clashing task, the chat said "run /memory to see the rule's number".
  it('gives each rule the number /override and /forget take, and Briefy’s own default none', async () => {
    const s = store();
    const kept = typedRule(s, 'never change package.json');
    const rules = segments(await tempDir(), s).find((x) => x.name === 'rules')?.text.split('\n') ?? [];
    expect(rules).toContain(`- rule m${String(kept)}: never change package.json`);
    expect(rules.filter((l) => l.startsWith('- rule m0:'))).toEqual([]);
  });

  it('says plainly where the repo keeps none', async () => {
    expect(segments(await tempDir(), store()).at(-1)?.text).toBe('The project keeps no notes for agents.');
  });

  // 2026-11-29: a rule written in the instructions and again in a tool was kept in two places, and the two drifted: "ask
  // with ask_user" beside "never ask with ask_user", and "a process" offered here after the shell tool had dropped it.
  it('says each rule in one place: the instructions, or the one tool it is about', async () => {
    const profile = segments(await tempDir(), store()).find((s) => s.name === 'profile')?.text ?? '';
    const told = [profile, ...tools().list().map((t) => t.description)].join('\n');
    const once = ['Delegating gives an isolated checkout', 'osascript, pbpaste, sudo, another host and recording always ask'];
    expect(once.map((rule) => told.split(rule).length - 1)).toEqual(once.map(() => 1));
    expect(told).not.toMatch(/never say you cannot|a process, a port/u);
    // The size the chat reads on every turn, in words: facts about Briefy, and no rules on how to work (2026-12-15: 1,900
    // words of them made the same model stiffer here than alone). A new sentence takes the place of one that goes.
    const words = (text: string): number => text.split(/\s+/u).filter((w) => w !== '').length;
    expect(words(profile)).toBeLessThanOrEqual(850);
    expect(tools().list().reduce((n, t) => n + words(t.description), 0)).toBeLessThanOrEqual(2450);
    // The typed line reaches the worker itself, so the hand-over is told to add to it and never to speak for it.
    expect(delegate.description).toContain('doneWhen (each outcome the user asked for — in their line, an earlier turn or a file of theirs — as its own entry; none where they named none)');
    expect(delegate.description).not.toContain('each checkable outcome');
    expect(profile.split('\n\n')).toHaveLength(6);
  });

  // 2026-11-29: kept files, where a film is saved, showing one, dropped files, a task's packages. Each was a feature the
  // chat was told nothing of, or told loosely; each was mended with a sentence whose test read only that it was there.
  it('names, for each feature the chat is told of, an exam case that puts the question to it, and reads a feature’s numbers from the feature', async () => {
    expect(FEATURES.map((told) => told.exam)).toEqual(['e167-voice-install', 'e167-voice-kept', 'e167-show-file', 'e167-voice-drop', 'e167-reel']);
    expect(untested(FEATURES)).toEqual([]);
    expect(untested([{ exam: 'e167-no-such-case' }])).toEqual(['e167-no-such-case']);
    const profile = segments(await tempDir(), store()).find((s) => s.name === 'profile')?.text ?? '';
    expect(profile).toContain(`Your store keeps its copy at least ${String(KEPT_DAYS)} days after the task ends`);
    expect(profile).toContain(`each for ${String(KILL.verifyTimeoutMs / 60_000)} minutes unless the repo gives it more.`);
    // Step 5b: what a report lists of each kept file is the report's own (`made-journey.test.ts`, `kept-saved.test.ts`),
    // read when it is read, and no sentence here retells it.
    expect(profile).not.toMatch(/report lists each kept file|the report says so/u);
    // Its worker adds the package; the task's own checks (since #549) and the merge check both reinstall from the lockfile.
    expect(profile).toContain('its worker adds it in its own checkout; the task\'s checks and the merge check reinstall from it.');
  });

  // The owner, 2026-11-30 (D2): "Code changes are always delegated … a typo" sent a one-line fix and a 10-second Reel to
  // a worker for minutes. The chat decides from what each path gives, with no list of cases.
  it('says what doing it here and delegating each give, and lets the chat decide, with no rule that every change is delegated', async () => {
    const profile = segments(await tempDir(), store()).find((s) => s.name === 'profile')?.text ?? '';
    const told = [profile, ...tools().list().map((t) => t.description)].join('\n');
    expect(told.split('always delegated')).toHaveLength(1);
    for (const gone of ['a typo', 'a command to run here', 'Never use a yes to change', 'Full-auto never bypasses']) expect(told).not.toContain(gone);
    const sentences = told.split(/(?<=[.:])\s+/u);
    expect(sentences.filter((x) => x.includes('isolated checkout'))).toEqual(['Delegating gives an isolated checkout, the project\'s checks, a fresh review and a merge or PR, and several run at once while you go on talking; it takes minutes and many tokens.']);
    expect(profile).toContain('Do the work here yourself, as you would alone. Your edits go straight into their folder, and keep a ^Z copy.');
    expect(profile.split('asks for review or a PR').length - 1).toBe(0);
    for (const text of [profile, delegate.description]) expect(text).not.toContain('you make yourself');
    expect(profile).toContain('only the tests that cover its change, never the whole suite');
  });

  // The fifth walk, 2026-11-29: the owner wrote why a held task could go on; the chat resumed it in its own words, which
  // the door refuses as Briefy's, and then told the owner to type the command themselves.
  it('tells the chat, in its prompt and its act tool, to resume a task that waits for the user’s word with their words as typed', async () => {
    const profile = segments(await tempDir(), store()).find((s) => s.name === 'profile')?.text ?? '';
    for (const text of [profile, act.description]) expect(text.match(/exactly as they typed them/gu)).toHaveLength(1);
    // Its review: an ask_user answer is not the line the turn was typed with, so a resume with it is refused as Briefy's.
    expect(profile).toContain('the door refuses reworded ones, and an ask_user answer, as yours. Where their line says nothing that holds, ask in your reply.');
    // The sixth walk: a line above still said "ask with ask_user" of a conflict's side the user wrote. Said one way only,
    // and with the task that waits for their word: both go on with the user's words alone.
    expect(profile.match(/(?<!Never )ask with ask_user/gu)).toBeNull();
    expect(profile).toContain('A task that waits for the user\'s word goes on only with their words, and so does a conflict whose side the user wrote.');
    // Passed so, they are the owner's at the door (`tell-card.ts ownWords`); reworded, they stay Briefy's.
    const line = 'resume 15: the imports still name the renamed .js files, so point them at the .ts ones';
    expect([ownWords('the imports still name the renamed .js files, so point them at the .ts ones', line), ownWords('Fix the .js imports to .ts', line)]).toEqual([true, false]);
  });

  // The chat's record-keeping (until 2026-12-13): two bookkeeping calls after the answer, often a model request more.
  it('says nothing of record-keeping: the chat keeps no ledger and guesses no next line of its own', async () => {
    const profile = segments(await tempDir(), store()).find((s) => s.name === 'profile')?.text ?? '';
    expect(profile).not.toMatch(/record_ledger|suggest_next|record-keeping|Turn recording/u);
  });

  // The sixth walk, 2026-11-29: told only that checks run with no internet, the chat sent the owner to run npm install
  // themselves. Briefy installs each checkout from its own lockfile (`workers/kept-install.ts`): said as a fact.
  it('tells the chat that a task’s packages are its own to install, from the checkout’s lockfile', async () => {
    const profile = segments(await tempDir(), store()).find((s) => s.name === 'profile')?.text ?? '';
    expect(profile).toContain('Each task\'s checkout gets the install its own lockfile names');
    expect(profile).toContain('So installing packages for a task is yours, never the user\'s.');
  });

  // 2026-11-29: asked "how do you manage artifacts ?", the front had nothing on its kept files to answer from.
  it('says how Briefy keeps and measures the files a check makes, for a question about them', async () => {
    const profile = segments(await tempDir(), store()).find((s) => s.name === 'profile')?.text ?? '';
    expect(profile).toContain('A check can keep the files it makes: a film, a workbook, a deck, a PDF.');
    expect(profile).toContain('Asked how you keep files or artifacts, answer from this, in this turn.');
    // Briefy's store lets a copy go once no task needs it: asked, the chat says for how long it keeps one.
    expect(profile).toContain('Your store keeps its copy at least 30 days after the task ends, and for good while it is the person\'s only copy of work that is done or taken. Asked how you keep files or artifacts');
    // The Reel rehearsal: the front briefed ffmpeg and a committed path over the worker's own Reel skill.
    expect(profile).toContain('and names no tool to make it with and no path to put it at: its own skills know.');
    // Asked to open the film the board showed kept, the chat searched the disk, found nothing, and said it was never kept.
    expect(profile).toContain('a file a check keeps is also saved in Exports/Drafts, and Exports/Final once taken.');
    // The 17-job matrix: "saved in Exports/Drafts once its checks pass" was said of a workbook no check kept, and of a deck
    // no check ran on; each landed at the top of the folder. Where a commit lands comes first, and nothing is promised.
    expect(profile).toContain('A file a worker commits lands at its own path in the person\'s folder on the merge;');
    expect(profile).toContain('Promise no place or checks the report has not said.');
    expect(profile).not.toContain('as soon as its checks pass');
    // The 17-job matrix: "your workers carry skills for such files" sent a 10-second Reel to a worker for 5 minutes.
    expect(profile).not.toContain('Your workers carry skills');
    expect(profile.split('You can make a film, Reel, workbook, deck or PDF here;')).toHaveLength(2);
    // The live demo: told to run cd, cp and git themselves, a video maker never reached the copy card. Since the cards step
    // (#544) there is no copy card at all: only a drop over 2 GB asks, and a repo the person made is read in place.
    expect(profile).toContain('Files the person drops into their line (each `@` path) are used where they are, here or in the work you hand on.');
    // Step 5b: the size card says its size in the turn (`offer-init.test.ts`), and delegate's answer what was copied: no
    // typed size, and no worker's way of reading, stand here.
    expect(profile).not.toMatch(/2 GB|reads them in place/u);
    expect(profile).toContain('Work you hand on starts at once, with no card, on every dial (only a worker paid per call asks first).');
    expect(profile).not.toContain('Below full-auto your resume shows the user one card first');
    expect(profile).toContain('answer with that path in their folder, from the report.');
    // The owner, 2026-11-29: asked to show the Reel, the chat ran `open -R` in its jailed shell, read exit 0 and said
    // Finder was open. Showing a file is an act of its own (`show-file.ts`), said where the made file is.
    expect(profile).toContain('Asked to show or open it, act show with that path puts it in their Finder. Never search the disk for it: your store is not readable from your shell.');
    // What the shell reaches, and when, is the shell tool's to say; the act says what it does. The owner, 2026-11-30
    // (D1/D3): on a typed line at auto-edits or above, the shell writes the folder and runs desk apps with no card.
    expect(shell.description).toContain('On a line the user typed, at auto-edits or above, it writes the project folder directly, and the temp folders and your tool caches as scratch, and reaches the public package registries');
    expect(shell.description).toContain('plain open, say, afplay and pgrep lines run with no card, a plain project command left running (background: true) starts with no card, and osascript, pbpaste, sudo, another host and recording always ask. At manual every write asks.');
    expect(act.description).toContain('with no card, the way to put a file on their screen');
  });

  // 2026-12-15: told when to look, what to check, how to phrase and what shape an answer takes, the same model wrote
  // stiffer answers here than alone, and ran its tools in silence.
  it('tells the agent nothing of how to think, look or phrase: that is its own', async () => {
    const told = segments(await tempDir(), store()).filter((s) => s.name === 'profile' || s.name === 'contract').map((s) => s.text).join('\n');
    expect(told).not.toMatch(/recall before you answer|Make an answer true|Say how you know|Four answers|Most answers take|your words begin with/u);
    // When a command does show a card is the shell tool's to say, once.
    expect(shell.description).toContain('what that turns away (a remote host, a write) goes on a card with the exact command');
    expect(shell.description).toContain('checking a claim before you make it (check: true — read-only, no internet, never a card)');
  });

  // Walks 1, 3 and 5: "Briefy refused the bump", "Briefy wants to make this folder a git repo", "I asked Briefy to resume
  // it, but Briefy is holding it". It had been told it was "the front of Briefy" and "Briefy's operator", and that
  // "Briefy" ran the checks and kept the files: a part, reporting on the whole.
  it('tells the chat it is Briefy, once, and says nothing of Briefy as another after that', async () => {
    const s = store();
    typedRule(s, 'never change package.json');
    const told = segments(await tempDir(), s).filter((x) => x.name !== 'notes' && x.name !== 'project').map((x) => x.text).join('\n');
    expect(told.startsWith('You are Briefy: ')).toBe(true);
    expect(told).toContain('so say "I" for what they do.');
    // Where "I" ends: the user's own code is "it" (the chat wrote "the last tax rate I saw" of their billing service).
    expect(told).toContain('The project is the user\'s, and it is not you');
    // Past its own opening, every act of the system is the chat's: "your workers", "your store", "your own news".
    expect(told.slice(told.indexOf('The workers, their reviews'))).not.toMatch(/Briefy/u);
    // Every other word the chat is told with the turn: each tool.
    for (const text of tools().list().map((t) => t.description)) expect(text).not.toMatch(/Briefy/u);
  });
});
