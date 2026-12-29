// Which model answers and at which effort, beside "This tab", and the list to choose others from. Both are the daemon's
// word alone: a choice changes them once the daemon says so. The list has the agents on the left, the models of the one
// shown on the right, and the effort under both.
import type { PanelEffort, PanelModel, ToPanel } from '../src/browser/protocol.js';
import { made, must } from './page.js';
import { agentsOf, firstOf, holderOf, type Agent } from './panel-agents.js';

type Said = Omit<Extract<ToPanel, { type: 'models' }>, 'type'>;

/** What stands in place of the levels, each short enough for the narrowest panel; the line's title says the rest. */
const NO_EFFORT = 'This model takes no effort', CHOOSE_FIRST = 'Choose a model here to set its effort', SIGN_IN_FIRST = 'Its effort can be set after the sign-in';
const TASKS_TOO = 'Counts for this project’s tasks too';
const TICK = 'M5 12l5 5 9-10';
const SVG = 'http://www.w3.org/2000/svg';
const tick = (): SVGElement => {
  const svg = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path');
  svg.setAttribute('class', 'glyph tick');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.ariaHidden = 'true';
  path.setAttribute('d', TICK);
  svg.append(path);
  return svg;
};
/** A row of the list; `key` finds it again when the list is drawn anew. */
const rowIn = (key: string, o: { readonly role: string; readonly className?: string; readonly text: string; readonly title?: string; readonly onPress: () => void }): HTMLButtonElement => {
  const b = made('button', o.className ?? '');
  b.type = 'button';
  b.tabIndex = -1;
  b.title = o.title ?? '';
  b.dataset['key'] = key;
  b.setAttribute('role', o.role);
  b.append(made('span', 'name', o.text));
  b.addEventListener('click', o.onPress);
  return b;
};
const titleOf = (...parts: readonly string[]): string => parts.filter((p) => p !== '').join(' · ');
const modelRow = (m: PanelModel, onPick: (m: PanelModel) => void): HTMLElement => {
  const row = rowIn(m.id, { role: 'menuitemradio', text: m.name, title: titleOf(m.name, m.said), onPress: () => { if (m.off !== true) onPick(m); } });
  row.dataset['id'] = m.id;
  row.ariaChecked = String(m.on === true);
  // Not `disabled`: the arrows still reach it, and its reason is read aloud.
  if (m.off === true) row.ariaDisabled = 'true';
  if (m.apart !== undefined) row.append(' ', made('span', 'apart', m.apart));
  if (m.on === true) row.append(tick());
  return row;
};
/** The levels of the model that answers, on one line; what holds beyond the marked one is the line's title. */
const levelsOf = (e: PanelEffort, onPick: (word: string) => void): readonly HTMLElement[] => {
  const levels = made('div', 'levels'), said = made('span', 'unseen', titleOf(e.said, TASKS_TOO));
  said.id = 'effort-said';
  levels.setAttribute('role', 'group');
  levels.ariaLabel = 'Effort';
  levels.setAttribute('aria-describedby', said.id);
  levels.append(...e.levels.map(({ word, name }) => {
    const b = rowIn(`effort ${word}`, { role: 'menuitemradio', text: name, onPress: () => { onPick(word); } });
    b.dataset['word'] = word;
    b.ariaChecked = String(word === e.on);
    return b;
  }));
  return [made('span', 'label', 'Effort'), levels, said];
};
/** Why the agent shown has no levels to press, '' where it has. Only those of the model that answers are in force. */
const noLevels = (a: Agent, e: PanelEffort): string => {
  if (a.off) return SIGN_IN_FIRST;
  if (a.on && e.levels.length > 0) return '';
  if (a.ownEffort) return `${a.name} sets the effort itself`;
  return a.on ? NO_EFFORT : CHOOSE_FIRST;
};
const effortOf = (a: Agent, e: PanelEffort, onPick: (word: string) => void): HTMLElement => {
  const line = made('div', 'effort'), why = noLevels(a, e);
  line.title = a.on ? titleOf(e.said, TASKS_TOO) : why;
  if (why === '') line.append(...levelsOf(e, onPick));
  else {
    const said = made('span', 'said', why);
    said.id = 'effort-said';
    line.append(said);
  }
  return line;
};

