// Test-only: one "open, type, send, check" goal on a chat page that keeps moving, through the real driver, the real
// worker hand-off and a real Chrome, with a stand-in for the model that takes a set time per answer.
//   bun scripts/goal-timed.mts <seconds per answer>
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createOwnChrome } from '../src/browser/backend-chrome.js';
import { startBackends, type Backend } from '../src/browser/backend.js';
import { findChrome } from '../src/browser/chrome-find.js';
import { goalsOn } from '../src/browser/goals.js';
import { DEFAULT_CONFIG, type Config } from '../src/core/config.js';
import { sleep } from '../src/core/time.js';
import { driveInSession, workerDrive } from '../src/drive/worker.js';
import { chromeStarted } from '../src/evals/chrome-start.js';
import { goalToolReply } from '../src/workers/browser-tool.js';

const answerMs = Number(process.argv[2] ?? '4') * 1000, WORDS = 'hello from the test';
type Scenario = { readonly name: string; readonly path: string; readonly plan: 'checked' | 'unchecked' | 'wrong check'; readonly cardMs?: number };
const SCENARIOS: readonly Scenario[] = [
  { name: '1 still page, closing check', path: '/client?', plan: 'checked' },
  { name: '2 page keeps moving', path: '/client?moving', plan: 'checked' },
  { name: '3 a request always open', path: '/client?poll', plan: 'checked' },
  { name: '4 moving and a request open', path: '/client?moving&poll', plan: 'checked' },
  { name: '5 as 4, plan with no check', path: '/client?moving&poll', plan: 'unchecked' },
  { name: '6 open-the-app page first, then 4', path: '/?moving&poll', plan: 'checked' },
  { name: '7 as 4, controls drawn again each second', path: '/client?moving&poll&again', plan: 'checked' },
  { name: '8 as 4, plan checks words the page never says', path: '/client?moving&poll', plan: 'wrong check' },
  { name: '9 as 4, card answered after 100 s', path: '/client?moving&poll', plan: 'checked', cardMs: 100_000 },
];

const PAGE = `<!doctype html><title>Chat</title><style>#box{min-height:40px;border:1px solid}</style>
<nav><a href="#g">general</a> <a href="#r">random</a></nav><main><h1>general</h1><div id="list"><p>Ada: morning</p></div><p id="who"></p><div id="foot"></div></main><script>
const q=new URLSearchParams(location.search),foot=document.getElementById('foot');let words='';
const draw=()=>{foot.innerHTML='<div id="box" role="textbox" aria-label="Message to general" contenteditable="true"></div><button id="send" type="button" aria-label="Send now" disabled>Send</button>';
const box=document.getElementById('box'),send=document.getElementById('send');box.textContent=words;send.disabled=words==='';
box.addEventListener('input',()=>{words=box.textContent;send.disabled=words===''});
send.addEventListener('click',()=>{const said=words;words='';box.textContent='';send.disabled=true;fetch('/send',{method:'POST',body:said}).then(()=>{const p=document.createElement('p');p.textContent='You: '+said;document.getElementById('list').append(p)})})};
draw();let n=0;if(q.has('moving'))setInterval(()=>{n+=1;document.getElementById('who').textContent='Ada is typing'+'.'.repeat(n%4)},100);
if(q.has('again'))setInterval(draw,1000);
const poll=()=>fetch('/poll').then(poll,()=>setTimeout(poll,1000));if(q.has('poll'))poll();
</script>`;
let sent: string[] = [];
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/poll') { setTimeout(() => { res.end('{}'); }, 25_000); return; }
  if (url.pathname === '/send') { let body = ''; req.on('data', (d) => { body += String(d); }); req.on('end', () => { sent.push(body); setTimeout(() => { res.end('{}'); }, 300); }); return; }
  res.setHeader('content-type', 'text/html');
  res.end(url.pathname === '/client' ? PAGE : `<!doctype html><title>Open</title><h1>Opening the desktop app</h1><p>Click Open in the box.</p><a href="/client${url.search}">use Chat in your browser</a>`);
});
await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
const address = server.address(), port = typeof address === 'object' && address !== null ? address.port : 0, site = `http://chat.test:${String(port)}`;

