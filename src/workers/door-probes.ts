type Probe = (port: number) => Promise<boolean>;

/** Share unread-inventory observations across waiters and looks. Unseen doors get one check, including concurrent
 *  walks; remembered holders rotate through bounded retry batches so a freed door is eventually checked again. */
export const doorProbes = (size: number, retryWalks: number): ((check: Probe) => Probe) => {
  const held = new Set<number>();
  const probing = new Set<number>();
  return (check) => {
    const retry = new Set([...held].slice(0, Math.ceil(size / retryWalks)));
    for (const port of retry) {
      held.delete(port);
      held.add(port);
    }
    return async (port) => {
      if (probing.has(port) || (held.has(port) && !retry.has(port))) return true;
      probing.add(port);
      try {
        const busy = await check(port);
        if (busy) held.add(port);
        else held.delete(port);
        return busy;
      } finally {
        probing.delete(port);
      }
    };
  };
};
