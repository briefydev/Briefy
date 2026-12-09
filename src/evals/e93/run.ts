// E93 — the worker pane alive (T18, tasks 2026-09-17). Every row of the spec gated through **the frame the client
// actually drew** (E77's rule), on E77's own stand: the status row is there within a frame of a worker being
// busy and gone within a frame of it stopping; a command shows its first three lines and opens on a click; a
// finished turn folds to its sentence and reopens on a click; the pointer lifts one row and only that row, inside a
// frame; a card pulses the pane once and is named once in the corner; `^A t` lists every turn and `f` forks
// one through the front; a selected span copies byte for byte; two panes on two workers never share a hue;
// and with `BRIEFY_MOTION=off` two frames of a busy pane are the same bytes.
import { UI } from '../../core/budgets.js';
import type { Stamped } from '../../core/events.js';
import { sleep } from '../../core/time.js';
import { allPass, OK_COLUMN, ratio, runEval } from '../kit.js';
import { click, colourAt, DECIMALS, ESCAPE, feed, LEFT_DOWN, PREFIX, reported, samplesOf, SETTLE_MS, sgr, SIDEBAR, stamper, timedInputs, withCrew, WORK_PANE, type Booted, type Check } from '../e77/stand.js';

type Metrics = { readonly checks: number; readonly clean: number; readonly hoverMs: number };

/** Every case in the set, and room for one more before anyone has to remember to raise it. */
const CASE_LIMIT = 12;
const ESC = String.fromCharCode(ESCAPE);
/** The stand's first crew row (`boardRow(0)`), which the cockpit opens on. */
const TASK = '1';
const WORKER = 'w-1';
/** The pane's title row, and the first row of its content. */
const TITLE_ROW = 1;
/** A column and a row well inside the pane's content at the stand's size. */
const IN_PANE_X = 40;
/** SGR's motion flag: a move, with the left button held where the button is 0. */
const MOTION = 32;
const HOVER = 35;
/** Long enough for three frames of the 30 fps motion clock to be painted, and the frame after them. */
const PULSE_MS = 200;
const HOVERS = 20;
/** The pointer wobbles a cell along the row between hovers: a move that changes nothing the frame reads. */
const WOBBLE = 2;
/** How many turns the timeline check builds, and how many panes the hue check compares. */
const TURNS = 3;
const PANES = 2;
/** A column on a crew row's name, past its mark. */
const IN_CREW_COLUMN = 4;
/** How many cells past the press the drag reaches on its last row. */
const SPAN = 14;
/** Past a pane's border and its air: the column of a row's own glyph. */
const ON_GLYPH = 3;
/** Calls enough to hover the eighth, few enough that every one is in the pane's window. */
const CALLS = 9;
const MORE_LINES = 12;

/** Past the stand's own tail (`LINES`), so no event of ours is one the client has already seen. */
const SEQ_FROM = 1000;
const stamp = stamper(SEQ_FROM);
const call = (id: string, name: string, input: unknown): Stamped => ({ type: 'worker.tool', id, taskId: TASK, workerId: WORKER, name, input, parent: null, ...stamp() });
const gave = (id: string, lines: readonly string[]): Stamped => ({ type: 'worker.result', taskId: TASK, workerId: WORKER, id, tail: lines[0] ?? '', ok: true, lines: [...lines], ...stamp() });
const said = (text: string): Stamped => ({ type: 'worker.text', taskId: TASK, workerId: WORKER, text, ...stamp() });
const started = (): Stamped => ({ type: 'task.started', taskId: TASK, workerId: WORKER, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, ...stamp() });

/** The work pane's own field — inside its border, before the diff pane — trimmed, with the blank rows out. */
const paneRows = (stand: Booted): readonly string[] => stand.app.frame().map((line) => line.slice(WORK_PANE.from, WORK_PANE.to).replace(/[│┃]/gu, ' ').trim()).filter((line) => line !== '');
const rowOf = (stand: Booted, needle: string): number => stand.app.frame().findIndex((line) => line.slice(WORK_PANE.from, WORK_PANE.to).includes(needle));
/** `^A` then its suffix, as two chunks: one chunk reads as a chord with a modifier. */
const chord = (stand: Booted, key: string): void => {
  stand.term.feed(PREFIX);
  stand.term.feed(key);
  stand.app.flush();
};

