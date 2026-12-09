// The `+` form (the owner, 2026-10-01: "when i click on plus icon from tabs it should show me a full modal with all
// infos maybe to choose the model, effort, type what he wants to start with"). `+`'s box grown, never a second way
// beside it (§5). It asks **who does the work** (task row 64, the owner's design): Briefy — which plans, codes and
// checks it for you, as the box always filed it — or one of your own CLIs, which you drive on its own screen. A CLI
// has two rows, one choice each: its model and the model's effort; ↑↓ walk the rows and ←→ the choices on one (the
// owner, 2026-10-01: "this modal needs to be improved a lot … its not easy to use yet"). The CLIs, their names and
// marks, and the models each can start on are the daemon's (`room.clis`), carried in the pick itself, so neither the
// keys nor the frame need a second copy.
import type { RoomClis } from '../core/rpc.js';
import { onPlanOf } from '../providers/logins.js';
import { lineOf } from '../providers/models.js';
import type { RowMenuAct } from './screens/row-menu.js';
import { emptyEditor, reduceEditor, type Editor, type EditorAction } from './editor.js';
import type { Ui } from './keymap.js';

export const TASK = 'task';

/** Older callers may only supply the words; a newly opened form starts with its caret at their end. */
export const draftOf = (ui: Pick<Ui, 'newTask' | 'newDraft'>): Editor => {
  const text = ui.newTask ?? '';
  return ui.newDraft?.text === text ? ui.newDraft : { ...emptyEditor(), text, cursor: text.length };
};

/** Both typed keys and bracketed pastes edit the same draft at the same insertion point. */
export const editDraft = (ui: Pick<Ui, 'newTask' | 'newDraft'>, action: EditorAction): Partial<Ui> => {
  const next = reduceEditor(draftOf(ui), action);
  return { newTask: next.text, newDraft: next };
};

/** The form's own row the keys are on: ←→ change its choice. `cli` is the switch form's alone. */
export type FormRow = 'cli' | 'model' | 'effort';

/** What the form will open, as far as you have chosen: `on` is `task` — Briefy — or a CLI's adapter; `model` and
 *  `effort` index its lists (0 is the CLI's own default, which passes no flag); `row` is the row ←→ change, its first
 *  when absent. `opening`: Enter was pressed on a CLI and the daemon has not answered. `refused`: why it did not open
 *  — said in the box, your words kept. */
export type NewPick = {
  readonly on: string;
  readonly offers: RoomClis;
  /** The daemon has answered which CLIs open here — an empty answer is "none here", never "still reading" (task row 106). */
  readonly read?: true;
  readonly model: number;
  readonly effort: number;
  /** The model picker is open over the box, for Briefy's key (`capsule.ts openKeyFlow`); the draft stays underneath. */
  readonly choosingWorker?: true;
  /** The capsule's worker panel is open (`capsule.ts`): what is typed into its search, and the row the bar is on. */
  readonly panel?: Panel;
  /** The chip fell to an agent because Briefy had no key: it goes back to Briefy once one is saved (`capsule.ts`). */
  readonly fallback?: true;
  /** Briefy's worker model as ←→ last chose it, shown while the daemon takes it (`role.set`). */
  readonly worker?: string;
  readonly row?: FormRow;
  /** The keys are on the picked CLI's rows rather than on the answers (the owner, 2026-10-05: "when i click on down
   *  arrow or up arrow its not working"): ↑↓ walk the answers and, under the one picked, its rows; ←→ change a row. */
  readonly inRows?: true;
  readonly opening?: true;
  /** A switch on its way (task row 122): when Enter was pressed, and the step the agent's row last said with when it came
   *  — the step's start, which the bar moves on from (`screens/switch-steps.ts`). */
  readonly stepped?: { readonly asked: number; readonly line: string; readonly at: number };
  readonly refused?: string;
  /** The key typed in the hidden field of a CLI whose rooms run on a key (sign in on the fly, 2026-10-05): drawn as
   *  dots, sent once with the opening and kept sealed by the daemon — never on the line, never in the history. */
  readonly key?: string;
  /** `s` on a row (task row 50): the form moves that task instead — `from` the adapter it is on, `room` a room, which
   *  is handed to a new room on another CLI. The line is what the task is told with it. */
  readonly switching?: Switching;
  /** Opened from `▸ agents` on the tab strip (2026-10-05): the form asks for your own agents only — the ones open here
   *  to go back into, then the CLIs to start one on. Briefy is not an answer on it. */
  readonly agents?: true;
  /** The agents open in this project as the form opened, newest first: each an answer that goes back into it. */
  readonly open?: readonly OpenAgent[];
  /** The box asks one line about a task (task row 113): your name for it, or words to tell it. */
  readonly line?: LineBox;
};

