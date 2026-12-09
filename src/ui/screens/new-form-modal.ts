// `+`'s dialog (§5), split from `cockpit-modals.ts` when it came to ask **who does the work** (task row 64, the owner's
// design). `+` itself is the glass capsule now (`capsule-modal.ts`, 2026-10-13); this file keeps the forms the same box
// opens from a row: `▸ agents` — the line you type, then the answers numbered as the reference CLI numbers a dialog's,
// your agents open here and then your own CLIs as the daemon lists them, and under them what the one picked will do (a
// CLI says its model and effort, where it works, how its work comes back, and the key that leaves it running; one that
// cannot open here stays on the list, greyed, saying why) — the switch (`s`, task row 50), and a row's one-line boxes.
import { iconPrefix } from '../paint/icons.js';
import { bold, c, type Cell } from '../paint/model.js';
import { wrapPlain } from '../markdown.js';
import { inkOf } from '../theme.js';
import { ctrlOf } from '../keys.js';
import { LEAVE } from '../keymap-config.js';
import { askingKey, draftOf, goingTo, nameOf, nextWho, openOf, planOn, rowOn, rowsOf, TASK, wayOn, wayWord, whoOf, type LineBox, type NewPick, type Who } from '../new-form.js';
import { rangeOf } from '../editor.js';
import { NAME_CHARS, nameOf as nameTyped, nameRefusal, sameName } from '../../core/task-name.js';
import { BLANK, INDENT, options, quiet, type Key } from './dialog.js';
import { pickRows } from './room-form.js';
import { switchSteps } from './switch-steps.js';
import { branchOf, keyAsks, makeCells, MASK, NONE_HERE, openingLine, placeholderOf, READING, wayLines } from './new-form-words.js';
import { capsuleModal } from './capsule-modal.js';
import { capsuleOn } from '../capsule.js';
import type { FrameInput } from './frame.js';
import type { Modal } from './cockpit.js';

const CLOSE: Key = { key: 'esc', word: 'close' };
const ARROW = '→';
const PAD = ' '.repeat(INDENT);
/** What a CLI is, in a line — the owner's words. */
const DONE_LINE = '/done → your checks run → another model reviews → you merge';

/** A quiet line at the indent, wrapped, its arrows in the accent so the pipeline reads as steps. */
const said = (text: string, wide: number): readonly (readonly Cell[])[] =>
  wrapPlain(text, Math.max(1, wide - INDENT)).map((line) => [
    c('plain', PAD),
    ...line
      .split(ARROW)
      .flatMap((part, i) => [...(i === 0 ? [] : [c(inkOf('accent'), ARROW)]), c(inkOf('overlay1'), part)])
      .filter((cell) => cell.text !== ''),
  ]);

/** What the one picked will do, a line each: a CLI's copy, how its work
 *  comes back and how you leave it running — or that it is opening, while the daemon has not answered. */
const linesOf = (f: FrameInput, pick: NewPick): readonly string[] => {
  const name = nameOf(pick, pick.on);
  if (pick.opening === true) return [openingLine(pick, name)];
  if (goingTo(pick) !== null) return [`${ctrlOf(f.ui.leave ?? LEAVE)} ${ARROW} back to Briefy · the agent keeps running`];
  if (pick.on === TASK) return [];
  const branch = branchOf(f);
  return [...wayLines(pick, name), `works in its own copy${branch === '' ? '' : ` of ${branch}`} · your files stay untouched`, DONE_LINE, `${ctrlOf(f.ui.leave ?? LEAVE)} ${ARROW} back to Briefy · ${name} keeps running`];
};

/** The key's page under the form, at the indent (`new-form-words.ts makeCells`). */
const makeRow = (pick: NewPick): readonly (readonly Cell[])[] => {
  const cells = makeCells(pick);
  return cells === null ? [] : [[c('plain', PAD), ...cells]];
};