type Line = { readonly role: string; readonly name: string; readonly ref: string };
const treeOf = (text: string): readonly Line[] => [...text.slice(text.lastIndexOf('\nTree:\n')).matchAll(/^\s*(\S+) "([^"]*)"[^\n]*?\[((?:f\d+\.)?e\d+)\]/gmu)].map((m) => ({ role: m[1] ?? '', name: m[2] ?? '', ref: m[3] ?? '' }));
const planFor = (text: string, how: Scenario['plan']): object => {
  const tree = treeOf(text), box = tree.find((l) => l.role === 'textbox'), send = tree.find((l) => l.name === 'Send now'), link = tree.find((l) => l.name.startsWith('use Chat'));
  if (sent.length > 0) return { steps: [], note: 'the message is on the page' };
  if (link !== undefined) return { steps: [{ step: 'click', ref: link.ref, does: 'reads' }, { step: 'wait', signal: 'route' }], observe: true };
  if (box === undefined) return { steps: [{ step: 'ask', what: 'the page has not drawn', for: 'page' }] };
  const press = { step: 'click', ...(send === undefined ? { name: 'Send now', role: 'button' } : { ref: send.ref }), does: 'changes', outcome: 'sends the message' };
  const check = how === 'unchecked' ? [] : [{ step: 'expect', fact: 'text', value: how === 'checked' ? `You: ${WORDS}` : 'Message sent' }];
  return { steps: [{ step: 'click', ref: box.ref, does: 'reads' }, { step: 'type', ref: box.ref, text: WORDS }, press, { step: 'wait', signal: 'idle' }, ...check] };
};
const kindOf = (text: string): 'plan' | 'verify' | 'choose' => (text.includes('You judge whether a goal was reached') ? 'verify' : text.includes('could not find its element on the screen') ? 'choose' : 'plan');
const answerFor = (text: string, how: Scenario['plan']): string => {
  const kind = kindOf(text);
  if (kind === 'verify') return JSON.stringify({ pass: sent.length > 0, reason: sent.length > 0 ? 'the message is in the list' : 'no message was sent' });
  if (kind === 'choose') return treeOf(text).find((l) => (/^Step: (?:click|type).*$/mu.exec(text)?.[0].includes('Send') === true ? l.name === 'Send now' : l.role === 'textbox'))?.ref ?? 'none';
  return JSON.stringify(planFor(text, how));
};

execFileSync(process.execPath, ['scripts/extension.mjs'], { stdio: 'ignore' });
const binary = await findChrome();
if (binary === null) throw new Error('no Chrome here');
let cfg: Config = { ...DEFAULT_CONFIG, browser: { ...DEFAULT_CONFIG.browser, always: 'own' } };
const save = (patch: Partial<Config>): Promise<void> => { cfg = { ...cfg, ...patch }; return Promise.resolve(); };
const own = createOwnChrome({ binary: () => Promise.resolve(binary), profile: mkdtempSync(join(homedir(), '.goal-')), log: () => undefined, changed: () => undefined });
const backends = startBackends({ extension: () => null, own, door: null, config: () => cfg, save });
const up = await chromeStarted(() => own.up({ headless: true, args: ['--host-resolver-rules=MAP chat.test 127.0.0.1'] }), console.log);
if (!up.ok) throw new Error(up.error);

