// Which model answers and at which effort, beside "This tab", and the list to choose others from. Both are the daemon's
// word alone: a choice changes them once the daemon says so.
import type { PanelEffort, PanelModel, ToPanel } from '../src/browser/protocol.js';
import { isRecord, made, must } from './page.js';

type Models = Extract<ToPanel, { type: 'models' }>;

const isModel = (v: unknown): v is PanelModel => isRecord(v) && ['id', 'name', 'group', 'said'].every((key) => typeof v[key] === 'string');
type Level = PanelEffort['levels'][number];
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

const TICK = 'M5 12l5 5 9-10';
const SVG = 'http://www.w3.org/2000/svg';
const tick = (): SVGElement => {
  const svg = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path');
  svg.setAttribute('class', 'glyph');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.ariaHidden = 'true';
  path.setAttribute('d', TICK);
  svg.append(path);
  return svg;
};

const rowOf = (m: PanelModel, onPick: (m: PanelModel) => void): HTMLElement => {
  const row = made('button');
  row.type = 'button';
  row.tabIndex = -1;
  row.dataset['id'] = m.id;
  row.setAttribute('role', 'menuitemradio');
  row.ariaChecked = String(m.on === true);
  // Not `disabled`: the arrows still reach it, and its reason is read aloud.
  if (m.off === true) row.ariaDisabled = 'true';
  const which = made('span', 'which', m.name);
  if (m.said !== '') which.append(made('span', 'said', m.said));
  row.append(which, tick());
  row.addEventListener('click', () => { if (m.off !== true) onPick(m); });
  return row;
};

/** The effort above the models: one line of levels, and one of what holds. */
const effortRow = (e: PanelEffort, onPick: (word: string) => void): readonly HTMLElement[] => {
  const name = made('div', 'group', 'Effort · for this project’s tasks too'), said = made('div', 'said', e.said);
  if (e.levels.length === 0) return [name, said];
  const levels = made('div', 'levels');
  levels.setAttribute('role', 'group');
  levels.ariaLabel = name.textContent;
  said.id = 'effort-said';
  levels.setAttribute('aria-describedby', said.id);
  levels.append(...e.levels.map(({ word, name: called }) => {
    const b = made('button', '', called);
    b.type = 'button';
    b.tabIndex = -1;
    b.dataset['word'] = word;
    b.setAttribute('role', 'menuitemradio');
    b.ariaChecked = String(word === e.on);
    b.addEventListener('click', () => { onPick(word); });
    return b;
  }));
  return [name, levels, said];
};

type Chosen = { readonly onUse: (id: string) => void; readonly onEffort: (word: string) => void };
export const installModels = ({ onUse, onEffort }: Chosen): { readonly draw: (m: Omit<Models, 'type'>) => void; /** Nothing is known of the models: the connection is gone. */ readonly clear: () => void } => {
  const button = must('model'), list = must('models'), next = must('next');
  const rows = (): readonly HTMLElement[] => [...list.querySelectorAll<HTMLElement>('[data-id]')];
  const levels = (): readonly HTMLElement[] => [...list.querySelectorAll<HTMLElement>('[data-word]')];
  const checked = (all: readonly HTMLElement[]): HTMLElement | undefined => all.find((r) => r.ariaChecked === 'true') ?? all[0];
  /** What up and down go through: the levels are one stop, and left and right go through them. */
  const stops = (): readonly HTMLElement[] => {
    const level = levels().find((l) => l === document.activeElement) ?? checked(levels());
    return level === undefined ? rows() : [level, ...rows()];
  };
  const shut = (): void => {
    list.hidden = true;
    button.ariaExpanded = 'false';
  };
  const open = (): void => {
    list.hidden = false;
    button.ariaExpanded = 'true';
    checked(rows())?.focus();
  };
  const pick = (m: PanelModel): void => {
    shut();
    if (m.on !== true) onUse(m.id);
    must('input').focus();
  };
  const tune = (word: string): void => {
    shut();
    onEffort(word);
    must('input').focus();
  };
  const step = (all: readonly HTMLElement[], by: number): void => {
    const at = all.findIndex((r) => r === document.activeElement);
    if (at >= 0) all.at((at + by) % all.length)?.focus();
  };
  const KEYS: Readonly<Record<string, () => void>> = {
    ArrowDown: () => { step(stops(), 1); },
    ArrowUp: () => { step(stops(), -1); },
    ArrowRight: () => { step(levels(), 1); },
    ArrowLeft: () => { step(levels(), -1); },
    Home: () => { stops()[0]?.focus(); },
    End: () => { rows().at(-1)?.focus(); },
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
  document.addEventListener('pointerdown', (e) => {
    if (e.target instanceof Node && !list.contains(e.target) && !button.contains(e.target)) shut();
  });
  const label = (name: string | undefined, effort: PanelEffort | undefined): void => {
    const asked = name === undefined ? undefined : effort?.asked, another = effort === undefined ? 'Choose another model' : 'Choose another model or effort';
    must('model-name').textContent = name ?? 'Choose a model';
    must('model-effort').textContent = asked === undefined ? '' : `· ${asked}`;
    button.title = name === undefined ? 'Choose the model that answers' : `${name} answers${asked === undefined ? '' : ` at effort ${asked}`}. ${another}`;
    button.ariaLabel = button.title;
  };
  /** The rows anew, the keyboard kept on the one it was on. */
  const fill = ({ models, effort }: Omit<Models, 'type'>): void => {
    const held = rows().find((r) => r === document.activeElement)?.dataset['id'], level = levels().find((l) => l === document.activeElement)?.dataset['word'];
    list.replaceChildren(...(effort === undefined ? [] : effortRow(effort, tune)), ...models.flatMap((x, i) => [...(x.group === models[i - 1]?.group ? [] : [made('div', 'group', x.group)]), rowOf(x, pick)]));
    if (level !== undefined) (levels().find((l) => l.dataset['word'] === level) ?? stops()[0])?.focus();
    if (held !== undefined) (rows().find((r) => r.dataset['id'] === held) ?? rows()[0])?.focus();
  };
  const draw = (m: Omit<Models, 'type'>): void => {
    label(m.models.find((x) => x.on === true)?.name, m.effort);
    button.hidden = m.models.length === 0;
    if (button.hidden) shut();
    const line = [...(m.next === undefined ? [] : [`${m.next} answers from your next line`]), ...(m.effort?.next === undefined ? [] : [`Effort ${m.effort.next} from your next line`])].join(' · ');
    // Read aloud when it changes, not each time the list comes.
    if (next.textContent !== line) next.textContent = line;
    fill(m);
  };
  return { draw, clear: () => { draw({ models: [] }); } };
};
