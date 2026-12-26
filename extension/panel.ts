// The side panel (T10): the front beside the page. A relay client like the phone's — it holds one WebSocket to
// the daemon's front door (`DOORS.front`, the port and token the worker kept), proved both ways without sending
// the token (`handshake.ts`), says hello, and from then
// on speaks in the shapes `src/browser/protocol.ts` gives the panel: a line typed is a `turn`, a card's button
// an `answer`, "this tab" a `context`; and hears lines, cards, the reply as it streams and the board as rows.
// The daemon's half (`src/clients/panel.ts`) seats it among the daemon's clients, so what it hears is what the
// cockpit hears. The socket is the panel's own — a page, not the worker, so it lives as long as the panel is
// open — and comes back by itself when the daemon goes away, with backoff; the lines stay (`panel-lines.ts`).
// "This tab" is the worker's to find (`context.ts`) and the session's storage to keep: the chip draws from
// there, and the daemon is told whenever it changes.
import type { FromPanel, ToPanel } from '../src/browser/protocol.js';
import type { Named } from './context.js';
import { isRecord, must } from './page.js';
import { drawBoard } from './panel-board.js';
import { installLines, type Line } from './panel-lines.js';
import { showLink } from './panel-link.js';
import { openDoor } from './handshake.js';

const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
const DOUBLE = 2;
const NO_TAB = -1;

const chip = must('chip');
const what = chip.querySelector<HTMLElement>('.what');
const input = must('input');
const form = must('ask');

const isNamed = (v: unknown): v is Named => isRecord(v) && typeof v['tabId'] === 'number' && isRecord(v['context']) && typeof v['context']['url'] === 'string';

let socket: WebSocket | null = null;
/** The socket whose door proved it is the daemon's (security pass 2026-09-25): no line typed and no "this tab" goes
 *  out on any other. */
let trusted: WebSocket | null = null;
let backoffMs = BACKOFF_MIN_MS;
let retry: ReturnType<typeof setTimeout> | null = null;
let named: Named | null = null;
/** Why the daemon turned this session away, kept past the close that follows it; '' while it has not. */
let refused = '';

const ready = (): boolean => socket !== null && socket === trusted && socket.readyState === WebSocket.OPEN;
const send = (m: FromPanel): void => {
  if (ready()) socket?.send(JSON.stringify(m));
};
const lines = installLines({
  onAnswer: (questionId, answer) => { send({ type: 'answer', questionId, answer }); },
});

const str = (p: Record<string, unknown>, key: string): string => (typeof p[key] === 'string' ? p[key] : '');
const isRow = (v: unknown): v is { id: string; state: string; brief: string } => isRecord(v) && typeof v['id'] === 'string' && typeof v['state'] === 'string' && typeof v['brief'] === 'string';
const isShare = (v: unknown): v is { shown: number; total: number } => isRecord(v) && typeof v['shown'] === 'number' && typeof v['total'] === 'number';
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Each message off the wire read field by field: the shapes are the contract's, but the panel cannot import a
 *  parser (zod has no place in an extension page), so it reads what it needs and takes nothing else. */
const READ: Readonly<Record<string, (p: Record<string, unknown>) => ToPanel | null>> = {
  line: (p) => ({ type: 'line', text: str(p, 'text'), ...(Array.isArray(p['options']) ? { options: strings(p['options']) } : {}), ...(typeof p['questionId'] === 'string' ? { questionId: p['questionId'] } : {}) }),
  answered: (p) => (typeof p['questionId'] === 'string' && typeof p['answer'] === 'string' ? { type: 'answered', questionId: p['questionId'], answer: p['answer'] } : null),
  turn: (p) => (typeof p['input'] === 'string' ? { type: 'turn', turnId: str(p, 'turnId'), kind: str(p, 'kind'), input: p['input'] } : null),
  delta: (p) => ({ type: 'delta', turnId: str(p, 'turnId'), text: str(p, 'text') }),
  done: (p) => ({ type: 'done', turnId: str(p, 'turnId') }),
  rows: (p) => (Array.isArray(p['rows']) ? { type: 'rows', rows: p['rows'].filter(isRow), ...(isShare(p['finished']) ? { finished: p['finished'] } : {}) } : null),
  error: (p) => ({ type: 'error', code: str(p, 'code'), text: str(p, 'text') }),
};

