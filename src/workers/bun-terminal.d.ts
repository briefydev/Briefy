// Bun's own pseudo-terminal, declared to exactly what `pty.ts` (the one file allowed to reach for it) uses of it. Bun
// provides the global at runtime; tsc only ever sees this — as `memory/bun-sqlite.d.ts` is for SQLite (task row 128).
declare namespace Bun {
  type Terminal = {
    write(data: string | Uint8Array): number;
    resize(cols: number, rows: number): void;
    close(): void;
  };
  type TerminalOptions = {
    readonly cols: number;
    readonly rows: number;
    readonly data: (terminal: Terminal, data: Uint8Array) => void;
    /** The pty's stream closed: the program and every child holding the terminal have let go of it. */
    readonly exit: (terminal: Terminal, status: number, signal: string | null) => void;
  };
  type Subprocess = {
    readonly pid: number;
    readonly exited: Promise<number>;
    /** Null where a signal ended it. */
    readonly exitCode: number | null;
    readonly terminal: Terminal | undefined;
  };
  function spawn(cmd: readonly string[], options: { readonly cwd: string; readonly env: Record<string, string>; readonly terminal: TerminalOptions }): Subprocess;
}
