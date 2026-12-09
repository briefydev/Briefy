// **The `+` box as one glass capsule** (the owner's design, 2026-10-13, `new-task-capsule-ui.md`): a worker chip and the
// task line in one bar, and under it one status line — the model, the effort and how the work comes back. The full list
// of workers is a panel the chip grows into (⇥, or a press on the chip), searched by typing, so it stays short however
// many agent CLIs a machine has. Its first row pins the first four that can run, numbered 1–4 and never reordered
// (Ghostty keeps ⌘1–4 for its own tabs); past eight rows, the ones that cannot run yet fold into one `⋯ N more` line.
//
// With own calls on (the default) Briefy takes a task wherever a worker can run it — your installed CLI on its own login
// is one — and the daemon says so (`front.list tasks`). With them off its own calls need an API key or a local model,
// never a plan login (the repo's rule 8, vendor terms). Where it cannot run, the chip starts on
// the first agent that can, Briefy's row offers the key (`task-setup.ts openKeyFlow`), and the chip goes back to
// Briefy once one is saved. Everything else — what Enter files or opens, sign-in on the fly, a key-run CLI's field — is
// the form it always was (`new-form.ts`, `keymap-dialogs.ts`); this file decides only what the bar and the panel hold.
import type { FrontListResult } from '../core/rpc.js';
import type { Profile } from '../harness/modes.js';
import type { Command, KeyContext } from './keymap.js';
import { patch } from './keymap-cmd.js';
import { pickWho, rowsOf, stepChoice, TASK, whoOf, type FormRow, type NewPick, type Panel, type Who } from './new-form.js';
import { standingFor } from './screens/model-words.js';
import { openKeyFlow } from './task-setup.js';

/** The pinned workers' keys: 1–4. */
const PINS = 4;
/** The most workers the panel lists before the ones that cannot run yet fold into one line: with the search, the pins,
 *  the rule and the keys, a panel that still fits a 24-row terminal (the owner, 2026-10-13: "we can show some more on
 *  list before hiding others"). */
const LISTED = 8;

/** The `+` box is the capsule; the agents form, a switch and a row's one-line boxes keep their own look. */
export const capsuleOn = (pick: NewPick): boolean => pick.agents !== true && pick.switching === undefined && pick.line === undefined;

/** Briefy can run. **With own calls on, wherever the daemon says a filed task has a worker** (2026-11-27): the box read
 *  only keys, so a machine signed in to its coding CLI and nothing else — where every task runs — was told Briefy `needs
 *  a key`, its chip started on a CLI you drive, and Enter on Briefy opened the key card. With own calls off (the daemon
 *  says nothing of tasks): a key of yours is on, or its worker is a local model. A daemon that says nothing of keys (an
 *  older one), or a list not read yet, is taken at its word that it can. */
export const briefyReady = (fronts: FrontListResult | null): boolean => {
  if (fronts?.keys === undefined) return true;
  if (fronts.tasks !== undefined) return fronts.tasks;
  return fronts.keys.some((k) => k.state === 'on') || standingFor(fronts, 'worker')?.front.quota === 'local';
};

/** The models Briefy's worker may switch between here: every vendor's on your key, and the local ones — never a plan's. */
const briefyModels = (fronts: FrontListResult): FrontListResult['fronts'] => fronts.fronts.filter((x) => x.quota !== 'plan');

/** The model Briefy's worker is on: the one ←→ last chose, else the daemon's. */
export const briefyFront = (pick: NewPick, fronts: FrontListResult | null): FrontListResult['fronts'][number] | undefined => {
  if (fronts === null) return undefined;
  const id = pick.worker ?? standingFor(fronts, 'worker')?.front.id;
  return fronts.fronts.find((x) => x.id === id);
};

