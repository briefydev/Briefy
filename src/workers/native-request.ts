// A worker's private executor and facts directory cannot be rebound to a newer request.
import { attempt, err, ok, type Result } from '../core/result.js';
import { NATIVE_REFUSED } from '../core/words.js';
import type { NativeRequestAuthority } from './adapter.js';

const refused = 'The native task request changed or cannot be read. This assignment remains held; confirm its retirement before resuming on a fresh worker.';
export const nativeRequestBinding = ({ required }: { readonly required: boolean }): {
  readonly bind: (request: NativeRequestAuthority | undefined) => Result<void, string>;
  readonly check: () => Result<void, string>;
  readonly expected: () => string | undefined;
} => {
  let bound: NativeRequestAuthority | null = null;
  let revoked = false;
  const deny = (): Result<void, string> => { revoked = true; return err(`${NATIVE_REFUSED.authority} ${refused}`); };
  const check = (): Result<void, string> => {
    if (revoked) return deny();
    if (bound === null) return required ? deny() : ok(undefined);
    const read = attempt(bound.current);
    return read.ok && read.value.ok && read.value.value === bound.expected ? ok(undefined) : deny();
  };
  return {
    bind: (request) => {
      if (bound !== null && request?.expected !== bound.expected) return deny();
      if (bound === null && request !== undefined && request.expected !== '') bound = { ...request };
      return check();
    },
    check,
    expected: () => bound?.expected,
  };
};
