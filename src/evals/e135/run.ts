// E135 — **the conversation reads from the keyboard** (T62), gated through the frame the client actually drew,
// on E77's stand.
//
// The developer drive of 2026-09-21 asked `/models` and `/status`, got twelve to twenty lines into a pane six
// rows tall, and found that **no key moved it**: PgUp, PgDn, `^L` and `^End` all did nothing, and only the wheel
// scrolled. Then `/status`'s answer arrived under a view still on `/models`, with nothing saying it had. A
// keyboard-only developer could not read a long answer at all.
//
// The cause was one value. The page keys move *the region the keys are in*, and the keys opened on the first
// work pane — which is where the supervisor's conversation lived until P6 docked it, and which holds nothing at
// all until a worker is put in it. So the gate is what a developer does, in order, from the frame the client
// opens on and without touching a mouse:
//
//  · **the keys are in the conversation** — PgUp over a long answer shows rows that were off the top, PgDn
//    brings them back, and `^End` and `^L` both come home from wherever the reader is;
//  · **what arrives behind you is marked** — a turn answered while paged up raises `▼ n new` on the row above
//    the line you type on, the count is what arrived and not what the pane holds, and coming home clears it;
//  · **a long answer says how long it is** — and a short one says nothing;
//  · **the keys still move** — Tab puts them on the work pane, and there the page keys move *that* pane and
//    leave the conversation exactly where it was.
//
// Each case fails on a one-line revert of the row it is about.
import { askedLong, DECIMALS, dockLines, ESCAPE, LONG_ANSWER_LINES, reported, saidTo, samplesOf, typedKeys, withCrew, type Booted, type Check } from '../e77/stand.js';
import { allPass, OK_COLUMN, ratio, runEval } from '../kit.js';

type Metrics = { readonly checks: number; readonly clean: number; readonly lines: number };

/** Every case in the set, and room for one more before anyone has to remember to raise it. */
const CASE_LIMIT = 6;

const ESC = String.fromCharCode(ESCAPE);
/** What a terminal sends for the keys `keys.ts:47` promises, and for readline's redraw. */
const PGUP = `${ESC}[5~`;
const PGDN = `${ESC}[6~`;
const CTRL_END = `${ESC}[1;5F`;
/** Readline's redraw, as the byte a terminal sends it. */
const FORM_FEED = 12;
const CTRL_L = String.fromCharCode(FORM_FEED);
const TAB = '\t';
/** The mark the dock raises over the composer, and the composer's own empty line, as the frame says them. */
const GLYPH_BELOW = '▼';
const MARK = /▼ \d+ new/u;
const PLACEHOLDER = 'Ask briefy';
/** The answer that lands behind the reader, and what the live end must show once they come back to it. */
const ANSWER = 'daemon up · 2 workers · 1 repo';

const dockText = (stand: Booted): string => dockLines(stand).join('\n');


const pageCheck = async (): Promise<Check> => {
  const stand = await askedLong();
  const end = dockText(stand);
  const last = `model-${String(LONG_ANSWER_LINES - 1)}`;
  await typedKeys(stand, PGUP);
  const up = dockText(stand);
  await typedKeys(stand, PGDN);
  const down = dockText(stand);
  stand.app.quit();
  const moved = up !== end && !up.includes(last);
  return { id: 'e135-page-keys', what: 'PgUp over a thirty-line answer moves the conversation, and PgDn brings it back', ok: moved && down === end, detail: moved ? (down === end ? 'up a page and back' : 'PgDn did not come back') : 'PgUp moved nothing' };
};

const homeCheck = async (): Promise<Check> => {
  const out: string[] = [];
  for (const [name, key] of [['ctrl+end', CTRL_END], ['ctrl+l', CTRL_L]] as const) {
    const stand = await askedLong();
    const end = dockText(stand);
    await typedKeys(stand, PGUP, PGUP);
    const away = dockText(stand) !== end;
    await typedKeys(stand, key);
    const home = dockText(stand) === end;
    stand.app.quit();
    out.push(`${name}: ${away ? '' : 'never left · '}${home ? 'home' : 'not home'}`);
  }
  return { id: 'e135-home', what: '`^End` and `^L` both bring the conversation back to its live end', ok: out.every((o) => o.endsWith('home')), detail: out.join(' · ') };
};

/** The mark as the frame has it: the row it is on, whether that row stands over the line you type on, and
 *  whether it reads `▼ n new` with the way home on it. */
