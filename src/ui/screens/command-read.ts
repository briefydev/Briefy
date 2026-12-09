import { c, type Cell } from '../paint/model.js';
import { wrapPlain } from '../markdown.js';

export const commandReadRows = (text: string, width: number): readonly (readonly Cell[])[] => wrapPlain(text, Math.max(1, width)).map((line) => [c('t1', line)]);
