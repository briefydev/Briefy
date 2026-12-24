// The chat's pictures on their way to the screen: those sent with a line, and those a tool gave back. A tool's stand
// under its row, and the row holds words alone: a picture whole in it would be stored with every call.
import { BOOT_AT } from '../core/boot.js';
import type { EventBus } from '../core/events.js';
import { tryCatch, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { pngSizeOf } from '../ui/paint/png.js';
import { drawnIn, drawnOf, pictureAt, type Encoded } from './picture.js';

/** The line or the call a picture stands under. */
type Under = { readonly bus: Pick<EventBus, 'emit'>; readonly turnId: string; readonly callId?: string };

const emitted = (under: Under, images: readonly Encoded[]): Promise<void> => {
  const { bus, ...of } = under;
  const id = [String(BOOT_AT), ...Object.values(of)].join('-');
  return drawnOf(images, (picture, i) => { bus.emit({ type: 'turn.picture', ...of, since: BOOT_AT, id: `${id}-${String(i)}`, ...picture }); });
};

/** One at a time: a run of screenshots never starts a program each at once. */
let line: Promise<unknown> = Promise.resolve();
const inLine = (work: () => Promise<void>): void => { line = line.then(() => tryCatch(work)); };

/** Pictures made ready for a terminal and said, behind what the caller does next. */
export const drawPictures = (under: Under, images: readonly Encoded[]): void => { if (images.length > 0) inLine(() => emitted(under, images)); };

const encoded = (mediaType: unknown, data: unknown): Encoded | null => (typeof mediaType === 'string' && typeof data === 'string' ? { mediaType, data } : null);
/** ACP holds each block of an answer inside one of its own. */
const inner = (block: unknown): unknown => (isObject(block) && block['type'] === 'content' ? block['content'] : block);
/** The picture a block of an answer is: the Messages API's shape, or MCP's, which ACP and Codex pass on. One named by an
 *  address alone is left as it came. */
const pictureIn = (block: unknown): Encoded | null => {
  if (!isObject(block) || block['type'] !== 'image') return null;
  const source = block['source'];
  return isObject(source) ? encoded(source['media_type'], source['data']) : encoded(block['mimeType'], block['data']);
};

const HEAD_CHARS = 64;
const said = (image: Encoded): string => {
  const size = pngSizeOf(Buffer.from(image.data.slice(0, HEAD_CHARS), 'base64'));
  return size === null ? '[image]' : `[image · ${String(size.width)}×${String(size.height)}]`;
};

type Apart = { readonly words: unknown; readonly images: readonly Encoded[] };
const apartIn = (blocks: readonly unknown[]): Apart => {
  const parts = blocks.map((block) => ({ block, held: inner(block), image: pictureIn(inner(block)) }));
  const images = parts.flatMap(({ image }) => (image === null ? [] : [image]));
  if (images.length === 0) return { words: blocks, images };
  const texts = parts.flatMap(({ held, image }) => (image !== null ? [said(image)] : isObject(held) && typeof held['text'] === 'string' ? [held['text']] : []));
  const words = texts.length === parts.length ? texts.join('\n') : parts.map(({ block, image }) => (image === null ? block : { type: 'text', text: said(image) }));
  return { words, images };
};
const apart = (output: unknown): Apart => {
  if (Array.isArray(output)) return apartIn(output);
  if (!isObject(output) || !Array.isArray(output['content'])) return { words: output, images: [] };
  const { words, images } = apartIn(output['content']);
  return { words: images.length === 0 ? output : { ...output, content: words }, images };
};

/** A tool's answer as its row keeps it: each picture said in words where it stood, and drawn under the row. The answer
 *  itself is never changed: its CLI hands the model its own. */
export const picturesApart = (under: Under, output: unknown): unknown => {
  const { words, images } = apart(output);
  drawPictures(under, images);
  return words;
};

/** The pictures one of Briefy's own tools opened or made, by where its answer says they are. */
export const drawOpened = (under: Under, answer: Result<unknown, unknown>): void => {
  const paths = answer.ok ? drawnIn(answer.value) : [];
  if (paths.length > 0) inLine(async () => {
    const images = await Promise.all(paths.map((path) => tryCatch(() => pictureAt(path))));
    await emitted(under, images.flatMap((image) => (image.ok && image.value !== null ? [image.value] : [])));
  });
};
