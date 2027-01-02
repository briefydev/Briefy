// A permission card is a modal, never part of the diff: its rows would take the place of the change in the pane that
// exists to show it. Nobody else draws it that way: the chat-first orchestrators put approval cards
// in the chat, the terminal-first ones leave the question in the agent's own prompt.
//
// Each case here fails on a one-line revert of the fix it is about.
import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rowTexts, wideFrame, WORDS_CARD as WORDS } from '../../evals/frame-fixture.js';
import { boardRow } from '../../evals/board-fixture.js';
import { restoreTree } from '../tree.js';
import { planFrame } from './frame.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen, type Modal } from './cockpit.js';
import { modalRegion } from './cockpit-dialog.js';
import { THUMB } from './scroll.js';
import { DOCK_DEFAULT } from './cockpit-dock.js';
import { showIn } from '../cockpit-tree.js';
import { escapeKey } from '../keymap-escape.js';
import { cardFocusKey } from '../card-keys.js';
import { choicesFor } from '../card-model.js';
import { keyContext } from '../../evals/kit.js';
import { questionOf } from '../../engine/attach.js';
import { NO_KEYS, routeKey } from '../keymap.js';
import type { FrameInput } from './frame.js';
import type { Question } from '../state.js';
import { CLI_OWN_ASKS } from '../../core/words.js';

/** A shell line long enough to wrap past the rows a dialog has on a forty-row terminal. */
const LONG = Array.from({ length: 300 }, (_, i) => `argument-${String(i)}`).join(' ; ');

const ASKING: Question = {
  questionId: 'q1',
  taskId: '58',
  text: `run: ${LONG}`,
  options: ['allow', 'always', 'deny'],
  kind: 'permission',
  input: { command: LONG },
  detail: { who: '#58', run: LONG, reach: 'shell reaching OUTSIDE the worktree', reversible: false },
};

const asked = (over: Partial<FrameInput['ui']> = {}): FrameInput => {
  const f = wideFrame();
  // A retained Changes subject is resolved from the task tree, not the selected id alone.
  return { ...f, live: { ...f.live, tree: restoreTree([boardRow(57, 'running')]) }, question: ASKING, ui: { ...f.ui, selected: '58', ...over } };
};

const top = (f: FrameInput): Modal | undefined => cockpitFrom(f).modals?.at(-1);

/** The rows as drawn: what is asked, then the answers pinned under it (2026-09-16). */
const said = (m: Modal | undefined): readonly string[] => [...(m?.cells ?? []), ...(m?.pinned ?? [])].map((row) => row.map((cell) => cell.text).join(''));
/** Where the card says what it costs: its one **risk row** under the title (`dialog.ts riskRow`), and nowhere in
 *  its rows — the risk belongs on exactly one row (found by driving it, R27). */
const risks = (m: Modal | undefined): readonly string[] => [...(m?.risk === undefined ? [] : [m.risk]), ...said(m).filter((line) => line.includes('OUTSIDE the worktree') && line.includes('irreversible'))];

/** Far enough down that the first row carrying an argument is a different one. */
const PAST_THE_TOP = 6;

