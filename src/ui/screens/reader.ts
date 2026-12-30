// Screen-reader mode (§4a "a mode, not a tier"): the same state as linear text. No box drawing, no meters,
// nothing said by colour, no spinner — a table is `header: value`, a menu is a numbered list with its range, a
// card says how to answer it. Every line is plain spans, so the reader hears words and nothing else.
import { DIAL_SAID, PROFILES } from '../../harness/modes.js';
import { wrapPlain, type Line } from '../markdown.js';
import { textOf, type Row } from '../paint/model.js';
import { repoCalled } from '../repo-name.js';
import type { FrameInput, Painted } from './frame.js';
import { enterOff, secretTakes, tickedOn, typedHint, walkable } from '../card-model.js';
import { OPTION_DIGITS } from '../keys.js';
import { taskModelPicker } from '../task-setup.js';
import { keyOffers, LOCAL_OFFER, localOffered, pickerBar, pickTarget } from '../derive.js'; import { chatOnlySaid, searchedPicker } from '../picker-search.js'; import { keyPaid, loginOf, taskSignIn } from './model-words.js';
import { ROLE_LABEL } from '../../core/roles.js';
import type { FrontListResult } from '../../core/rpc.js';
import type { Question } from '../state.js';
import { liveTasks, type LiveInput } from './live.js';
import type { Tasks } from './tasks.js';
import { statusSaid } from '../status.js';
import { SPEAKS } from './reply.js';
import { ANSWERED, WORKED } from '../conversation.js';
import { settingsIn } from './settings-dialog.js';
import { TABS } from '../settings-rows.js';
import { valueSaid, walkedRows } from '../settings-model.js';

/** What each glyph is called out loud; '' for the ones that only decorate. */
const WORDS: Readonly<Record<string, string>> = {
  '⏺': 'tool', '⎿': 'result', '›': 'you', '❯': 'you', '✓': 'ok', '✕': 'failed', '✗': 'failed', '◉': 'needs you', '●': 'working', '○': 'queued', '↑': 'ready to take', '∙': 'done',
  // `▸` is the room's fold marker here, not the floor's plan mark: the reader keeps the room (E62), so the
  // meaning it can hear is the one the room draws.
  '▸': 'more', '▾': 'open', '⚠': 'warning', '✢': 'working', '✻': 'working', '✽': 'working', '✶': 'working', '✳': 'working', '·': ',', '…': '...',
  '╭': '', '│': '', '╰': '', '├': '', '└': '', '─': '', '▌': '', '▍': '', '▏': '', '┃': '', '╿': '', '╽': '', '▶': '',
  // A card's step line and its peek's edge (task row 62): the stage is said in words beside them.
  '━': '', '┊': '',
  // The glass a failure is drawn on (task row 117): its words are read, never its edges.
  '▗': '', '▖': '', '▝': '', '▘': '', '▐': '', '▀': '',
  '▰': '', '▱': '', '⣀': '', '⣄': '', '⣤': '', '⣦': '', '⣶': '', '⣷': '', '⣿': '', '▁': '', '▂': '', '▃': '', '▄': '', '▅': '', '▆': '', '▇': '', '█': '', '░': '', '▪': '',
};
/** Header, tasks that need you, composer, status: what the conversation shares the height with. */
const CHROME = 4;

/** Text as it is read: glyphs become words or nothing, runs of space collapse. */
const readerText = (text: string): string => Array.from(text, (ch) => WORDS[ch] ?? ch).join('').replace(/\s+/gu, ' ').trim();

/** Every line is read whole: a sentence wider than the terminal is wrapped, never cut. */
const sayAll = (width: number, text: string): readonly Painted[] => wrapPlain(text, Math.max(1, width)).map((t): Painted => ({ line: [{ text: t }], hit: null }));
/** The turn's last line: `✻ Worked for 8s · done 11:35`, and who answered where it fits (`conversation.ts` endedRows). */
const ENDED = new RegExp(`^${WORKED}.+ · done \\d{1,2}:\\d{2}(?: · ${ANSWERED}.+)?$`, 'u');

/** A glyph is read by the row it stands on, not by itself (R29): the reply opens with `⏺ ` in one span (`spoken`,
 *  reply.ts) where a tool's row holds the glyph alone, so the first says briefy and the second stays "tool"; and
 *  the finished turn's line, `✻ Worked for …`, wears a star the working row breathes too — "finished", never "working". */
const lineText = (l: Line): string => {
  const [first, ...rest] = l;
  if (first?.text === SPEAKS) return readerText(`briefy ${rest.map((s) => s.text).join('')}`);
  const whole = l.map((s) => s.text).join('');
  return readerText(ENDED.test(whole) ? `finished ${whole.slice(WORKED.length)}` : whole);
};
const cellsText = (cells: readonly { readonly text: string }[]): string => readerText(cells.map((cell) => cell.text).join(''));

