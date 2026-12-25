// Test-only: a model server in Ollama's shape whose worker follows a script. `trial-<project>` in the task's words says
// which: it writes that project's files, runs its command lines and reports. Any other call gets a short answer.
import { appendFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, relative } from 'node:path';
import { fileOf, PROJECTS } from './trial-files.mjs';

const [port = '', log = ''] = process.argv.slice(2);
const MODEL = 'stand-in:latest';
type Call = { readonly name: string; readonly input: Record<string, unknown> };
const run = (command: string): Call => ({ name: 'bash', input: { command, timeout_ms: 600_000 } });
const LINES: Readonly<Record<string, readonly string[]>> = {
  rust: ['cargo build', 'target/debug/tally build answer.tally answer && ./answer'],
  electron: ['npm install --ignore-scripts --no-audit --no-fund', 'npm run package && find dist -name app.asar'],
  android: ['cd wrapper && gradle wrapper --gradle-version 9.7.1', 'sh wrapper/gradlew -p "$PWD" assembleDebug && ls app/build/outputs/apk/debug'],
};
const filesOf = (project: string): readonly string[] => readdirSync(join(PROJECTS, project), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => relative(join(PROJECTS, project), join(f.parentPath, f.name))).toSorted();
const report = (title: string, brief: string, paths: readonly string[]): Call => ({ name: 'report', input: { kind: 'report', summary: title, commit: title, brief, changes: paths.map((path) => ({ path, kind: 'added', note: 'written' })), decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] } });
/** A note a task writes: `red` leaves it bad the first time, so that its check sends it back; `slow` takes minutes. */
const noteOf = (kind: string, n: string, brief: string): readonly Call[] => {
  if (kind === 'none') return [report(`Note ${n} needs no change`, brief, [])];
  const at = `notes/${n}.txt`, write = `mkdir -p notes && echo good ${n} > ${at}`;
  const line = kind === 'red' ? `if [ -f ${at} ]; then echo good ${n} > ${at}; else mkdir -p notes && echo bad ${n} > ${at}; fi` : kind === 'slow' ? `sleep ${process.env['SLOW_S'] ?? '90'}; ${write}` : write;
  return [run(line), report(`Add note ${n}`, brief, [at])];
};
const scriptOf = (project: string, n: string, brief: string): readonly Call[] => {
  if (n !== '') return noteOf(project, n, brief);
  const files = filesOf(project);
  return [
    ...files.map((path): Call => ({ name: 'write_file', input: { path, content: fileOf(project, path) } })),
    run('echo "first process: $(cat /proc/1/comm)"'),
    ...(LINES[project] ?? []).map(run),
    report(`Add the ${project} project`, brief, files),
  ];
};
/** The full review's one finding, on a line of the change, with the check Briefy runs after the fix round; and that fix. */
const ANSWER = 'app/src/main/jni/answer.c', PROOF = 'proof/answer.sh', FULL = 'Review the change task #', FIX = 'Fix what the review of task #';
const finding = { path: ANSWER, line: 6, severity: 'must-fix', claim: 'the answer is a bare number: name it ANSWER and return that name', check: { file: PROOF, content: `echo "briefy-test-ran ${PROOF}"\ngrep -q "return ANSWER;" ${ANSWER}\n`, run: `sh ${PROOF}` } };
const found = (brief: string): Call => { const none = report('The change needs one fix', brief, []); return { ...none, input: { ...none.input, findings: [finding] } }; };
const fixOf = (brief: string): readonly Call[] => {
  const said = report('Name the answer', brief, [ANSWER]);
  return [
    { name: 'write_file', input: { path: ANSWER, content: fileOf('android', ANSWER).replace('#include <jni.h>\n', '#include <jni.h>\n\n#define ANSWER 42\n').replace('return 42;', 'return ANSWER;') } },
    run('git diff --stat && sh wrapper/gradlew -p "$PWD" assembleDebug'),
    { ...said, input: { ...said.input, changes: [{ path: ANSWER, kind: 'modified', note: 'the answer has a name' }] } },
  ];
};
let fullReviews = 0;
const events = (all: readonly object[]): string => all.map((e) => `event: ${String((e as { type: string }).type)}\ndata: ${JSON.stringify(e)}\n\n`).join('');
let made = 0;
const usage = { input_tokens: 1000, output_tokens: 50, total_tokens: 1050, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
const answered = (call: Call | null, said = 'ok'): string => {
  made += 1;
  const id = `c${String(made)}`, response = { id: `resp_${id}`, model: MODEL, status: 'completed', usage };
  if (call === null) return events([{ type: 'response.output_text.delta', item_id: id, output_index: 0, content_index: 0, delta: said }, { type: 'response.completed', response: { ...response, output: [{ type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text: said }] }] } }]);
  const item = { type: 'function_call', id, call_id: id, name: call.name, arguments: JSON.stringify(call.input), status: 'completed' };
  return events([{ type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: { ...response, output: [item] } }]);
};
/** The question which variables hold secrets, answered as a model does for settings: none does. */
const variablesIn = (text: string): string | null => {
  const names = text.includes('You sort environment variable names') ? /The names: (\[.*?\])/u.exec(text)?.[1] : undefined;
  return names === undefined ? null : JSON.stringify(Object.fromEntries((JSON.parse(JSON.parse(`"${names}"`) as string) as readonly string[]).map((name) => [name, false])));
};
const turn = (text: string): { readonly said: string; readonly afterMs: number } => {
  const asked = JSON.parse(text) as { input?: unknown; tools?: readonly { name?: string }[] };
  const items = Array.isArray(asked.input) ? asked.input as readonly { type?: string; output?: unknown }[] : [];
  const works = asked.tools?.some((t) => t.name === 'report') === true, since = items.findLastIndex((i) => (i as { role?: string }).role === 'user'), results = items.slice(since + 1).filter((i) => i.type === 'function_call_output');
  const named = /trial-([a-z]+)(?:-(\d+))?/u.exec(text), project = named?.[1] ?? '', n = named?.[2] ?? '', beside = (text.match(/\(review, [^)]*\): (?:You are reviewing a change|Review the change task #)/gu) ?? []).length, reviews = (text.match(/You are reviewing a change|Review the change task #/gu) ?? []).length > (process.env['BESIDE'] === 'on' ? 0 : beside), brief = [...text.matchAll(/This brief is (\S+)\. Put/gu)].at(-1)?.[1] ?? '';
  const asks = JSON.stringify(items[since] ?? ''), fixes = asks.includes(FIX), full = reviews && !fixes && asks.includes(FULL), builds = /trial-[a-z]+(?:-\d+)?: (?:build the project|write (?:a )?note)/u.test(asks);
  if (full && results.length === 0) fullReviews += 1;
  if (works && results.length === 0) appendFileSync(log, `BRIEF ${fixes ? 'fix round' : full ? `full review ${String(fullReviews)}` : reviews ? 'quick review' : builds ? 'build' : 'UNKNOWN'}: ${asks.slice(0, fixes || full ? 1800 : 260)}\n`);
  const script = !works ? [] : fixes ? fixOf(brief) : full ? [fullReviews === 1 ? found(brief) : report('The change does what the task asks', brief, [])] : !reviews && !builds ? [] : reviews ? [report('The change does what the task asks', brief, [])] : LINES[project] !== undefined || n !== '' ? scriptOf(project, n, brief) : [], call = script[Math.min(results.length, script.length - 1)] ?? null;
  const last = results.at(-1)?.output;
  appendFileSync(log, `${new Date().toISOString()} ${beside === 0 ? '' : `[${String(beside)} reviews named beside it] `}${fixes ? 'fix' : reviews ? 'review' : works ? 'worker' : 'other'} ${project}${n === '' ? '' : `-${n}`} step ${String(results.length)} -> ${call === null ? 'text' : `${call.name} ${String(call.input['path'] ?? call.input['command'] ?? '')}`} | last: ${String(typeof last === 'string' ? last : JSON.stringify(last)).slice(-300).replaceAll('\n', ' ⏎ ')}\n`);
  if (beside > 0) appendFileSync(log, `    ${reviews ? 'taken for a review' : 'read as a worker'}, with this in its brief: ${/task #\d+ \(review, [^)]*\): You are reviewing a change[^.]{0,40}/u.exec(text)?.[0] ?? ''}\n`);
  if (!works) appendFileSync(log, `    tools ${(asked.tools ?? []).map((t) => t.name).join(',')} | ends ${text.slice(-400).replaceAll('\n', ' ')}\n`);
  return { said: answered(call, variablesIn(text) ?? 'ok'), afterMs: works && reviews ? Number(process.env['REVIEW_S'] ?? '0') * 1000 : 0 };
};
createServer((req, res) => {
  const parts: Buffer[] = [];
  req.on('data', (d: Buffer) => { parts.push(d); });
  req.on('end', () => {
    const json = (body: object): void => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/api/tags' || req.url === '/api/ps') { json({ models: [{ name: MODEL, model: MODEL, context_length: 131_072 }] }); return; }
    if (req.url === '/api/show') { json({ serving_context_length: 131_072 }); return; }
    if (req.url !== '/v1/responses') { appendFileSync(log, `no door ${String(req.url)}\n`); res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const { said, afterMs } = turn(Buffer.concat(parts).toString('utf8'));
    setTimeout(() => { res.end(said); }, afterMs);
  });
}).listen(Number(port), '127.0.0.1');
