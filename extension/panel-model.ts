// Which model answers and at which effort, beside "This tab", and the list to choose others from. Both are the daemon's
// word alone: a choice changes them once the daemon says so. The list holds one row for each agent, its models folded
// under it, and the effort under the model that answers.
import type { PanelEffort, PanelModel, ToPanel } from '../src/browser/protocol.js';
import { isRecord, made, must } from './page.js';

type Models = Extract<ToPanel, { type: 'models' }>;
type Said = Omit<Models, 'type'>;
type Level = PanelEffort['levels'][number];

const isModel = (v: unknown): v is PanelModel => isRecord(v) && ['id', 'name', 'group', 'said'].every((key) => typeof v[key] === 'string') && (v['agent'] === undefined || typeof v['agent'] === 'string');
const isLevel = (v: unknown): v is Level => isRecord(v) && typeof v['word'] === 'string' && typeof v['name'] === 'string';
const effortIn = (v: unknown): PanelEffort | null => {
  if (!isRecord(v) || !Array.isArray(v['levels']) || typeof v['on'] !== 'string' || typeof v['said'] !== 'string') return null;
  return { levels: v['levels'].filter(isLevel), on: v['on'], said: v['said'], ...(typeof v['asked'] === 'string' ? { asked: v['asked'] } : {}), ...(typeof v['next'] === 'string' ? { next: v['next'] } : {}) };
};
export const modelsIn = (p: Record<string, unknown>): Models | null => {
  if (!Array.isArray(p['models'])) return null;
  const effort = effortIn(p['effort']);
  return { type: 'models', models: p['models'].filter(isModel), ...(typeof p['next'] === 'string' ? { next: p['next'] } : {}), ...(effort === null ? {} : { effort }) };
};

/** An agent, or the models no agent holds. `alone`: the row chosen where it has no models to unfold. */
type Agent = { readonly id: string; readonly name: string; readonly said: string; readonly models: readonly PanelModel[]; readonly alone?: PanelModel };
const holderOf = (m: PanelModel): string => m.agent ?? m.group;
const agentsOf = (models: readonly PanelModel[]): readonly Agent[] => [...new Set(models.map(holderOf))].map((id) => {
  const all = models.filter((m) => holderOf(m) === id), own = all.find((m) => m.id === id), rest = all.filter((m) => m !== own);
  if (own === undefined) return { id, name: all[0]?.group ?? id, said: `${id === 'local' ? 'free, ' : ''}${String(all.length)} model${all.length === 1 ? '' : 's'}`, models: all };
  const row = { id, name: own.name, said: own.said };
  // A signed-out agent's models cannot be chosen, so they are not listed.
  return rest.length === 0 || (own.off === true && !rest.some((m) => m.on === true)) ? { ...row, models: [], alone: own } : { ...row, models: [{ ...own, name: 'Default model', said: '' }, ...rest] };
});

/** How many models an agent shows before the rest is asked for. */
const FIRST = 4;
const LATER = 'If it offers a list of models, they show here after its first answer';
const TICK = 'M5 12l5 5 9-10', FOLD = 'M10 7l5 5-5 5';
const SVG = 'http://www.w3.org/2000/svg';
const glyph = (d: string, name: string): SVGElement => {
  const svg = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path');
  svg.setAttribute('class', `glyph ${name}`);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.ariaHidden = 'true';
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
};
/** A row of the list; `key` finds it again when the list is drawn anew. */
const rowIn = (key: string, o: { readonly role: string; readonly className?: string; readonly text?: string; readonly onPress: () => void }): HTMLButtonElement => {
  const b = made('button', o.className ?? '', o.text ?? '');
  b.type = 'button';
  b.tabIndex = -1;
  b.dataset['key'] = key;
  b.setAttribute('role', o.role);
  b.addEventListener('click', o.onPress);
  return b;
};
const words = (name: string, said: string): HTMLElement => {
  const which = made('span', 'which', name);
  if (said !== '') which.append(' ', made('span', 'said', said));
  return which;
};
const modelRow = (m: PanelModel, o: { readonly className?: string; readonly onPick: (m: PanelModel) => void }): HTMLElement => {
  const row = rowIn(m.id, { role: 'menuitemradio', ...(o.className === undefined ? {} : { className: o.className }), onPress: () => { if (m.off !== true) o.onPick(m); } });
  row.dataset['id'] = m.id;
  row.ariaChecked = String(m.on === true);
  // Not `disabled`: the arrows still reach it, and its reason is read aloud.
  if (m.off === true) row.ariaDisabled = 'true';
  row.append(words(m.name, m.said), glyph(TICK, 'tick'));
  return row;
};
/** The effort under the model that answers: one line of levels, and what holds beyond the marked one. */
const effortUnder = (e: PanelEffort, onPick: (word: string) => void): HTMLElement => {
  const box = made('div', 'effort'), said = made('div', 'said', e.said), tasks = made('div', 'said', 'Counts for this project’s tasks too');
  said.id = 'effort-said';
  if (e.levels.length === 0) {
    box.append(said);
    return box;
  }
  const levels = made('div', 'levels');
  levels.setAttribute('role', 'group');
  levels.ariaLabel = 'Effort';
  tasks.id = 'effort-tasks';
  levels.setAttribute('aria-describedby', e.said === '' ? tasks.id : `${said.id} ${tasks.id}`);
  levels.append(...e.levels.map(({ word, name: called }) => {
    const b = rowIn(`effort ${word}`, { role: 'menuitemradio', text: called, onPress: () => { onPick(word); } });
    b.dataset['word'] = word;
    b.ariaChecked = String(word === e.on);
    return b;
  }));
  box.append(made('span', 'name', 'Effort'), levels, ...(e.said === '' ? [] : [said]), tasks);
  return box;
};