/** How finished work comes back, by the dial: full-auto merges it itself once the checks are green (`pr-auto.ts`). */
export const MERGES: Readonly<Record<Profile, string>> = { manual: '▸ you merge', 'auto-edits': '▸ you merge', 'full-auto': '▸▸ merges itself when green', plan: '▸ a plan for you to approve' };

/** A worker that runs the moment it is picked: Briefy with a key, a CLI that is signed in. */
const readyWho = (w: Who, fronts: FrontListResult | null): boolean => (w.id === TASK ? briefyReady(fronts) : w.unavailable === '' && w.way === 'ready');

/** The pinned row: the first four that can run, in the list's own order, so a number never moves under your finger. */
export const pinsOf = (pick: NewPick, fronts: FrontListResult | null): readonly Who[] => whoOf(pick).filter((w) => readyWho(w, fronts)).slice(0, PINS);

/** One row of the panel: a worker, or the fold the ones that cannot run yet hide behind. */
export type Entry = { readonly kind: 'who'; readonly who: Who; readonly ready: boolean } | { readonly kind: 'fold'; readonly count: number; readonly word: string };

/** What the fold says of what it holds: a key each, a sign-in each, or both and more. */
const foldWord = (rest: readonly Who[]): string => {
  if (rest.every((w) => w.unavailable === '' && w.way === 'key')) return 'need a key';
  return rest.every((w) => w.unavailable === '' && w.way === 'signs-in') ? 'need sign-in' : "can't run yet";
};

/** The panel's rows: Briefy, the workers that can run, then the ones that cannot run yet — past `LISTED` rows, those in
 *  one fold, unfolded on demand. A search lists every worker whose name holds what is typed, the ones that can run first. */
export const entriesOf = (pick: NewPick, fronts: FrontListResult | null): readonly Entry[] => {
  const all = whoOf(pick).map((who): Entry => ({ kind: 'who', who, ready: readyWho(who, fronts) }));
  const typed = (pick.panel?.filter ?? '').trim().toLowerCase();
  const ready = (e: Entry): boolean => e.kind === 'who' && e.ready;
  if (typed !== '') {
    const found = all.filter((e) => e.kind === 'who' && e.who.name.toLowerCase().includes(typed));
    return [...found.filter(ready), ...found.filter((e) => !ready(e))];
  }
  const rest = all.filter((e) => e.kind === 'who' && e.who.id !== TASK && !e.ready);
  const head = all.filter((e) => !rest.includes(e));
  if (head.length + rest.length <= LISTED || pick.panel?.more === true) return [...head, ...rest];
  // The fold takes a row of its own, so it holds two or more.
  const room = Math.max(0, LISTED - 1 - head.length);
  const hidden = rest.slice(room);
  return [...head, ...rest.slice(0, room), { kind: 'fold', count: hidden.length, word: foldWord(hidden.flatMap((e) => (e.kind === 'who' ? [e.who] : []))) }];
};

/** A row the bar may rest on: the fold, or a worker that can open here (a greyed one says why and is passed over). */
const pickable = (e: Entry | undefined): boolean => e !== undefined && (e.kind === 'fold' || e.who.unavailable === '');

/** The bar's row on a fresh list: the worker on the chip where it is listed, else the first that can be taken. */
const firstAt = (entries: readonly Entry[], on: string): number => {
  const here = entries.findIndex((e) => e.kind === 'who' && e.who.id === on);
  return here >= 0 ? here : Math.max(0, entries.findIndex(pickable));
};

/** The pick with the arrows off the status line. */
const offRows = (pick: NewPick): NewPick => {
  const next: { -readonly [K in keyof NewPick]: NewPick[K] } = { ...pick };
  delete next.inRows;
  return next;
};

/** The pick with the panel shut, its chip and the typed line kept. */
export const shut = (pick: NewPick): NewPick => {
  const next: { -readonly [K in keyof NewPick]: NewPick[K] } = { ...pick };
  delete next.panel;
  return next;
};

