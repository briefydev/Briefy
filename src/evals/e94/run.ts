// E94 — the front that anticipates (T19, tasks 2026-09-17). Every row of the spec gated through **the frame the
// client actually drew** (E77's rule), on E77's own stand: the first token is on screen inside the budget and
// the status row stands over the composer while the front works; a reply with findings ends on a chip whose
// key runs its line; `@` offers the worker's touched file first; `/` previews every row and ranks a repeated
// command first; a line typed mid-turn is queued, said on the status row, and sent when the turn ends; a card grows
// out of the composer in the tray, its rim amber (2026-10-14), its key lands on the wire inside one frame, a refusal
// leaves a red row; the answer folds to
// its first line behind `why ▸` and a press opens it; a goal's estimate stands against its spend; a code block's
// caption copies its lines and a task id selects the task; and a multi-line draft echoes a key inside a frame.
import { boot, click, colourAt, DECIMALS, ESCAPE, feed, NS_PER_MS, PRESSES, reported, samplesOf, SETTLE_MS, SIDEBAR, stamper, timedInputs, withCrew, type Booted, type Check } from '../e77/stand.js';
import { allPass, OK_COLUMN, ratio, runEval } from '../kit.js';
import { sleep } from '../../core/time.js';
import type { Stamped } from '../../core/events.js';
import { UI } from '../../core/budgets.js';

type Metrics = { readonly checks: number; readonly clean: number; readonly firstTokenMs: number; readonly echoMs: number };

/** Every case in the set, and room for one more before anyone has to remember to raise it. */
const CASE_LIMIT = 14;
/** The stand's first crew row (`boardRow(0)`), which the cockpit opens on. */
const TASK = '1';
const WORKER = 'w-1';
/** The spec's own budget for the first token on screen after the model's first byte. */
const FIRST_TOKEN_MS = 300;
/** The clay theme's fail ink (`palettes.ts`): what a refused row wears. */
const FAIL = '#ff6b6b';
const ACCENT = '#d97757';
/** The dock dragged tall enough to hold a card and an open answer whole, as the daemon keeps it (T20). */
const TALL_DOCK = 24;
/** How many rows a multi-line draft is given before a key's echo is timed. */
const DRAFT_LINES = 3;
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const ESC = String.fromCharCode(ESCAPE);

/** Past the stand's own tail and E93's own events, so no event of ours is one the client has already seen. */
const SEQ_FROM = 2000;
const stamp = stamper(SEQ_FROM);
const started = (turnId: string, input: string): Stamped => ({ type: 'turn.started', turnId, kind: 'chat', input, ...stamp() });
const delta = (turnId: string, text: string): Stamped => ({ type: 'turn.delta', turnId, text, ...stamp() });
const done = (turnId: string): Stamped => ({ type: 'turn.done', turnId, usage: NO_USAGE, ttftMs: 1, totalMs: 1, ...stamp() });
/** A whole reply, settled: what a chip, a fold or a link is read off. */
const replied = (stand: Booted, turnId: string, text: string): void => {
  feed(stand, started(turnId, 'ask'), delta(turnId, text), done(turnId));
};

const frame = (stand: Booted): readonly string[] => stand.app.frame();
const has = (stand: Booted, needle: string): boolean => frame(stand).some((line) => line.includes(needle));
const rowOf = (stand: Booted, needle: string): number => frame(stand).findIndex((line) => line.includes(needle));
const columnOf = (stand: Booted, needle: string): number => frame(stand)[rowOf(stand, needle)]?.indexOf(needle) ?? -1;
/** A press on the dock's row that says `needle` — `row` steps from it, for a caption over the line it captions.
 *  The first press on a pane without the keys only gives it them (`pointing.ts rowPressed`), so it is pressed
 *  once for the keys and once for the row. */
const press = (stand: Booted, needle: string, o: { readonly row?: number } = {}): void => {
  const y = rowOf(stand, needle) + (o.row ?? 0);
  const x = columnOf(stand, needle);
  click(stand, x, y);
  click(stand, x, y);
};
const type = async (stand: Booted, text: string): Promise<void> => {
  stand.term.feed(text);
  stand.app.flush();
  await sleep(SETTLE_MS);
  stand.app.flush();
};
const ran = (stand: Booted, from: number): readonly unknown[] => stand.asked.slice(from).filter((a) => a.method === 'turn.run').map((a) => a.params);

