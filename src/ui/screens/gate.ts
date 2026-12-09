// S2 — the gate refuses, and S3 — `/why` (§4a). The most important screen in the product and the one that keeps
// it honest: a worker said done, Briefy ran the checks, and a constraint that cannot name the correction that
// created it is a bug. Evidence sits on the sunken surface because it is machine output, not prose.
import { build, padEnd } from '../paint/lay.js';
import { held } from '../paint/meters.js';
import { c, p, row, type Cell, type Row, type Screen } from '../paint/model.js';
import { GLYPHS, keysFooter, rightAt, RIGHT, type Hint } from './parts.js';
import { GLYPH } from '../../core/glyphs.js';

const BODY_AT = 2;
const CHECK_AT = 4;
const CHECK_CMD = 24;
const CHECK_EXIT = 42;
const WHY_MARK = 4;
const WHY_TEXT = 12;
const WHY_NOTE = 6;
const FIELD_AT = 11;
const LABEL_WIDTH = 8;

export type Check = { readonly ok: boolean; readonly label: string; readonly command: string; readonly exit: number | null; readonly detail: readonly Cell[] };

export type Gate = {
  readonly id: string;
  readonly elapsed: string;
  readonly said: string;
  readonly checks: readonly Check[];
  readonly constraint: { readonly name: string; readonly text: string; readonly stated: string; readonly command: string };
  readonly outcome: string;
  readonly fix: { readonly id: string; readonly brief: string; readonly state: string };
  readonly stop: string;
  readonly keys: readonly Hint[];
};

const headRow = (v: Gate): Row => build('bad').put('plain', ' ').put('fail', GLYPHS.cross).put('plain', ' ').put('t1', `#${v.id}   gate refused`).endAt(RIGHT, 't3', v.elapsed).row();

/** One check: what was asserted, what was run, what came back — and only the failing row is bright. */
const checkRow = (k: Check): Row => {
  const b = build('sink')
    .pad(BODY_AT)
    .put(k.ok ? 'ok' : 'fail', k.ok ? GLYPHS.check : GLYPHS.cross)
    .at(CHECK_AT)
    .put(k.ok ? 't2' : 't1', k.label)
    .at(CHECK_CMD)
    .put('t3', k.command);
  const exit = k.exit === null ? b : b.at(CHECK_EXIT).put('t3', 'exit').put('plain', ' ').put(k.exit === 0 ? 'ok' : 'fail', String(k.exit));
  return rightAt(exit, k.detail, 'sink');
};

/** The constraint that refused it, and the correction it came from — one keystroke from the whole story. */
const whyRows = (v: Gate): readonly Row[] => [
  build('base').pad(WHY_MARK).put('t4', GLYPHS.branch).put('plain', ' ').put('plan', v.constraint.name).at(WHY_TEXT).put('t2', `"${v.constraint.text}"`).row(),
  build('base').pad(WHY_NOTE).put('t3', v.constraint.stated).endAt(RIGHT, 'accent', v.constraint.command).row(),
];

export const gateScreen = (v: Gate): Screen => ({
  id: 'S2',
  name: 'briefy — gate',
  rows: [
    headRow(v),
    row('base', [p(' ')]),
    row('base', [p('  '), c('t2', v.said)]),
    row('base', [p(' ')]),
    ...v.checks.map(checkRow),
    row('base', [p(' ')]),
    ...whyRows(v),
    row('base', [p(' ')]),
    row('base', [p('  '), c('t2', v.outcome)]),
    build('raise').pad(BODY_AT).put('t4', GLYPH.queued).put('plain', ' ').put('t1', `#${v.fix.id}`).put('plain', '  ').put('t2', v.fix.brief).endAt(RIGHT, 't3', v.fix.state).row(),
    row('base', [p(' ')]),
    row('base', [p('  '), c('t3', v.stop)]),
    ...keysFooter(v.keys),
  ],
});

type Enforcement = { readonly label: string; readonly text: string };

export type Why = {
  readonly name: string;
  readonly count: string;
  readonly statement: string;
  readonly born: { readonly date: string; readonly note: string };
  readonly said: readonly string[];
  readonly had: string;
  readonly enforcement: readonly Enforcement[];
  readonly applied: { readonly held: number; readonly note: string };
  readonly scope: readonly Cell[];
  readonly keys: readonly Hint[];
};