/** A table as `header: value`: every task is one line naming each of its columns. */
const taskLines = (v: Tasks): readonly string[] =>
  v.groups.flatMap((g) => [
    `${g.group}: ${String(g.tasks.length)}${g.note.length === 0 ? '' : `, ${cellsText(g.note)}`}`,
    ...g.tasks.flatMap((t) => [
      `#${t.id}: ${t.brief}; state: ${t.group}${t.mid.length === 0 ? '' : `; ${cellsText(t.mid)}`}; ${cellsText(t.right) || 'not started'}`,
      ...(t.sub === undefined ? [] : [`  doing: ${t.sub.text}; ${cellsText(t.sub.right)}`]),
    ]),
  ]);

const tasksOf = (live: LiveInput): readonly string[] => taskLines(liveTasks(live));

/** A menu is a numbered list and its range, the chosen one marked — never a bar the reader cannot see. A row past the
 *  ninth has no number, as on the screen: no one key takes it. */
const listLines = (title: string, items: readonly { readonly label: string; readonly help: string }[], index: number): readonly string[] => [
  `${title}: ${String(items.length)} items, 1-${String(Math.min(items.length, OPTION_DIGITS.length))}. Tab takes, Enter runs, Esc closes.`,
  ...items.map((it, i) => `${OPTION_DIGITS[i] === undefined ? '' : `${OPTION_DIGITS[i]}. `}${it.label}${it.help === '' ? '' : ` — ${it.help}`}${i === index ? ' (selected)' : ''}`),
];

/** How a card is answered while Enter is off. */
const offSaid = (q: Question): string => `a number ${q.several === true ? 'ticks' : 'answers'}, or an arrow and then Enter`;
const isTicked = (ui: FrameInput['ui'], q: Question, answer: string): string => (tickedOn(ui, q).includes(answer) ? ' (ticked)' : '');
/** A card in one sentence: who asks, what, and every way to answer it. The answers are read as the dialog
 *  draws them (`asking.ts`, E62): numbered in the order the arrows walk them, the words row among them, with
 *  the letter that also answers in brackets — `1. Yes, once (y)` — so a reader hears the same keys a sighted
 *  reader sees. While letters are a held line's, none is read out, and Space is one of them. */
const cardLine = (f: Pick<FrameInput, 'ui' | 'extra'>, q: Question): string => {
  const { ui } = f, repo = repoCalled(q.repo, f.extra.repos), lettersOff = ui.draftHeld === true;
  const walk = walkable(q);
  const answers = walk.map((x, i) => `${String(i + 1)}. ${x.label}${isTicked(ui, q, x.answer)}${!lettersOff && x.answer !== '' && x.key !== '' && !OPTION_DIGITS.includes(x.key) ? ` (${x.key})` : ''}`).join(', ');
  const typed = enterOff(ui, q) ? offSaid(q) : lettersOff ? '' : [walk.some((x) => x.answer !== '' && x.key !== '' && !OPTION_DIGITS.includes(x.key)) ? 'a letter goes to its answer and Enter takes it' : '', typedHint(q)].filter((x) => x !== '').join(', ');
  // What each answer costs, spoken with it: on screen it is a line under the row you are on, and a reader that
  // dropped it would ask for an irreversible yes while saying least about it of any surface (R29, E62).
  const costs = walk.filter((x) => x.cost !== undefined && x.cost !== '').map((x) => `${x.label}: ${String(x.cost)}`);
  return `${q.taskId === undefined ? (q.detail?.who ?? 'briefy') : `#${q.taskId}`}${repo === '' ? '' : ` in ${repo}`} asks: ${readerText(q.text)}. answer: ${answers}${typed === '' ? '' : `, ${typed}`}.${costs.length === 0 ? '' : ` ${costs.join('. ')}.`}`;
};

/** The settings dialog, read out: which tab, how to move, every row with its value, and what the selected one is for. */
const settingsLines = (f: FrameInput, at: NonNullable<FrameInput['ui']['settings']>): readonly string[] => {
  const s = settingsIn(f);
  const rows = walkedRows(TABS, at, s);
  const where = at.search === null ? `${TABS[at.tab]?.name ?? ''} tab, ${String(at.tab + 1)} of ${String(TABS.length)}` : `searching for ${at.search}, ${String(rows.length)} found`;
  return [`settings, ${where}. Tab moves between tabs, left and right change, Enter acts, slash searches, Escape closes.`, ...rows.map((r, i) => `${String(i + 1)}. ${r.name}: ${valueSaid(r, s)}${i === at.row ? ' (selected)' : ''}`), rows[at.row]?.help ?? ''];
};

