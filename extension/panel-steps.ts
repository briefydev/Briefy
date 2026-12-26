// A turn's steps under its reply: a line each while the turn runs, and one line that says how many once it is over, which
// opens them again. The words are the daemon's, set as text.
import { made } from './page.js';

export type Step = { readonly callId: string; readonly state: string; readonly text: string; /** How far a long one is. */ readonly now?: string };
/** `now`: what the turn is at between its steps; it is no step and leaves no line. */
type Course = { readonly steps: readonly Step[]; readonly now: string; readonly open: boolean };
export type Steps = { readonly box: HTMLElement; readonly draw: (course: Course) => void };

const rowOf = (state: string, text: string, now = ''): HTMLElement => {
  const row = made('li', 'step');
  row.dataset['state'] = state;
  const dot = made('span', 'dot');
  dot.ariaHidden = 'true';
  row.append(dot, made('span', 'did', now === '' ? text : `${text} · ${now}`));
  return row;
};

export const stepsBox = (): Steps => {
  const box = made('details', 'steps');
  const count = made('summary');
  const list = made('ul');
  box.append(count, list);
  box.hidden = true;
  let drawn = '';
  let running = false;
  return {
    box,
    draw: ({ steps, now, open }) => {
      const at = open ? now : '';
      // A reply is drawn at each of its words; its steps only where they changed.
      const next = JSON.stringify([steps, at, open]);
      if (next === drawn) return;
      drawn = next;
      box.hidden = steps.length === 0 && at === '';
      // Folded as the turn ends, and from then on as the user left it.
      if (open !== running) box.open = open;
      running = open;
      box.classList.toggle('running', open);
      count.textContent = `${String(steps.length)} step${steps.length === 1 ? '' : 's'}`;
      // A call its turn ended on never said how it went, and no longer runs.
      const rows = steps.map((s) => rowOf(!open && s.state === 'running' ? 'left' : s.state, s.text, open ? s.now : ''));
      list.replaceChildren(...rows, ...(at === '' ? [] : [rowOf('', at)]));
    },
  };
};