/** Row 1: the status row over the composer the frame the turn starts, and the first token on screen inside the budget. */
const firstTokenCheck = async (): Promise<{ readonly check: Check; readonly ms: number }> => {
  const stand = await boot();
  feed(stand, started('t1', 'why'));
  // The way out is the composer's own hint while Briefy works (the design, 2026-10-22), not the live line's.
  const status = has(stand, 'Thinking…') && has(stand, 'ctrl+c to stop');
  const t0 = process.hrtime.bigint();
  // A word is drawn whole (task row 81): the first token on screen is the first whole word, so the delta carries the
  // start of the next one, as a model's stream does.
  feed(stand, delta('t1', 'Because it'));
  const ms = Number(process.hrtime.bigint() - t0) / NS_PER_MS;
  const shown = has(stand, 'Because');
  stand.app.quit();
  return { ms, check: { id: 'e94-first-token', what: 'the status row stands over the composer the frame the turn starts, and the first token is on screen within 300 ms of arriving', ok: status && shown && ms <= FIRST_TOKEN_MS, detail: `${status ? 'status row' : 'no status row'} · ${shown ? 'token drawn' : 'token missing'} in ${ms.toFixed(DECIMALS)} ms, budget ${String(FIRST_TOKEN_MS)} ms` } };
};

/** Row 2: a reply with findings ends on its decision (the design, 2026-10-22: the question, its options and their
 *  keys), and the key runs the line the option stands for. */
const chipCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  replied(stand, 't1', `review of #${TASK}: 2 findings — both in src/limit.ts`);
  const chip = has(stand, '2 findings. Fix them?') && has(stand, '→ 1. Fix them');
  const before = stand.asked.length;
  await type(stand, 'y');
  const line = JSON.stringify(ran(stand, before));
  stand.app.quit();
  return { id: 'e94-chip-key', what: 'a reply with findings ends on its decision, `2 findings. Fix them?` over `→ 1. Fix them  y`, and `y` runs the line it stands for', ok: chip && line.includes(`fix the 2 findings of #${TASK}`), detail: `${chip ? 'chip drawn' : 'no chip'} · ran ${line}` };
};

/** Row 3: `@` offers the file this worker touched before the repo's. */
const mentionCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  feed(stand, { type: 'task.started', taskId: TASK, workerId: WORKER, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, ...stamp() }, { type: 'worker.tool', id: 'e1', taskId: TASK, workerId: WORKER, name: 'Edit', input: { file_path: 'src/touched.ts', old_string: 'a', new_string: 'b' }, parent: null, ...stamp() });
  await type(stand, '@');
  // The list stands above the composer with the bar on its first row — the touched file, over the change's own
  // files and the repo's (`dialog.ts menuRows`: the bar's row is the one in the accent).
  // The last row that names the file: the worker's own pane names it too, above the dock.
  const touched = frame(stand).findLastIndex((line) => line.includes('src/touched.ts'));
  const x = frame(stand)[touched]?.indexOf('src/touched.ts') ?? -1;
  const first = touched >= 0 && touched < rowOf(stand, 'src/f0.ts') && colourAt(stand.app, { x, y: touched }) === ACCENT;
  stand.app.quit();
  return { id: 'e94-mention-touched', what: '`@` proposes the file this worker touched first', ok: first, detail: touched < 0 ? 'the touched file is not offered' : first ? 'the touched file first, on the bar' : 'offered, but not first' };
};

/** Row 3: `/` says what each command would do now, and puts a command you ran first. */
const menuCheck = async (): Promise<Check> => {
  const stand = await boot();
  // The menu is windowed to the dock's rows, so `/mode` is asked for by name: its row says the dial as it stands.
  await type(stand, '/mo');
  const preview = frame(stand).some((line) => /\/mode .*auto-edits now/u.test(line));
  stand.term.feed(ESC);
  await type(stand, '/');
  // The menu opens with the bar on its first row, and the bar's row is the one in the accent (`dialog.ts menuRows`).
  // The menu's own row is the last to name it: a line already run stands above it as `❯ /status`.
  const first = (): boolean => {
    const y = frame(stand).findLastIndex((line) => line.includes('/status'));
    return y >= 0 && colourAt(stand.app, { x: frame(stand)[y]?.indexOf('/status') ?? -1, y }) === ACCENT;
  };
  const unranked = !first();
  stand.term.feed(ESC);
  await type(stand, '/status\r');
  await type(stand, '/status\r');
  await type(stand, '/');
  const ranked = first();
  stand.app.quit();
  return { id: 'e94-menu-preview-rank', what: '`/` shows a preview per row — `/mode  auto-edits now` — and ranks a repeated command first', ok: preview && unranked && ranked, detail: `${preview ? 'preview' : 'no preview'} · /status ${unranked ? 'not first' : 'first'} before, ${ranked ? 'first' : 'not first'} after two runs` };
};