/** One line about a task, asked in the box: `rename` — your name for it — `tell`, words it reads next, or `into`, the branch
 *  it lands on (task row 123). `then`: what is asked again once the line is taken — the merge box it was opened from. Or
 *  `folder`: the path of a folder to add, on the machine the daemon runs on (task row 127). */
export type LineBox = { readonly kind: 'rename' | 'tell' | 'into'; readonly taskId: string; readonly then?: RowMenuAct } | { readonly kind: 'folder'; readonly host: string };

/** An agent open in this project: its task, the CLI it is, the word its row says (`running`, `closed`…) and its
 *  first line, where it was given one. */
export type OpenAgent = { readonly taskId: string; readonly cli: string; readonly word: string; readonly brief: string; /** Your name for it (task row 66); absent while it has none. */ readonly name?: string };

type Switching = { readonly taskId: string; readonly from: string; readonly room: boolean };

/** The capsule's panel: its search, the row the bar is on, and whether the workers that cannot run yet are unfolded. */
export type Panel = { readonly filter: string; readonly at: number; readonly more?: true };

/** What the switch form's Enter sends: the task, where it goes, the line it is told with it, and — for a CLI whose agents
 *  run on a key none was given — the key typed in the form's field (task row 113). */
export type SwitchAsk = { readonly taskId: string; readonly adapter: string; readonly model?: string; readonly effort?: string; readonly note?: string; readonly key?: string };

/** Where a CLI stands on a login, as its row says it (sign in on the fly, 2026-10-05): `ready`, its own login to run
 *  first (`signs-in`), or a key to type (`key`). */
export type Way = 'ready' | 'signs-in' | 'key';

/** What a CLI's row says of its way — in the `+` form and in settings — where a sign-in that is Briefy's OK on a plan of
 *  yours asks for that OK (task row 111): "signs in first" was false to anyone signed in to the CLI itself. */
export const wayWord = (way: Way, plan?: string): string => (way === 'ready' ? 'ready' : way === 'key' ? 'needs a key' : plan === undefined ? 'signs in first' : 'needs your OK');

/** Why a CLI signs in first, a line each where the form has room for its parts: its own login, or Briefy's OK on a plan. */
export const whyLines = (name: string, plan?: string): readonly string[] => (plan === undefined ? [`${name} isn't signed in on this machine — signing in once, every agent uses it after`] : [onPlanOf(name, plan), 'allow it once, in your browser; every agent uses it after']);

/** The same on one line, as its sign-in takes the terminal. */
export const whySigning = (name: string, plan?: string): string => whyLines(name, plan).join(' — ');

/** One answer to "who does it?": its id (`task` is Briefy), its name and mark, whether the mark wears the warm hue,
 *  where it stands on a login, and — greyed — why it cannot be picked here; '' where it can. */
export type Who = { readonly iconId?: string; readonly id: string; readonly name: string; readonly mark: string; readonly warm: boolean; readonly way: Way; readonly unavailable: string; /** An open agent's own line in place of what a CLI's row says of it. */ readonly about?: string; /** The plan its sign-in asks your OK for (`wayWord`). */ readonly plan?: string };

/** Briefy, first of the answers: its own diamond, in the accent. */
const BRIEFY: Who = { id: TASK, name: 'Briefy', mark: '◆', warm: true, way: 'ready', unavailable: '' };

/** The order CLIs are listed in: ready ones first, so a working one is a key away; greyed ones last. */
const ORDER: readonly string[] = ['ready', 'signs-in', 'key', 'greyed'];
const rank = (w: Who): number => ORDER.indexOf(w.unavailable !== '' ? 'greyed' : w.way);

/** An open agent's answer is its task with this before it: `#12`, never a CLI's id. */
const GO = '#';

/** The open agent an answer goes back into, or null where it starts something. */
export const goingTo = (pick: NewPick | undefined): string | null => (pick?.on.startsWith(GO) === true ? pick.on.slice(GO.length) : null);