type Chosen = { readonly onUse: (id: string) => void; readonly onEffort: (word: string) => void };
export const installModels = ({ onUse, onEffort }: Chosen): { readonly draw: (m: Said) => void; /** The agent that answers the next line, or the model's own name where no agent holds it. */ readonly agent: () => string | undefined; /** Nothing is known of the models: the connection is gone. */ readonly clear: () => void } => {
  const button = must('model'), list = must('models'), next = must('next');
  let now: Said = { models: [] };
  /** The agent whose models show, and whether all of them do. */
  let shown: string | null = null, whole = false;

  const rows = (selector = 'button'): readonly HTMLElement[] => [...list.querySelectorAll<HTMLElement>(selector)];
  const levels = (): readonly HTMLElement[] => rows('[data-word]');
  const at = (): HTMLElement | undefined => rows().find((r) => r === document.activeElement);
  const current = (all: readonly HTMLElement[]): HTMLElement | undefined => all.find((r) => r.ariaChecked === 'true') ?? all[0];
  /** What up and down go through: one column, and under it the levels as one stop. */
  let column = '.shown';
  const stops = (): readonly HTMLElement[] => {
    const all = levels(), level = all.find((l) => l === at()) ?? current(all);
    return [...rows(`${column} button`), ...(level === undefined ? [] : [level])];
  };
  const step = (all: readonly HTMLElement[], by: number): void => {
    const from = all.findIndex((r) => r === document.activeElement);
    if (from >= 0) all.at((from + by) % all.length)?.focus();
  };
  const focusOn = (key: string): void => { (rows().find((r) => r.dataset['key'] === key) ?? stops()[0])?.focus(); };

  const answering = (): string | null => agentsOf(now.models).find((a) => a.on)?.id ?? null;
  const pick = (m: PanelModel): void => { if (m.on !== true) onUse(m.id); };
  const tune = (word: string): void => { if (word !== now.effort?.on) onEffort(word); };
  const show = (id: string | null): void => {
    if (id !== shown) whole = false;
    shown = id;
    fill();
  };
  const agentRow = (a: Agent): HTMLElement => {
    const row = rowIn(`${a.id} agent`, { role: 'menuitem', className: `agent${a.on ? ' on' : ''}${a.off ? ' off' : ''}`, text: a.name, title: titleOf(a.name, a.said), onPress: () => { show(a.id); } });
    row.dataset['agent'] = a.id;
    row.setAttribute('aria-haspopup', 'menu');
    row.ariaExpanded = String(a.id === shown);
    if (a.on) row.ariaCurrent = 'true';
    return row;
  };
  const moreRow = (a: Agent, left: readonly PanelModel[]): HTMLElement => {
    const row = rowIn(`${a.id} more`, { role: 'menuitem', className: 'more', text: `${String(left.length)} more`, onPress: () => {
      whole = true;
      fill();
      focusOn(left[0]?.id ?? '');
    } });
    row.ariaLabel = `${String(left.length)} more models`;
    return row;
  };
  const modelsFor = (a: Agent): readonly HTMLElement[] => {
    const some = whole ? a.models : firstOf(a.models), left = a.models.filter((m) => !some.includes(m));
    return [...(a.note === '' ? [] : [made('p', 'note', a.note)]), ...some.map((m) => modelRow(m, pick)), ...(left.length === 0 ? [] : [moreRow(a, left)])];
  };
  /** The rows anew, the keyboard kept on the one it was on and each column where it was scrolled to. */
  const fill = (): void => {
    const held = at()?.dataset['key'], tops = rows('.column').map((c) => c.scrollTop), before = rows('.shown')[0]?.dataset['of'];
    const agents = agentsOf(now.models), a = agents.find((x) => x.id === shown) ?? agents[0];
    if (a === undefined) {
      list.replaceChildren();
      return;
    }
    shown = a.id;
    const left = made('div', 'column agents'), right = made('div', 'column shown'), columns = made('div', 'columns');
    left.setAttribute('role', 'group');
    left.ariaLabel = 'Agents';
    left.append(...agents.map(agentRow));
    right.setAttribute('role', 'menu');
    right.ariaLabel = `${a.name} models`;
    right.dataset['of'] = a.id;
    right.append(...modelsFor(a));
    columns.append(left, right);
    list.replaceChildren(columns, ...(now.effort === undefined ? [] : [effortOf(a, now.effort, tune)]));
    [left.scrollTop, right.scrollTop] = [tops[0] ?? 0, before === a.id ? tops[1] ?? 0 : 0];
    if (held !== undefined) focusOn(held);
  };

  const shut = (): void => {
    list.hidden = true;
    button.ariaExpanded = 'false';
  };
  const open = (): void => {
    [shown, whole, column] = [answering(), false, '.shown'];
    fill();
    list.hidden = false;
    button.ariaExpanded = 'true';
    (rows('.shown [aria-checked="true"]')[0] ?? rows('.agent')[0])?.focus();
  };
  /** From the agents into the models of the one shown, where it has any. */
  const enter = (): void => { current(rows('.shown button'))?.focus(); };
  /** An agent the keys reached shows its models, and chooses none. */
  const reached = (): void => {
    const agent = at()?.dataset['agent'];
    if (agent !== undefined && agent !== shown) show(agent);
  };
  /** On the levels through them, elsewhere from one column to the other. */
  const sideways = (by: 1 | -1): void => {
    const here = at();
    if (here?.dataset['word'] !== undefined) step(levels(), by);
    else if (by === 1 && here?.dataset['agent'] !== undefined) enter();
    else if (by === -1 && here?.dataset['agent'] === undefined) focusOn(`${shown ?? ''} agent`);
  };
  const KEYS: Readonly<Record<string, () => void>> = {
    ArrowDown: () => { step(stops(), 1); reached(); },
    ArrowUp: () => { step(stops(), -1); reached(); },
    ArrowRight: () => { sideways(1); },
    ArrowLeft: () => { sideways(-1); },
    Home: () => { rows(`${column} button`)[0]?.focus(); reached(); },
    End: () => { rows(`${column} button`).at(-1)?.focus(); reached(); },
    Escape: () => { shut(); button.focus(); },
  };
  list.addEventListener('focusin', () => {
    if (at()?.closest('.agents') !== null) column = '.agents';
    else if (at()?.closest('.shown') !== null) column = '.shown';
  });
  list.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') shut();
    const act = e.key === 'Enter' && at()?.dataset['agent'] !== undefined ? enter : Object.hasOwn(KEYS, e.key) ? KEYS[e.key] : undefined;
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
  const nextSaid = (): string => [...(now.next === undefined ? [] : [`${now.next} answers from your next line`]), ...(now.effort?.next === undefined ? [] : [`Effort ${levelName(now.effort.next)} from your next line`])].join('. ');
  const draw = (m: Said): void => {
    const before = answering();
    now = m;
    label();
    button.hidden = m.models.length === 0;
    if (button.hidden) shut();
    const line = nextSaid();
    // Read aloud when it changes, not each time the list comes.
    if (next.textContent !== line) next.textContent = line;
    // The chat moved: the list goes to the agent that answers now.
    if (answering() === before) fill();
    else show(answering());
  };
  const agent = (): string | undefined => {
    const on = now.models.find((m) => m.on === true);
    return on === undefined ? undefined : now.models.find((m) => m.id === holderOf(on))?.name ?? on.name;
  };
  return { draw, agent, clear: () => { draw({ models: [] }); } };
};
