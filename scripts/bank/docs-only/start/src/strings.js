// Small string helpers.

export function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function slugify(text) {
  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function truncate(text, max, tail = '…') {
  return text.length <= max ? text : text.slice(0, Math.max(0, max - tail.length)) + tail;
}

function internalPad(text) {
  return ` ${text} `;
}

export const wordCount = (text) => text.split(/\s+/).filter(Boolean).length;

export { internalPad as pad };