/** ⇥ or a press on the chip: the panel opens on the worker the chip is on. */
export const opened = (pick: NewPick, fronts: FrontListResult | null): NewPick => {
  const panel: Panel = { filter: '', at: 0 };
  const next = { ...offRows(pick), panel };
  return { ...next, panel: { ...panel, at: firstAt(entriesOf(next, fronts), pick.on) } };
};

/** ↑↓ in the panel: the next row that can be taken, held at either end. */
const walked = (pick: NewPick, panel: Panel, entries: readonly Entry[], by: 1 | -1): NewPick => {
  for (let at = panel.at + by; at >= 0 && at < entries.length; at += by) if (pickable(entries[at])) return { ...pick, panel: { ...panel, at } };
  return pick;
};

/** A row taken — ↵, its pin, or a press: a worker goes on the chip and the panel shuts; Briefy with no key opens the key
 *  flow; the fold unfolds, the bar on the first row it held. */
const taken = (c: KeyContext, pick: NewPick, panel: Panel, entry: Entry | undefined): Command[] => {
  if (entry === undefined || !pickable(entry)) return [];
  if (entry.kind === 'fold') return [patch({ newPick: { ...pick, panel: { ...panel, more: true } } })];
  if (entry.who.id === TASK && !entry.ready) return openKeyFlow(c, shut(pick));
  return [patch({ newPick: pickWho(pick, entry.who.id) })];
};

/** The pin a key is: `1`–`4` alone, no chord — or -1. */
const pinOf = (c: KeyContext): number => (c.key.ctrl || c.key.meta || c.input.length !== 1 ? -1 : '1234'.indexOf(c.input));

/** The panel's moves: ⇥ shuts it, ↑↓ walk, ↵ — or → on the fold — takes the row, a number its pin. Null leaves the key to
 *  the search. */
const panelMove = (c: KeyContext, pick: NewPick, panel: Panel): Command[] | null => {
  const entries = entriesOf(pick, c.fronts);
  if (c.key.tab) return [patch({ newPick: shut(pick) })];
  if (c.key.upArrow || c.key.downArrow) return [patch({ newPick: walked(pick, panel, entries, c.key.upArrow ? -1 : 1) })];
  const here = entries[panel.at];
  if (c.key.return || (c.key.rightArrow && here?.kind === 'fold')) return taken(c, pick, panel, here);
  return pinned(c, pick, panel);
};

/** A number in the panel: its pin taken — none where no worker holds that number; null for any other key. */
const pinned = (c: KeyContext, pick: NewPick, panel: Panel): Command[] | null => {
  const pin = pinOf(c);
  if (pin < 0) return null;
  const who = pinsOf(pick, c.fronts)[pin];
  return who === undefined ? [] : taken(c, pick, panel, { kind: 'who', who, ready: true });
};

/** The panel's keys: its moves, else the search — letters filter it, the bar on the first row that can be taken (Esc
 *  shuts it too, `keymap-cockpit.ts`). */
export const panelKey = (c: KeyContext, pick: NewPick, panel: Panel): Command[] => {
  const moved = panelMove(c, pick, panel);
  if (moved !== null) return moved;
  const filter = searched(c, panel.filter);
  if (filter === null) return [];
  const next = { ...pick, panel: { ...panel, filter, at: 0 } };
  return [patch({ newPick: { ...next, panel: { ...next.panel, at: Math.max(0, entriesOf(next, c.fronts).findIndex(pickable)) } } })];
};

/** What a key does to the search: a character, a rubbed-out one, `^C` clears; null where it means nothing. */
const searched = (c: KeyContext, filter: string): string | null => {
  if (c.key.ctrl && c.input === 'c') return '';
  if (c.key.backspace || c.key.delete) return filter.slice(0, -1);
  return c.key.ctrl || c.key.meta || c.input === '' || c.key.return ? null : `${filter}${c.input}`;
};

