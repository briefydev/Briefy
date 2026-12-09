// A set of listeners and the two things done with one: add it (getting the way to remove it back), and tell
// every one something. The terminal and its test stand-in both keep two of these.
export type Listeners<T> = {
  readonly add: (listener: (value: T) => void) => () => void;
  readonly emit: (value: T) => void;
};

export const createListeners = <T>(): Listeners<T> => {
  const all = new Set<(value: T) => void>();
  return {
    add: (l) => {
      all.add(l);
      return () => {
        all.delete(l);
      };
    },
    emit: (value) => {
      for (const l of all) l(value);
    },
  };
};