/** Row 1: the status row within one frame of the worker starting, and its ended face within one of it stopping. */
const statusRowCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  feed(stand, started());
  const busy = paneRows(stand).some((line) => /^[·✢✳✶✻] thinking 0m0\ds/u.test(line));
  feed(stand, { type: 'task.done', taskId: TASK, summary: 'done', confidence: 1, workerId: WORKER, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, ...stamp() });
  const rows = paneRows(stand);
  // No token count after the time since task row 81: `done · 0m00s` is the whole of it.
  const ended = rows.some((line) => /^done · 0m0\ds(?: · |$)/u.test(line)) && !rows.some((line) => line.includes('thinking'));
  stand.app.quit();
  return { id: 'e93-status-row', what: 'the status row is there within a frame of the worker being busy, and its ended row within a frame of it stopping', ok: busy && ended, detail: busy ? (ended ? 'thinking, then done' : 'thinking, but no ended row') : 'no status row while busy' };
};

/** A press on a row of the **work pane**. The first press on a pane without the keys only gives it them
 *  (`pointing.ts rowPressed`, zellij's rule), and the keys open in the dock (T62 row 1), so a check about what
 *  a row does presses it once for the keys and once for the row — as E94's own press does (R7). */
const pressRow = (stand: Booted, y: number): void => {
  click(stand, IN_PANE_X, y);
  click(stand, IN_PANE_X, y);
};

/** Row 2: a command's block shows its first three lines — the agent CLI's head — and every line on a click. */
const bashCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  const lines = Array.from({ length: MORE_LINES }, (_, i) => `line ${String(i)}`);
  feed(stand, started(), call('b1', 'Bash', { command: 'npm test' }), gave('b1', lines));
  const shown = paneRows(stand);
  const head = lines.slice(0, UI.toolLines).every((line) => shown.some((row) => row.endsWith(line))) && !shown.some((row) => row.endsWith(lines.at(-1) ?? ''));
  const more = shown.some((row) => row.trimEnd().endsWith(`… +${String(MORE_LINES - UI.toolLines)} lines · ctrl+o`));
  const y = rowOf(stand, 'Ran tests');
  pressRow(stand, y);
  const all = paneRows(stand);
  const opened = lines.every((line) => all.some((row) => row.endsWith(line))) && !all.some((row) => row.includes('ctrl+o'));
  stand.app.quit();
  return { id: 'e93-bash-block', what: 'a command shows its first three lines and `… +N lines · ctrl+o`; a click opens every line', ok: head && more && opened, detail: `${head ? 'three' : 'not three'} · ${more ? 'more' : 'no more row'} · ${opened ? 'opened' : 'did not open'}` };
};

/** Row 3, as the design of 2026-10-22 has it: a run of reads folds to one dim line, and a click opens it under that line. */
const foldCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  feed(stand, started(), call('r1', 'Read', { file_path: 'src/a.ts' }), gave('r1', ['184 lines']), call('r0', 'Read', { file_path: 'src/z.ts' }), gave('r0', ['9 lines']), said('Read the limiter.'), call('r2', 'Read', { file_path: 'src/b.ts' }));
  const folded = paneRows(stand);
  const one = folded.includes('⏺ Read the limiter.') && folded.some((row) => /^Read 2 files +[\d.]+ ?m?s ▸$/u.test(row)) && !folded.some((row) => row.includes('Read a.ts'));
  const y = rowOf(stand, 'Read 2 files');
  pressRow(stand, y);
  const open = paneRows(stand);
  const reopened = open.some((row) => row.startsWith('Read 2 files') && row.endsWith('▾')) && open.some((row) => row.includes('Read a.ts'));
  stand.app.quit();
  return { id: 'e93-look-folds', what: 'a run of reads folds to `Read 2 files  0.5s ▸`, dim — and a click opens it under that line, `▾` at its edge', ok: one && reopened, detail: `${one ? 'folded' : 'not folded'} · ${reopened ? 'reopened on click' : 'did not reopen'}` };
};

