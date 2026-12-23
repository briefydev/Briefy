// **Whose turn a chat's tools serve**, told to the bridge an outside CLI starts (`core/runtime.ts turnBridge`) by a file in
// Briefy's own home, read at each call (`clients/mcp.ts`). One file serves every turn of a chat: a turn writes its own
// capability into it, and between turns it names nobody, so the bridge can stay up and serve no one.
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { inside } from '../core/files.js';
import { makeHome, paths, writeOwnerOnly } from '../core/paths.js';
import { tryCatch } from '../core/result.js';

export type ToolOwner = {
  readonly file: string;
  readonly give: (owner: string) => Promise<void>;
  /** The turn is over: the file names nobody. False where it could not be written, and may name the turn still. */
  readonly rest: () => Promise<boolean>;
  /** The file taken away: whatever still holds it reaches no turn. */
  readonly drop: () => Promise<void>;
  /** Kept beside the file, for the next Briefy where this one is killed (`leftThreads`): the thread this chat holds open. */
  readonly holds: (thread: string) => Promise<void>;
  readonly close: () => Promise<void>;
};

const THREAD = 'thread';
/** Named by its process, so the next Briefy knows a chat's folder from one of its own. */
const mine = (kind: string): string => `${kind}-${String(process.pid)}-`;

/** The owner file of one chat in `cwd`, in a folder of its own. */
export const toolOwner = async (kind: 'acp' | 'codex', cwd: string): Promise<ToolOwner> => {
  await makeHome(paths.toolOwners);
  const root = await realpath(paths.toolOwners);
  if (inside(await realpath(cwd), root).ok) throw new Error('A chat’s tool-owner files must be outside the project');
  const directory = await mkdtemp(join(root, mine(kind))), file = join(directory, 'owner');
  return {
    file,
    give: (owner) => writeOwnerOnly(file, owner),
    rest: async () => (await tryCatch(() => writeOwnerOnly(file, ''))).ok,
    drop: () => rm(file, { force: true }),
    holds: (thread) => writeOwnerOnly(join(directory, THREAD), thread),
    close: () => rm(directory, { recursive: true, force: true }),
  };
};

/** The threads a Briefy that was killed left open, each with what forgets it. A folder that names none is taken away. */
export const leftThreads = async (kind: 'codex'): Promise<readonly { readonly thread: string; readonly forget: () => Promise<void> }[]> => {
  const names = await tryCatch(() => readdir(paths.toolOwners));
  const left = (names.ok ? names.value : []).filter((name) => name.startsWith(`${kind}-`) && !name.startsWith(mine(kind)));
  const found = await Promise.all(left.map(async (name) => {
    const at = join(paths.toolOwners, name), forget = (): Promise<void> => rm(at, { recursive: true, force: true });
    const thread = await tryCatch(async () => (await readFile(join(at, THREAD), 'utf8')).trim());
    if (thread.ok && thread.value !== '') return [{ thread: thread.value, forget }];
    await forget();
    return [];
  }));
  return found.flat();
};