/** An answer's mark and name as one label: what the description column is measured off. */
const labelOf = (w: Who): string => (w.mark === '' ? w.name : `${w.mark} ${w.name}`);
/** The answers, numbered — right-aligned, so a tenth does not push its name a column past the rest. The agents form
 *  uses the shared option layout: long names, statuses and refusals wrap without losing their click target. */
const whoRows = (pick: NewPick, room: number, o: { readonly from: number; readonly to: number }): Group => {
  const all = whoOf(pick);
  const laid = options(all.map((w) => ({ label: labelOf(w), description: w.unavailable !== '' ? w.unavailable : w.about ?? wayWord(w.way, w.plan) })), { bar: all.findIndex((w) => w.id === pick.on), room, kind: 'opened' });
  return joined(all.slice(o.from, o.to).map((w, i) => {
    const cells = (laid[o.from + i] ?? []).map((row) => row.flatMap((cell) => iconPrefix(cell, { id: w.iconId ?? w.id, mark: w.mark })).map((cell) => w.unavailable !== '' ? { ...cell, ink: inkOf('overlay0') } : cell.icon === undefined ? cell : { ...cell, ink: inkOf('accent') }));
    return { cells, picks: cells.map(() => o.from + i) };
  }));
};

/** What Enter does on the answer picked: goes back into an open agent, starts Briefy, or opens a CLI. */
const enterWord = (pick: NewPick, name: string): string => {
  if (goingTo(pick) !== null) return `go to ${name}`;
  if (wayOn(pick) !== 'signs-in') return `open ${name}`;
  return planOn(pick) === undefined ? `sign in, open ${name}` : `allow, open ${name}`;
};

/** The legend: what Enter starts, ↑↓ down the list (Tab still steps the answers), ←→ on a row the arrows are on, Esc. */
const keysOf = (pick: NewPick): readonly Key[] => {
  const next = nextWho(pick);
  const name = nameOf(pick, pick.on);
  return [
    ...(pick.agents === true && pick.on === TASK ? [] : [{ key: '↵', word: enterWord(pick, name) }]),
    ...(next === null ? [] : [{ key: '↑↓', word: 'choose' }]),
    ...(pick.inRows === true ? [{ key: '←→', word: rowOn(pick) ?? 'model' }] : []),
    CLOSE,
  ];
};

/** The project the form opens in: its folder's name — with the folder over it when two projects share the name,
 *  because a CLI you drive is its project's (the owner, 2026-10-01) and `api` names two of them. */
const PARENT_AND_NAME = 2;
const projectOf = (f: FrameInput): string => {
  const twins = f.extra.repos.filter((r) => r.repo.split('/').at(-1) === f.cwd).length > 1;
  return twins ? f.repoPath.split('/').slice(-PARENT_AND_NAME).join('/') : f.cwd;
};

/** Rows of the form, each with what it stands for (`Modal.picks`): an answer's place, or null. */
type Group = { readonly cells: readonly (readonly Cell[])[]; readonly picks: readonly (number | null)[] };
const nobody = (cells: readonly (readonly Cell[])[]): Group => ({ cells, picks: cells.map(() => null) });
const answers = (cells: readonly (readonly Cell[])[], from: number): Group => ({ cells, picks: cells.map((_, i) => from + i) });
const joined = (groups: readonly Group[]): Group => ({ cells: groups.flatMap((g) => g.cells), picks: groups.flatMap((g) => g.picks) });

/** A quiet heading over a group of answers. */
const heading = (text: string): readonly Cell[] => [bold(c(inkOf('text'), `${PAD}${text}`))];
const OPEN_HEAD = 'Open agents';
const START_HEAD = 'Start an agent';

/** `▸ agents`' answers in their two groups — the agents open here, under their heading where there are any, then the
 *  CLIs to start one on, or a line saying they are being read. */
