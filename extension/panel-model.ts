// Which model answers, beside "This tab", and the list to choose another from. The name is the daemon's word alone: a
// choice changes it once the daemon says the chat moved.
import type { PanelModel, ToPanel } from '../src/browser/protocol.js';
import { isRecord, made, must } from './page.js';

type Models = Extract<ToPanel, { type: 'models' }>;

const isModel = (v: unknown): v is PanelModel => isRecord(v) && ['id', 'name', 'group', 'said'].every((key) => typeof v[key] === 'string');
export const modelsIn = (p: Record<string, unknown>): Models | null =>
  Array.isArray(p['models']) ? { type: 'models', models: p['models'].filter(isModel), ...(typeof p['next'] === 'string' ? { next: p['next'] } : {}) } : null;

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

export const installModels = (onUse: (id: string) => void): { readonly draw: (m: Omit<Models, 'type'>) => void; /** Nothing is known of the models: the connection is gone. */ readonly clear: () => void } => {
  const button = must('model'), list = must('models'), next = must('next');
  const rows = (): readonly HTMLElement[] => [...list.querySelectorAll<HTMLElement>('button')];
  const shut = (): void => {
    list.hidden = true;
    button.ariaExpanded = 'false';
  };
  const open = (): void => {
    list.hidden = false;
    button.ariaExpanded = 'true';
    (rows().find((r) => r.ariaChecked === 'true') ?? rows()[0])?.focus();
  };
  const pick = (m: PanelModel): void => {
    shut();
    if (m.on !== true) onUse(m.id);
    must('input').focus();
  };
  const step = (by: number): void => {
    const all = rows(), at = all.findIndex((r) => r === document.activeElement);
    all.at((at + by) % all.length)?.focus();
  };
  const KEYS: Readonly<Record<string, () => void>> = {
    ArrowDown: () => { step(1); },
    ArrowUp: () => { step(-1); },
    Home: () => { rows()[0]?.focus(); },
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
  const label = (name: string | undefined): void => {
    must('model-name').textContent = name ?? 'Choose a model';
    button.title = name === undefined ? 'Choose the model that answers' : `${name} answers. Choose another model`;
    button.ariaLabel = button.title;
  };
  /** The rows anew, the keyboard kept on the one it was on. */
  const fill = (models: Models['models']): void => {
    const held = rows().find((r) => r === document.activeElement)?.dataset['id'];
    list.replaceChildren(...models.flatMap((x, i) => [...(x.group === models[i - 1]?.group ? [] : [made('div', 'group', x.group)]), rowOf(x, pick)]));
    if (held !== undefined) (rows().find((r) => r.dataset['id'] === held) ?? rows()[0])?.focus();
  };
  const draw = (m: Omit<Models, 'type'>): void => {
    label(m.models.find((x) => x.on === true)?.name);
    button.hidden = m.models.length === 0;
    if (button.hidden) shut();
    const line = m.next === undefined ? '' : `${m.next} answers from your next line`;
    // Read aloud when it changes, not each time the list comes.
    if (next.textContent !== line) next.textContent = line;
    fill(m.models);
  };
  return { draw, clear: () => { draw({ models: [] }); } };
};