/** Row 4: the pointer lifts the row under it, that row only, inside a frame. */
const hoverCheck = async (): Promise<{ readonly check: Check; readonly ms: number }> => {
  const stand = await withCrew();
  // Commands, each its own row: a run of reads would fold to one line.
  feed(stand, started(), ...Array.from({ length: CALLS }, (_, i) => call(`h${String(i)}`, 'Bash', { command: `npm run step${String(i)}` })));
  const y = rowOf(stand, 'step7');
  const other = rowOf(stand, 'step3');
  const bgOf = (row: number): string => (stand.app.plan()[row]?.line ?? []).map((span) => span.bg ?? '').join('|');
  const before = { on: bgOf(y), off: bgOf(other) };
  const { median, worst } = timedInputs(stand, HOVERS, (i) => sgr(HOVER, IN_PANE_X + (i % WOBBLE), y));
  const lifted = bgOf(y) !== before.on && bgOf(other) === before.off;
  const why = paneRows(stand).some((row) => row.startsWith('⏺ bash npm run step7 · why:'));
  stand.app.quit();
  return { ms: median, check: { id: 'e93-hover-lifts', what: 'hovering a row lifts that row and no other, inside a frame, and the status row says its why', ok: lifted && why && median <= UI.keyEchoMs, detail: `${lifted ? 'lifted' : 'not lifted'} · ${why ? 'why said' : 'no why'} · median ${median.toFixed(DECIMALS)} ms, worst ${worst.toFixed(DECIMALS)} ms, budget ${String(UI.keyEchoMs)} ms` } };
};

/** The chat strip's own prompt: the last `❯` in the work area, under the pane. */
const stripRow = (stand: Booted): number => stand.app.frame().findLastIndex((line) => line.slice(WORK_PANE.from, WORK_PANE.to).includes('❯'));

/** Row 5: a card landing pulses the pane once and is named once in the corner. */
const cardCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  feed(stand, started());
  // The keys to the chat — a click on its strip, which a worker tab folds it to (2026-09-24) — so the pane's border
  // is the quiet step and a pulse on it can be seen. A click on the dock's old rows landed in the pane and lit it.
  click(stand, IN_PANE_X, stripRow(stand));
  const corner = { x: SIDEBAR.to + 1, y: TITLE_ROW };
  const quiet = colourAt(stand.app, corner);
  // On the loop's own clock, not `flush()` — which settles every motion — so the frames of the pulse are the
  // frames the terminal was sent: the corner's colour sampled every few ms, runs of the same colour as one.
  stand.emit({ type: 'question.asked', questionId: 'q1', text: 'may I run the migration?', options: ['y', 'n'], taskId: TASK, kind: 'question', ...stamp() });
  const seen: string[] = [];
  for (let t = 0; t < PULSE_MS; t += SAMPLE_MS) {
    await sleep(SAMPLE_MS);
    const colour = colourAt(stand.app, corner);
    if (seen.at(-1) !== colour) seen.push(colour);
  }
  const toasts = stand.app.frame().filter((line) => line.includes(`#${TASK} asks a question`)).length;
  stand.app.quit();
  // Quiet, lit, the hairline, quiet: one pulse, and nothing lit twice. A machine under load can paint the
  // hairline frame away — the motion clock steps twice between two paints — so quiet, lit, quiet is a pulse too.
  // The corner as it stood before the card is the first step: frames drawn on the first byte (zero-wait, 2026-09-26)
  // light it before the first sample, and that is the same one pulse.
  const runs = seen[0] === quiet ? seen : [quiet, ...seen];
  const lit = runs.filter((colour) => colour !== quiet && colour !== HAIRLINE).length;
  const once = runs.length <= PULSE_RUNS && runs.at(-1) === quiet && lit === 1;
  return { id: 'e93-card-pulse', what: 'a card landing pulses the pane once — lit, the hairline, its own ink again — and is named exactly once in the corner', ok: once && toasts === 1, detail: `${runs.join(' → ')} · ${String(toasts)} toast${toasts === 1 ? '' : 's'}` };
};
const SAMPLE_MS = 4;
/** The clay theme's hairline, `edge`, the pulse's last frame (`palettes.ts`). */
const HAIRLINE = '#1f2b26';
/** The colours a pulse runs through: its own, the flash's, the hairline, its own. */
const PULSE_RUNS = 4;