type Chosen = { readonly onUse: (id: string) => void; readonly onEffort: (word: string) => void };
export const installModels = ({ onUse, onEffort }: Chosen): { readonly draw: (m: Said) => void; /** The agent that answers the next line, or the model's own name where no agent holds it. */ readonly agent: () => string | undefined; /** Nothing is known of the models: the connection is gone. */ readonly clear: () => void } => {
  const button = must('model'), list = must('models'), next = must('next');
  let now: Said = { models: [] };
  /** The agent whose models show, and whether all of them do. */
  let opened: string | null = null, whole = false;

  const rows = (): readonly HTMLElement[] => [...list.querySelectorAll<HTMLElement>('button')];
  const levels = (): readonly HTMLElement[] => rows().filter((r) => r.dataset['word'] !== undefined);
  const at = (): HTMLElement | undefined => rows().find((r) => r === document.activeElement);
  /** What up and down go through: the levels are one stop. */
  const stops = (): readonly HTMLElement[] => {
    const all = levels(), level = all.find((l) => l === at()) ?? all.find((l) => l.ariaChecked === 'true') ?? all[0];
    return rows().filter((r) => r.dataset['word'] === undefined || r === level);
  };
  const step = (all: readonly HTMLElement[], by: number): void => {
    const from = all.findIndex((r) => r === document.activeElement);
    if (from >= 0) all.at((from + by) % all.length)?.focus();
  };
  const focusOn = (key: string): void => { (rows().find((r) => r.dataset['key'] === key) ?? stops()[0])?.focus(); };

  const answering = (): string | null => {
    const on = now.models.find((m) => m.on === true);
    return on === undefined ? null : holderOf(on);
  };
  const pick = (m: PanelModel): void => { if (m.on !== true) onUse(m.id); };
  const tune = (word: string): void => { if (word !== now.effort?.on) onEffort(word); };
  const unfold = (id: string | null): void => {
    opened = id;
    whole = false;
    fill();
  };
  const under = (m: PanelModel): readonly HTMLElement[] => (m.on === true && now.effort !== undefined ? [effortUnder(now.effort, tune)] : []);
  const shownOf = (a: Agent): readonly HTMLElement[] => {
    const first4 = a.models.filter((m) => m.id !== a.id).slice(0, FIRST);
    const shown = whole ? a.models : a.models.filter((m) => m.id === a.id || m.on === true || first4.includes(m)), left = a.models.filter((m) => !shown.includes(m)), [first] = left;
    if (first === undefined) return shown.flatMap((m) => [modelRow(m, { onPick: pick }), ...under(m)]);
    const more = rowIn(`${a.id} more`, { role: 'menuitem', className: 'more', text: `${String(left.length)} more model${left.length === 1 ? '' : 's'}`, onPress: () => {
      whole = true;
      fill();
      focusOn(first.id);
    } });
    return [...shown.flatMap((m) => [modelRow(m, { onPick: pick }), ...under(m)]), more];
  };
  const agentRows = (a: Agent): readonly HTMLElement[] => {
    if (a.alone !== undefined) return [modelRow(a.alone, { className: 'agent', onPick: pick }), ...(a.alone.on === true ? [...under(a.alone), made('div', 'said later', LATER)] : [])];
    const open = a.id === opened, key = `${a.id} agent`, row = rowIn(key, { role: 'menuitem', className: 'agent', onPress: () => { unfold(open ? null : a.id); } });
    row.dataset['agent'] = a.id;
    row.ariaExpanded = String(open);
    row.append(words(a.name, a.said), glyph(FOLD, 'fold'));
    if (!open) return [row];
    const box = made('div', 'held');
    box.setAttribute('role', 'group');
    box.ariaLabel = a.name;
    box.append(...shownOf(a));
    return [row, box];
  };
  /** The rows anew, the keyboard kept on the one it was on. */
  const fill = (): void => {
    const held = at()?.dataset['key'], top = list.scrollTop;
    list.replaceChildren(...agentsOf(now.models).flatMap(agentRows));
    list.scrollTop = top;
    if (held !== undefined) focusOn(held);
  };

  const shut = (): void => {
    list.hidden = true;
    button.ariaExpanded = 'false';
  };
  const open = (): void => {
    unfold(answering());
    list.hidden = false;
    button.ariaExpanded = 'true';
    (rows().find((r) => r.dataset['id'] !== undefined && r.ariaChecked === 'true') ?? rows()[0])?.focus();
  };
  /** From the unfolded agent's own row, or from one of its models. */
  const foldOver = (agent: string | undefined): void => {
    if (opened === null || (agent !== opened && at()?.closest('.held') === null)) return;
    const key = `${opened} agent`;
    unfold(null);
    focusOn(key);
  };
  /** Right and left on the levels go through them; elsewhere right unfolds an agent and left folds the one it is in. */
  const sideways = (by: 1 | -1): void => {
    const here = at(), agent = here?.dataset['agent'];
    if (here?.dataset['word'] !== undefined) step(levels(), by);
    else if (by === -1) foldOver(agent);
    else if (agent !== undefined && agent !== opened) unfold(agent);
  };
  const KEYS: Readonly<Record<string, () => void>> = {
    ArrowDown: () => { step(stops(), 1); },
    ArrowUp: () => { step(stops(), -1); },
    ArrowRight: () => { sideways(1); },
    ArrowLeft: () => { sideways(-1); },
    Home: () => { stops()[0]?.focus(); },
    End: () => { stops().at(-1)?.focus(); },
    Escape: () => { shut(); button.focus(); },
  };
  list.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') shut();
    const act = Object.hasOwn(KEYS, e.key) ? KEYS[e.key] : undefined;
    if (act === undefined) return;
    e.preventDefault();
    act();
  });
  button.addEventListener('click', () => { (list.hidden ? open : shut)(); });
  button.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    open();
  });
  // The ring is the keyboard's: a row that takes the focus after a press of the mouse shows none.
  document.addEventListener('keydown', () => { delete list.dataset['pressed']; }, true);
  document.addEventListener('pointerdown', (e) => {
    list.dataset['pressed'] = '';
    if (e.target instanceof Node && !list.contains(e.target) && !button.contains(e.target)) shut();
  });

  const levelName = (word: string): string => now.effort?.levels.find((l) => l.word === word)?.name ?? word;
  const label = (): void => {
    const name = now.models.find((x) => x.on === true)?.name, asked = name === undefined ? undefined : now.effort?.asked;
    must('model-name').textContent = name ?? 'Choose a model';
    must('model-effort').textContent = asked === undefined ? '' : levelName(asked);
    button.title = name === undefined ? 'Choose the model that answers' : `${name} answers${asked === undefined ? '' : ` at effort ${levelName(asked)}`}. Choose another model${now.effort === undefined ? '' : ' or effort'}`;
    button.ariaLabel = button.title;
  };
  /** The agent that answers, by whether it has models to unfold: its first answer can bring them. */
  const stand = (): string => `${answering() ?? ''} ${String(agentsOf(now.models).some((a) => a.alone?.on === true))}`;
  const nextSaid = (): string => [...(now.next === undefined ? [] : [`${now.next} answers from your next line`]), ...(now.effort?.next === undefined ? [] : [`Effort ${levelName(now.effort.next)} from your next line`])].join('. ');
  const draw = (m: Said): void => {
    const before = stand();
    now = m;
    if (list.hidden || stand() !== before) [opened, whole] = [answering(), false];
    label();
    button.hidden = m.models.length === 0;
    if (button.hidden) shut();
    const line = nextSaid();
    // Read aloud when it changes, not each time the list comes.
    if (next.textContent !== line) next.textContent = line;
    fill();
  };
  const agent = (): string | undefined => {
    const on = now.models.find((m) => m.on === true);
    return on === undefined ? undefined : now.models.find((m) => m.id === holderOf(on))?.name ?? on.name;
  };
  return { draw, agent, clear: () => { draw({ models: [] }); } };
};