const agentGroups = (pick: NewPick, wide: number): Group => {
  const opened = openOf(pick).length;
  const clis = whoRows(pick, wide, { from: opened, to: Number.MAX_SAFE_INTEGER });
  return joined([
    nobody([BLANK]),
    ...(opened === 0 ? [] : [nobody([heading(OPEN_HEAD)]), whoRows(pick, wide, { from: 0, to: opened }), nobody([BLANK])]),
    nobody([heading(START_HEAD)]),
    clis.cells.length === 0 ? nobody(said(pick.read === true ? NONE_HERE : READING, wide)) : clis,
    nobody([BLANK]),
  ]);
};

/** The picked answer's model and effort rows, right under it — wherever its group put it — so ↓ walks down the list
 *  exactly as it is drawn (2026-10-05). Their picks follow the answers' (`pointer-dialog.ts`). */
const tunedUnder = (g: Group, pick: NewPick, rows: readonly (readonly Cell[])[]): Group => {
  const at = g.picks.lastIndexOf(whoOf(pick).findIndex((w) => w.id === pick.on));
  if (rows.length === 0 || at < 0) return g;
  const tuning = answers(rows, whoOf(pick).length);
  return { cells: [...g.cells.slice(0, at + 1), ...tuning.cells, ...g.cells.slice(at + 1)], picks: [...g.picks.slice(0, at + 1), ...tuning.picks, ...g.picks.slice(at + 1)] };
};

/** The form: the line, its answers — the picked CLI's model and effort right under it — and what the one picked will do.
 *  A row's pick is the answer's place in `whoOf`, then the tuning row's after the answers (`pointer-dialog.ts`). A
 *  refused open says why in the row the grammar keeps for what may not be skipped, your words kept. `+` asks "who does
 *  it?"; `▸ agents` (2026-10-05) is the same box on your own agents only — the ones open here to go back into, then the
 *  CLIs to start one on — with Briefy left off (§5). */
const whoModal = (f: FrameInput, pick: NewPick, wide: number): Modal => {
  const rows = pick.opening === true ? [] : pickRows(pick, wide);
  const under = nobody([...linesOf(f, pick).flatMap((line) => said(line, wide)), ...makeRow(pick)]);
  const all = joined([tunedUnder(agentGroups(pick, wide), pick, rows), under]);
  const answer = pick.inRows === true ? whoOf(pick).length + rowsOf(pick).indexOf(rowOn(pick) ?? 'model') : whoOf(pick).findIndex((w) => w.id === pick.on);
  return {
    id: 'newTask',
    kind: 'opened',
    title: `agents${f.cwd === '' ? '' : ` · ${projectOf(f)}`}`,
    placeholder: placeholderOf(pick),
    keys: keysOf(pick),
    cells: all.cells,
    picks: all.picks,
    at: Math.max(0, all.picks.indexOf(answer)),
    ...(goingTo(pick) !== null && (f.ui.newTask ?? '') === '' ? (pick.refused === undefined ? {} : { risk: pick.refused }) : typedOf(f, pick)),
  };
};

/** The line the box types into — a key as dots — and a refusal the daemon said, in the warn row: `+`'s and a switch's. */
const typedOf = (f: FrameInput, pick: NewPick): Pick<Modal, 'input' | 'inputCursor' | 'inputSelection' | 'risk'> => ({
  ...(askingKey(pick) ? { input: MASK.repeat((pick.key ?? '').length) } : draftInput(f)),
  ...(pick.refused === undefined ? {} : { risk: pick.refused }),
});
const draftInput = (f: FrameInput): Pick<Modal, 'input' | 'inputCursor' | 'inputSelection'> => {
  const draft = draftOf(f.ui);
  return { input: draft.text, inputCursor: draft.cursor, inputSelection: rangeOf(draft) };
};

/** What Enter on a switch will do, in the words of the path it takes (`task-switch.ts`, `room-handover.ts`): an agent goes
 *  on in its own tab (task row 113) — on another CLI after the sign-in or key it waits on, said first — or on its own
 *  CLI's session at the model chosen. */