const field = (surface: 'base' | 'sink', label: string, cells: readonly Cell[]): Row => row(surface, [p('   '), c('t3', padEnd(label, LABEL_WIDTH - 1)), ...cells]);

/** Born, what you said, what it had done: the correction is the constraint's provenance, kept verbatim. */
const bornRows = (v: Why): readonly Row[] => [
  build('base').pad(BODY_AT).put('t4', GLYPHS.turnOpen).put('plain', ' ').put('t3', 'born').at(FIELD_AT).put('t2', v.born.date).put('plain', '  ').put('t3', `· ${v.born.note}`).row(),
  ...v.said.map((text, i) =>
    i === 0
      ? build('base').pad(BODY_AT).put('t4', GLYPHS.turnMid).put('plain', ' ').put('t3', 'you said').at(FIELD_AT).put('warn', `"${text}`).row()
      : build('base').pad(BODY_AT).put('t4', GLYPHS.turnMid).at(FIELD_AT + 1).put('warn', `${text}"`).row(),
  ),
  build('base').pad(BODY_AT).put('t4', GLYPHS.turnClose).put('plain', ' ').put('t3', 'it had').at(FIELD_AT).put('t2', v.had).row(),
];

export const whyScreen = (v: Why): Screen => ({
  id: 'S3',
  name: 'briefy — why',
  rows: [
    build('raise').put('plain', ' ').put('accent', '/why').put('plain', ' ').put('plan', v.name).endAt(RIGHT, 't3', v.count).row(),
    row('base', [p(' ')]),
    row('base', [p('   '), c('t1', v.statement)]),
    row('base', [p(' ')]),
    ...bornRows(v),
    row('base', [p(' ')]),
    ...v.enforcement.map((e) => field('sink', e.label, [c('t2', e.text)])),
    row('base', [p(' ')]),
    field('base', 'applied', [c('ok', held(v.applied.held)), p('   '), c('t2', `${String(v.applied.held)} held`), p('  '), c('t3', v.applied.note)]),
    field('base', 'scope', v.scope),
    ...keysFooter(v.keys),
  ],
});

/** The spec's own scenario (§4a S2, S3). */
const HELD = 19;

export const GATE_DEMO: Gate = {
  id: '12',
  elapsed: '2m11s',
  said: 'the worker reported done. briefy ran the checks.',
  checks: [
    { ok: true, label: 'evidence admitted', command: 'npm test', exit: 0, detail: [c('t4', 'sha d4f1a2 @ 9e2131b')] },
    { ok: true, label: 'tests pass', command: 'npm test', exit: 0, detail: [c('t4', '318 passed')] },
    { ok: false, label: 'no new dependency', command: 'package.json', exit: null, detail: [c('fail', '+ p-limit@6.2.0')] },
  ],
  constraint: { name: 'deps', text: 'no new deps without a note in deps.md', stated: 'stated 12 Aug, after the p-queue incident', command: '/why deps' },
  outcome: 'the claim did not advance. one fix task filed:',
  fix: { id: '13', brief: 'note p-limit in deps.md, or remove it', state: 'queued' },
  stop: 'nothing else starts until you look.',
  keys: [
    { key: '↵', label: 'open the fix' },
    { key: 'd', label: 'diff' },
    { key: 'o', label: 'override once' },
    { key: 'w', label: 'why' },
    { key: 'k', label: 'kill both' },
  ],
};

export const WHY_DEMO: Why = {
  name: 'test-shape',
  count: 'constraint 7 of 4',
  statement: 'every handler needs a table-driven test',
  born: { date: '14 Aug 2026', note: 'your correction in task #7' },
  said: ['no, not like that — table driven, one case per row,', 'like the others'],
  had: 'written three separate it() blocks',
  enforcement: [
    { label: 'pinned', text: '47 tokens, byte-identical, in every brief since' },
    { label: 'check', text: 'test file exports a `cases` array and one it.each' },
    { label: 'hook', text: 'PreToolUse on Write to **/*.test.ts' },
  ],
  applied: { held: HELD, note: '· 0 violated · 0 overridden' },
  scope: [c('t2', 'this repo'), p(' '), c('t4', '·'), p(' '), c('t2', 'src/routes/**')],
  keys: [
    { key: 'e', label: 'edit' },
    { key: 's', label: 'rescope' },
    { key: 'r', label: 'retire' },
    { key: 'p', label: 'promote to all repos' },
    { key: 'esc', label: 'back' },
  ],
};