describe('a card is the dialog, and the diff pane is the change', () => {
  it('opens as a modal while the diff pane is showing that very task', () => {
    const f = asked();
    const v = cockpitFrom(f);
    // The worker region's Changes tab is open on #58 — when the card used to vanish into it (§B8).
    expect(v.board).toMatchObject({ subject: { opens: '58' }, tab: 'changes' });
    expect(top(f)?.title).toBe('#58 is asking');
    // …and the question is on the screen the client actually draws, as the dialog.
    const drawn = rowTexts(cockpitScreen(v));
    expect(drawn.some((line) => line.includes('#58 is asking'))).toBe(true);
  });

  it('leaves the diff pane holding only the change', () => {
    const v = cockpitFrom(asked());
    // The retained region carries the change; the card belongs only to the modal.
    expect(v.board).toMatchObject({ subject: { opens: '58' }, tab: 'changes' });
    expect(v.board).not.toHaveProperty('card');
  });

  it('says who asks above what is asked on a card a command of the chat’s own raised, and on no other', () => {
    const rows = said(cockpitFrom({ ...asked(), question: { ...ASKING, cliOwn: true } }).modals?.at(-1));
    const at = rows.findIndex((line) => line.includes(CLI_OWN_ASKS.slice(0, 20)));
    expect([at >= 0, at < rows.findIndex((line) => line.includes('argument-0'))]).toEqual([true, true]);
    expect(said(top(asked())).some((line) => line.includes(CLI_OWN_ASKS.slice(0, 20)))).toBe(false);
  });

  it('says the risk on a row of its own, once, and offers the answers the model actually has', () => {
    const m = top(asked());
    // Its own row, and **only** its own row: a permission's `text` is `<worker>: <what> · <reach> ·
    // irreversible`, so drawing that sentence in the block said the reach and the reversibility twice.
    expect(risks(m)).toHaveLength(1);
    // The block is the tool and its argument, which is what a card is about.
    expect(said(m).some((line) => line.includes('argument-0'))).toBe(true);
    // One legend, primary first and the rarest last (`dialog.ts`): Enter and Esc are keys of it, not actions.
    // An answer's own key stands on its row.
    expect(m?.keys?.map((k) => k.key)).toEqual(['↵', '↑↓', 'esc', 'e']);
    // A permission is the reference's **card**: the accent rule, the risk row bold in the warn ink under the title.
    expect(m?.kind).toBe('card');
  });

  // The walk, 2026-12-08: `v diff` on a worker's Edit card showed nothing; the key set a flag no screen read.
  // And the chat's own edit asked "change public/index.html?" with no lines, where a plain agent CLI shows them.
  it('shows the change on the card: its first lines at once, all of it on v, and nothing more for a command', () => {
    const editing: Question = { ...ASKING, text: 'Edit lib/store.js', input: { file_path: '/w/lib/store.js', old_string: 'const kept = 1;\nconst a = 1;\n', new_string: 'const kept = 1;\nconst a = 2;\n' }, detail: { who: '#58', run: 'Edit lib/store.js', reach: 'one file in the worktree', reversible: true } };
    // What the card is about alone (`cells`): its answers are pinned under it either way.
    const card = (question: Question, ui: { readonly detail: boolean }): readonly string[] => (top({ ...asked(ui), question })?.cells ?? []).map((line) => line.map((cell) => cell.text).join(''));
    const change = ['    const kept = 1;', '  − const a = 1;', '  + const a = 2;'];
    expect(card(editing, { detail: false })).toEqual(['   Edit lib/store.js', ...change]);
    expect(card({ ...editing, input: { file_path: '/w/a.js', old_string: 'a', new_string: 'b\u202ec' } }, { detail: false }).at(-1)).toBe(String.raw`  + b\u{202e}c`);
    // …and on the screen the client draws, not only in the model.
    expect(rowTexts(cockpitScreen(cockpitFrom({ ...asked(), question: editing }))).some((line) => line.includes('+ const a = 2;'))).toBe(true);
    // A long one is cut where every edit here is: the cut names the key, and `v` shows the rest.
    const long: Question = { ...editing, input: { file_path: '/w/lib/new.js', content: Array.from({ length: 30 }, (_, i) => `line ${String(i)}`).join('\n') } };
    expect(card(long, { detail: false }).slice(-2)).toEqual(['  + line 11', '  … +18 lines · v']);
    expect(card(long, { detail: true }).slice(-2)).toEqual(['  + line 28', '  + line 29']);
    // The key row offers `v` only there: on a change drawn whole, or a command, it opened nothing.
    expect([long, editing, ASKING].map((question) => choicesFor(question).some((row) => row.key === 'v'))).toEqual([true, false, false]);
    // The chat's own edit is a question, not a permission: the lines stand under its sentence, `v` opens them, and
    // `e` is no key of its own there, having nothing to rewrite.
    const own: Question = { questionId: 'q2', text: 'change lib/store.js?', options: ['y', 'n'], input: editing.input };
    expect(card(own, { detail: false })).toEqual(change);
    const pressed = (input: string): ReturnType<typeof cardFocusKey> => cardFocusKey({ ...keyContext({ question: own, focus: 'card' }), input });
    expect(pressed('v')).toEqual([{ type: 'patch', patch: { detail: true } }]);
    expect(pressed('e')).toEqual(pressed('x'));
    // A command changes no file the card can show: `v` adds nothing to it.
    expect(card(ASKING, { detail: true })).toEqual(card(ASKING, { detail: false }));
  });

  // The plain line is pinned in the risk row's place with its risk word; under it the command comes whole first, then the
  // CLI's words and the reach, so no description pushes what runs out of sight. A card without them draws as it did.
  it('pins the plain line with its risk word, then the command, the CLI’s words and the reach', () => {
    const drawn = (question: Question) => top({ ...asked(), question });
    const card = (question: Question): readonly string[] => (drawn(question)?.cells ?? []).map((line) => line.map((cell) => cell.text).join('').trim());
    const detail = { who: '#58', run: 'run: npm install', reach: 'runs as you, outside the sandbox: shell in the worktree', reversible: false };
    // The reach is longer than the card is wide, so it wraps under its label, after the CLI's words.
    const said = { by: 'Kestrel CLI', text: 'Install the project’s packages' };
    const plain: Question = { ...ASKING, text: 'run: npm install', input: { command: 'npm install' }, detail, cardWords: { plain: 'Run a command, as you, with no sandbox', said } };
    expect([drawn(plain)?.risk, card(plain)]).toEqual(['Run a command, as you, with no sandbox · irreversible', ['run: npm install', 'Kestrel CLI says: “Install the project’s packages”', 'Reaches: runs as you, outside the sandbox: shell in', 'the worktree']]);
    const before: Question = { ...ASKING, text: 'run: npm install', input: { command: 'npm install' }, detail };
    expect([drawn(before)?.risk, card(before)]).toEqual(['runs as you, outside the sandbox: shell in the worktree · irreversible', ['run: npm install']]);
    // The chat's own card has no reach: its plain line is pinned with no risk word, and the CLI's words follow its call.
    const own: Question = { questionId: 'q-own', text: 'Edit /etc/hosts?', options: ['allow', 'deny'], cardWords: { plain: 'Change a file OUTSIDE the project folder', said } };
    expect([drawn(own)?.risk, card(own).at(-1)]).toEqual(['Change a file OUTSIDE the project folder', 'Kestrel CLI says: “Install the project’s packages”']);
  });

  it('scrolls: a question longer than the box is windowed, and the window moves', () => {
    const f = asked();
    const at = modalRegion(cockpitFrom(f), { cols: f.size.columns, rows: f.size.rows });
    expect(at).not.toBeNull();
    expect(at?.total ?? 0).toBeGreaterThan(at?.shown ?? 0);
    const first = (scroll: number): string => {
      const m = top(asked({ modalScroll: scroll }));
      return (m?.cells ?? []).slice(0, 1).map((row) => row.map((c) => c.text).join(''))[0] ?? '';
    };
    expect(first(0)).not.toBe('');
    // The dialog is a document: it opens at its top and is read downwards, so the window moves on the screen
    // the client draws — not merely in the model handed to it.
    const drawn = (scroll: number): readonly string[] => rowTexts(cockpitScreen(cockpitFrom(asked({ modalScroll: scroll }))));
    const withArg = (rows: readonly string[]): string => rows.find((line) => line.includes('argument-')) ?? '';
    expect(withArg(drawn(0))).not.toBe(withArg(drawn(PAST_THE_TOP)));
    // …and the bar in the last inner column says there is more, the moment there is.
    expect(drawn(0).some((line) => line.includes(THUMB))).toBe(true);
  });

  // A plan long enough to scroll must not push its own three answers off the bottom of the box, or the card has nothing
  // to press. The answers are pinned under the window, whatever it shows.
  it('keeps its answers on screen at every scroll, under what is asked', () => {
    for (const scroll of [0, PAST_THE_TOP, PAST_THE_TOP * PAST_THE_TOP]) {
      const rows = rowTexts(cockpitScreen(cockpitFrom(asked({ modalScroll: scroll }))));
      expect(rows.some((line) => line.includes('❯ 1. Yes, once'))).toBe(true);
      expect(rows.some((line) => line.includes('3. No, nothing runs'))).toBe(true);
      // …and so is the risk row, under the command at every scroll (E77 `card-risk`), never past the fold.
      expect(rows.some((line) => line.includes('irreversible'))).toBe(true);
    }
  });

  // E62: a reader hears the dialog's own numbers and words — `1. Yes, once (y)` — not a second list in a second order.
  it('is read out with the same numbered answers the dialog draws, the letters beside them', () => {
    const said = planFrame({ ...asked(), glyphs: { ascii: false, reader: true } }).map((r) => r.line.map((span) => span.text).join('')).join(' ').replace(/\s+/gu, ' ');
    expect(said).toContain('1. Yes, once (y), 2. Yes, and remember this (a), 3. No, nothing runs (n), 4. No, and tell it what to do differently');
    expect(said).toContain('Yes, and remember this: this repo, this exact line, for 7 days');
  });

  it('reads out no letter while letters go to a line you had begun', () => {
    const f = asked();
    const said = planFrame({ ...f, ui: { ...f.ui, draftHeld: true }, glyphs: { ascii: false, reader: true } }).map((r) => r.line.map((span) => span.text).join('')).join(' ').replace(/\s+/gu, ' ');
    expect(said).toContain('1. Yes, once, 2. Yes, and remember this, 3. No, nothing runs, 4. No, and tell it what to do differently, a number answers, or an arrow and then Enter.');
    expect(said).not.toContain('space, then');
  });

  it('says under the call why it is asked although the dial would allow it, and nothing where the dial has no say', () => {
    const drawn = (why?: string): boolean => rowTexts(cockpitScreen(cockpitFrom({ ...asked(), question: { ...ASKING, text: 'run npm test?', detail: { who: 'w58', run: 'npm test', reach: 'shell in the worktree', reversible: false, ...(why === undefined ? {} : { why }) } } }))).some((row) => row.includes('asked because the dial'));
    expect([drawn('asked because the dial was not last set at this machine'), drawn()]).toEqual([true, false]);
  });

  // In a shell line a backtick runs a command: a card that read the line as marked-up text dropped them, and showed
  // `echo rm -rf build done` over `echo \`rm -rf build\` done`.
  it('shows the command it asks about character for character: backticks, paths and spaces as they run', () => {
    const run = 'run: echo `rm -rf build` done  >  src/out.txt';
    const rows = rowTexts(cockpitScreen(cockpitFrom({ ...asked(), question: { ...ASKING, text: `w58: ${run}`, input: { command: run }, detail: { who: 'w58', run, reach: 'shell in the worktree', reversible: false } } })));
    expect(rows.some((row) => row.includes(run))).toBe(true);
  });

  // Every card grows up out of the composer, as wide as it, a block of its own.
  it('stands where the composer stood: its columns, its foot, and the bar right under it', () => {
    const trayIn = (f: FrameInput): { readonly rim: number; readonly x: number; readonly w: number; readonly foot: number } => {
      const rows = rowTexts(cockpitScreen(cockpitFrom(f)));
      const rim = rows.findIndex((line) => /╭─{8,}╮/u.test(line));
      const x = rows[rim]?.indexOf('╭') ?? -1;
      const foot = rows.findIndex((r, i) => i > rim && r[x] === '╰');
      return { rim, x, w: (rows[rim]?.indexOf('╮') ?? 0) - x + 1, foot };
    };
    const small = asked();
    const fits = trayIn({ ...small, question: { ...ASKING, text: 'run npm test?', detail: { who: 'w58', run: 'npm test', reach: 'shell reaching OUTSIDE the worktree', reversible: false } } });
    const rows = rowTexts(cockpitScreen(cockpitFrom(small)));
    expect(fits.rim).toBeGreaterThan(0);
    // The composer's own box, with no card up: the same columns and the same foot.
    const line = trayIn({ ...small, question: null });
    expect([fits.x, fits.w, fits.foot]).toEqual([line.x, line.w, line.foot]);
    expect(fits.foot - fits.rim).toBeGreaterThan(line.foot - line.rim);
    const tall = trayIn(small);
    expect(tall.w).toBe(fits.w);
    expect(tall.rim).toBeLessThan(fits.rim);
    expect(tall.foot).toBe(fits.foot);
    expect(rows.some((r) => r.includes('│❯ ') && !/❯ \d/u.test(r))).toBe(false);
    expect(rows.some((r) => r.includes('#58 is asking'))).toBe(true);
  });

  // E90 at 80x24, the first time the journey was driven there: the dock at its default left the panes nine rows,
  // the card was held to them, and of its four answers only `▸ Yes, once` was drawn — the other three and the key
  // row fell off the bottom of the box. The tray rises as high as the screen allows and gives up its blank rows first,
  // so every row you can press is drawn, and its title.
  it('draws every row you can press at 80x24', () => {
    const rows = drawnShort();
    // The tray is as wide as the composer: beside the sidebar and the diff that is a narrow pane, so a long answer wraps.
    shows(rows, ['❯ 1. Yes, once', '2. Yes, and remember', '3. No, nothing runs', '4. No, and tell it', 'do differently', '↵ take', '#58 is asking']);
  });

  it('leaves the bar under it, and no line that takes nothing', () => {
    const tall: Question = { questionId: 'q1', taskId: '58', options: ['allow', 'always', 'deny'], kind: 'permission', text: Array.from({ length: 12 }, (_, i) => `step-${String(i)}`).join('\n') };
    const rows = drawnShort({ question: tall, placeholder: 'Answer the card, or type' });
    shows(rows, ['No, nothing runs']);
    expect(rows.join('\n')).not.toContain('Answer the card, or type');
    expect(rows[rows.findLastIndex((r) => r.includes('╰──')) - 1]).not.toMatch(/[╰╯]/u);
  });
});

