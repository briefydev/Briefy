// One Result kernel for every side effect (R9): callers branch on `ok`, never on thrown values.
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };
/** A git command run in `cwd`: its output, or what it said on failing. */
export type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

// The ES2024 typings do not yet name the runtime's cross-realm Error check.
declare global {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- Built-in declarations require interface merging.
  interface ErrorConstructor {
    isError(value: unknown): value is Error;
  }
}

export const toError = (cause: unknown): Error =>
  cause instanceof Error || Error.isError(cause) ? cause : new Error(typeof cause === 'string' ? cause : 'non-error thrown', { cause });

export const attempt = <T>(run: () => T): Result<T, Error> => {
  try {
    return ok(run());
  } catch (cause: unknown) {
    return err(toError(cause));
  }
};

export const tryCatch = async <T>(run: () => Promise<T>): Promise<Result<T, Error>> => {
  try {
    return ok(await run());
  } catch (cause: unknown) {
    return err(toError(cause));
  }
};

export const mapOk = <T, U, E>(r: Result<T, E>, f: (value: T) => U): Result<U, E> => (r.ok ? ok(f(r.value)) : r);
export const mapErr = <T, E, F>(r: Result<T, E>, f: (e: E) => F): Result<T, F> => (r.ok ? r : err(f(r.error)));

/** The rows a read gave, or none where it failed: for a reader with no error to report. */
export const valuesOf = <T>(r: Result<readonly T[], unknown>): readonly T[] => (r.ok ? r.value : []);

/** The value a read gave, or `other` where it failed: for a reader with no error to report. */
export const valueOr = <T, U>(r: Result<T, unknown>, other: U): T | U => (r.ok ? r.value : other);

/** The value a read gave; its error is thrown where it failed, for a caller that answers in one place for all it does. */
export const orThrow = <T>(r: Result<T, Error>): T => {
  if (!r.ok) throw r.error;
  return r.value;
};

/** A command's answer either way: the value, or the reason as the sentence the surface prints (R17). */
export const orError = (r: Result<string, string>): string => (r.ok ? r.value : r.error);
