// Briefy's mark on the toolbar button of the Chrome family, which takes no SVG for an icon: drawn from the shapes of
// `icon.svg`, which Firefox and Safari are given as it is. `src/clients/panel-look.test.ts` holds the two to one drawing.

/** The box the shapes are drawn in, and where the mark sits in it. */
const BOX = 48;
const BUTTON = 16;
const BUTTON_SHARP = 32;
const SIZES = [BUTTON, BUTTON_SHARP, BOX];
const AT = { x: 5, y: 8, scale: 0.9 };
const STROKE = 6;
const TILE = { d: 'M10 0h28a10 10 0 0 1 10 10v28a10 10 0 0 1-10 10h-28a10 10 0 0 1-10-10v-28a10 10 0 0 1 10-10z', color: '#11111d' };
const LINES = ['M5 2v30', 'M5.5 23a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0z'];
const LINE_COLOR = '#ebf9f2';
const BLOCK = { d: 'M29.5 3h9a1.5 1.5 0 0 1 1.5 1.5v17a1.5 1.5 0 0 1-1.5 1.5h-9a1.5 1.5 0 0 1-1.5-1.5v-17a1.5 1.5 0 0 1 1.5-1.5z', color: '#ff4fa3' };

const drawnAt = (size: number): ImageData | null => {
  const ctx = new OffscreenCanvas(size, size).getContext('2d');
  if (ctx === null) return null;
  ctx.scale(size / BOX, size / BOX);
  ctx.fillStyle = TILE.color;
  ctx.fill(new Path2D(TILE.d));
  ctx.translate(AT.x, AT.y);
  ctx.scale(AT.scale, AT.scale);
  ctx.strokeStyle = LINE_COLOR;
  ctx.lineWidth = STROKE;
  for (const d of LINES) ctx.stroke(new Path2D(d));
  ctx.fillStyle = BLOCK.color;
  ctx.fill(new Path2D(BLOCK.d));
  return ctx.getImageData(0, 0, size, size);
};

/** The mark put on the button, in a browser that can draw it and has a button to put it on; else nothing. */
export const showIcon = async (): Promise<void> => {
  const action: unknown = Reflect.get(chrome, 'action');
  if (typeof action !== 'object' || action === null || typeof OffscreenCanvas === 'undefined') return;
  const drawn = SIZES.flatMap((size) => {
    const image = drawnAt(size);
    return image === null ? [] : [[String(size), image] as const];
  });
  // A button without its mark still opens the panel.
  if (drawn.length > 0) await chrome.action.setIcon({ imageData: Object.fromEntries(drawn) }).catch(() => undefined);
};
