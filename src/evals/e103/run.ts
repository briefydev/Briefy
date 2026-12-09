// E103 — the side-panel front (T10). The panel in the user's Chrome is a client of the daemon like any other:
// gated on a real daemon on its own socket, the real extension in a throwaway Chrome, and the panel page driven
// as a person drives it. A card the daemon raises is drawn with its answers, and the button pressed lands as
// `question.answered` on the daemon's bus inside 300 ms; a line typed in the panel is a turn, and the front's
// reply streams back into it — as does a turn typed anywhere else; "this tab" names the page beside the panel
// — its URL, the words selected, the element right-clicked — and the next turn's state carries it, proved by a
// model that answers with what it was told (a local server stubbed at its own door, the front on it); and the
// daemon going away and coming back leaves the scrollback where it was, the panel reconnected on its own, a
// card raised after answered from it — and a panel closed and opened again shows the same lines.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { bodyOf } from '../../browser/channel.js';
import type { Stamped } from '../../core/events.js';
import { attempt } from '../../core/result.js';
import { sleep } from '../../core/time.js';
import { NO_AUTH } from '../scripted.js';
import { connect } from '../../ui/client.js';
import { tempRepo } from '../../workers/fixture.js';
import { listening, serveApp, type Fixture } from '../app-fixture.js';
import { closePage, evaluate, openPage, type Chrome, type Page } from '../browser-fixture.js';
import { attachWorker, onStand, untilMs, type Stand } from '../browser-stand.js';
import { standListening, type Listening, type Stood } from '../daemon-fixture.js';
import { all, held, OK_COLUMN, runEval, write, type Checks } from '../kit.js';
import { fixturePage } from '../list-app.js';

const CASE_COUNT = 5;
/** The spec's own budget: a card answered in the panel lands on the bus inside this. */
const ANSWER_WITHIN_MS = 300;
/** A reply, a chip, a reconnect: what a loopback wire and a page's script take, with room. */
const SHOWN_WITHIN_MS = 5000;
const RECONNECT_WITHIN_MS = 8000;
const POLL_MS = 50;
const OK = 200;
const NOT_FOUND = 404;
const MODEL = 'echo';
const NO_TAB_SAID = 'no tab named';
const QUESTION = 'Land the branch on main?';
const OPTIONS = ['land it', 'not yet'] as const;
const PAGE_TITLE = 'Billing — fixture';
const SELECTED = 'Invoices are sent monthly.';

type Case = Checks & { readonly ok: boolean };
/** What every case stands on: the daemon on its socket and its bus, the model stub and what it was told, the
 *  page beside the panel, and the panel page itself. */
type F = { readonly stood: Stood; readonly socket: Listening; readonly stub: Server; readonly told: string[]; readonly app: Fixture; readonly pages: { panel: Page | null }; readonly seen: Stamped[]; readonly close: () => Promise<void> };

/** The socket the panel's seat connects to: set once the daemon listens, read when a panel says hello. */
let socketPath = '';

/** A model that answers with what the state told it: the tab's lines when there are any, else that there were
 *  none — the local server stubbed at its own two doors, so the front runs on it as it would on a real one. */
const echoOf = (body: string): string => {
  const said = ['this tab: ', 'selected on it: ', 'the element pointed at: '].map((head) => body.split('\n').find((l) => l.startsWith(head)) ?? '').filter((l) => l !== '');
  return said.length === 0 ? NO_TAB_SAID : said.join(' · ');
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
/** The last user message in a Responses request: the state and the line, as the front sent them. */
const userContent = (raw: string): string => {
  const body = attempt((): unknown => JSON.parse(raw));
  const input: unknown[] = body.ok && isRecord(body.value) && Array.isArray(body.value['input']) ? body.value['input'] : [];
  const user: unknown = input.findLast((m) => isRecord(m) && m['role'] === 'user');
  return isRecord(user) && typeof user['content'] === 'string' ? user['content'] : '';
};
const sse = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const stubModel = async (told: string[]): Promise<{ readonly server: Server; readonly port: number }> => {
  const server = createServer((req: IncomingMessage, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(OK, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [{ name: MODEL }] }));
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(NOT_FOUND).end();
      return;
    }
    void bodyOf(req, Number.MAX_SAFE_INTEGER).then((raw) => {
      const text = userContent(raw);
      told.push(text);
      const reply = echoOf(text);
      res.writeHead(OK, { 'content-type': 'text/event-stream' });
      res.write(sse('response.output_text.delta', { delta: reply }));
      res.end(sse('response.completed', { response: { usage: { input_tokens: 1, output_tokens: 1, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } }, output: [] } }));
    });
  });
  return { server, port: await listening(server) };
};