/** Row 6: `^A t` lists every turn; `f` forks the one the bar is on through the front. */
const timelineCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  feed(stand, started(), call('r1', 'Read', { file_path: 'src/a.ts' }), gave('r1', ['1 line']), said('First.'), call('r2', 'Read', { file_path: 'src/b.ts' }), gave('r2', ['1 line']), said('Second.'), call('r3', 'Read', { file_path: 'src/c.ts' }));
  chord(stand, 't');
  const frame = stand.app.frame().join('\n');
  const listed = frame.includes(`timeline · #${TASK}`) && frame.includes('First.') && frame.includes('Second.') && frame.includes(`${String(TURNS)} turns`);
  stand.term.feed(`${ESC}[A`);
  stand.term.feed('f');
  stand.app.flush();
  await sleep(SETTLE_MS);
  stand.app.flush();
  const forked = stand.asked.find((a) => a.method === 'turn.run' && JSON.stringify(a.params).includes(`fork #${TASK} from turn 2`));
  stand.app.quit();
  return { id: 'e93-timeline', what: '`^A t` lists every turn of the worker in front of you; `f` forks the one the bar is on as a line the front files', ok: listed && forked !== undefined, detail: `${listed ? 'listed' : 'not listed'} · ${forked === undefined ? 'no fork reached the daemon' : 'fork filed through the front'}` };
};

/** Row 7: a dragged selection copies as exactly the bytes the cells say. */
const copyCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  feed(stand, started(), call('r1', 'Bash', { command: 'npm run build' }), gave('r1', ['built src/a.ts']), call('r2', 'Bash', { command: 'npm run lint' }));
  const from = rowOf(stand, 'Ran build');
  const to = rowOf(stand, 'lint');
  // Three cells into the pane's field: past its border and its air, on the row's glyph.
  const x = WORK_PANE.from + ON_GLYPH;
  stand.term.feed(sgr(LEFT_DOWN, x, from));
  stand.term.feed(sgr(MOTION, x + SPAN, to));
  stand.term.feed(sgr(LEFT_DOWN, x + SPAN, to, 'm'));
  stand.app.flush();
  // The first line from the press, every other from the field's first column, the last to where the drag reached.
  const field = WORK_PANE.from + 1;
  const want = stand.app.frame().slice(from, to + 1).map((line, i) => line.slice(i === 0 ? x : field, i === to - from ? x + SPAN + 1 : WORK_PANE.to).replace(/[│┃▐▕]/gu, '').trimEnd()).join('\n');
  const wrote = stand.term.written.length;
  stand.term.feed('y');
  stand.app.flush();
  const out = stand.term.written.slice(wrote).join('');
  const copied = /\]52;c;([A-Za-z0-9+/=]+)/u.exec(out);
  const got = copied === null ? null : Buffer.from(copied[1] ?? '', 'base64').toString('utf8');
  stand.app.quit();
  return { id: 'e93-copy-exact', what: 'a span dragged over two rows copies as OSC 52, byte for byte what the cells say', ok: got !== null && got === want && got.includes('src/a.ts'), detail: got === null ? 'no OSC 52 written' : got === want ? `${String(got.split('\n').length)} lines, byte-exact` : `copied ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}` };
};

