// The chat's pictures (`turn.picture`): held a few at a time, and drawn under the line you typed or the call that gave one.
import type { Stamped } from '../core/events.js';
import type { ImageProtocol } from './paint/image.js';
import type { Row } from './paint/model.js';
import { pictureFold, pictureLine, pictureRows } from './screens/picture-rows.js';
import type { Keyed } from './state.js';

export type ChatPicture = Extract<Stamped, { type: 'turn.picture' }>;
/** Each is a whole PNG held in memory and in the terminal. */
const KEPT = 8;

export const picturesAfter = (had: readonly ChatPicture[], e: ChatPicture): readonly ChatPicture[] => [...had, e].slice(-KEPT);

/** Whether `pic` stands under `l`: its call's row, or the line it was sent with. */
const holds = (l: Keyed, pic: ChatPicture): boolean =>
  (pic.callId === undefined ? l.kind === 'you' : l.kind === 'call' && l.callId === pic.callId) && 'turnId' in l && 'at' in l && l.turnId === pic.turnId && l.at >= pic.since;
/** Each picture by the line it stands under: the first of its turn id since its daemon started, as an earlier life's
 *  line of that id came before and a later life's comes after. */
const picturesAt = (screen: { readonly lines: readonly Keyed[]; readonly pictures: readonly ChatPicture[] }): ReadonlyMap<number, readonly ChatPicture[]> => {
  const out = new Map<number, ChatPicture[]>();
  for (const pic of screen.pictures) {
    const line = screen.lines.find((l) => holds(l, pic));
    if (line !== undefined) out.set(line.seq, [...(out.get(line.seq) ?? []), pic]);
  }
  return out;
};

/** How this terminal draws pictures, and the pictures by the line each stands under. */
export type PictureDrawing = { readonly images: ImageProtocol; readonly pictures: ReturnType<typeof picturesAt> };
export const pictureDrawing = (screen: Parameters<typeof picturesAt>[0], images: ImageProtocol = 'none'): PictureDrawing => ({ images, pictures: picturesAt(screen) });

type Drawing = PictureDrawing & { readonly width: number; readonly folds: Readonly<Record<string, boolean>>; readonly room?: number | undefined };

/** The pictures of the line `seq`, each grown or small as a press left it; `subject` is the chat's in the fold map. */
export const chatPictures = (seq: number, d: Drawing, subject: string): readonly Row[] =>
  (d.pictures.get(seq) ?? []).flatMap((pic) => {
    const { png, width, height } = pic;
    const size = width === undefined || height === undefined ? '' : ` · ${String(width)}×${String(height)}`;
    if (png === undefined || width === undefined || height === undefined) return [pictureLine(`image${size} · ${pic.undrawn ?? 'not drawn'}`, { to: d.width })];
    const id = pictureFold(pic.id);
    return pictureRows({ png, width, height }, { to: d.width, images: d.images, fold: { id, open: d.folds[`${subject}:${id}`] === true }, room: d.room });
  });