const PANEL_HTML = (id: string): string => `chrome-extension://${id}/panel.html`;
const billing = fixturePage(PAGE_TITLE, `<main><h1>Billing</h1><p id="p">${SELECTED}</p><button type="button" id="save">Save</button></main>`);

const serve = async (): Promise<F> => {
  const told: string[] = [];
  const stub = await stubModel(told);
  process.env['OLLAMA_HOST'] = `127.0.0.1:${String(stub.port)}`;
  const { stood, socket } = await standListening(await tempRepo(), { auth: { ...NO_AUTH, ollama: true, ollamaModels: [MODEL] }, preferred: `ollama:${MODEL}` }, 'e103-');
  socketPath = socket.path;
  const seen: Stamped[] = [];
  stood.shared.bus.subscribe((e) => {
    seen.push(e);
  });
  const app = await serveApp({ routes: { '/billing': billing } });
  return {
    stood,
    socket,
    stub: stub.server,
    told,
    app,
    pages: { panel: null },
    seen,
    close: async () => {
      await app.close();
      await socket.close();
      await stood.close();
      await new Promise<void>((r) => stub.server.close(() => { r(); }));
    },
  };
};

/** The panel page read as a person reads it. */
const read = async (chrome: Chrome, page: Page, expression: string): Promise<string> => {
  const v = await evaluate(chrome, page, expression);
  return typeof v === 'string' ? v : JSON.stringify(v ?? null);
};
const linkOf = (chrome: Chrome, page: Page): Promise<string> => read(chrome, page, "document.querySelector('#link').textContent");
const linesOf = (chrome: Chrome, page: Page): Promise<string> => read(chrome, page, "[...document.querySelectorAll('.line')].map((l) => l.firstChild?.textContent ?? '').join('\\n')");
const lineCount = async (chrome: Chrome, page: Page): Promise<number> => Number(await read(chrome, page, "document.querySelectorAll('.line').length"));
const chipOf = (chrome: Chrome, page: Page): Promise<string> => read(chrome, page, "document.querySelector('#chip').hidden ? '' : document.querySelector('#chip .what').textContent");
/** The panel page, opened once — in a tab, since a side panel cannot be opened over the DevTools wire; the same
 *  document, the same script, the same socket. */
const panel = async (chrome: Chrome, f: F): Promise<Page> => {
  f.pages.panel ??= await openPage(chrome, PANEL_HTML(chrome.extensionId));
  return f.pages.panel;
};
/** The panel polled until its lines say `needle`. */
const poll = async (chrome: Chrome, page: Page, needle: string, ms = SHOWN_WITHIN_MS): Promise<boolean> => (await untilMs(async () => (await linesOf(chrome, page)).includes(needle), ms)) !== null;
/** The reply to `line`: the needle drawn after the line's last echo, not anywhere in the scrollback. An earlier
 *  turn's same words were read as this one's while its model had not yet been asked (red 1 run in 3, 2026-09-26). */
const replied = async (chrome: Chrome, page: Page, line: string, needle: string): Promise<boolean> =>
  (await untilMs(async () => {
    const lines = await linesOf(chrome, page);
    const at = lines.lastIndexOf(line);
    return at >= 0 && lines.slice(at + line.length).includes(needle);
  }, SHOWN_WITHIN_MS)) !== null;
