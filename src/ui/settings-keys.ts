// The settings dialog's keys (2026-10-01): one key per job on every row, and ↵ the one act the row names — the three
// rules `settings-model.ts` states. Split out of `keymap-dialogs.ts`, which holds the other dialogs' two-line tables;
// this one has a search to type into and a row to type into, and is a file's worth.
//
//   ↑↓        the row                       tab / ⇧tab   the next / the previous tab
//   ←→        the choice, stopping at ends  ↵ or space   the row's act: the next choice (round), open, connect, type
//   /         search every tab              esc          out of the search or the typing, then out of the dialog
//   ⌥1…⌥9     the Nth choice of the row — what a click on a choice presses (`pointer-dialog.ts`), so a click and a
//             key are one path (M1), and never a character a search is typing
import type { Command, KeyContext, Ui } from './keymap.js';
import { patch } from './keymap-cmd.js';
import { TABS } from './settings-rows.js';
import { changed, walkedRows, type ChoiceRow, type SettingRow, type SettingsInput, type TypedRow } from './settings-model.js';
import { searchAfterSlash } from './picker-search.js';

type At = NonNullable<Ui['settings']>;

/** Where the dialog opens: the first tab, the first row, nothing typed. */
export const SETTINGS_OPEN: At = { tab: 0, row: 0, search: null, input: null };

/** What Esc takes first (`keymap-cockpit.ts cockpitEscape`): the typing, then the search, then the dialog. */
export const settingsBack = (at: At): At | null => (at.input !== null ? { ...at, input: null } : at.search !== null ? { ...at, search: null, row: 0 } : null);

const DIGIT = /^[1-9]$/u;

const patched = (at: At, p: Partial<At>): Command[] => [patch({ settings: { ...at, ...p } })];

/** Characters typed, one or a fast run of them the terminal sent in one read: never a key with ctrl or alt held. */
const printable = (c: KeyContext): boolean => c.input !== '' && !c.key.ctrl && !c.key.meta && !/\p{Cc}/u.test(c.input);

/** The next word of a choice row, `by` one way; `round` goes on past the last one to the first. */
const stepped = (row: ChoiceRow, s: SettingsInput, o: { readonly by: number; readonly round: boolean }): string | null => {
  const words = row.choices.map((x) => x.word);
  const now = words.indexOf(row.current(s));
  if (now < 0) return null;
  const next = o.round ? (now + o.by + words.length) % words.length : Math.max(0, Math.min(words.length - 1, now + o.by));
  return next === now ? null : (words[next] ?? null);
};

const labelOf = (row: ChoiceRow, word: string): string => row.choices.find((x) => x.word === word)?.label ?? word;

/** What the dialog says of its changes as it closes (the coding CLIs' "Set <Label> to <value>"): each row once, from the
 *  value it had when it was first changed — a row changed and changed back says nothing. */
export const changesSaid = (at: At): string => Object.entries(at.set ?? {}).filter(([, v]) => v.from !== v.to).map(([name, v]) => `Set ${name} to ${v.to}`).join(' · ');

/** What the dialog notes of a change: the value the row had first, the one it has now, and whether it is this project's own. */
const noted = (row: ChoiceRow, s: SettingsInput, word: string, at: At): NonNullable<At['set']> => {
  const from = at.set?.[row.name]?.from ?? labelOf(row, row.current(s));
  return { ...at.set, [row.name]: { from, to: labelOf(row, word), ...(row.here?.(s) === true ? { here: true } : {}) } };
};

const chosen = (row: ChoiceRow, s: SettingsInput, word: string | null, at: At): Command[] => {
  if (word === null || word === row.current(s) || (row.held?.(s) ?? '') !== '') return [];
  return [...row.choose(word, s), patch({ settings: { ...at, set: noted(row, s, word, at) } })];
};

/** ↵ and space: the row's one act. */
const act = (row: SettingRow, s: SettingsInput, at: At): Command[] => {
  if (row.kind === 'go') return [...row.go(s)];
  // Typing again starts clean: the last answer said on the row goes with it.
  if (row.kind === 'typed') return [patch({ settings: { tab: at.tab, row: at.row, search: at.search, input: '', ...(at.set === undefined ? {} : { set: at.set }) } })];
  if (row.kind === 'fact') return [];
  const enter = row.enter?.(s) ?? null;
  return enter === null ? chosen(row, s, stepped(row, s, { by: 1, round: true }), at) : [...enter.commands];
};

/** ←→: along a choice row, stopping at its ends; → opens what a row opens, as ↵ does. */
const across = (row: SettingRow, s: SettingsInput, at: At, by: number): Command[] => {
  if (row.kind === 'choice') return chosen(row, s, stepped(row, s, { by, round: false }), at);
  return by > 0 && row.kind !== 'fact' ? act(row, s, at) : [];
};

/** ↵ on a row being typed: the line it becomes, kept quietly — the dialog staying where it is (task row 97) — and the
 *  daemon's answer said on the row; the typing closes on its yes and stays with its no (`engine/settings-keep.ts`).
 *  Nothing typed lets the typing go; what is not a value yet waits, the help saying what it wants. */
