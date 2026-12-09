// Pushable async iterable: the streaming-input side of a long-lived session.
// A queue plus a waiter list is the simplest structure that never drops or reorders.
export type Channel<T> = AsyncIterable<T> & {
  push(value: T): void;
  close(): void;
};

export const channel = <T>(): Channel<T> => {
  const buffer: T[] = [];
  const waiters: ((r: IteratorResult<T>) => void)[] = [];
  let closed = false;

  const next = (): Promise<IteratorResult<T>> => {
    if (buffer.length > 0) {
      const value = buffer.shift();
      if (value !== undefined) return Promise.resolve({ value, done: false });
    }
    if (closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => waiters.push(resolve));
  };

  const close = (): void => {
    closed = true;
    for (const waiter of waiters.splice(0)) waiter({ value: undefined, done: true });
  };

  return {
    push(value) {
      if (closed) return; // a closed channel drops late pushes instead of leaking them to nobody
      const waiter = waiters.shift();
      if (waiter) waiter({ value, done: false });
      else buffer.push(value);
    },
    close,
    [Symbol.asyncIterator]: () => ({
      next,
      return: () => {
        close();
        return Promise.resolve({ value: undefined, done: true });
      },
    }),
  };
};