/** The CLIs as answers, as the daemon lists them — ready first, then those that sign in first, a key, and the greyed —
 *  an older daemon's by its id, unmarked and ready. */
const clisOf = (pick: NewPick): readonly Who[] =>
  pick.offers.map((o): Who => ({ id: o.id, name: o.name ?? o.id, mark: o.mark ?? '', warm: o.warm === true, way: o.login ?? 'ready', unavailable: o.unavailable ?? '', ...(o.signIn?.plan === undefined ? {} : { plan: o.signIn.plan }) })).sort((a, b) => rank(a) - rank(b));

/** An open agent as an answer: `#12 Codex` — `#12 eth-check · Codex` once you named it — its CLI's mark, and what its row
 *  says of it. */
const openWho = (pick: NewPick, a: OpenAgent): Who => {
  const offer = pick.offers.find((o) => o.id === a.cli);
  const cli = offer?.name ?? a.cli;
  return { iconId: a.cli, id: `${GO}${a.taskId}`, name: `${GO}${a.taskId} ${a.name === undefined ? cli : `${a.name} · ${cli}`}`, mark: offer?.mark ?? '', warm: offer?.warm === true, way: 'ready', unavailable: '', about: a.brief === '' ? a.word : `${a.word} · ${a.brief}` };
};

/** The agents open here, as answers — none on the `+` form, which starts work. */
export const openOf = (pick: NewPick): readonly Who[] => (pick.agents === true ? (pick.open ?? []).map((a) => openWho(pick, a)) : []);

/** Every answer, in order: Briefy, then each CLI — or, on the agents form, the agents open here, then each CLI. */
export const whoOf = (pick: NewPick): readonly Who[] => (pick.agents === true ? [...openOf(pick), ...clisOf(pick)] : [BRIEFY, ...clisOf(pick)]);

/** The agents form's first answer, once there is one: the newest agent open here, else the first CLI that can open. */
export const firstWho = (pick: NewPick): NewPick => {
  const first = whoOf(pick).find((w) => w.unavailable === '');
  return first === undefined ? pick : pickWho(pick, first.id);
};

/** Where the CLI picked stands on a login: Briefy, and a CLI the daemon said nothing of, are ready. */
export const wayOn = (pick: NewPick): Way => pick.offers.find((o) => o.id === pick.on)?.login ?? 'ready';

/** The plan the CLI picked signs in to with Briefy's OK, or none where its sign-in is its own (task row 111). */
export const planOn = (pick: NewPick): string | undefined => pick.offers.find((o) => o.id === pick.on)?.signIn?.plan;

/** The key field is up: a CLI that runs on a key, picked — to open an agent on, or to switch one to (task row 113). */
export const askingKey = (pick: NewPick | undefined): boolean => pick !== undefined && wayOn(pick) === 'key';

/** The name an answer goes by — the legend's `open Codex` — or its id where the daemon has not named it yet. */
export const nameOf = (pick: NewPick, id: string): string => whoOf(pick).find((w) => w.id === id)?.name ?? id;

/** The answer after the one picked, round the ones that can be picked: what Tab moves to, and what the legend names.
 *  Null where there is no other. */
export const nextWho = (pick: NewPick): Who | null => {
  const open = whoOf(pick).filter((w) => w.unavailable === '');
  if (open.length <= 1) return null;
  return open[(open.findIndex((w) => w.id === pick.on) + 1) % open.length] ?? null;
};

/** An answer picked — by Tab, or a press on it — on its own defaults: a CLI with the keys on its first row. The list
 *  stays read: a pick never puts the box back to "reading the CLIs". */
export const pickWho = (pick: NewPick, id: string): NewPick => {
  const next: NewPick = { on: id, offers: pick.offers, model: 0, effort: 0, ...(pick.read === true ? { read: true } : {}), ...(pick.agents === true ? { agents: true, open: pick.open ?? [] } : {}) };
  const row = rowsOf(next)[0];
  return row === undefined ? next : { ...next, row };
};

/** The newest of each line first, then the rest, newest first: what most people want is at the front. */
const ordered = (models: RoomClis[number]['models']): RoomClis[number]['models'] => {
  const seen = new Set<string>();
  const byNew = [...models].sort((a, b) => lineOf(b.model).version - lineOf(a.model).version);
  const front = byNew.filter((m) => {
    const { line } = lineOf(m.model);
    if (seen.has(line)) return false;
    seen.add(line);
    return true;
  });
  return [...front, ...byNew.filter((m) => !front.includes(m))];
};

