// Turn-end evidence keeps protocol categories and counts, never vendor strings or message bodies.
import { isObject } from '../core/schema.js';
import type { Notice } from '../providers/codex-app.js';
import type { Heard } from '../providers/codex-heard.js';
import { NO_REPORT, parseWorkerOutput } from './report.js';
import type { WorkerEvent } from './adapter.js';

const FRAME_LIMIT = 20;
const ERROR_LIMIT = 4;
const METHODS = new Set([
  'turn/started', 'turn/completed', 'turn/plan/updated', 'turn/diff/updated',
  'item/started', 'item/completed', 'item/agentMessage/delta',
  'item/reasoning/summaryTextDelta', 'item/reasoning/textDelta', 'item/reasoning/summaryPartAdded',
  'item/commandExecution/outputDelta', 'item/fileChange/outputDelta',
  'thread/tokenUsage/updated', 'thread/status/changed', 'error', 'process/gone', 'briefy/abandoned',
]);
const ITEMS = new Set(['agentMessage', 'userMessage', 'reasoning', 'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'error', 'contextCompaction']);
const STATUSES = new Set(['inProgress', 'completed', 'failed', 'interrupted', 'declined']);
const category = (value: unknown, allowed: ReadonlySet<string>): string => typeof value === 'string' && allowed.has(value) ? value : 'other';
type ErrorItem = { readonly messageLength: number; readonly code: number | 'redacted' | null };
type Frame = { readonly method: string; readonly item?: string; readonly phase?: string; readonly status?: string };
type Item = Readonly<Record<string, unknown>>;
type Evidence = {
  readonly frames: Frame[]; readonly errors: ErrorItem[]; readonly resumed: boolean;
  status: string | null; finalAgentMessage: boolean; finalAgentMessageLength: number;
  reportTool: boolean; structuredLastMessage: boolean;
};

const keepLast = <T>(items: T[], item: T, limit: number): void => {
  items.push(item);
  if (items.length > limit) items.shift();
};
const codeOf = (code: unknown): ErrorItem['code'] => {
  if (code === undefined || code === null) return null;
  return typeof code === 'number' && Number.isSafeInteger(code) ? code : 'redacted';
};
const recordError = (errors: ErrorItem[], raw: unknown): void => {
  if (!isObject(raw)) return;
  keepLast(errors, { messageLength: typeof raw['message'] === 'string' ? raw['message'].length : 0, code: codeOf(raw['code']) }, ERROR_LIMIT);
};
const phaseOf = (item: Item, heard: Heard): string => {
  const prior = typeof item['id'] === 'string' ? heard.phases[item['id']] : undefined;
  return item['phase'] === 'commentary' || prior === 'commentary' ? 'commentary' : 'answer';
};
const frameOf = (notice: Notice, item: Item | null, heard: Heard): Frame => ({
  method: category(notice.method, METHODS),
  ...(item === null ? {} : { item: category(item['type'], ITEMS) }),
  ...(item?.['type'] === 'agentMessage' ? { phase: phaseOf(item, heard) } : {}),
  ...(notice.method === 'turn/completed' && isObject(notice.params['turn']) ? { status: category(notice.params['turn']['status'], STATUSES) } : {}),
});
const recordItem = (notice: Notice, item: Item, heard: Heard, evidence: Evidence): void => {
  if ((item['type'] === 'mcpToolCall' || item['type'] === 'dynamicToolCall') && item['tool'] === 'report') evidence.reportTool = true;
  if (item['type'] === 'error') recordError(evidence.errors, item);
  if (notice.method !== 'item/completed' || item['type'] !== 'agentMessage') return;
  const text = typeof item['text'] === 'string' ? item['text'] : '';
  evidence.structuredLastMessage = parseWorkerOutput(text) !== null;
  if (phaseOf(item, heard) === 'answer') {
    evidence.finalAgentMessage = true;
    evidence.finalAgentMessageLength = text.length;
  }
};

export const nativeDiagnostics = (turn: { readonly resumed?: boolean | undefined }): { readonly observe: (notice: Notice, heard: Heard) => void; readonly attach: (event: WorkerEvent) => WorkerEvent } => {
  const evidence: Evidence = { frames: [], errors: [], resumed: turn.resumed === true, status: null, finalAgentMessage: false, finalAgentMessageLength: 0, reportTool: false, structuredLastMessage: false };
  return { observe: (notice, heard) => {
    const raw = notice.params['item'];
    const item = isObject(raw) ? raw : null;
    keepLast(evidence.frames, frameOf(notice, item, heard), FRAME_LIMIT);
    if (item !== null) recordItem(notice, item, heard, evidence);
    if (notice.method === 'error') recordError(evidence.errors, notice.params['error']);
    const turn = notice.params['turn'];
    if (notice.method === 'turn/completed' && isObject(turn)) {
      evidence.status = category(turn['status'], STATUSES);
      recordError(evidence.errors, turn['error']);
    }
  }, attach: (event) => event.type === 'error' && event.message === NO_REPORT ? { ...event, diagnostic: JSON.stringify(evidence) } : event };
};
