// Bun's own SQLite, declared to exactly what the adapter (`db.ts`, the one file allowed to name a
// runtime's SQLite) uses of it. Bun resolves the module at runtime; tsc only ever sees this.
declare module 'bun:sqlite' {
  type SqlValue = null | number | bigint | string | Uint8Array;
  export class Database {
    constructor(path: string, options?: { readonly readonly?: boolean });
    readonly inTransaction: boolean;
    exec(sql: string): void;
    prepare(sql: string): {
      all(...params: SqlValue[]): Record<string, SqlValue>[];
      get(...params: SqlValue[]): Record<string, SqlValue> | null;
      run(...params: SqlValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
    };
    close(): void;
  }
}
