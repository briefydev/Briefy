// When a daemon stood in a process of its own (E91's, E171's) is told to go. **It imports nothing**: a daemon arms it
// before it loads its own graph, whose import alone is most of a boot on a loaded machine — armed after it, a stand
// that ended meanwhile was heard only once that graph had loaded, and one whose parent was already gone never was.

/** How often a daemon in a process of its own looks for its parent; the look never holds the process up. */
const PARENT_LOOK_MS = 1000;
/** launchd's pid: what an orphan's parent reads once the process that started it is gone. */
const ADOPTED = 1;

/** Its parent ends or closes its stdin, or its parent is gone — the daemon handed to launchd, its ppid changed —
 *  whatever became of the pipe's other end. A parent gone before this was armed is gone too: it reads launchd's pid. */
export const parentEnded = (): Promise<void> =>
  new Promise<void>((resolve) => {
    const parent = process.ppid;
    const told = (): void => {
      clearInterval(look);
      resolve();
    };
    const look = setInterval(() => { if (process.ppid !== parent) told(); }, PARENT_LOOK_MS);
    look.unref();
    if (parent === ADOPTED) told();
    process.stdin.once('end', told);
    process.stdin.once('close', told);
    process.stdin.resume();
  });
