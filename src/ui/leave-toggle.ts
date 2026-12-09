// `ctrl+q` as a toggle between Briefy and the CLI you drive (task row 64, the owner's design) — in a CLI, the chord
// `keys.json` binds to leave is the same key. In a CLI it gives the keys back as it always did and goes to the Briefy tab,
// the CLI running on; on the Briefy tab it goes back to the CLI tab you left that way, while its CLI is still open, and
// hands it the keys as `^A a` does; on any other tab it goes to the Briefy tab. With nowhere to go it is the chord it
// was before. **A card waiting for you comes first** (cards follow their work, 2026-10-05): the key opens it here, on no
// tab jump (`card-home.ts summon`). **In a room it opens Briefy's line over the CLI** (2026-10-05, `room-keys.ts`), and
// from that line it goes on to the Briefy tab. Pure: a key and the state in, commands out.
import type { Command, KeyContext, Ui } from './keymap.js';
import { attachTo, detach } from './keymap-cockpit.js';
import { workerOfTab } from './cockpit-tree.js';
import { summon, tabShowing } from './card-home.js';
import { patch } from './keymap-cmd.js';
import { KEY } from './keys.js';
import { openRoom } from './tree.js';
import { openLine, shutLine } from './room-keys.js';
import { walkTabs } from './tab-walk.js';

/** How a task reads here: whether it is a CLI you drive, and its state — a row the keys hold, or the tree's node. */
type Driven = (taskId: string) => { readonly room?: boolean; readonly state: string; readonly closed?: boolean; readonly signedOut?: boolean } | undefined;

/** The CLI tab `ctrl+q` goes back to from the Briefy tab: the one you last left with it, while a tab still shows that
 *  CLI and it is still open (`tree.ts openRoom`) — where it is on the strip, and the label it wears (`✳ #57`). */
const backTo = (ui: Pick<Ui, 'cockpit' | 'leftRoom'>, task: Driven): { readonly at: number; readonly taskId: string; readonly label: string } | null => {
  const taskId = ui.leftRoom;
  if (taskId === undefined || !openRoom(task(taskId))) return null;
  const at = tabShowing(ui.cockpit, taskId);
  return at < 0 ? null : { at, taskId, label: ui.cockpit.tabs[at]?.label ?? `#${taskId}` };
};

/** A task as the keys' rows read it. */
const rowOf =
  (c: KeyContext): Driven =>
  (taskId) =>
    c.rows.find((r) => r.taskId === taskId);

/** The keys given back as the chord always gave them: a terminal's closed with them, your lines' address let go. */
const letGo = (c: KeyContext): readonly Command[] => (c.focus === 'pty' || c.ui.prompting === true ? detach(c.ui.attached) : c.ui.attached === null ? [] : [patch({ attached: null })]);

/** The tab you leave, remembered where it shows a CLI you drive that is still open: what `ctrl+q` comes back to. */
const leaving = (c: KeyContext): Partial<Ui> => {
  const taskId = c.ui.attached ?? workerOfTab(c.ui.cockpit);
  return taskId !== null && openRoom(rowOf(c)(taskId)) ? { leftRoom: taskId } : {};
};

/** The card that waits for you, opened here (`card-home.ts summon`), or null with none waiting. */
export const asked = (c: KeyContext): readonly Command[] | null => {
  const asks = c.asks ?? null;
  return asks === null ? null : summon(c.ui, asks);
};

/** You hold the keys of a room's CLI — not a worker's own terminal, which the chord leaves as it always did. */
const inRoom = (c: KeyContext): boolean => c.focus === 'pty' && c.ui.attached !== null && rowOf(c)(c.ui.attached)?.room === true;

/** `ctrl+q` on the Briefy tab with no CLI to go back to: it says so, rather than that it is not bound. */
export const nowhere = (): Command => ({ type: 'say', text: `no CLI to go back to — ${KEY.detach} in one brings you here` });

/** What the leave chord does here, or null where it has nowhere to go and the chord keeps its old meaning — which,
 *  for `ctrl+q` itself, is `nowhere` (`keymap.ts`). */
export const leaveToggle = (c: KeyContext): readonly Command[] | null => {
  if (inRoom(c)) return asked(c) ?? openLine();
  const card = asked(c);
  if (card !== null) return card;
  const cockpit = c.ui.cockpit;
  if (!cockpit.front) return [...letGo(c), patch({ cockpit: { ...cockpit, front: true }, ...leaving(c), ...(c.ui.prompting === true ? { prompting: false } : {}) })];
  if (c.ui.attached !== null) return letGo(c);
  const back = backTo(c.ui, rowOf(c));
  return back === null ? null : attachTo(back.taskId, { ...cockpit, at: back.at, front: false });
};

/** The bare keys on Briefy's own line, with nothing open over it: Esc, or Enter on nothing, shuts the line you opened
 *  over a room; ← and → on it empty walk the tabs (`tab-walk.ts`); Enter on an empty composer opens the card the bar names, as `ctrl+q` does, or a closed CLI again. */
export const lineKeys = (c: KeyContext): readonly Command[] | null => {
  if (c.focus !== 'input' || c.ui.prefix || c.ui.rowMenu !== null) return null;
  if (c.ui.prompting === true && (c.key.escape || (c.key.return && c.editor.text === ''))) return shutLine();
  return walkTabs(c) ?? signsIn(c) ?? onNothing(c);
};

/** `l` on Briefy's empty line over a room whose CLI shows its login screen — the bar's `ctrl+q l` (sign in on the fly):
 *  its CLI's own login, then the room again on it. Any other letter is a letter of your line. */
const signsIn = (c: KeyContext): readonly Command[] | null => {
  const room = c.ui.attached;
  const plain = c.input === 'l' && !c.key.ctrl && !c.key.meta && c.editor.text === '';
  return plain && c.ui.prompting === true && room !== null && rowOf(c)(room)?.signedOut === true ? [{ type: 'room-sign-in', taskId: room }] : null;
};

/** Enter on nothing: the card the bar names, else the closed CLI you are addressed to, opened again. */
const onNothing = (c: KeyContext): readonly Command[] | null => {
  if (!c.key.return || c.editor.text !== '') return null;
  const room = c.ui.attached;
  const reopen: readonly Command[] | null = room !== null && rowOf(c)(room)?.closed === true ? [{ type: 'call', method: 'task.attach', params: { taskId: room } }, { type: 'say', text: `#${room} is opening again` }] : null;
  return asked(c) ?? reopen;
};
