// One deadline for the whole batch. A stop drains workers before the caller reads their final usage.
export type BatchEnd = { readonly reason: 'settled' | 'deadline' | 'spend'; readonly filedAt: number; readonly endedAt: number };
type Window = { readonly timeoutMs: number; readonly over: () => boolean; readonly stop: () => Promise<void>; readonly now?: () => number };
const SAMPLE_MS = 100;
export const batchWindow = async (work: () => readonly Promise<unknown>[], o: Window): Promise<BatchEnd> => {
  const now = o.now ?? Date.now, filedAt = now();
  let timer: ReturnType<typeof setTimeout> | undefined, spending: ReturnType<typeof setInterval> | undefined;
  const cut = new Promise<BatchEnd['reason']>((resolve) => {
    timer = setTimeout(() => { resolve('deadline'); }, o.timeoutMs);
    spending = setInterval(() => { if (o.over()) resolve('spend'); }, SAMPLE_MS);
  });
  try {
    const settled = Promise.allSettled(work()).then(() => 'settled' as const);
    const reason = await Promise.race([settled, cut]);
    const endedAt = now();
    await o.stop();
    return { reason, filedAt, endedAt };
  } finally { clearTimeout(timer); clearInterval(spending); }
};
