// Only the Bun FFI surface Briefy uses, matching this machine's ABI (size_t is 64-bit): process-env.ts's sysctl, the
// lifetime lock's flock, a connection's peer (`peer.ts`), and the physical footprint a worker is weighed by (`footprint.ts`).
declare module 'bun:ffi' {
  export const read: { readonly i32: (pointer: number) => number };
  export function dlopen(path: string, symbols: { readonly flock: { readonly args: readonly string[]; readonly returns: string }; readonly __error: { readonly args: readonly string[]; readonly returns: string } }): {
    readonly symbols: { readonly flock: (fd: number, operation: number) => number; readonly __error: () => number };
    readonly close: () => void;
  };
  export function dlopen(path: string, symbols: { readonly flock: { readonly args: readonly string[]; readonly returns: string }; readonly __errno_location: { readonly args: readonly string[]; readonly returns: string } }): {
    readonly symbols: { readonly flock: (fd: number, operation: number) => number; readonly __errno_location: () => number };
    readonly close: () => void;
  };
  export function dlopen(path: string, symbols: { readonly sysctl: { readonly args: readonly string[]; readonly returns: string } }): {
    readonly symbols: { readonly sysctl: (...args: [mib: Int32Array, count: number, bytes: Uint8Array | Uint32Array, size: BigUint64Array, next: null, length: number]) => number };
    readonly close: () => void;
  };
  export function dlopen(path: string, symbols: { readonly getsockopt: { readonly args: readonly string[]; readonly returns: string } }): {
    readonly symbols: { readonly getsockopt: (...args: [fd: number, level: number, option: number, value: Int32Array, size: Uint32Array]) => number };
    readonly close: () => void;
  };
  export function dlopen(path: string, symbols: { readonly proc_pid_rusage: { readonly args: readonly string[]; readonly returns: string } }): {
    readonly symbols: { readonly proc_pid_rusage: (pid: number, flavor: number, info: BigUint64Array) => number };
    readonly close: () => void;
  };
}
