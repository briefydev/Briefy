// `/chats`'s two daemon calls (`ui/chats-box.ts`): the list read when the dialog opens and again for older chats, and
// going on with a chat. The box says a call is under way, so a second Enter asks nothing. A list that lands after the box
// closed changes nothing; the answer to going on with a chat is said either way, and a refusal stays in the box where
// one is still open.
import { chatListResult } from '../core/rpc-chats.js';
import { CHATS_OPENING, CHATS_PAGE, firstAt, type ChatsAsk, type ChatsBox } from '../ui/chats-box.js';
import type { Result } from '../core/result.js';
import type { Session } from './session.js';
import { FAILED, type Tell } from '../ui/live.js';

/** The box with nothing under way and no refusal, `extra` laid over it. */
const settled = (box: ChatsBox, extra: Partial<ChatsBox>): ChatsBox => ({ list: box.list, limit: box.limit, at: box.at, ...extra });
/** The box still open, or null where it was closed meanwhile. */
const open = (s: Session): ChatsBox | null => s.state().ui.chats ?? null;

/** The list read for `limit` chats: in the box when it lands, the bar on the newest other chat at first and where it was
 *  after "Show older". */
const read = (s: Session, limit: number, changed: () => void): void => {
  void s.props.client.call('chat.list', { limit }).then((r) => {
    const box = open(s);
    if (box === null) return;
    const list = chatListResult.safeParse(r.ok ? r.value : null);
    s.patch({ chats: list.success ? settled(box, { list: list.data, limit, at: box.list === null ? firstAt(list.data) : box.at }) : settled(box, { refused: r.ok ? 'The chats could not be read: the daemon answered something else.' : r.error }) });
    changed();
  });
};

/** `/chats`: the box up at once, saying it reads, and the list in it when the daemon answers. */
export const openChats = (s: Session, changed: () => void): true => {
  s.patch({ chats: CHATS_OPENING });
  read(s, CHATS_PAGE, changed);
  return true;
};

/** Going on with a chat: the box closes and the daemon's reply is said, closed meanwhile or not, since the chat moved
 *  either way; a refusal stays in the box, or is said where Esc closed it. */
const opened = (s: Session, o: { readonly say: Tell; readonly changed: () => void }, r: Result<unknown, string>): void => {
  const box = open(s);
  if (r.ok) {
    if (box !== null) s.patch({ chats: null });
    if (typeof r.value === 'string') o.say(r.value);
  } else if (box === null) o.say(r.error, '', FAILED);
  else s.patch({ chats: settled(box, { refused: r.error }) });
  o.changed();
};

/** A key's ask: older chats, or another chat gone on with. The box is marked busy first, so the next Enter waits. */
export const chatsAsked = (s: Session, o: { readonly say: Tell; readonly changed: () => void }, ask: ChatsAsk): void => {
  const box = open(s);
  if (box === null || box.busy === true) return;
  s.patch({ chats: { ...box, busy: true } });
  if (ask.kind === 'more') read(s, box.limit + CHATS_PAGE, o.changed);
  else void s.props.client.call('chat.open', { id: ask.id }).then((r) => { opened(s, o, r); });
};
