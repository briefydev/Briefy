// How E171's daemon and clients talk to `run.ts`: one JSON line per fact on stdout, an error as one with its words.
// Written once here, apart from both, so neither's top level — each *is* its process — is ever imported (R7).

export const say = (line: Readonly<Record<string, unknown>>): void => {
  process.stdout.write(`${JSON.stringify(line)}\n`);
};

export const failed = (what: string, e: unknown): void => {
  say({ type: 'error', what, error: e instanceof Error ? e.message : String(e) });
};

/** **The process goes as `daemon.ts` goes** (its `shutdown`): once its work is stopped, whatever handle a stopped piece
 *  still holds. E171's daemon idled out and stopped, then waited on its loop to empty, and was counted alive 83 s
 *  later, on main and on the speed batch alike (2026-10-23): two gates read the stand, not the daemon. Every line said
 *  is written whole before it goes. */
export const leave = async (): Promise<never> => {
  await new Promise<void>((resolve) => {
    process.stdout.write('', () => {
      resolve();
    });
  });
  process.exit(Number(process.exitCode ?? 0));
};
