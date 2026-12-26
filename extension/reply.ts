// One reply, drawn as it streams. A block that can no longer change is drawn once and its source let go; each piece
// reads again only the block still being written: a paragraph, a table, one item of a list. A fenced block is not even
// that: its lines are added to it as they come. So a piece costs the same at the end of a long reply as at its start.
import { emptyCode, lastStart, nodesOf } from './markdown.js';
import { shownOf } from './reply-open.js';

export type Reply = { /** The reply's whole text so far, which only ever grows; `open` while more is to come. */ readonly draw: (text: string, o: { readonly open: boolean }) => void };

/** The fence being filled: the marks that close it, how far it is set in, and its code. */
type Fence = { readonly mark: string; readonly size: number; readonly inset: number; readonly code: HTMLElement };

/** A line set in this far is no closing fence. */
const DEEP = 4;
const insetOf = (line: string): number => line.length - line.trimStart().length;
const onlyMarks = (f: Fence, line: string): boolean => line.trim() === f.mark.repeat(line.trim().length) && insetOf(line) < DEEP;
const closes = (f: Fence, line: string): boolean => line.trim().length >= f.size && onlyMarks(f, line);
/** A code line without the blanks its fence is set in by. */
const setOut = (f: Fence, line: string): string => line.slice(Math.min(f.inset, insetOf(line)));

const sameList = (a: Element | null, b: Element | undefined): a is Element => a !== null && a.tagName === b?.tagName;

export const replyIn = (box: HTMLElement): Reply => {
  let seen = 0;
  /** The source not settled yet: from the start of the block being written. */
  let rest = '';
  /** What is drawn of `rest`, taken away before the next piece. */
  let tail: readonly ChildNode[] = [];
  /** The list `rest` goes on with, where it begins with one of its items. */
  let list: Element | null = null;
  let fence: Fence | null = null;

  const add = (nodes: readonly HTMLElement[]): readonly HTMLElement[] => {
    const [first, ...others] = nodes;
    if (first === undefined || !sameList(list, first)) {
      box.append(...nodes);
      return nodes;
    }
    const items = [...first.children].filter((el) => el instanceof HTMLElement);
    list.append(...items);
    box.append(...others);
    return [...items, ...others];
  };

  /** The fence's whole lines put into it; false while its end has not come. */
  const fill = (f: Fence): boolean => {
    const lines = rest.split('\n');
    const last = lines.pop() ?? '';
    const end = lines.findIndex((l) => closes(f, l));
    const code = end === -1 ? lines : lines.slice(0, end);
    if (code.length > 0) f.code.append(code.map((l) => `${setOut(f, l)}\n`).join(''));
    rest = end === -1 ? last : [...lines.slice(end + 1), last].join('\n');
    return end !== -1;
  };

  /** What stands above the last block drawn for good, and the block's own beginning. True where a fence began. */
  const settle = (): boolean => {
    const lines = rest.split('\n');
    const start = lastStart(rest, lines.length - 1);
    if (start === null) return false;
    if (start.line > 0) {
      add(nodesOf(lines.slice(0, start.line).join('\n'), { open: false }));
      list = start.kind === 'item' && start.list < start.line ? box.lastElementChild : null;
      rest = lines.slice(start.line).join('\n');
    }
    if (start.kind !== 'fence') return false;
    list = null;
    const opening = lines[start.line] ?? '';
    const marks = opening.trimStart();
    const mark = marks.charAt(0);
    let size = 0;
    while (marks.charAt(size) === mark) size += 1;
    const { block, code } = emptyCode(marks.slice(size));
    box.append(block);
    fence = { mark, size, inset: insetOf(opening), code };
    rest = lines.slice(start.line + 1).join('\n');
    return true;
  };

  /** Everything settled that can be. */
  const advance = (): void => {
    do {
      if (fence !== null && !fill(fence)) return;
      fence = null;
    } while (settle());
  };

  const drawTail = (o: { readonly open: boolean }): readonly ChildNode[] => {
    if (fence === null) return add(nodesOf(o.open ? shownOf(rest) : rest, o));
    if (rest === '' || (o.open ? onlyMarks(fence, rest) : closes(fence, rest))) return [];
    const line = document.createTextNode(setOut(fence, rest));
    fence.code.append(line);
    return [line];
  };

  return {
    draw: (text, o) => {
      for (const node of tail) node.remove();
      rest += text.slice(seen).replaceAll('\r', '');
      seen = text.length;
      advance();
      tail = drawTail(o);
    },
  };
};