/** How a model's row is paid for, or the sign-in it waits on. */
const rowHelp = (x: FrontListResult['fronts'][number], all: FrontListResult['fronts']): string => {
  const signIn = taskSignIn(x);
  if (signIn !== '') return signIn;
  if (keyPaid(x, all)) return 'api key, per token';
  if (x.quota === 'local') return 'on this machine, $0';
  return loginOf(x, all)?.billing === null ? 'its sign-in does not say how it pays' : 'your plan sign-in';
};

/** The picker read aloud: who it is for — of the tabs shown, as the cockpit draws them — and every row that tab lists,
 *  numbered as its digits take them. */
const pickerLines = (f: FrameInput, all: FrontListResult): readonly string[] => {
  const role = taskModelPicker(f.ui) ? 'worker' : pickTarget(all, f.ui.pickFor);
  const { list: fronts, indexes } = searchedPicker(all, f.ui.pickQuery, role);
  const keys = keyOffers(fronts).map((k) => (k.refused === true ? { label: `${k.name}, refused by its vendor`, help: 'paste a new one' } : { label: k.state === 'off' ? `${k.name}, off` : `add ${k.name}`, help: k.state === 'off' ? 'turn it on' : 'paste yours' }));
  const chatOnly = chatOnlySaid(all, role);
  return [...listLines(`models for ${ROLE_LABEL[role]} (Tab moves who it is for)`, [...fronts.fronts.map((x) => ({ label: x.short === '' ? x.model : x.short, help: rowHelp(x, all.fronts) })), ...keys, ...(localOffered(fronts) ? [{ label: LOCAL_OFFER.label, help: 'how to get one' }] : [])], pickerBar(fronts, indexes.indexOf(f.ui.pick), role)), ...(chatOnly === '' ? [] : [chatOnly])];
};

const overlayLines = (f: FrameInput): readonly string[] => {
  if (f.question !== null) return [cardLine(f, f.question)];
  if (f.ui.settings !== null) return settingsLines(f, f.ui.settings);
  if (f.ui.dial) return [`mode: ${String(PROFILES.indexOf(f.ui.profile) + 1)} of ${String(PROFILES.length)}. Shift-Tab moves, Enter or Esc closes.`, ...PROFILES.map((m, i) => `${String(i + 1)}. ${m} — ${DIAL_SAID[m]}${m === f.ui.profile ? ' (current)' : ''}`)];
  if (f.ui.picking && f.fronts !== null) return pickerLines(f, f.fronts);
  const p = f.popup;
  if (p === null) return [];
  return listLines(p.kind, p.items.map((it) => (typeof it === 'string' ? { label: it, help: '' } : { label: it.label, help: it.help })), p.index);
};

const composerLine = (f: FrameInput): string => (f.editor.text !== '' && secretTakes(f.ui, f.question) ? '> (hidden)' : f.editor.text === '' ? `> (empty) ${f.placeholder}` : `> ${f.editor.text.slice(0, f.editor.cursor)}_${f.editor.text.slice(f.editor.cursor)}`);

/** The room, read out: header, the conversation that fits, the tasks that need you, what is open, the composer. */
const room = (f: FrameInput): readonly Painted[] => {
  const tasks = tasksOf({ ...f.live }).filter((t) => t.startsWith('needs you') || t.startsWith('#'));
  const overlay = overlayLines(f);
  const talk = f.wrapped.map(lineText).filter((t) => t !== '');
  const roomLeft = Math.max(1, f.size.rows - CHROME - tasks.length - overlay.length);
  const w = f.size.columns;
  return [
    `briefy, ${f.cwd}, ${String(f.live.tree.order.length)} tasks. screen reader mode.`,
    ...talk.slice(Math.max(0, talk.length - roomLeft)),
    ...tasks,
    ...overlay,
    composerLine(f),
    `${statusSaid(f.status)}. keys: control-T tasks, control-B board, control-O transcript, control-K deck, question mark lists every key.`,
  ].flatMap((t) => sayAll(w, t));
};

/** A full screen read out: the tasks screen as `header: value`, every other screen row by row. */
export const planReader = (f: FrameInput, screen: readonly Row[] | null): readonly Painted[] => {
  if (screen === null) return room(f);
  const lines = f.ui.focus === 'agents' ? tasksOf(f.live) : screen.map((r) => readerText(textOf(r))).filter((t) => t !== '');
  return [`${f.ui.focus} screen. Esc goes back.`, ...lines].flatMap((t) => sayAll(f.size.columns, t));
};