/** The card at 80x24 with the dock at its default, as drawn. */
const drawnShort = (over: Partial<FrameInput> = {}): readonly string[] => {
  const f = asked({ cockpitAt: { ...asked().ui.cockpitAt, dock: DOCK_DEFAULT } });
  return rowTexts(cockpitScreen(cockpitFrom({ ...f, ...over, size: { rows: SHORT.rows, columns: SHORT.cols } })));
};

/** Every one of these words is somewhere on the screen. */
const shows = (rows: readonly string[], words: readonly string[]): void => {
  for (const word of words) expect(rows.some((line) => line.includes(word)), word).toBe(true);
};

/** The smallest window the journey is driven at (E90), and the one herdr's captures are gated at. */
const SHORT = { cols: 80, rows: 24 };

describe('a card that takes only words', () => {
  const on = (over: Partial<FrameInput> = {}): FrameInput => ({ ...wideFrame(), question: WORDS, ...over });

  it('has a row for `↵ take it` to take, with the bar on it', () => {
    expect(said(top(on())).some((line) => line.startsWith(' ❯ 1. ') && line.includes('Type your answer'))).toBe(true);
  });

  it('opens its field on ⏎ instead of doing nothing', () => {
    expect(cardFocusKey(keyContext({ question: WORDS, focus: 'card', key: { ...NO_KEYS, return: true } }))).toEqual([{ type: 'patch', patch: { answering: 'q62', choice: 0 } }]);
  });

  it('names the repo it is for on every card, the one you are in included', () => {
    const f = wideFrame();
    const repos = [{ repo: '/work/f_0', name: 'f_0', attached: false, tasks: 1, counts: {}, branch: 'main', parent: '/work', git: 'repo' as const }];
    // A worker's question wears the reference's chip — `#62 asks` — where a permission's title says `is asking`.
    expect(top(on({ question: { ...WORDS, repo: '/work/f_0' }, extra: { ...f.extra, repos } }))?.title).toBe('#62 asks · f_0');
    expect(top(on({ question: { ...WORDS, repo: f.repoPath } }))?.title).toBe(`#62 asks · ${basename(f.repoPath)}`);
    // Two repos of one name are told apart by the folder they sit in.
    const twins = [...repos, { ...repos[0], repo: '/play/f_0', name: 'f_0', attached: false, tasks: 0, counts: {}, branch: 'main', parent: '/play', git: 'repo' as const }];
    expect(top(on({ question: { ...WORDS, repo: '/play/f_0' }, extra: { ...f.extra, repos: twins } }))?.title).toBe('#62 asks · f_0 (/play)');
    // The machine's own card is for no repo.
    expect(top(on())?.title).toBe('#62 asks');
    expect(top(on())?.kind).toBe('question');
  });
});