/** Row 4: a line typed mid-turn is queued, held in the follow-ups box over the composer, and sent when the turn ends. */
const queueCheck = async (): Promise<Check> => {
  const stand = await boot();
  feed(stand, started('t1', 'first'));
  const before = stand.asked.length;
  await type(stand, 'and then this\r');
  const queued = has(stand, 'follow-ups') && has(stand, '○ and then this') && ran(stand, before).length === 0;
  feed(stand, done('t1'));
  await sleep(SETTLE_MS);
  stand.app.flush();
  const sent = JSON.stringify(ran(stand, before));
  stand.app.quit();
  return { id: 'e94-queued-mid-turn', what: 'a message typed mid-turn is queued — `○ and then this` in the follow-ups box — and sent when the turn ends', ok: queued && sent.includes('and then this'), detail: `${queued ? 'queued and said' : 'not queued'} · sent ${sent}` };
};

/** Row 5, as the owner re-drew it on 2026-10-14 (replacing 2026-09-25's centred box): a card grows up out of the
 *  composer — the tray, its rim lit amber for a card that asks, as wide as the composer, the line you answer on under it
 *  in the same glass; its key lands on the wire inside one frame; a refusal is a red row. */
const cardCheck = async (): Promise<Check> => {
  const stand = await withCrew({ sizes: { dock: TALL_DOCK } });
  feed(stand, { type: 'permission.request', requestId: 'r1', taskId: TASK, workerId: WORKER, tool: 'Bash', what: 'run: rm -rf build', blastRadius: 'the worktree', reversible: false, input: { command: 'rm -rf build' }, ...stamp() });
  const drawn = cardDrawn(stand);
  const before = stand.asked.length;
  stand.term.feed('n');
  stand.app.flush();
  const sent = JSON.stringify(stand.asked.slice(before).find((a) => a.method === 'question.answer')?.params ?? null);
  feed(stand, { type: 'question.answered', questionId: 'r1', answer: 'deny', ...stamp() }, { type: 'permission.decision', requestId: 'r1', decision: 'deny', ...stamp() });
  // The refusal is said in the conversation, which a worker tab folds to its strip (2026-09-24): on the Briefy tab.
  click(stand, (frame(stand)[0] ?? '').indexOf('briefy', SIDEBAR.to + 1), 0);
  const red = refusedRow(stand);
  stand.app.quit();
  const ok = drawn.tray && drawn.amber && sent.includes('"deny"') && red;
  return { id: 'e94-card-rows', what: 'a card grows out of the composer in the tray, its rim amber; `n` lands as question.answer inside one frame; the refusal is a row in the fail ink', ok, detail: `${drawn.tray ? 'in the tray on the composer' : 'not in the tray'} · ${drawn.amber ? 'amber rim' : 'rim not amber'} · answered ${sent} · ${red ? 'red row' : 'no red row'}` };
};

/** The refusal's row where the card stood, in the fail ink, with its `refused by you` under it. */
const refusedRow = (stand: Booted): boolean => {
  const denied = rowOf(stand, 'denied · rm -rf build');
  // The row's dot is what wears the fail ink (C2: colour only where something failed); its words stay dim.
  const dot = frame(stand)[denied]?.indexOf('⏺') ?? -1;
  return denied >= 0 && dot >= 0 && colourAt(stand.app, { x: dot, y: denied }) === FAIL && has(stand, 'refused by you');
};

/** Where the card was drawn: its title on the row under the tray's rim, and under the card — in the same glass — the
 *  composer's line, `❯` at the rim's own column, over the glass's foot; and whether the rim wears the amber of a card
 *  that asks (`palettes.ts trayRims`). */
const cardDrawn = (stand: Booted): { readonly tray: boolean; readonly amber: boolean } => {
  const rows = frame(stand);
  const title = rowOf(stand, `#${TASK} is asking`);
  const left = rows[title - 1]?.indexOf('╭──') ?? -1;
  const foot = rows.findIndex((r, i) => i > title && left >= 0 && r[left] === '╰');
  const tray = title > 0 && left >= 0 && foot > title && rows[foot - 1]?.startsWith('│❯', left) === true;
  return { tray, amber: left >= 0 && colourAt(stand.app, { x: left + 1, y: title - 1 }) === ASK_RIM };
};
/** The tray's rim for a card that asks, at truecolor on clay (`palettes.ts trayRims`). */
const ASK_RIM = '#a3833f';

/** Row 6: a settled answer is its first line behind `why ▸`, and a press on that row opens the rest. */
const whyCheck = async (): Promise<Check> => {
  const stand = await boot({ crew: false, sizes: { dock: TALL_DOCK } });
  replied(stand, 't1', 'Because the retry path calls handle() directly.\n\n- upload() wraps the first attempt\n- retry invokes the raw handler');
  const folded = has(stand, 'why ▸') && has(stand, 'Because the retry path') && !has(stand, 'retry invokes the raw handler');
  press(stand, 'why ▸');
  const opened = has(stand, 'why ▾') && has(stand, 'retry invokes the raw handler');
  stand.app.quit();
  return { id: 'e94-why-fold', what: 'a settled answer is one line and `why ▸`; a press on the row opens the rest under it', ok: folded && opened, detail: `${folded ? 'folded to one line' : 'not folded'} · ${opened ? 'opened on click' : 'did not open'}` };
};

