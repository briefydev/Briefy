// Extra context-card facts, derived from existing session readings. Painting never fetches telemetry.
import { c, type Cell } from '../paint/model.js';
import { kOf, usd, duration } from '../paint/units.js';
import { percent } from '../paint/meters.js';
import { lengthSince } from '../usage.js';
import type { WorkerNode } from '../tree.js';
import type { Meter } from '../../core/meter.js';
import type { FrameInput } from './frame.js';

type About = { readonly taskId: string | null; readonly w: WorkerNode | null };
type Rows = (readonly Cell[])[];
const FACT_COLUMN = 11;
const SMALL_COUNT = 1000;
const countOf = (n: number): string => n < SMALL_COUNT ? String(n) : kOf(n);
const fact = (name: string, text: string): readonly Cell[] => [c('t3', name.padEnd(FACT_COLUMN)), c('t2', text)];

const contextRows = (m: Meter | undefined, now: number): Rows => {
  const rows: Rows = [];
  const ctx = m?.context;
  if (ctx?.used !== undefined) rows.push(fact('Headroom', `${kOf(Math.max(0, ctx.window - ctx.used))} tokens`));
  if (m?.contextAt !== undefined) rows.push(fact('Reading', `${lengthSince(m.contextAt, now)} ago · last request`));
  return rows;
};
const requestRows = (u: Meter['request']): Rows => {
  const rows: Rows = [];
  if (u === undefined) return rows;
  if (u.output !== undefined) rows.push(fact('Last call', `${kOf(u.input)} in · ${kOf(u.output)} out`));
  if (u.cached !== undefined && u.input > 0) rows.push(fact('Reuse', `${percent(Math.min(1, u.cached / u.input))} of last input cached`));
  if (u.reasoning !== undefined && u.reasoning > 0) rows.push(fact('Thinking', `${kOf(u.reasoning)} tokens in last output`));
  return rows;
};
const totalsOf = (f: FrameInput, a: About): Meter['totals'] => {
  if (a.taskId === null) return f.conversation.screen.tokens;
  if (a.w?.meter?.totals !== undefined) return a.w.meter.totals;
  return f.live.tree.tasks[a.taskId]?.room === true ? undefined : a.w?.tokens;
};
const sessionRows = (f: FrameInput, a: About): Rows => {
  const rows: Rows = [];
  const totals = totalsOf(f, a);
  if (totals !== undefined && totals.input + totals.output > 0) rows.push(fact(a.taskId === null ? 'Seen usage' : 'Tokens', `${countOf(totals.input)} in · ${countOf(totals.output)} out`));
  return [...rows, ...costRows(f, a)];
};
const costRows = (f: FrameInput, a: About): Rows => {
  const cost = a.w?.meter?.costUsd ?? (a.taskId === null ? undefined : f.live.tree.tasks[a.taskId]?.costUsd);
  return cost !== undefined && cost > 0 ? [fact('Cost', `≈${usd(cost)} session estimate`)] : [];
};
const policyRows = (s: FrameInput['conversation']['screen']): Rows => {
  const policy = s.contextPolicy;
  if (policy === null) return [];
  const rows = [fact('Briefy', policy.kind === 'checkpoint' ? `fresh thread after ${kOf(policy.limit)}` : `keeps latest ${String(policy.limit)} user turns`)];
  if (policy.kind === 'checkpoint' && s.held !== null) rows.push(fact('Handoff', `${countOf(Math.max(0, policy.limit - s.held))} tokens until refresh`));
  return rows;
};
const chatRows = (f: FrameInput): Rows => {
  const s = f.conversation.screen;
  const rows: Rows = [];
  if (s.held !== null && s.window !== null) rows.push(fact('Headroom', `${kOf(Math.max(0, s.window - s.held))} tokens`));
  rows.push(...policyRows(s));
  if (s.tokens.cacheRead > 0) rows.push(fact('Cache read', `${countOf(s.tokens.cacheRead)} tokens in seen turns`));
  if (s.lastTtftMs !== null) rows.push(fact('Response', `${duration(s.lastTtftMs)} to first token`));
  return rows;
};

export const telemetryRows = (f: FrameInput, a: About): readonly (readonly Cell[])[] => [
  ...contextRows(a.w?.meter, f.live.now), ...requestRows(a.w?.meter?.request), ...sessionRows(f, a), ...(a.taskId === null ? chatRows(f) : []),
];