const context = (): Parameters<typeof escapeKey>[0] => keyContext({ question: ASKING, focus: 'card' });

describe('esc hides a card; it never decides it', () => {
  it('puts the card away rather than declining it', () => {
    const commands = escapeKey({ ...context(), key: { ...NO_KEYS, escape: true } });
    expect(commands).toEqual([{ type: 'patch', patch: { cardHidden: 'q1', modalScroll: 0 } }]);
    // The one thing it must never do: answer.
    expect(commands.some((c) => c.type === 'call')).toBe(false);
  });

  it('draws nothing while it is hidden, and the pane says how to get it back', () => {
    const f = asked({ cardHidden: 'q1' });
    expect(top(f)?.title).not.toBe('#58 is asking');
    const pane = cockpitFrom({ ...f, ui: { ...f.ui, cockpit: { ...f.ui.cockpit, tabs: f.ui.cockpit.tabs.map((t) => ({ ...t, panes: Object.fromEntries(Object.entries(t.panes).map(([id, p]) => [id, { ...p, subject: '58' }])) })) } } }).panes[0];
    expect(pane?.note).toBe('waiting on you · ↵ reopens the card');
  });

  it('comes back on ⏎, Space or one of its own keys, and answers nothing while it is away', () => {
    const hidden = { ...context(), ui: { ...context().ui, cardHidden: 'q1' } };
    expect(cardFocusKey({ ...hidden, key: { ...NO_KEYS, return: true } })).toEqual([{ type: 'patch', patch: { cardHidden: null } }]);
    expect(cardFocusKey({ ...hidden, input: ' ' })).toEqual([{ type: 'patch', patch: { cardHidden: null } }]);
    // `y` on a card nobody can see must not allow anything: it brings the card back with the bar on that row,
    // and the next `y` is the answer. Were it to fall through to the composer, `1` typed at a hidden plan card would go
    // to the daemon as a chat line.
    expect(cardFocusKey({ ...hidden, input: 'y' })).toEqual([{ type: 'patch', patch: { cardHidden: null, choice: 0 } }]);
    expect(cardFocusKey({ ...hidden, input: 'n' })).toEqual([{ type: 'patch', patch: { cardHidden: null, choice: 2 } }]);
    // A key that is none of its answers still falls through to the composer.
    expect(cardFocusKey({ ...hidden, input: 'x' })).toBeNull();
  });

  // Every row reads `N. label` in the asking shape (2026-09-16), so every N is a key: the words row's digit
  // addresses the card as Space does, and any row's digit brings a hidden card back with the bar on that row.
  it('reaches the words row by its own digit, and brings a hidden card back by any row\'s digit', () => {
    expect(cardFocusKey({ ...context(), input: '4' })).toEqual([{ type: 'patch', patch: { answering: 'q1', choice: 3 } }]);
    const hidden = { ...context(), ui: { ...context().ui, cardHidden: 'q1' } };
    expect(cardFocusKey({ ...hidden, input: '2' })).toEqual([{ type: 'patch', patch: { cardHidden: null, choice: 1 } }]);
    expect(cardFocusKey({ ...hidden, input: '4' })).toEqual([{ type: 'patch', patch: { cardHidden: null, choice: 3 } }]);
    // A digit past the last row is nobody's, and falls through to the composer as before.
    expect(cardFocusKey({ ...hidden, input: '7' })).toBeNull();
  });

  it('answers with a word in the corner, and lets the hidden card go', () => {
    const commands = cardFocusKey({ ...context(), input: '1' }) ?? [];
    // The corner's word rides the call, said once the daemon answered ok — not on the key (#79, 2026-09-20).
    expect(commands).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'q1', answer: 'allow' }, said: '#58 · allowed once' });
    expect(commands.some((c) => c.type === 'say')).toBe(false);
    expect(commands).toContainEqual({ type: 'patch', patch: { choice: 0, answering: null, cardHidden: null, modalScroll: 0 } });
  });
});

