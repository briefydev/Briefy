// Pictures pasted on the field or dropped on the panel wait above the field for the next line, each with a button that
// takes it away; what is not taken is said under them (`panel-held.ts`). They go with the line as its `images`, and
// the line keeps a small copy of each to draw them.
import type { SentImage, ToPanel } from '../src/browser/protocol.js';
import { glyph, made, must } from './page.js';
import { lineOf, nameFor, notTaken, signAfter, takes, type Offered, type Sign } from './panel-held.js';

/** A picture as a sent line draws it. */
export type Shown = { readonly name: string; readonly src: string };
type Held = Shown & SentImage & { readonly thumb: string };
export type Pictures = {
  /** The line to send from the words typed, and what goes with it; null where there is nothing to send, or its pictures
   *  would reach no daemon that takes them. */
  readonly line: (typed: string) => { readonly input: string; readonly images: readonly SentImage[]; readonly shown: readonly Shown[] } | null;
  /** The pictures went with a line. */
  readonly sent: () => void;
  /** Something the daemon said, or 'gone' for the connection: whether it takes pictures follows from it. */
  readonly heard: (type: ToPanel['type'] | 'gone') => void;
  readonly any: () => boolean;
};

const CROSS = 'M7 7l10 10M17 7L7 17';
/** The longer side of a sent line's copy, in pixels: twice what the line draws. */
const THUMB_PX = 128;
const THUMB_QUALITY = 0.8;

const read = async (file: File): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => { if (typeof r.result === 'string') resolve(r.result); else reject(new Error('unread')); };
  r.onerror = () => { reject(r.error ?? new Error('unread')); };
  r.readAsDataURL(file);
});
/** A small copy for the line to keep; it throws where the file is no picture the browser can draw. */
const thumbOf = async (src: string): Promise<string> => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const scale = Math.min(1, THUMB_PX / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * scale));
  c.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const g = c.getContext('2d');
  if (g === null) throw new Error('no canvas');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', THUMB_QUALITY);
};
const heldOf = async (file: File, name: string): Promise<Held | null> => {
  try {
    const src = await read(file);
    return { name, src, thumb: await thumbOf(src), mediaType: file.type === 'image/png' ? 'image/png' : 'image/jpeg', data: src.slice(src.indexOf(',') + 1) };
  } catch {
    return null;
  }
};

/** A sent line's pictures, over its words; a kept copy that is not one of these pictures is not drawn. */
export const picturesOf = (shown: readonly Shown[] | undefined): readonly HTMLElement[] => {
  const row = made('div', 'pictures');
  for (const p of shown ?? []) {
    if (!p.src.startsWith('data:image/jpeg;base64,')) continue;
    const img = made('img');
    img.alt = p.name;
    img.src = p.src;
    row.append(img);
  }
  return row.children.length === 0 ? [] : [row];
};

type Options = { readonly field: HTMLElement; /** What is held changed. */ readonly onChange: () => void };
export const installPictures = ({ field, onChange }: Options): Pictures => {
  const box = must('held'), why = must('refused'), heard = must('heard');
  let held: Held[] = [], queue = Promise.resolve(), sign: Sign = 'unknown';
  const say = (refused: string | null): void => {
    why.textContent = refused ?? '';
    why.hidden = refused === null;
  };
  const remove = (p: Held): void => {
    const at = held.indexOf(p);
    held = held.filter((h) => h !== p);
    draw();
    heard.textContent = `Removed ${p.name}`;
    // The keyboard stays among the pictures, then goes back to the field.
    const next = box.querySelectorAll('button')[Math.min(at, held.length - 1)];
    (next ?? field).focus();
    onChange();
  };
  const draw = (): void => {
    box.replaceChildren(...held.map((p) => {
      const item = made('div', 'picture'), img = made('img'), x = made('button');
      img.alt = p.name;
      img.src = p.src;
      x.type = 'button';
      x.ariaLabel = `Remove ${p.name}`;
      x.title = x.ariaLabel;
      x.append(glyph(CROSS));
      x.addEventListener('click', () => { remove(p); });
      item.append(img, x);
      return item;
    }));
    box.hidden = held.length === 0;
  };
  /** One offer at a time, so each counts what the one before it took. */
  const offer = (files: readonly File[], from: 'paste' | 'drop'): void => {
    queue = queue.then(async () => {
      if (sign === 'drops') {
        say(notTaken(files.reduce<string[]>((names, f) => [...names, nameFor(names, from === 'paste' ? null : f.name)], [])));
        return;
      }
      const { taken, refused } = takes<File & Offered>(files, { count: held.length, chars: held.reduce((n, p) => n + p.data.length, 0) });
      const unread: string[] = [];
      for (const file of taken) {
        const name = nameFor(held.map((p) => p.name), from === 'paste' ? null : file.name), p = await heldOf(file, name);
        if (p === null) unread.push(name);
        else held.push(p);
      }
      say([refused, ...unread.map((n) => `${n} was not added: it could not be read as a picture.`)].filter((s) => s !== null).join(' ') || null);
      draw();
      if (taken.length > unread.length) heard.textContent = `${String(held.length)} ${held.length === 1 ? 'picture' : 'pictures'} for the next line`;
      onChange();
    });
  };
  field.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    // Words copied with the picture still go in the field.
    if (e.clipboardData?.getData('text/plain') === '') e.preventDefault();
    offer(files, 'paste');
  });
  // A file dropped anywhere on the panel: left to the browser, it would open in the panel's place.
  const isFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') === true;
  document.addEventListener('dragover', (e) => {
    if (!isFiles(e) || e.dataTransfer === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('drop', (e) => {
    if (!isFiles(e)) return;
    e.preventDefault();
    offer([...(e.dataTransfer?.files ?? [])], 'drop');
  });
  return {
    line: (typed) => {
      const input = lineOf(typed, held.map((p) => p.name));
      return input === '' || (held.length > 0 && sign !== 'takes') ? null : { input, images: held.map(({ mediaType, data }) => ({ mediaType, data })), shown: held.map(({ name, thumb }) => ({ name, src: thumb })) };
    },
    sent: () => {
      held = [];
      say(null);
      draw();
      onChange();
    },
    heard: (type) => {
      sign = type === 'gone' ? 'unknown' : signAfter(sign, type);
      if (sign !== 'drops' || held.length === 0) return;
      const names = held.map((p) => p.name);
      held = [];
      say(notTaken(names));
      draw();
      onChange();
    },
    any: () => held.length > 0,
  };
};
