// The box an act that cannot be undone asks first (task row 74, `ui/confirm.ts`), drawn as every card is drawn — one
// component, only the content changes (row 10) — so it reads the way the reference CLI's own asking dialog reads: what
// it is about in the edge, what cannot be taken back in the warn ink under it, the work it names, then the question
// and the numbered answers, `No` first and on the bar.
import { about, BLANK, options, sentence, type Key } from './dialog.js';
import type { FrameInput } from './frame.js';
import type { Modal } from './cockpit.js';

/** The legend: Enter takes the answer the bar is on, the arrows walk it, Esc cancels — which is `No`. */
const KEYS: readonly Key[] = [{ key: '↵', word: 'take it' }, { key: '↑↓', word: 'select' }, { key: 'esc', word: 'cancel' }];

/** The box, laid out to `wide` columns, or null while none is up. Its answers are pinned under what it is about, as a
 *  card's are, and each answer's rows are that answer's to the pointer (`Modal.picks`, M1). */
export const confirmModal = (f: FrameInput, wide: number): Modal | null => {
  const box = f.ui.confirm ?? null;
  if (box === null) return null;
  const said = box.about === '' ? [] : about(box.about, { room: wide });
  const lead = [...(said.length === 0 ? [] : [BLANK]), ...sentence(box.question, { room: wide, kind: 'question' })];
  const rows = options([{ label: box.no }, { label: box.yes }, ...(box.other === undefined ? [] : [{ label: box.other.label }])], { bar: box.at, room: wide, kind: 'question' });
  return {
    id: 'confirm',
    kind: 'question',
    title: box.title,
    risk: box.risk,
    cells: said,
    pinned: [...lead, ...rows.flat()],
    picks: [...said.map(() => null), ...lead.map(() => null), ...rows.flatMap((r, i) => r.map(() => i))],
    keys: KEYS,
  };
};
