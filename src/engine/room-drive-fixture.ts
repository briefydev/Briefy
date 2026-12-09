// An agent's room open in the real client, for the tests that drive one (the card tray's, the terminal size's): its
// own screen as the daemon answers it, at the size its terminal says it is, opened by a click on its row.
import { clickOn, emitted, mount, settle, type Mounted } from './drive-fixture.js';
import { taskStarted } from './loop-fixture.js';

export const ROOM = '110';
export const REPO = '/r/triage';

type Size = { readonly cols: number; readonly rows: number };

/** The agent's own screen: `top` on its first row, a check can find it, and its prompt at the foot. */
export const cliScreen = (size: Size, top = ''): unknown => {
  const row = (t: string): unknown => [{ t, fg: '', bg: '', bold: false, dim: false, italic: false, underline: false, inverse: false, blink: false }];
  return { rows: Array.from({ length: size.rows }, (_, i) => row(i === 0 ? top : i === size.rows - 1 ? '> ' : '')), size, cursor: { row: size.rows - 1, col: 2, visible: true }, last: '', retired: 0 };
};

/** The room, started and opened: `screen` is asked each time the client fetches the terminal. */
export const inRoom = async (screen: () => unknown): Promise<Mounted> => {
  const m = mount({ size: { cols: 120, rows: 34 }, answer: (method) => (method === 'task.screen' ? screen() : method === 'room.clis' ? [{ id: 'codex', models: [], name: 'Codex', mark: '⬢' }] : null) });
  emitted(m, ...taskStarted({ taskId: ROOM, workerId: 'w110', repo: REPO, brief: 'dark mode toggle' }).map((e) => (e.type === 'task.started' ? { ...e, adapter: 'codex', room: true as const, seq: 20, at: 20 } : { ...e, seq: 19, at: 19 })));
  await settle();
  clickOn(m, 'triage · 110');
  await settle();
  return m;
};

/** Every size the client told the daemon to give the terminal, in order. */
export const resizes = (m: Mounted): readonly unknown[] => m.fake.asked.filter((a) => a.method === 'task.resize').map((a) => a.params);
