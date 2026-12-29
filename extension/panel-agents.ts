// What the panel's model list holds: the daemon's rows as read from the wire, by the agent that holds each, and which of an
// agent's models show before the rest is asked for.
import type { PanelEffort, PanelModel, ToPanel } from '../src/browser/protocol.js';
import { isRecord } from './page.js';

type Models = Extract<ToPanel, { type: 'models' }>;
type Level = PanelEffort['levels'][number];

const isModel = (v: unknown): v is PanelModel => isRecord(v) && ['id', 'name', 'group', 'said'].every((key) => typeof v[key] === 'string') && ['agent', 'apart'].every((key) => v[key] === undefined || typeof v[key] === 'string');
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

/** An agent, or the models no agent holds. `note`: what is to know before a press, above its models. */
export type Agent = { readonly id: string; readonly name: string; readonly said: string; readonly note: string; readonly on: boolean; readonly off: boolean; readonly ownEffort: boolean; readonly models: readonly PanelModel[] };
const KEYS = 'api';
const BILLED = 'Your key, billed';
const LATER = 'If it offers a list of models, they show here after its first answer.';
export const holderOf = (m: PanelModel): string => m.agent ?? m.group;
const noteOf = (name: string, all: readonly PanelModel[], o: { readonly off: boolean; readonly untold: boolean }): string => {
  if (o.off) return `Sign in to ${name} from the terminal, then choose it here.`;
  if (all.some((m) => m.billed === true || m.agent === KEYS)) return BILLED;
  return o.untold ? LATER : '';
};
const groupIn = (all: readonly PanelModel[]): string => all[0]?.group ?? '';
const counted = (n: number): string => `${String(n)} model${n === 1 ? '' : 's'}`;
const agentOf = (id: string, all: readonly PanelModel[]): Agent => {
  const own = all.find((m) => m.id === id), rest = all.filter((m) => m !== own), off = own?.off === true, on = all.some((m) => m.on === true);
  const name = own === undefined ? groupIn(all) : own.name;
  const seen = { id, name, on, off, ownEffort: all.some((m) => m.ownEffort === true), note: noteOf(name, all, { off, untold: own !== undefined && rest.length === 0 }) };
  if (own === undefined) return { ...seen, said: counted(all.length), models: all };
  // A signed-out agent's models cannot be chosen, so they are not listed.
  return { ...seen, said: own.said, models: off && !on ? [] : [{ ...own, name: 'Default', said: `${name} picks the model` }, ...rest] };
};
export const agentsOf = (models: readonly PanelModel[]): readonly Agent[] => [...new Set(models.map(holderOf))].map((id) => agentOf(id, models.filter((m) => holderOf(m) === id)));

/** How many rows of models the list has room for. */
const ROOM = 6;
/** The first of an agent's models, the one that answers among them, with a row left to ask for the others. */
export const firstOf = (models: readonly PanelModel[]): readonly PanelModel[] => {
  if (models.length <= ROOM) return models;
  const first = models.slice(0, ROOM - 1), on = models.find((m) => m.on === true);
  return on === undefined || first.includes(on) ? first : [...first.slice(0, -1), on];
};