// R27, found by driving it: a client that attaches **after** a card was raised — a restart, a second terminal —
// builds it from `status.pending`, which never carried a permission's own facts. So the card came back without
// the one row that says what it costs, and without the `v` and `e` that show and edit it (a command's card has
// only `e` now: it has no change for `v` to open). The event path had
// them all along; the restore path did not (R29: one fact, every surface).
describe('a card restored after a reattach is the same card', () => {
  it('keeps what it costs, and the key that edits it', () => {
    const wire = { questionId: 'q1', text: 'w1: run: rm -rf /tmp/x · shell reaching OUTSIDE the worktree · irreversible', options: ['allow', 'deny', 'always'], kind: 'permission' as const, taskId: '58', input: { command: 'rm -rf /tmp/x' }, detail: { who: 'w1', run: 'run: rm -rf /tmp/x', reach: 'shell reaching OUTSIDE the worktree', reversible: false } };
    const restored = questionOf(wire);
    expect(restored.detail).toEqual(wire.detail);
    const f = wideFrame();
    const m = cockpitFrom({ ...f, question: restored, ui: { ...f.ui, selected: '58' } }).modals?.at(-1);
    expect(risks(m)).toHaveLength(1);
    expect(m?.keys?.map((k) => k.key)).toContain('e');
  });
});