const untilLink = (chrome: Chrome, page: Page, word: string, ms: number): Promise<number | null> => untilMs(async () => (await linkOf(chrome, page)) === word, ms);
const typed = (chrome: Chrome, page: Page, line: string): Promise<unknown> =>
  evaluate(chrome, page, `(() => { const i = document.querySelector('#input'); i.value = ${JSON.stringify(line)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);

/** A card raised by the daemon, answered from the panel: drawn with its answers, the press on the bus inside
 *  the budget, the asker's promise resolved with it, the card marked taken. */
const cardCase = async (chrome: Chrome, f: F, page: Page): Promise<readonly (readonly [string, boolean])[]> => {
  const before = f.seen.length;
  const answer = asked(f)();
  const drawn = await poll(chrome, page, QUESTION);
  const buttons = await read(chrome, page, "[...[...document.querySelectorAll('.line.card')].at(-1).querySelectorAll('button')].map((b) => b.textContent).join('|')");
  const t0 = Date.now();
  await evaluate(chrome, page, "[...document.querySelectorAll('.line.card')].at(-1).querySelector('button').click()");
  const landed = await untilMs(() => f.seen.slice(before).some((e) => e.type === 'question.answered'), SHOWN_WITHIN_MS);
  const took = landed === null ? null : Date.now() - t0;
  const answered = await answer;
  let taken = '';
  await untilMs(async () => {
    taken = await read(chrome, page, "[...document.querySelectorAll('.line.card')].at(-1).querySelector('.taken')?.textContent ?? ''");
    return taken !== '';
  }, SHOWN_WITHIN_MS);
  const disabled = await read(chrome, page, "[...[...document.querySelectorAll('.line.card')].at(-1).querySelectorAll('button')].every((b) => b.disabled)");
  write(`  card: drawn, pressed, on the bus ${String(took ?? '—')} ms after the press`);
  return [
    [`the card is drawn with its answers as buttons: ${buttons}`, all([drawn, buttons === OPTIONS.join('|')])],
    [`the press lands as question.answered on the bus in ${String(took ?? '—')} ms (≤ ${String(ANSWER_WITHIN_MS)})`, took !== null && took <= ANSWER_WITHIN_MS],
    [`the asker heard it: ${answered}`, answered === OPTIONS[0]],
    [`the card says what was taken (${taken}) and its buttons are off`, all([taken === `→ ${OPTIONS[0]}`, disabled === 'true'])],
  ];
};
const asked = (f: F): (() => Promise<string>) => () => f.stood.repos.all()[0]?.asker.ask(QUESTION, [...OPTIONS]) ?? Promise.resolve('no attachment');

const card = async (_s: Stand, chrome: Chrome, f: F): Promise<Case> => {
  const page = await panel(chrome, f);
  const connected = await untilLink(chrome, page, 'connected', SHOWN_WITHIN_MS);
  write(`  panel: connected ${String(connected ?? '—')} ms after it opened`);
  return held([[`the panel connected to the front door in ${String(connected ?? '—')} ms`, connected !== null], ...(await cardCase(chrome, f, page))]);
};

/** A turn's error said on the bus since `from`. A reply streamed before it still reads as the model's in the panel
 *  (2026-09-26: every turn threw on a usage naming no model, and the case passed). */
const NO_ERROR = 'none';
const errorSince = (f: F, from: number): string => {
  const e = f.seen.slice(from).find((x) => x.type === 'turn.error');
  return e?.type === 'turn.error' ? e.message : NO_ERROR;
};

/** A line typed in the panel is a turn; the front's reply streams back into it; a turn typed anywhere else is
 *  drawn too, with its reply. */
const LINE = 'what does this page say?';
const reply = async (_s: Stand, chrome: Chrome, f: F): Promise<Case> => {
  const page = await panel(chrome, f);
  const before = f.seen.length;
  const toldBefore = f.told.length;
  await typed(chrome, page, LINE);
  const echoed = await replied(chrome, page, LINE, NO_TAB_SAID);
  const turn = f.seen.slice(before).find((e) => e.type === 'turn.started');
  const lines = await linesOf(chrome, page);
  const ran = await f.stood.repos.all()[0]?.front.run('/browser');
  const said = (ran?.ok === true ? ran.value.text : '').split('\n')[0] ?? '';
  const elsewhere = await poll(chrome, page, said === '' ? '—' : said);
  const input = turn?.type === 'turn.started' ? turn.input : 'no turn';
  const drawn = (await linesOf(chrome, page)).includes('/browser');
  const broke = errorSince(f, before);
  return held([
    [`the line typed is a turn on the daemon: ${input}`, input === LINE],
    [`the turn ends with no error: ${broke}`, broke === NO_ERROR],
    ['the model was asked once, with no tab in its state', all([f.told.length === toldBefore + 1, !(f.told.at(-1) ?? '').includes('this tab:')])],
    [`the line and the reply are in the panel: ${lines.split('\n').at(-1) ?? ''}`, all([echoed, lines.includes(LINE)])],
    [`a turn typed elsewhere is drawn with its reply: ${said}`, all([elsewhere, drawn])],
  ]);
};

/** "This tab": the page beside the panel, the words selected on it, the element right-clicked — in the chip,
 *  and in the next turn's state, as the model repeats it; let go, and the turn after carries nothing. */
const thisTab = async (_s: Stand, chrome: Chrome, f: F): Promise<Case> => {
  const panelPage = await panel(chrome, f);
  const url = `${f.app.origin}/billing`;
  const page = await openPage(chrome, url);
  await sleep(POLL_MS);
  // The words selected, the button right-clicked, the tab in front: what a person did before pressing "this tab".
  await evaluate(chrome, page, "(() => { document.getSelection().selectAllChildren(document.querySelector('#p')); document.querySelector('#save').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); })()");
  await chrome.cdp.call('Target.activateTarget', { targetId: page.targetId });
  await evaluate(chrome, panelPage, "document.querySelector('#tab').click()");
  let chip = '';
  await untilMs(async () => {
    chip = await chipOf(chrome, panelPage);
    return chip.includes(SELECTED);
  }, SHOWN_WITHIN_MS);
  await typed(chrome, panelPage, 'and now?');
  const echoed = await poll(chrome, panelPage, `this tab: ${url}`);
  const told = f.told.at(-1) ?? '';
  const reply = (await linesOf(chrome, panelPage)).split('\n').at(-1) ?? '';
  write(`  this tab: ${chip}`);
  write(`  the model heard: ${reply}`);
  await evaluate(chrome, panelPage, "document.querySelector('#drop').click()");
  // Waited for, not slept through (T23 row 1): this one read sat on a fixed 50 ms where every other read in
  // this file waits for its condition, and under bun the panel was sometimes a beat behind it — red 3 runs in
  // 6, green on node every time. The claim is "letting go removes the chip", which is what this now asks;
  // "within 50 ms" was never promised by anything.
  await untilMs(async () => (await chipOf(chrome, panelPage)) === '', SHOWN_WITHIN_MS);
  const chipAfter = await chipOf(chrome, panelPage);
  await typed(chrome, panelPage, 'and without it?');
  const none = await replied(chrome, panelPage, 'and without it?', NO_TAB_SAID);
  await closePage(chrome, page);
  return held([
    [`the chip names the page, the element and the words: ${chip}`, all([chip.startsWith('this tab: Billing'), chip.includes('button “Save”'), chip.includes(`“${SELECTED}”`)])],
    [`the next turn's state carries the tab's url and the selection: ${reply}`, all([echoed, told.includes(`this tab: ${url} — “${PAGE_TITLE}”`), told.includes(`selected on it: “${SELECTED}”`), told.includes('the element pointed at: button “Save” [e')])],
    ['let go, the chip is gone and the turn after carries nothing', all([chipAfter === '', none, !(f.told.at(-1) ?? '').includes('this tab:')])],
  ]);
};

/** The worker's two ways in (T10): the toolbar button set to open the panel, and the right-click menu registered
 *  — asked of the worker itself, since neither a toolbar nor a menu can be pressed over the DevTools wire. */
const waysIn = async (_s: Stand, chrome: Chrome): Promise<Case> => {
  const worker = await attachWorker(chrome);
  if (worker === null) return held([['the extension\'s worker is there to ask', false]]);
  const behaviour = await read(chrome, worker, 'chrome.sidePanel.getPanelBehavior()');
  const menu = await read(chrome, worker, "chrome.contextMenus.update('briefy-ask', { title: 'Ask Briefy about this' }).then(() => 'registered', (e) => String(e))");
  const options = await read(chrome, worker, 'chrome.sidePanel.getOptions({})');
  return held([
    [`the toolbar button opens the panel: ${behaviour}`, behaviour === '{"openPanelOnActionClick":true}'],
    [`the right-click menu is registered: ${menu}`, menu === 'registered'],
    [`the panel is the extension's page: ${options}`, options.includes('"path":"panel.html"') && options.includes('"enabled":true')],
  ]);
};