/** Row 8: two panes on two workers never share a hue. */
const hueCheck = async (): Promise<Check> => {
  const stand = await withCrew();
  chord(stand, 'v');
  feed(stand, started());
  // The new pane has the keys: a click on another worker's crew row — whichever the half shows — puts it there.
  const crew = stand.app.frame().map((line, y) => ({ y, id: /· (\d+) /u.exec(line.slice(0, SIDEBAR.to))?.[1] ?? '' }));
  const other = crew.find((entry) => entry.id !== '' && entry.id !== TASK) ?? { y: -1, id: '' };
  click(stand, IN_CREW_COLUMN, other.y);
  const title = stand.app.frame()[TITLE_ROW] ?? '';
  const titles = [...title.matchAll(/#(\d+) /gu)].slice(0, PANES).map((m) => ({ id: m[1] ?? '', hue: colourAt(stand.app, { x: m.index, y: TITLE_ROW }) }));
  stand.app.quit();
  const apart = titles.length === PANES && titles[0]?.id !== titles[1]?.id && titles.every((t) => t.hue !== '') && titles[0]?.hue !== titles[1]?.hue;
  return { id: 'e93-hue-apart', what: 'two panes on two workers wear two hues on their titles', ok: apart, detail: titles.map((t) => `#${t.id} ${t.hue}`).join(' vs ') };
};

/** The busy pane's clock as the frame drew it (`0m03s` on its status row): with motion off, the one thing that
 *  still moves — once a second, on the client's own tick. */
const STILL_CLOCK = /✳ reading src\/a\.ts (\d+m\d\ds)/u;
const clockOn = (frame: string): string => STILL_CLOCK.exec(frame)?.[1] ?? '';

/** Row 1's switch: with `BRIEFY_MOTION=off`, a busy pane draws the same bytes frame after frame. */
const motionOffCheck = async (): Promise<Check> => {
  const was = process.env['BRIEFY_MOTION'];
  process.env['BRIEFY_MOTION'] = 'off';
  // The worker opened, as you would: a running crew leaves you on the Briefy tab (2026-09-25).
  const stand = await withCrew();
  feed(stand, started(), call('r1', 'Read', { file_path: 'src/a.ts' }));
  const drawn = (): string => {
    stand.app.flush();
    return stand.app.frame().join('\n');
  };
  // Motion off still counts the seconds, on the client's own tick, which a loaded machine runs late: the wall's
  // second is no guide to the pane's (the misses of 2026-09-27 and 2026-09-30 — `0m00s` then `0m01s`, the wall
  // inside one second). So the pair is taken the moment the pane's own clock turns, a second from its next turn,
  // and taken again if it turned between the two all the same; the bytes are held to the same line either way.
  const pair = async (): Promise<{ readonly a: string; readonly b: string; readonly straddled: boolean }> => {
    const from = clockOn(drawn());
    for (let waited = 0; waited < TURN_WAIT_MS && clockOn(drawn()) === from; waited += POLL_MS) await sleep(POLL_MS);
    const first = drawn();
    await sleep(FRAME_GAP_MS);
    const second = drawn();
    return { a: first, b: second, straddled: clockOn(first) !== clockOn(second) };
  };
  const taken = await pair();
  const { a, b } = taken.straddled ? await pair() : taken;
  stand.app.quit();
  if (was === undefined) delete process.env['BRIEFY_MOTION'];
  else process.env['BRIEFY_MOTION'] = was;
  const still = a.includes('✳ reading src/a.ts');
  const rowB = b.split('\n');
  const moved = a.split('\n').findIndex((line, y) => line !== rowB[y]);
  return { id: 'e93-motion-off', what: 'with BRIEFY_MOTION=off no frame of a busy pane differs from the last, and the glyph is the still one', ok: a === b && still, detail: `${a === b ? 'two frames, the same bytes' : `the frames differ on row ${String(moved)}`} · ${still ? 'still glyph' : 'no still glyph'}` };
};
const FRAME_GAP_MS = 60;
/** Two of the pane's seconds: its clock has turned by then, or it draws none. */
const TURN_WAIT_MS = 2000;
const POLL_MS = 10;

await runEval<Metrics>({
  id: 'e93',
  casesPath: 'src/evals/sets/e93.jsonl',
  defaultLimit: CASE_LIMIT,
  columns: [OK_COLUMN, { key: 'checks', label: 'answers', align: 'right' }, { key: 'hoverMs', label: 'hover ms', align: 'right' }],
  footer: 'gate: the status row is there the frame a worker is busy and gone the frame it stops; a command shows three lines and opens on a click; a finished turn folds to its sentence and reopens on a click; a hover lifts one row inside a frame; a card pulses once and is named once; ^A t lists every turn and f forks; a selected span copies byte-exact; two workers never share a hue; motion off draws the same bytes',
  run: async () => {
    const hover = await hoverCheck();
    const checks: readonly Check[] = [await statusRowCheck(), await bashCheck(), await foldCheck(), hover.check, await cardCheck(), await timelineCheck(), await copyCheck(), await hueCheck(), await motionOffCheck()];
    const clean = reported(checks);
    const metrics: Metrics = { checks: checks.length, clean, hoverMs: hover.ms };
    return [allPass('pane', samplesOf('e93', 'pane', checks, metrics), { checks: ratio(clean, checks.length), hoverMs: hover.ms.toFixed(DECIMALS) })];
  },
});
