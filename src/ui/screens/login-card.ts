// The login card, drawn in the conversation: a login that lapsed or a key refused, and the ways out of it.
import { GLYPH } from '../../core/glyphs.js';
import { c, p, row, widthOf, type Cell, type Row } from '../paint/model.js';
import type { Login } from '../state.js';
import { wrapRuns } from './wrap.js';

/** The login card's band reaches the full width; long explanations wrap under its four-column gutter. */
const band = (cells: readonly Cell[], width: number, indent: number = LOGIN_GUTTER): readonly Row[] =>
  wrapRuns(cells, Math.max(1, width - indent)).map((line) => row('warn', [p(' '.repeat(indent)), ...line, p(' '.repeat(Math.max(0, width - indent - line.reduce((n, x) => n + widthOf(x.text), 0))))]));

const LOGIN_GUTTER = 4;
/** The lit row's own mark stands in the gutter. */
const LIT_GUTTER = 2;

/** What the card says: a login that lapsed, or a key of yours the vendor refused — which no sign-in mends (2026-10-14). */
const loginWords = (l: Login): { readonly title: string; readonly why: string; readonly act: string; readonly how: string } => {
  if (l.key !== undefined) return { title: 'API key refused', why: `your ${l.key.name} was refused — your line did not reach it`, act: 'paste a new key', how: `runs /key ${l.key.word} here, then send your line again` };
  const how = l.signIn === null ? 'sign in with its CLI, then /use it again' : `runs \`${[l.signIn.command, ...l.signIn.args].join(' ')}\` here, then ${l.model} answers again`;
  // Not "has expired" (outside test, 2026-12-11): it comes on a pick too, for a CLI that was never signed in.
  return { title: 'sign in needed', why: `${l.model} is not signed in`, act: 'sign in now', how };
};

/** The login card (§4a S5, the same band as a permission): the login that lapsed, and the ways out. Signing in
 *  happens here — `l` hands the terminal to the vendor's own login and the front reopens when it returns. */
export const loginRows = (l: Login, width: number, lit: string | null): Row[] => {
  const w = loginWords(l);
  const way = (key: string, words: readonly Cell[]): readonly Row[] =>
    lit === key ? band([c('accent', `❯ ${key}`), p('  '), ...words, p('  '), c('t3', '↵ take')], width, LIT_GUTTER) : band([c('accent', key), p('  '), ...words], width);
  return [
    ...band([c('warn', GLYPH.card), p('  '), c('t1', w.title)], width, 1),
    ...band([c('t2', w.why)], width),
    ...way('l', [c('t2', w.act), p('  '), c('t3', w.how)]),
    ...(l.alternative === null ? [] : way('u', [c('t2', `use ${l.alternative.model} instead`)])),
    ...way('n', [c('t2', 'not now')]),
  ];
};
