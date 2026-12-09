// **What a rest destructuring took out on purpose** — `const { secret: taken, ...rest } = o` — said to be meant. The
// linter reads a binding nothing uses as a mistake, and `void taken`, how this was said before, is refused by it since
// 2026-11 (a `void` is for a call's result). One call says it instead, and names what was left out where it is read.
export const leftOut = (...taken: readonly unknown[]): void => {
  if (taken.length === 0) throw new Error('leftOut names what was taken out');
};