// The gates on screen (fix 5): the verifier's card is the gate's face — the check by name and the last lines it
// printed, its three answers by their own letter, and what each does under the row the bar is on. It replaced the
// verifier's only face before it, the feedback card ("keep it as a standing line?").
describe('the verifier’s card (fix 5)', () => {
  const VERIFY: Question = { questionId: 'verify-58-0', taskId: '58', text: 'the verifier refused the report — `test` failed\ntest:\n> vitest run\n✗ sum.test.ts > adds\nexpected 3, got 2', options: ['retry', 'accept', 'kill'], kind: 'question', consequences: { retry: 'sends it back with what failed', accept: 'takes the work as done', kill: 'stops it and keeps the branch' } };
  const frame = (over: Partial<FrameInput['ui']> = {}): FrameInput => ({ ...asked(over), question: VERIFY });

  // A letter only moves the bar, so a row shows its number alone; the own-words row shows the key that opens it.
  it('shows the check and its tail, the three rows with what the chosen one does, and no letter on their rows', () => {
    const m = top(frame());
    expect(m?.title).toBe('#58 asks');
    const rows = said(m);
    expect(rows.some((r) => r.includes('the verifier refused the report'))).toBe(true);
    expect(rows.some((r) => r.includes('✗ sum.test.ts > adds'))).toBe(true);
    expect(rows.filter((r) => /^\s*(❯ )?\d\. /u.test(r)).map((r) => r.trim().split(/ {2,}/u))).toEqual([['❯ 1. retry'], ['2. accept'], ['3. kill'], ['4. Tell it what to do instead', 'space']]);
    expect(rows.some((r) => r.trim() === 'sends it back with what failed')).toBe(true);
    expect(m?.keys?.map((k) => `${k.key} ${k.word}`)).toEqual(['↵ take', '↑↓ select', 'esc hide']);
  });

  it('goes to each answer on its own letter, and answers nothing', () => {
    const c = keyContext({ question: VERIFY, focus: 'card' });
    for (const [choice, key] of ['r', 'a', 'k'].entries()) expect(cardFocusKey({ ...c, input: key })).toEqual([{ type: 'patch', patch: { choice } }]);
  });
});

