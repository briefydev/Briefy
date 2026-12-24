// A step somebody waits on that may be held up elsewhere: said once it is slow, and gone on without once its time is spent.

/** `work`'s answer, or `late` once `ms` have passed; `slow` hears it is still awaited after `saidMs`. */
export const patiently = async <T>(work: Promise<T>, o: { readonly saidMs: number; readonly ms: number; readonly slow: () => void; readonly late: T }): Promise<T> => {
  const clocks: NodeJS.Timeout[] = [];
  const late = new Promise<T>((resolve) => { clocks.push(setTimeout(o.slow, o.saidMs), setTimeout(() => { resolve(o.late); }, o.ms)); });
  try {
    return await Promise.race([work, late]);
  } finally {
    for (const clock of clocks) clearTimeout(clock);
  }
};