/** The chosen CLI's models, its own default first — `''` passes no flag — and the chosen model's efforts, likewise. */
export const choicesOf = (pick: NewPick): { readonly models: readonly string[]; readonly efforts: readonly string[] } => {
  const models = ordered(pick.offers.find((o) => o.id === pick.on)?.models ?? []);
  const chosen = models[pick.model - 1];
  return { models: ['', ...models.map((m) => m.model)], efforts: ['', ...(chosen?.efforts ?? [])] };
};

/** The rows a CLI has: a model and its effort where it takes a model, none where it does not, none on Briefy. The
 *  switch form keeps the CLI's own row of chips over them: it is where the task goes. */
export const rowsOf = (pick: NewPick): readonly FormRow[] => {
  if (pick.on === TASK) return [];
  const tuned: readonly FormRow[] = choicesOf(pick).models.length <= 1 ? [] : ['model', 'effort'];
  return pick.switching === undefined ? tuned : ['cli', ...tuned];
};

/** The row the keys are on: the one chosen, else the first. */
export const rowOn = (pick: NewPick): FormRow | undefined => pick.row ?? rowsOf(pick)[0];

/** Where the arrows are: on a row — always on the switch form, which has no answers — or on the answers. */
export const keysInRows = (pick: NewPick): boolean => pick.switching !== undefined || pick.inRows === true;

/** One stop of ↑↓ on "who does it?": an answer that can be picked, or a row of the one picked, drawn under it. */
type Stop = { readonly who: string } | { readonly row: FormRow };

/** ↑↓ on "who does it?": the next stop down the list as it is drawn — another answer picked on its own defaults, the
 *  picked one's own answer again (its choices kept), or one of its rows. Greyed answers are passed over. **It stops at
 *  either end** (task row 107): round, four ↑ from Copilot went past Briefy to Cursor at the bottom, its key prompt up. */
export const walkWho = (pick: NewPick, by: 1 | -1): NewPick => {
  const stops: readonly Stop[] = whoOf(pick)
    .filter((w) => w.unavailable === '')
    .flatMap((w): readonly Stop[] => [{ who: w.id }, ...(w.id === pick.on ? rowsOf(pick).map((row) => ({ row })) : [])]);
  const here = stops.findIndex((st) => (pick.inRows === true ? 'row' in st && st.row === rowOn(pick) : 'who' in st && st.who === pick.on));
  const next = stops[Math.min(stops.length - 1, Math.max(0, Math.max(0, here) + by))];
  if (next === undefined) return pick;
  if ('row' in next) return { ...pick, row: next.row, inRows: true };
  return next.who === pick.on ? offRows(pick) : pickWho(pick, next.who);
};

/** The arrows back on the answers, the picked CLI's choices kept. */
const offRows = (pick: NewPick): NewPick => {
  const on: { -readonly [K in keyof NewPick]: NewPick[K] } = { ...pick };
  delete on.inRows;
  return on;
};

/** One step round a list of `of`, which holds still when there is nothing to step to. */
const stepped = (at: number, by: number, of: number): number => (of <= 1 ? 0 : (at + by + of) % of);

/** ↑↓: the row the keys are on, round the CLI's rows; nothing moves where it has none. */
export const stepRow = (pick: NewPick, by: 1 | -1): NewPick => {
  const rows = rowsOf(pick);
  const row = rows[stepped(Math.max(0, rows.indexOf(rowOn(pick) ?? 'model')), by, rows.length)];
  return row === undefined ? pick : { ...pick, row };
};

/** ←→: the choice on the row the keys are on. A new CLI starts on its own model, a new model on its own effort. */
export const stepChoice = (pick: NewPick, by: 1 | -1): NewPick => {
  const row = rowOn(pick);
  if (row === undefined) return pick;
  if (row === 'cli') {
    const at = Math.max(0, pick.offers.findIndex((o) => o.id === pick.on));
    return { ...pick, on: pick.offers[stepped(at, by, pick.offers.length)]?.id ?? pick.on, model: 0, effort: 0 };
  }
  const { models, efforts } = choicesOf(pick);
  return row === 'model' ? { ...pick, model: stepped(pick.model, by, models.length), effort: 0 } : { ...pick, effort: stepped(pick.effort, by, efforts.length) };
};