const switchWhere = (pick: NewPick, s: NonNullable<NewPick['switching']>): readonly string[] => {
  const name = nameOf(pick, pick.on);
  if (pick.opening === true) return [wayOn(pick) === 'signs-in' ? openingLine(pick, name) : `switching #${s.taskId} to ${name}…`];
  if (!s.room) return [pick.on === s.from ? 'live on its session from its next call — nothing redone' : `to ${name} at its next checkpoint, with the handoff`];
  if (pick.on === s.from) return [`#${s.taskId} stays on ${name}, in its own session, on the model chosen — nothing lost`];
  return [...wayLines(pick, name), `#${s.taskId} goes on in ${name}, in this same tab — your asks, their answers and its work go with it`];
};

/** What Enter does on a switch: a CLI that needs your OK or its sign-in first says so. */
const switchWord = (pick: NewPick): string => (wayOn(pick) !== 'signs-in' ? 'switch' : planOn(pick) === undefined ? 'sign in, switch' : 'allow, switch');

/** A switch (task row 50): the CLI, model and effort rows, and what Enter does; the line is what the task is told — or,
 *  for a CLI whose agents run on a key none was given, the key (task row 113). */
/** An agent's switch on its way (task row 122): its steps and their bar, drawn off its row — or null for any other box. */
const stepsOf = (f: FrameInput, pick: NewPick, s: NonNullable<NewPick['switching']>, wide: number): readonly (readonly Cell[])[] | null =>
  pick.opening === true && s.room && wayOn(pick) !== 'signs-in' ? switchSteps({ line: pick.stepped?.line ?? '', stepped: pick.stepped, to: nameOf(pick, pick.on), now: f.live.now, still: f.glyphs.reader || f.glyphs.ascii, room: wide }) : null;

const switchModal = (f: FrameInput, pick: NewPick, s: NonNullable<NewPick['switching']>, wide: number): Modal => {
  const rows = pick.opening === true ? [] : pickRows(pick, wide);
  const steps = stepsOf(f, pick, s, wide);
  const where = [BLANK, ...(steps ?? switchWhere(pick, s).flatMap((line) => quiet(line, { room: wide, kind: 'opened' }))), ...makeRow(pick)];
  const title = `switch #${s.taskId} · on ${nameOf(pick, s.from)}`;
  // While it runs nothing is typed and only Esc is a key: it hides the box, and the switch goes on.
  if (steps !== null) return { id: 'newTask', kind: 'opened', title, keys: [{ key: 'esc', word: 'hide · it goes on' }], cells: where };
  return {
    id: 'newTask',
    kind: 'opened',
    title,
    placeholder: askingKey(pick) ? keyAsks(pick) : 'a line for it with the switch (optional)',
    keys: [{ key: '↵', word: switchWord(pick) }, { key: '↑↓', word: 'row' }, { key: '←→', word: 'choose' }, { key: '^c', word: 'clear' }, { key: 'esc', word: 'cancel' }],
    ...(rows.length === 0 ? { cells: where } : { cells: [BLANK, ...rows, ...where], picks: [null, ...rows.map((_, i) => i), ...where.map(() => null)] }),
    ...typedOf(f, pick),
  };
};

/** What a name is, as the rename box says it under the line: the daemon's own rule (`core/task-name.ts`). */
const RENAME_RULE = `one word, up to ${String(NAME_CHARS)} characters — its tab, its row and every command go by it`;
/** Where told words go, as the tell box says it. */
const TELL_RULE = 'it reads them next — an agent as its next prompt, a task of Briefy\'s at its next checkpoint';
/** The branch box (task row 123): where the merge lands it, never moved by your checkout; its CLI is told the change. */
const INTO_RULE = 'a branch this repo has · /merge lands it there, whatever your checkout is on';

