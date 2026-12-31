// What the daemon says to the panel, read off the wire.
import type { ToPanel } from '../src/browser/protocol.js';
import { isRecord } from './page.js';
import { OF_CHAT } from './panel-clear.js';
import { jobIn } from './panel-job.js';
import { modelsIn } from './panel-agents.js';

const str = (p: Record<string, unknown>, key: string): string => (typeof p[key] === 'string' ? p[key] : '');
const isRow = (v: unknown): v is { id: string; state: string; brief: string } => isRecord(v) && typeof v['id'] === 'string' && typeof v['state'] === 'string' && typeof v['brief'] === 'string';
const isShare = (v: unknown): v is { shown: number; total: number } => isRecord(v) && typeof v['shown'] === 'number' && typeof v['total'] === 'number';
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

const flagsIn = (p: Record<string, unknown>): { several?: true; task?: true } => ({ ...(p['several'] === true ? { several: true } : {}), ...(p['task'] === true ? { task: true } : {}) });
const lineIn = (p: Record<string, unknown>): ToPanel => ({ type: 'line', text: str(p, 'text'), ...(Array.isArray(p['options']) ? { options: strings(p['options']) } : {}), ...flagsIn(p), ...(typeof p['questionId'] === 'string' ? { questionId: p['questionId'] } : {}) });
/** Each message off the wire read field by field: the shapes are the contract's, but the panel cannot import a
 *  parser (zod has no place in an extension page), so it reads what it needs and takes nothing else. */
const READ: Readonly<Record<string, (p: Record<string, unknown>) => ToPanel | null>> = {
  line: lineIn,
  answered: (p) => (typeof p['questionId'] === 'string' && typeof p['answer'] === 'string' ? { type: 'answered', questionId: p['questionId'], answer: p['answer'], ...(p['closed'] === true ? { closed: true } : {}) } : null),
  turn: (p) => (typeof p['input'] === 'string' ? { type: 'turn', turnId: str(p, 'turnId'), kind: str(p, 'kind'), input: p['input'], ...(p['stops'] === true ? { stops: true } : {}), ...(typeof p['ref'] === 'string' ? { ref: p['ref'] } : {}), ...(typeof p['seq'] === 'number' ? { seq: p['seq'] } : {}) } : null),
  delta: (p) => ({ type: 'delta', turnId: str(p, 'turnId'), text: str(p, 'text') }),
  done: (p) => ({ type: 'done', turnId: str(p, 'turnId') }),
  begins: (p) => ({ type: 'begins', ref: str(p, 'ref'), turnId: str(p, 'turnId') }),
  settled: (p) => ({ type: 'settled', ref: str(p, 'ref'), ...(typeof p['why'] === 'string' ? { why: p['why'] } : {}) }),
  step: (p) => ({ type: 'step', turnId: str(p, 'turnId'), callId: str(p, 'callId'), state: str(p, 'state'), text: str(p, 'text'), ...(typeof p['now'] === 'string' ? { now: p['now'] } : {}), ...jobIn(p['job']), ...(p['joined'] === true ? { joined: true } : {}) }),
  doing: (p) => ({ type: 'doing', turnId: str(p, 'turnId'), text: str(p, 'text') }),
  unstopped: (p) => ({ type: 'unstopped', turnId: str(p, 'turnId') }),
  rows: (p) => (Array.isArray(p['rows']) ? { type: 'rows', rows: p['rows'].filter(isRow), ...(isShare(p['finished']) ? { finished: p['finished'] } : {}) } : null),
  models: modelsIn,
  takes: (p) => (p['pictures'] === true ? { type: 'takes', pictures: true } : null),
  ...OF_CHAT,
  error: (p) => ({ type: 'error', code: str(p, 'code'), text: str(p, 'text') }),
};

export const messageOf = (raw: unknown): ToPanel | null => {
  if (typeof raw !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed['type'] !== 'string') return null;
  const read = Object.hasOwn(READ, parsed['type']) ? READ[parsed['type']] : undefined;
  return read === undefined ? null : read(parsed);
};