const messageOf = (raw: unknown): ToPanel | null => {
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

/** A card asked again — the daemon says what waits on every hello — is the card already drawn. */
const card = (m: Extract<ToPanel, { type: 'line' }>): void => {
  if (m.questionId === undefined && m.text.startsWith(FAILED)) endReplies();
  const known = m.questionId === undefined ? null : lines.card(m.questionId);
  if (known !== null && known.taken === undefined) return;
  const line: Line = { who: 'daemon', text: m.text, ...(m.questionId === undefined ? {} : { questionId: m.questionId, options: m.options ?? [] }) };
  lines.push(line);
};

/** A card taken — here or anywhere — keeps its buttons off and says what was taken. */
const taken = (questionId: string, answer: string): void => {
  const c = lines.card(questionId);
  if (c === null) return;
  c.taken = answer;
  lines.redraw(c);
};
/** Replies ended without their own `done`, by turn: one that was not over after all goes on where it stopped. */
const ended = new Map<string, Line>();
const endReplies = (): void => {
  for (const reply of lines.closeAll()) if (reply.turnId !== undefined) ended.set(reply.turnId, reply);
};
/** How the daemon opens the line of a turn that failed (`src/clients/outbound.ts`): the wire sends no `done` for one and
 *  names no turn. The same words can open the line of an answer that did not go through, while a turn runs. */
const FAILED = 'error: ';

/** The reply as it streams: appended while open, closed on done. */
const replied = (turnId: string, delta: string | null): void => {
  const again = ended.get(turnId);
  ended.delete(turnId);
  const reply = lines.openReply(turnId) ?? (delta === null ? null : again ?? null);
  if (reply === null) return;
  reply.open = delta !== null;
  reply.text += delta ?? '';
  lines.redraw(reply);
};
/** A turn begun: its line, whoever's it is, and its reply. */
const begun = (m: Extract<ToPanel, { type: 'turn' }>): void => {
  endReplies();
  if (m.input !== '') lines.push({ who: m.kind === 'event' ? 'daemon' : 'you', text: m.input });
  lines.push({ who: 'briefy', text: '', turnId: m.turnId, open: true });
};

const hear = (m: ToPanel): void => {
  if (m.type === 'line') card(m);
  else if (m.type === 'answered') taken(m.questionId, m.answer);
  else if (m.type === 'turn') begun(m);
  else if (m.type === 'delta') replied(m.turnId, m.text);
  else if (m.type === 'done') replied(m.turnId, null);
  else if (m.type === 'rows') drawBoard(m, (rows) => { send({ type: 'finished', rows }); });
  else {
    refused = m.text;
    showLink('refused', refused);
  }
};

const schedule = (): void => {
  if (retry !== null) return;
  retry = setTimeout(() => {
    retry = null;
    void connect();
  }, backoffMs);
  backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs * DOUBLE);
};

/** The daemon's key the worker kept from the browser's host, or null on a Chrome the host never answered. */
const paired = async (): Promise<{ readonly port: number; readonly token: string } | null> => {
  const got: unknown = await chrome.storage.local.get(['port', 'token']);
  if (!isRecord(got)) return null;
  const port = got['port'];
  const token = got['token'];
  return typeof port === 'number' && typeof token === 'string' && token !== '' ? { port, token } : null;
};

const connect = async (): Promise<void> => {
  if (socket !== null) return;
  const p = await paired();
  if (p === null) {
    showLink('unpaired');
    return;
  }
  const { ws, proof } = openDoor('/front', p);
  socket = ws;
  void proof.then((mine) => {
    if (mine === null || socket !== ws) return;
    trusted = ws;
    backoffMs = BACKOFF_MIN_MS;
    ws.onmessage = (e) => {
      const m = messageOf(e.data);
      if (m !== null) hear(m);
    };
    send({ type: 'hello', proof: mine });
    if (named !== null) send({ type: 'context', tabId: named.tabId, context: named.context });
    refused = '';
    showLink('connected');
  });
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    // What was said while the socket was down is not sent again, so no reply goes on past it.
    lines.closeAll();
    ended.clear();
    showLink(refused === '' ? 'away' : 'refused', refused);
    schedule();
  };
  ws.onerror = () => {
    ws.close();
  };
};

/** The chip: which tab, and what on it. Nothing named, no chip. */
const drawChip = (): void => {
  chip.hidden = named === null;
  if (named === null || what === null) return;
  const c = named.context;
  what.replaceChildren();
  const b = document.createElement('b');
  b.textContent = c.title === '' ? c.url : c.title;
  what.append('This tab: ', b);
  if (c.ref !== null) what.append(` · ${c.ref.role} “${c.ref.name}”`);
  if (c.selection !== '') what.append(` · “${c.selection}”`);
};
const nameTab = (v: unknown): void => {
  named = isNamed(v) ? v : null;
  drawChip();
  send({ type: 'context', tabId: named?.tabId ?? NO_TAB, context: named?.context ?? null });
};

/** The composer's words, and the copy of them that gives the field its height (`panel.css`). */
const fitField = (): void => {
  if (input instanceof HTMLTextAreaElement && input.parentElement !== null) input.parentElement.dataset['words'] = input.value;
};
input.addEventListener('input', fitField);

const submit = (): void => {
  const text = input instanceof HTMLTextAreaElement ? input.value.trim() : '';
  if (text === '' || !ready()) return;
  send({ type: 'turn', input: text });
  if (input instanceof HTMLTextAreaElement) input.value = '';
  fitField();
};

form.addEventListener('submit', (e) => {
  e.preventDefault();
  submit();
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submit();
  }
});
/** A starting line goes into the composer, under what is written there already, and is sent by nobody but the user. */
for (const start of document.querySelectorAll<HTMLElement>('[data-start]')) {
  start.addEventListener('click', () => {
    if (!(input instanceof HTMLTextAreaElement)) return;
    input.value = [input.value.trim(), start.dataset['start'] ?? ''].filter((l) => l !== '').join('\n');
    fitField();
    input.focus();
  });
}
must('tab').addEventListener('click', () => {
  void chrome.runtime.sendMessage({ type: 'this-tab' });
});
must('drop').addEventListener('click', () => {
  void chrome.storage.session.set({ context: null });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && 'context' in changes) nameTab(changes['context'].newValue);
  if (area === 'local' && ('token' in changes || 'port' in changes)) {
    const old = socket;
    socket = null;
    old?.close();
    showLink('connecting');
    backoffMs = BACKOFF_MIN_MS;
    void connect();
  }
});
void lines
  .restore()
  .then(async () => chrome.storage.session.get('context'))
  .then((got: unknown) => {
    named = isRecord(got) && isNamed(got['context']) ? got['context'] : null;
    drawChip();
    return connect();
  });