const keptAs = (at: At, row: TypedRow, typed: string, s: SettingsInput | undefined): Command[] => {
  const blank = typed.trim() === '' && s !== undefined ? (row.blank?.(s) ?? null) : null;
  if (blank !== null) return [{ type: 'settings-keep', row: row.id, keep: blank }];
  if (typed.trim() === '') return patched(at, { input: null });
  const keep = s === undefined ? null : row.rule(typed, s);
  return keep === null ? [] : [{ type: 'settings-keep', row: row.id, keep }];
};

/** What a row takes of typed text, a character at a time: what fits it — a ceiling's digits out of `$20` — and no more. */
const takenInto = (row: TypedRow, typed: string, text: string): string => Array.from(text).reduce((t, ch) => (row.fits(`${t}${ch}`) ? `${t}${ch}` : t), typed);

/** A row being typed: what fits it, ↵ keeps it, backspace takes a character back. */
const typingKey = (c: KeyContext, at: At, row: SettingRow | null): Command[] => {
  const typed = at.input ?? '';
  if (row?.kind !== 'typed') return patched(at, { input: null });
  if (c.key.backspace || c.key.delete) return patched(at, { input: typed.slice(0, -1) });
  if (c.key.return) return keptAs(at, row, typed, c.settings);
  const next = printable(c) ? takenInto(row, typed, c.input) : typed;
  return next === typed ? [] : patched(at, { input: next });
};

/** Letters while searching: what the search holds, a character at a time; the bar goes back to the first thing found. */
const searchKey = (c: KeyContext, at: At): Command[] | null => {
  const q = at.search ?? '';
  if (c.key.backspace || c.key.delete) return patched(at, q === '' ? { search: null, row: 0 } : { search: q.slice(0, -1), row: 0 });
  return printable(c) ? patched(at, { search: `${q}${c.input}`, row: 0 }) : null;
};

const tabbed = (at: At, by: number): Command[] => patched(at, { tab: (at.tab + by + TABS.length) % TABS.length, row: 0, search: null, input: null });

/** The Nth choice of the row the bar is on: `⌥1`…`⌥9`, and what a click on that choice presses. */
const nth = (c: KeyContext, row: SettingRow | null, s: SettingsInput, at: At): Command[] | null => {
  if (!c.key.meta || !DIGIT.test(c.input) || row?.kind !== 'choice') return null;
  return chosen(row, s, row.choices[Number(c.input) - 1]?.word ?? null, at);
};

const moved = (c: KeyContext, at: At, rows: number): Command[] | null => {
  if (!c.key.upArrow && !c.key.downArrow) return null;
  return patched(at, { row: Math.max(0, Math.min(rows - 1, at.row + (c.key.upArrow ? -1 : 1))) });
};

/** The keys that move the dialog rather than a setting: the rows, the tabs, the search. Null where the key is not one. */
const navigate = (c: KeyContext, at: At, rows: number): Command[] | null => {
  const walked = moved(c, at, rows);
  if (walked !== null) return walked;
  if (c.key.tab) return tabbed(at, c.key.shift ? -1 : 1);
  if (at.search !== null) return searchKey(c, at);
  const search = searchAfterSlash(c);
  return search === null ? null : patched(at, { search, row: 0 });
};

/** `r` on a choice set away from Briefy's default: back to it (2026-12-12, as VS Code's "Reset Setting" and Gemini
 *  CLI's reset key do). Null where the key is not that. */
const reset = (c: KeyContext, at: At, row: SettingRow, s: SettingsInput): Command[] | null =>
  c.input === 'r' && at.search === null && row.kind === 'choice' && changed(row, s) ? chosen(row, s, row.standard ?? null, at) : null;

/** The keys that change the row the bar is on. */
const onRow = (c: KeyContext, at: At, row: SettingRow, s: SettingsInput): Command[] => {
  if (c.key.leftArrow || c.key.rightArrow) return across(row, s, at, c.key.leftArrow ? -1 : 1);
  if (c.key.return || (c.input === ' ' && at.search === null)) return act(row, s, at);
  return reset(c, at, row, s) ?? nth(c, row, s, at) ?? [];
};

/** Every key the dialog answers while it is on top. A key it does not answer is still its own — the dialog is modal
 *  (`keymap-stack.ts firstKeys`), and a letter typed at it must not reach a composer hidden under it. */
export const settingsKey = (c: KeyContext, at: At): Command[] => {
  const rows = walkedRows(TABS, at, c.settings);
  const row = rows[at.row] ?? null;
  if (at.input !== null) return typingKey(c, at, row);
  if (c.input === '?' && at.search === null) return [{ type: 'command-ui', action: { kind: 'details' } }];
  const nav = navigate(c, at, rows.length);
  if (nav !== null) return nav;
  return row === null || c.settings === undefined ? [] : onRow(c, at, row, c.settings);
};

/** A paste while the dialog is on top goes where its keys go, never into the composer hidden behind it (the `+` box's
 *  rule, `engine/pty-input.ts`): the row being typed takes what fits it, the search its words, and a paste with
 *  neither open starts a search for what was pasted — the setting you came for, by name. */
export const pastedInto = (at: At, text: string, s?: SettingsInput): At => {
  const line = text.replace(/\s+/gu, ' ').trim();
  const row = walkedRows(TABS, at, s)[at.row];
  if (at.input !== null) return row?.kind === 'typed' ? { ...at, input: takenInto(row, at.input, line) } : at;
  return { ...at, search: `${at.search ?? ''}${line}`, row: 0 };
};

