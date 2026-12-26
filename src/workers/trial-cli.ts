// Test-only: a stand-in for the `claude` CLI, with no login and no network. It answers the questions Briefy puts to an
// installed CLI, and on its streams it does what `trial-<kind>-<n>` in the task's words asks, as `scripts/trial-model.mts` does.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { HEADLESS_TURN } from './transcripts/headless-turn.js';

const [log = '', ...args] = process.argv.slice(2);
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5'].map((value) => ({ value, displayName: value, description: 'stand-in' }));
const say = (value: object): void => { process.stdout.write(`${JSON.stringify(value)}\n`); };
const note = (line: string): void => { appendFileSync(log, `${new Date().toISOString()} cli ${String(process.pid)} ${line}\n`); };
const session = args.includes('--resume') ? args[args.indexOf('--resume') + 1] ?? randomUUID() : randomUUID();

/** Whether the words are a review's own: a worker's brief may name a review running beside it. */
const isReview = (text: string): boolean => (text.match(/You are reviewing a change/gu) ?? []).length > (text.match(/\(review, [^)]*\): You are reviewing a change/gu) ?? []).length;
const found = (text: string, pattern: RegExp): string => pattern.exec(text)?.[1] ?? '';
/** What a task's words ask for, done in this folder, and the report on it. */
const answerTo = (text: string): { readonly result: string; readonly structured_output?: object } => {
  const brief = found(text, /This brief is (\S+)\. Put/u), n = found(text, /trial-[a-z]+-(\d+)/u), reviews = isReview(text);
  if (brief === '' || (n === '' && !reviews)) { note(`other ${text.slice(0, 80)}`); return { result: 'ok' }; }
  const path = `notes/${n}.txt`, title = reviews ? 'The change does what the task asks' : `Add note ${n}`;
  if (!reviews) { mkdirSync('notes', { recursive: true }); writeFileSync(path, `good ${n}\n`); }
  note(`${reviews ? 'review' : 'worker'} ${n}`);
  const report = { kind: 'report', summary: title, commit: title, brief, changes: reviews ? [] : [{ path, kind: 'added', note: 'written' }], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };
  return { result: JSON.stringify(report), structured_output: report };
};

type Heard = { readonly type: string; readonly request_id?: string; readonly uuid?: string; readonly request?: { readonly subtype: string; readonly mode?: string }; readonly message?: { readonly content: unknown } };
const controlled = ({ subtype, mode }: { readonly subtype: string; readonly mode?: string }): object => (subtype === 'initialize' ? { commands: [], models: MODELS } : subtype === 'set_permission_mode' ? { mode } : {});
const stream = (): void => {
  const ended = HEADLESS_TURN.find((m) => m.type === 'result');
  createInterface({ input: process.stdin }).on('line', (line) => {
    const m = JSON.parse(line) as Heard;
    if (m.type === 'control_request' && m.request !== undefined) say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: controlled(m.request) } });
    if (m.type !== 'user') return;
    const content = m.message?.content, { result, structured_output } = answerTo(typeof content === 'string' ? content : JSON.stringify(content));
    say({ ...ended, uuid: randomUUID(), session_id: session, user_message_uuid: m.uuid, total_cost_usd: 0, result, structured_output });
  }).on('close', () => { process.exit(0); });
};

if (args.includes('--version')) console.log('2.1.999 (Claude Code)');
else if (args[0] === 'auth') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' }));
else if (args.includes('stream-json')) stream();
else { note(`not answered: ${args.join(' ').slice(0, 200)}`); console.log('{}'); }
