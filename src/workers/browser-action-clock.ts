export type BrowserTiming = { readonly startedAt: number; readonly endedAt: number; readonly pageMs: number; readonly permissionMs: number };
export type ActionClock = {
  readonly time: <T>(part: 'pageMs' | 'permissionMs', work: () => Promise<T>) => Promise<T>;
  readonly finish: () => void;
};

/** Pin the sample to the task at entry, even if its worker changes tasks while a call is pending. */
export const actionClock = (record?: (sample: BrowserTiming) => void): ActionClock => {
  const startedAt = Date.now();
  const elapsed = { pageMs: 0, permissionMs: 0 };
  return {
    async time<T>(part: keyof typeof elapsed, work: () => Promise<T>): Promise<T> {
      const before = performance.now();
      try { return await work(); }
      finally { elapsed[part] += performance.now() - before; }
    },
    finish: (): void => record?.({ startedAt, endedAt: Date.now(), pageMs: Math.round(elapsed.pageMs), permissionMs: Math.round(elapsed.permissionMs) }),
  };
};