/** The status line's rows ←→ change: Briefy's worker model, where it has more than one; an agent's model and effort. */
export const barRows = (pick: NewPick, fronts: FrontListResult | null): readonly FormRow[] => {
  if (pick.on !== TASK) return rowsOf(pick);
  return fronts !== null && briefyReady(fronts) && briefyModels(fronts).length > 1 ? ['model'] : [];
};

/** ↓ from the bar onto the status line and along it, ↑ back; null where the line has nothing to change. */
const barWalk = (pick: NewPick, rows: readonly FormRow[], by: 1 | -1): NewPick | null => {
  const first = rows[0];
  if (first === undefined) return null;
  if (pick.inRows !== true) return by > 0 ? { ...pick, inRows: true, row: first } : null;
  const at = rows.indexOf(pick.row ?? first) + by;
  return at < 0 ? offRows(pick) : { ...pick, inRows: true, row: rows[Math.min(rows.length - 1, at)] ?? first };
};

/** ←→ on Briefy's model: the next of the models it may run on, chosen for the worker role as the picker chooses it
 *  (`picks.ts`, `role.set`) and shown at once. */
const briefyStep = (c: KeyContext, pick: NewPick, by: 1 | -1): Command[] => {
  const models = c.fronts === null ? [] : briefyModels(c.fronts);
  if (c.fronts === null || models.length <= 1) return [];
  const at = Math.max(-1, models.findIndex((x) => x.id === briefyFront(pick, c.fronts)?.id));
  // Off the list (a plan's model, say), → starts at its first and ← at its last.
  const next = models[(at + by + models.length + (at < 0 && by < 0 ? 1 : 0)) % models.length];
  return next === undefined ? [] : [patch({ newPick: { ...pick, worker: next.id } }), { type: 'pick', index: c.fronts.fronts.indexOf(next), role: 'worker' }];
};

/** ←→ on the status line, where the arrows are on it: Briefy's model, or an agent's model or effort. */
const sideways = (c: KeyContext, pick: NewPick, rows: readonly FormRow[]): Command[] | null => {
  if (!(c.key.leftArrow || c.key.rightArrow) || pick.inRows !== true || rows.length === 0) return null;
  const by = c.key.leftArrow ? -1 : 1;
  return pick.on === TASK ? briefyStep(c, pick, by) : [patch({ newPick: stepChoice(pick, by) })];
};

/** The bar's own keys: ⇥ opens the panel, ↓↑ walk onto and off the status line, ←→ change the choice the arrows are on.
 *  Null leaves the key to the line — Enter, letters — as the form always took them. */
export const barKey = (c: KeyContext, pick: NewPick): Command[] | null => {
  if (c.key.tab && !c.key.shift) return [patch({ newPick: opened(pick, c.fronts) })];
  const rows = barRows(pick, c.fronts);
  if (!c.key.upArrow && !c.key.downArrow) return sideways(c, pick, rows);
  const moved = barWalk(pick, rows, c.key.upArrow ? -1 : 1);
  return moved === null ? [] : [patch({ newPick: moved })];
};

/** The chip on a box just opened, once the daemon has listed the CLIs: Briefy where it can run; else the first agent that
 *  can, marked so a key saved later puts Briefy back. */
export const startOn = (pick: NewPick, fronts: FrontListResult | null): NewPick => {
  if (!capsuleOn(pick) || pick.on !== TASK || briefyReady(fronts)) return pick;
  const first = whoOf(pick).find((w) => w.id !== TASK && readyWho(w, fronts));
  return first === undefined ? pick : { ...pickWho(pick, first.id), fallback: true };
};

/** A key saved while the box is up: a chip that fell to an agent for want of one goes back to Briefy. */
export const keyLanded = (pick: NewPick | undefined, fronts: FrontListResult | null): NewPick | null =>
  pick?.fallback === true && capsuleOn(pick) && pick.panel === undefined && briefyReady(fronts) ? pickWho(pick, TASK) : null;