/** The daemon's door goes away and comes back: the scrollback stays, the panel reconnects by itself, a card
 *  raised after is answered from it; and a panel closed and opened again shows the same lines. */
const restart = async (s: Stand, chrome: Chrome, f: F): Promise<Case> => {
  const page = await panel(chrome, f);
  const before = await lineCount(chrome, page);
  await s.restart();
  const down = await untilLink(chrome, page, 'disconnected — reconnecting', SHOWN_WITHIN_MS);
  const up = await untilLink(chrome, page, 'connected', RECONNECT_WITHIN_MS);
  const worker = await untilMs(() => s.link().status().state === 'connected', RECONNECT_WITHIN_MS);
  const after = await lineCount(chrome, page);
  write(`  restart: the panel saw the door go ${String(down ?? '—')} ms on, back ${String(up ?? '—')} ms on; the worker back ${String(worker ?? '—')} ms on`);
  const answered = await cardCase(chrome, f, page);
  const kept = await lineCount(chrome, page);
  await sleep(POLL_MS);
  await closePage(chrome, page);
  f.pages.panel = null;
  const again = await panel(chrome, f);
  const back = await untilLink(chrome, again, 'connected', SHOWN_WITHIN_MS);
  const reopened = await lineCount(chrome, again);
  return held([
    [`the panel saw the door go (${String(down ?? '—')} ms) and came back on its own in ${String(up ?? '—')} ms; the worker too (${String(worker ?? '—')} ms)`, all([down !== null, up !== null, worker !== null])],
    [`the scrollback is where it was: ${String(before)} lines before, ${String(after)} after`, before === after && before > 0],
    ...answered,
    [`closed and opened again, the panel shows the same lines (${String(reopened)} of ${String(kept)}) and connects (${String(back ?? '—')} ms)`, all([reopened === kept, back !== null])],
  ]);
};

await runEval<Checks>({
  id: 'e103',
  casesPath: 'src/evals/sets/e103.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a card answered in the panel lands as question.answered on the bus within 300 ms · the front\'s reply appears in the panel · "this tab" puts the tab\'s url and the selection in the next turn\'s state · the panel survives a daemon restart with its scrollback',
  run: () =>
    onStand(
      'e103',
      serve,
      (s, chrome, f) => [
        ['e103-card', () => card(s, chrome, f)],
        ['e103-reply', () => reply(s, chrome, f)],
        ['e103-this-tab', () => thisTab(s, chrome, f)],
        ['e103-ways-in', () => waysIn(s, chrome)],
        ['e103-restart', () => restart(s, chrome, f)],
      ],
      { front: () => connect(socketPath) },
    ),
});
