// What the cockpit's own pointer leaves (`pointing.ts`): a named screen drawn over the cockpit — the keys, the
// board, a worker, the review, the files, the repos. Their rows carry what each stands for (`frame.ts`), so a press
// picks one the way the board's pointer always has (`ui/pointer.ts`, R25), and the pointer's hand is over the rows
// a press picks (task row 71). Out of `pointing.ts`, which is at the 300-line rule: a file at its cap is split.
import { withFocusedPane } from '../ui/cockpit-tree.js';
import { createPointer, type Held, type PointerInput } from '../ui/pointer.js';
import type { Session } from './session.js';
import type { Painter } from './paint.js';

type Act = PointerInput['act'];
type Deps = Pick<Act, 'say' | 'call'> & {
  /** The hand (`hand.ts`): a move over a named screen, its shape read off the rows the screen drew. */
  readonly screen: Act['hover'];
  readonly attachRepo: Act['repo'];
  readonly addFolder: Act['add'];
};

export const screenPointer = (s: Session, painter: Painter, o: Deps): ((report: string) => boolean) => {
  const held: { current: Held | null } = { current: null };
  return (report) => {
    const st = s.state();
    const pointer = createPointer({
      geometry: { hits: painter.lastPlan().map((r) => r.hit), left: 0 },
      board: { tree: st.tree, waiting: s.derived().waiting, selected: st.ui.selected },
      held,
      // A click picks a row; it never takes the keyboard (R27: a click that redirected every letter).
      act: {
        select: (taskId) => {
          s.patch({ selected: taskId });
        },
        repo: o.attachRepo,
        add: o.addFolder,
        say: o.say,
        call: o.call,
        // The cockpit's own wheel is handled before this and never reaches here; what is left is a named screen
        // over the cockpit — the review, the files — whose region is the whole terminal.
        scroll: (by) => {
          s.patch({ cockpit: withFocusedPane(s.state().ui.cockpit, (p) => ({ ...p, back: Math.max(0, p.back + by.rows) })) });
        },
        // Nothing lights under the pointer (§0, §3); its shape is the screen's own rows' to say.
        hover: o.screen,
      },
    });
    return pointer(report);
  };
};