/** Row 6: the status row sets a goal's estimate against what its tasks have spent. */
const estimateCheck = async (): Promise<Check> => {
  const stand = await boot();
  feed(stand, { type: 'goal.planned', goalId: 'g1', line: 'move the limiter', tasks: [], estimate: { ms: 600_000, costUsd: 0.51, tokens: 64_000, from: 12 }, note: '', file: '', ...stamp() }, started('t1', 'go'));
  const said = has(stand, 'est 64k · spent 0k');
  stand.app.quit();
  return { id: 'e94-estimate-vs-spent', what: 'while a goal with an estimate runs, the status row says `est 64k · spent 0k`', ok: said, detail: said ? 'estimate against spend' : 'no estimate on the status row' };
};

/** Row 7: a code block's caption copies its lines byte for byte; a task id in a reply selects the task. */
const linksCheck = async (): Promise<Check> => {
  const stand = await withCrew({ sizes: { dock: TALL_DOCK } });
  replied(stand, 't1', '```ts\nconst a = 1\n```');
  const wrote = stand.term.written.length;
  press(stand, 'const a = 1', { row: -1 });
  const copied = /\]52;c;([A-Za-z0-9+/=]+)/u.exec(stand.term.written.slice(wrote).join(''));
  const got = copied === null ? null : Buffer.from(copied[1] ?? '', 'base64').toString('utf8');
  replied(stand, 't2', 'that was #3 by the way');
  press(stand, '#3');
  const selected = frame(stand).some((line) => line.includes('#3') && line.includes('diff'));
  stand.app.quit();
  return { id: 'e94-links', what: 'a press on a code block’s caption copies its lines as OSC 52; a press on `#3` in a reply selects task 3', ok: got === 'const a = 1' && selected, detail: `copied ${JSON.stringify(got)} · ${selected ? '#3 selected' : '#3 not selected'}` };
};

/** The E77 key-echo budget, with a draft of three lines in the composer. */
const echoCheck = async (): Promise<{ readonly check: Check; readonly ms: number }> => {
  const stand = await boot();
  // The text and its newline apart: one chunk is a paste, whose trailing newline goes (`editor.ts keyToAction`).
  for (let i = 0; i < DRAFT_LINES; i += 1) {
    stand.term.feed(`line ${String(i)}`);
    stand.term.feed('\n');
  }
  stand.app.flush();
  const { median, worst } = timedInputs(stand, PRESSES, () => 'x');
  const rows = frame(stand).filter((line) => /line \d/u.test(line)).length;
  stand.app.quit();
  return { ms: median, check: { id: 'e94-echo-multiline', what: 'a keystroke into a three-line draft repaints within one frame', ok: rows >= DRAFT_LINES && median <= UI.keyEchoMs, detail: `${String(rows)} draft rows · median ${median.toFixed(DECIMALS)} ms, worst ${worst.toFixed(DECIMALS)} ms, budget ${String(UI.keyEchoMs)} ms` } };
};

await runEval<Metrics>({
  id: 'e94',
  casesPath: 'src/evals/sets/e94.jsonl',
  defaultLimit: CASE_LIMIT,
  columns: [OK_COLUMN, { key: 'checks', label: 'answers', align: 'right' }, { key: 'firstTokenMs', label: 'first token ms', align: 'right' }, { key: 'echoMs', label: 'echo ms', align: 'right' }],
  footer: 'gate: the first token is on screen within 300 ms and the status row stands over the composer; a reply with findings ends on a chip whose key works; @ proposes a touched file first; / previews and ranks a repeated command first; a line typed mid-turn is queued and sent when the turn ends; a card is rows in the dock and its key lands inside one frame; the answer folds behind why ▸; a goal’s estimate stands against its spend; a caption copies and a task id selects; a three-line draft echoes inside a frame',
  run: async () => {
    const first = await firstTokenCheck();
    const echo = await echoCheck();
    const checks: readonly Check[] = [first.check, await chipCheck(), await mentionCheck(), await menuCheck(), await queueCheck(), await cardCheck(), await whyCheck(), await estimateCheck(), await linksCheck(), echo.check];
    const clean = reported(checks);
    const metrics: Metrics = { checks: checks.length, clean, firstTokenMs: first.ms, echoMs: echo.ms };
    return [allPass('front', samplesOf('e94', 'front', checks, metrics), { checks: ratio(clean, checks.length), firstTokenMs: first.ms.toFixed(DECIMALS), echoMs: echo.ms.toFixed(DECIMALS) })];
  },
});
