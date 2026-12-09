// What runs in E155's room: a program that echoes every key it is sent, raw, over a screen already full — the
// pane's rows and its scrollback — of lines shaped like an agent's (a coloured marker, a bold head, a result
// line). `stream` also prints one such line every 20 ms, an agent streaming; `flood` prints as fast as the
// terminal takes it; `resize` repaints its screen whole at its new size on every resize (mode 2026, as the vendor
// CLIs draw), saying the size it was told. The same program, run on a bare pty, is the native number every room
// number is set against.

export const TASK = 'e155';
/** A 160×50 pane: the size the research measured at (rooms reference, performance.md M9). */
export const ROOM = { cols: 160, rows: 50 } as const;
export type Load = 'idle' | 'stream' | 'flood' | 'resize';

/** Rows written before the first key: the pane and the 400 rows of scrollback behind it, full. */
const PREFILL = 460;
const STREAM_EVERY_MS = 20;
const FLOOD_BATCH = 200;
/** The flood starts once the client has its first frame, as an agent's does after its prompt is up. */
export const FLOOD_AFTER_MS = 1500;

const LOADS: Readonly<Record<Load, string>> = {
  idle: '',
  stream: `let k = 0; setInterval(() => process.stdout.write('\\r\\n' + line(k++) + '\\r\\n'), ${String(STREAM_EVERY_MS)});`,
  flood: `let k = 0; const f = () => { let b = ''; for (let j = 0; j < ${String(FLOOD_BATCH)}; j++) b += line(k++) + '\\r\\n'; if (process.stdout.write(b)) setImmediate(f); else process.stdout.once('drain', f); }; setTimeout(f, ${String(FLOOD_AFTER_MS)});`,
  resize: `process.stdout.on('resize', () => process.stdout.write(E + '[?2026h' + E + '[H' + E + '[2J' + sized() + E + '[?2026l'));`,
};

/** What the `resize` program draws at a size (its `sized`): the words a pane is waited on for. */
export const sizedAs = (size: { readonly cols: number; readonly rows: number }): string => `drawn at ${String(size.cols)}x${String(size.rows)}`;

/** The program's source, for one load. */
export const programSource = (load: Load): string => `
const E = '\\u001b';
const w = 'the worker edited src core vt ts added a test for the resize path and ran npm test'.split(' ');
let s = 7;
const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
const line = (i) => {
  let t = '';
  const n = 40 + Math.floor(r() * 110);
  while (t.length < n) t += w[Math.floor(r() * w.length)] + ' ';
  return i % 3 === 0 ? E + '[38;5;174m⏺' + E + '[39m ' + E + '[1m' + t.slice(0, 30) + E + '[22m' + t.slice(30) : i % 3 === 1 ? '  ' + E + '[38;5;246m⎿  ' + t + E + '[39m' : t;
};
const sized = () => 'drawn at ' + process.stdout.columns + 'x' + process.stdout.rows;
let out = '';
for (let i = 0; i < ${String(PREFILL)}; i++) out += line(i) + '\\r\\n';
process.stdout.write(out);
process.stdin.setRawMode(true);
process.stdin.on('data', (d) => process.stdout.write(d));
${LOADS[load]}
`;