const markOf = (stand: Booted): { readonly row: string; readonly ok: boolean } => {
  const rows = dockLines(stand);
  const row = rows.find((r) => r.includes(GLYPH_BELOW)) ?? '';
  const above = row !== '' && rows.indexOf(row) < rows.findIndex((r) => r.includes(PLACEHOLDER));
  return { row: row.trim(), ok: above && MARK.test(row) && row.includes('ctrl+end') };
};

const markCheck = async (): Promise<Check> => {
  const stand = await askedLong();
  await typedKeys(stand, PGUP);
  const quiet = !dockText(stand).includes(GLYPH_BELOW);
  await saidTo(stand, 'status', { input: '/status', text: ANSWER });
  const mark = markOf(stand);
  await typedKeys(stand, CTRL_END);
  const home = dockText(stand);
  stand.app.quit();
  const cleared = !home.includes(GLYPH_BELOW) && home.includes(ANSWER);
  return { id: 'e135-new-mark', what: 'a turn answered behind a paged-up reader raises `▼ n new` over the composer, and the live end clears it', ok: quiet && mark.ok && cleared, detail: `${quiet ? '' : 'marked while quiet · '}${mark.row === '' ? 'no mark' : mark.row}${mark.ok ? '' : ' · not the mark, or not over the composer'}${cleared ? '' : ' · not cleared'}` };
};

const lengthCheck = async (): Promise<{ readonly check: Check; readonly lines: number }> => {
  const stand = await askedLong();
  const said = /(\d+) lines/u.exec(dockText(stand));
  const lines = said === null ? 0 : Number(said[1]);
  await saidTo(stand, 'short', { input: '/status', text: 'daemon up' });
  const quiet = !/\d+ lines/u.test(dockText(stand));
  stand.app.quit();
  return { lines, check: { id: 'e135-answer-length', what: 'a long answer says how many lines it is; a short one says nothing', ok: lines >= LONG_ANSWER_LINES && quiet, detail: `${String(lines)} lines said${quiet ? '' : ' · a short answer said one too'}` } };
};

const movedCheck = async (): Promise<Check> => {
  // A crew, and its first worker opened in the pane: on a tab with none the dock is the whole work area and Tab
  // has no pane to go to (`cockpit-tree.ts dockFills`, 2026-09-24 drive).
  const stand = await withCrew();
  await saidTo(stand, 'models', { input: '/models', text: Array.from({ length: LONG_ANSWER_LINES }, (_, i) => `model-${String(i)}  ready`).join('\n') });
  const talk = dockText(stand);
  // Tab moves the keys out of the dock and onto the work pane, which is what the cockpit's own cycle is for:
  // the page keys go with them, and the conversation stays exactly where the reader left it.
  await typedKeys(stand, TAB, PGUP, PGUP);
  const held = dockText(stand) === talk;
  // …and round the cycle — the diff pane a crew opens, then the work pane — Tab brings them back, where the page
  // keys read the conversation as before.
  await typedKeys(stand, TAB, TAB, PGUP);
  const back = dockText(stand) !== talk;
  stand.app.quit();
  return { id: 'e135-keys-move', what: 'Tab takes the keys to the work pane — the page keys leave the conversation alone there, and read it again on the way back', ok: held && back, detail: `${held ? 'held' : 'the conversation moved with the keys elsewhere'} · ${back ? 'read again on return' : 'not read on return'}` };
};

await runEval<Metrics>({
  id: 'e135',
  casesPath: 'src/evals/sets/e135.jsonl',
  defaultLimit: CASE_LIMIT,
  columns: [OK_COLUMN, { key: 'checks', label: 'answers', align: 'right' }, { key: 'lines', label: 'lines said', align: 'right' }],
  footer: 'gate: PgUp and PgDn move the conversation and ^End and ^L bring it home; a turn answered behind a paged-up reader raises ▼ n new over the composer and the live end clears it; a long answer says how many lines it is; and the keys still move to a pane, which leaves the conversation where it was',
  run: async () => {
    const length = await lengthCheck();
    const checks: readonly Check[] = [await pageCheck(), await homeCheck(), await markCheck(), length.check, await movedCheck()];
    const clean = reported(checks);
    const metrics: Metrics = { checks: checks.length, clean, lines: length.lines };
    return [allPass('chat-scroll', samplesOf('e135', 'chat-scroll', checks, metrics), { checks: ratio(clean, checks.length), lines: length.lines.toFixed(DECIMALS) })];
  },
});