const table: string[] = [];
for (const s of SCENARIOS) {
  sent = [];
  const began = Date.now(), at = (): string => `${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s`;
  const count = { plan: 0, verify: 0, choose: 0, late: 0, extra: 0, cards: 0, calls: 0 };
  let pageMs = 0, sentAt = '';
  const say = (line: string): void => { console.log(`${at()}  ${line}`); };
  console.log(`\n===== ${s.name} · ${String(answerMs / 1000)} s per answer`);
  const link = backends.for({ choose: null, profile: () => 'full-auto' });
  const told: Backend = { ...link, ask: async (call, o) => {
    const from = Date.now(), answer = await link.ask(call, o), ms = Date.now() - from;
    count.calls += 1; pageMs += ms;
    if (sent.length > 0 && sentAt === '') sentAt = at().trim();
    if (ms > 150 || call.type === 'run') say(`page ${call.type} ${String(ms)} ms${call.type === 'run' ? ` [${call.steps.map((x) => (x.step === 'wait' ? `wait ${x.signal}` : x.step)).join(', ')}]${answer.ok && answer.value.of === 'run' && answer.value.error !== '' ? ` -> ${answer.value.error}` : ''}` : ''}`);
    return answer;
  } };
  const drive = workerDrive();
  const goals = goalsOn({
    link: () => told, caller: `timed-${s.name}`, mode: 'browse', zoom: null, looks: null, sites: null, workflows: null,
    flows: { get: () => null, onSite: () => [], everywhere: () => [], put: () => 1, ran: () => undefined, drop: () => undefined, module: () => undefined },
    once: drive.once, cheap: drive.once, profile: () => 'full-auto', memory: () => [], question: () => Promise.resolve(''), spent: () => 0,
    card: async (req) => { count.cards += 1; say(`card: ${req.what.slice(0, 120)}`); await sleep(s.cardMs ?? 0); say('card answered: allow'); return 'allowed'; },
    log: say,
  });
  const words = (reply: ReturnType<typeof goalToolReply>): string => reply.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
  /** A CLI's one turn: each request read and answered after `answerMs`, a refused answer followed by a look at what waits. */
  const turn = async (input: string): Promise<{ readonly ok: true; readonly value: undefined }> => {
    for (let text = input; ;) {
      const decision = /decision "(\d+)"/u.exec(text)?.[1];
      if (decision === undefined) { say('the worker ends its turn'); return { ok: true, value: undefined }; }
      const kind = kindOf(text);
      count[kind] += 1;
      say(`model asked: ${kind} (${String(text.length)} characters)`);
      const answer = answerFor(text, s.plan);
      await sleep(answerMs);
      let reply = await drive.answer(decision, answer);
      if (words(reply).includes('no longer waiting')) {
        count.late += 1; count.extra += 1;
        say(`the answer to ${kind} came too late; the worker asks what waits now`);
        await sleep(answerMs);
        reply = drive.pending();
      }
      text = words(reply);
    }
  };
  const ended = await driveInSession(drive, () => goals.do(`Send the message "${WORDS}" in the general channel`, `${site}${s.path}`), turn);
  const outcome = ended.ok ? ended.value : ended, line = outcome.ok ? outcome.value.line : `failed: ${outcome.error}`, total = (Date.now() - began) / 1000;
  const turns = count.plan + count.verify + count.choose + count.extra;
  say(line);
  table.push([s.name, `${total.toFixed(1)} s`, `${String(turns)} (${String(count.plan)} plan, ${String(count.verify)} verify, ${String(count.choose)} choose, ${String(count.extra)} after a late answer)`, `${(pageMs / 1000).toFixed(1)} s`, String(count.calls), String(count.cards), sentAt === '' ? 'never' : `${sentAt} x${String(sent.length)}`, outcome.ok && outcome.value.done ? 'done' : 'NOT DONE'].join(' | '));
}
console.log(`\nTABLE at ${String(answerMs / 1000)} s per answer\nscenario | total | model requests | in page calls | calls | cards | message seen sent by | result\n${table.join('\n')}`);
await own.stop();
server.closeAllConnections();
server.close();
process.exit(0);