describe('a card in the dock beside the diff pane (2026-09-24 drive)', () => {
  // The diff pane open makes the dock narrower than a floating dialog's width. The card was wrapped to the float's
  // width and drawn in the dock, so every row was cut at its edge: "every impleme", "derivat".
  it('is wrapped to the dock it stands in, so no word is cut', () => {
    const text = '#1: the review found this and you merged its fix. Keep it as a standing line for every implement task touching src/entries.js?\n  not leave what the review found in src/entries.js: add() now writes a new db.nextId field into the db object, which is persisted to the JSON file by the save path';
    const f0 = wideFrame();
    const f: FrameInput = { ...f0, size: { columns: 190, rows: 50 }, question: { questionId: 'q9', taskId: '58', text, options: ['Yes', 'No'], kind: 'question' }, ui: { ...f0.ui, selected: '58', cockpit: showIn(f0.ui.cockpit, '58'), cockpitAt: { ...f0.ui.cockpitAt, dock: DOCK_DEFAULT } } };
    const screen = rowTexts(cockpitScreen(cockpitFrom(f))).join('\n');
    for (const word of text.split(/\s+/u).filter((w) => w !== '')) expect(screen).toContain(word);
  });
});

// One card at a time, in one place — and the others wait behind it, said. The queue is in the state (`questions`,
// oldest first, the head drawn), and the second card can be reached.
describe('the queue of cards', () => {
  const two = (over: Partial<FrameInput> = {}): FrameInput => ({ ...asked(), cards: 3, ...over });

  it('says how many more wait in the title, and offers `←→` on the legend only while more than one does', () => {
    expect(top(two())?.title).toBe('#58 is asking · 2 more waiting');
    expect(top(two())?.keys?.map((k) => k.key)).toContain('←→');
    expect(top(asked())?.title).toBe('#58 is asking');
    expect(top(asked())?.keys?.map((k) => k.key)).not.toContain('←→');
  });

  it('brings the next card to the front on →, the one before on ←, each opened at its top with the bar on its first row', () => {
    const at = { question: ASKING, focus: 'card' as const, cards: 2 };
    const reset = { type: 'patch', patch: { choice: 0, answering: null, modalScroll: 0 } };
    expect(routeKey(keyContext({ ...at, key: { ...NO_KEYS, rightArrow: true } }))).toEqual([{ type: 'defer-card' }, reset]);
    expect(routeKey(keyContext({ ...at, key: { ...NO_KEYS, leftArrow: true } }))).toEqual([{ type: 'defer-card', back: true }, reset]);
  });

  it('with one card, the arrows walk its rows as they always did', () => {
    expect(cardFocusKey(keyContext({ question: ASKING, focus: 'card', cards: 1, key: { ...NO_KEYS, rightArrow: true } }))).toEqual([{ type: 'patch', patch: { choice: 1, answering: null } }]);
  });

  it('keeps one width as it scrolls: the box is measured over every row it holds, not the window', () => {
    // Thirty short lines, then one long one: the window at the top holds only the short ones.
    const tall: Question = { ...WORDS, text: [...Array.from({ length: 30 }, (_, i) => `line ${String(i)}`), `the long one ${'x'.repeat(70)}`].join('\n') };
    const widthAt = (modalScroll: number): number => {
      const base = wideFrame();
      const rows = rowTexts(cockpitScreen(cockpitFrom({ ...base, question: tall, size: { columns: 120, rows: 24 }, ui: { ...base.ui, modalScroll } })));
      const edge = rows.find((line) => line.includes('╭─')) ?? '';
      expect(rows.some((line) => line.includes('the long one')), `scroll ${String(modalScroll)}`).toBe(modalScroll > 0);
      return edge.indexOf('╮') - edge.indexOf('╭');
    };
    expect(widthAt(0)).toBe(widthAt(40));
  });

  it('puts the caret in the row that takes words, and nowhere on any other', () => {
    const caretRow = (f: FrameInput): string => {
      const screen = cockpitScreen(cockpitFrom(f));
      return rowTexts(screen)[screen.caret?.row ?? -1] ?? '';
    };
    expect(caretRow(asked({ answering: 'q1', choice: 3 }))).toContain('❯ 4. No, and tell it what to');
    expect(cockpitScreen(cockpitFrom(asked())).caret).toBeUndefined();
    // Any other dialog has the keys itself, and takes the caret.
    const picker = { ...wideFrame(), ui: { ...wideFrame().ui, dial: true } };
    expect(cockpitScreen(cockpitFrom(picker)).caret).toBeUndefined();
  });

  it('goes down with nothing flaring in it and no caret on it, then gives the line its caret back', () => {
    const base = wideFrame();
    const up = { ...base, question: { ...ASKING, detail: { who: '#58', run: 'npm install', reach: 'shell', reversible: false } } };
    const card = top(up);
    const going = (grow: number): FrameInput => ({ ...base, motion: { ...base.motion, tray: { open: false, grow, at: 0, rows: 18, card } } });
    const screen = cockpitScreen(cockpitFrom(going(0.2)));
    expect(rowTexts(screen).join('\n')).toContain('#58 is asking');
    expect(screen.caret).toBeUndefined();
    // The own-words row is the one that keeps a key on its right.
    const keyInk = (s: ReturnType<typeof cockpitScreen>): string | undefined => s.rows[rowTexts(s).findIndex((r) => r.includes('tell it what to do differently'))]?.cells.find((cell) => /^ *space *$/u.test(cell.text))?.ink;
    expect(keyInk(screen)).toBe(keyInk(cockpitScreen(cockpitFrom(up))));
    expect(keyInk(screen)).toBeDefined();
    expect(cockpitScreen(cockpitFrom(going(1))).caret).toBeDefined();
  });
});
