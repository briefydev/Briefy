// The part of a pane's picture that is in view.
import { partOf, type Placement } from '../paint/model.js';
import type { Canvas } from './canvas.js';
import type { Rect } from './layout.js';

/** A picture belongs to the visible part of its pane, from its row `from`. A column outside the field has no box. */
export const panePicture = (canvas: Canvas, picture: Placement, field: Rect, from = 0): void => {
  if (picture.column < 0 || picture.column >= field.w) return;
  const cols = Math.min(picture.cols, field.w - picture.column, canvas.cols - field.x - picture.column);
  const part = partOf(picture, from, Math.min(picture.rows - from, field.h, canvas.rows - field.y));
  if (cols > 0 && part !== null) canvas.place(field.y, { ...part, column: field.x + picture.column, cols });
};

/** The rest of the picture whose first row is scrolled away above `top`. */
export const pictureAbove = (canvas: Canvas, p: { readonly pictures?: readonly (Placement | null)[] }, top: number, field: Rect): void => {
  const at = p.pictures?.slice(0, top).findLastIndex((pic) => pic !== null) ?? -1;
  const picture = p.pictures?.[at];
  if (picture !== undefined && picture !== null && at + picture.rows > top) panePicture(canvas, picture, field, top - at);
};
