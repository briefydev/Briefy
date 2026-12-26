// The board above the conversation: one row a task, its state in the daemon's word, folded by the browser's own
// `<details>`.
import type { ToPanel } from '../src/browser/protocol.js';
import { made, must } from './page.js';

type Board = Omit<Extract<ToPanel, { type: 'rows' }>, 'type'>;
type Row = Board['rows'][number];

/** How many more finished tasks one press asks for. */
const MORE_FINISHED = 20;

const rowOf = (r: Row): HTMLElement => {
  const row = made('li', 'row');
  row.dataset['state'] = r.state;
  const dot = made('span', 'dot');
  dot.ariaHidden = 'true';
  const brief = made('span', 'brief', r.brief);
  brief.title = r.brief;
  row.append(dot, made('span', 'id', `#${r.id}`), brief, made('span', 'state', r.state));
  return row;
};

/** Above the finished rows, where they are not all: how many of how many, and the button for older ones. */
const olderOf = ({ shown, total }: NonNullable<Board['finished']>, onMore: (rows: number) => void): HTMLElement => {
  const row = made('li', 'row older');
  const more = made('button', '', 'show more');
  more.type = 'button';
  more.addEventListener('click', () => { onMore(shown + MORE_FINISHED); });
  row.append(made('span', 'state', `${String(shown)} of ${String(total)} finished tasks shown`), more);
  return row;
};

export const drawBoard = ({ rows, finished }: Board, onMore: (rows: number) => void): void => {
  const total = rows.length + (finished === undefined ? 0 : finished.total - finished.shown);
  must('board').hidden = total === 0;
  must('count').textContent = `${String(total)} task${total === 1 ? '' : 's'}`;
  must('rows').replaceChildren(...(finished === undefined ? [] : [olderOf(finished, onMore)]), ...rows.map(rowOf));
};