/** Each box's edge, the words in its empty line, and what Enter does. */
const LINE_WORDS: Readonly<Record<LineBox['kind'], { readonly title: string; readonly placeholder: string; readonly enter: string }>> = {
  rename: { title: 'rename', placeholder: 'a name — one word', enter: 'rename' },
  tell: { title: 'tell', placeholder: 'what to tell it', enter: 'send' },
  into: { title: 'land', placeholder: 'the branch it lands on', enter: 'land it there' },
  folder: { title: 'add a folder', placeholder: 'its path on that machine', enter: 'add' },
};
/** The folder box (task row 127): why it asks for a path rather than opening the picker. */
const folderRule = (host: string): string => `Briefy runs on ${host}: the picker would show this machine's folders, so type a path on ${host}`;

/** Why the name typed would be refused, said as you type, by the daemon's own rule (`core/task-name.ts nameRefusal`) —
 *  taken: another task this crew shows goes by it — or '' where it would be kept. */
const nameWhy = (f: FrameInput, taskId: string, typed: string): string => {
  if (typed.trim() === '') return '';
  const name = nameTyped(typed);
  const holder = Object.entries(f.live.tree.tasks).find(([id, t]) => id !== taskId && !t.dismissed && sameName(t.name, name))?.[0] ?? null;
  return nameRefusal(name, holder);
};

/** The rename box and the tell box (task row 113): `+`'s box asking one line about a task, its first line said quiet under
 *  it so the box is plainly about the row it opened on — and for a name, why one would be refused, as you type it. */
const lineModal = (f: FrameInput, pick: NewPick, box: LineBox, wide: number): Modal => {
  const typed = f.ui.newTask ?? '';
  const risk = pick.refused ?? (box.kind === 'rename' ? nameWhy(f, box.taskId, typed) : '');
  const words = LINE_WORDS[box.kind];
  return {
    id: 'newTask',
    kind: 'opened',
    title: box.kind === 'folder' ? `${words.title} on ${box.host}` : `${words.title} #${box.taskId}`,
    placeholder: words.placeholder,
    keys: [{ key: '↵', word: words.enter }, { key: '^c', word: 'clear' }, { key: 'esc', word: 'cancel' }],
    ...(risk === '' ? {} : { risk }),
    cells: [BLANK, ...lineRules(f, box, typed).flatMap((line) => quiet(line, { room: wide, kind: 'opened' }))],
    ...draftInput(f),
  };
};

/** Under the branch box: its own branch and where it lands now, then the rule — each on a line of its own. */
const intoRules = (f: FrameInput, taskId: string): readonly string[] => {
  const t = f.live.tree.tasks[taskId];
  return t === undefined || t.branch === '' || t.landsOn === '' ? [INTO_RULE] : [`${t.branch} → ${t.landsOn} now`, INTO_RULE];
};

/** The quiet lines under the box's line: the task's first line, then the rule — or, for an empty name, what Enter gives. */
const lineRules = (f: FrameInput, box: LineBox, typed: string): readonly string[] => {
  if (box.kind === 'folder') return [folderRule(box.host)];
  const brief = (f.live.tree.tasks[box.taskId]?.brief ?? '').split('\n')[0] ?? '';
  const rules = box.kind === 'tell' ? [TELL_RULE] : box.kind === 'into' ? intoRules(f, box.taskId) : [typed.trim() === '' ? `empty gives #${box.taskId} back its number` : RENAME_RULE];
  return brief === '' ? rules : [brief, ...rules];
};

/** `+`'s capsule, or the form a row opens in the same box — the agents form, the switch, or one line about a task — null
 *  while none is open. */
export const newTaskModal = (f: FrameInput, wide: number): Modal | null => {
  if (f.ui.newTask === null) return null;
  const pick = f.ui.newPick ?? { on: TASK, offers: [], model: 0, effort: 0 };
  if (capsuleOn(pick)) return capsuleModal(f, pick, wide);
  if (pick.line !== undefined) return lineModal(f, pick, pick.line, wide);
  return pick.switching === undefined ? whoModal(f, pick, wide) : switchModal(f, pick, pick.switching, wide);
};
