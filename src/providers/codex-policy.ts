// **A chat on Codex's own tools where this computer's settings decide when Codex asks.** Its thread asks Briefy of every
// call; an administrator's file can set another policy above that, which the thread names as it opens. From then on a
// line typed at this machine runs on Codex's own tools as the computer sets them, git still asking at a push, and any
// other turn on Briefy's tools alone.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { AppServer } from './codex-app.js';
import { codexSandbox } from '../workers/codex-switches.js';
import { ANOTHER_POLICY, asksElsewhere, asksEveryCall, givenTo, imposedOn, keepsIn, projectFolders, variablesKept, type Imposed, type Table } from './codex-imposed.js';
import type { ChatFolder } from './codex-folder.js';
import { personServers, toolsAlone, type ThreadUnder } from './codex-servers.js';
import { picturesOn } from './codex-pictures.js';
import type { OwnDoor } from './types.js';

/** What a turn's thread is opened on. `alone`: Briefy's tools and no other. `shell`: the shell settings its commands
 *  start with. `unasked`: why a tool server's calls would not ask, or null. `joins`: whether another line may join its answer. */
export type Way = { readonly alone: boolean; readonly shell: Table | null; readonly unasked: string | null; readonly joins: boolean };
export const shellOf = ({ shell }: Way): Table => (shell === null ? {} : { shell_environment_policy: shell });
/** What a thread is opened on: its process, the turn's way, and who hears what this computer's settings change of it. */
export type On = { readonly server: AppServer; readonly way: Way; readonly heard: (way: Way, under: Pick<ThreadUnder, 'said' | 'hidden'>, server: AppServer) => void };
/** The thread's part of the settings its process loads, and whether it makes pictures. `asked`: whether a call of your
 *  tool servers has an answer there, as in a thread of Codex's own tools. `counted`: whether what a key pays for there is booked on it. */
export const underWay = async (cwd: string, { server, way, heard }: On, o: { readonly asked: boolean; readonly counted?: true; readonly folder?: ChatFolder | undefined }): Promise<Result<{ readonly config: Table; readonly pictures: boolean }, string>> => {
  const under = way.alone ? await toolsAlone(server, cwd) : await personServers(server, cwd, { ...o, unasked: way.unasked });
  if (!under.ok) return under;
  const pictures = o.asked ? await picturesOn(server, { counted: o.counted === true }) : { on: false, said: [] };
  heard(way, { ...under.value, said: [...under.value.said, ...pictures.said] }, server);
  return ok({ config: under.value.config, pictures: pictures.on && !way.alone });
};
/** Every call asked of Briefy. */
const ASKED: Way = { alone: false, shell: null, unasked: null, joins: true };
const ALONE: Way = { ...ASKED, alone: true };

type Answer = Readonly<Record<string, unknown>>;
type Found = { readonly why: string; readonly unasked: string | null; /** The variables a command keeps, where a setting names them. */ readonly keeps: readonly unknown[]; /** Why git could not ask at a push, by the settings above a thread's. */ readonly pushes: string | null; /** The project's `.codex` folders that Codex reads; null where it did not say. */ readonly folders: readonly string[] | null };

/** How Codex's own sandbox may keep git from a folder of Briefy's. */
const sandboxOn = (folders: Found['folders']): ReturnType<typeof codexSandbox> => (folders === null ? Promise.resolve('whose settings could not be read') : codexSandbox(folders));
const ASKING: readonly unknown[] = ['untrusted', 'on-request', 'on-failure'];

const found = (answer: Answer, read: Result<Imposed, string>): Found => {
  // The thread's own answer decides here: a Codex too old to say what is required is read as requiring nothing.
  const where = read.ok ? asksElsewhere({ ...read.value, required: read.value.required ?? {} }) : null;
  const why = where ?? ANOTHER_POLICY;
  return {
    why, unasked: ASKING.includes(answer['approvalPolicy'] ?? 'untrusted') && asksEveryCall({ approvalsReviewer: answer['approvalsReviewer'] }) ? null : why,
    keeps: read.ok ? keepsIn(read.value.config) : [], pushes: read.ok ? variablesKept(read.value) : null,
    folders: read.ok ? projectFolders(read.value) : null,
  };
};

const typedSaid = (why: string, o: { readonly inside: boolean }): string => `${why}. What you type here runs on Codex’s own tools as this computer sets them${o.inside ? ', in Briefy’s sandbox' : ', and git still asks you at a push'}. While that holds, undo (^Z) does not cover the edits Codex makes with its own tools in this chat.`;
const aloneSaid = (why: string): string => `${why}. This turn uses Briefy’s tools alone: your tool servers and Codex’s own shell are not used while that holds. A Codex room runs as this computer sets it.`;

export type ChatPolicy = {
  /** What the turn running now opens on. */
  readonly way: () => Promise<Way>;
  /** Reads what a thread opened on `ASKED` answered: true where its asks do not all come to Briefy. */
  readonly changed: (server: AppServer, answer: Answer) => Promise<boolean>;
  readonly known: () => boolean;
  /** What this computer's settings change of a thread opened on a way. */
  readonly heard: On['heard'];
  /** What a turn on that way says first, each line once in the chat. */
  readonly told: (way: Way) => readonly string[];
  readonly close: () => Promise<void>;
};

/** `inside`: whether the thread's process runs in Briefy's sandbox, which refuses a push at the request. `said`: what the
 *  chat was told, where another thread of it tells it too. */
export const chatPolicy = (own: OwnDoor | null, o: { readonly cwd: string; readonly inside: () => boolean; readonly said?: Set<string> | undefined }): ChatPolicy => {
  let on: Found | null = null, typed: Promise<Result<Way, string>> | null = null, done = (): void => undefined;
  // Kept by the way: a thread opened ahead of its first line can be on another than that line's turn.
  const said = o.said ?? new Set<string>(), whyOn = new Map<Way, string>(), heard = new Map<Way, readonly string[]>();
  /** Git asks at a push by variables of its own, so a command has to be given them. */
  const typedWay = async ({ unasked, keeps, pushes, folders }: Found): Promise<Result<Way, string>> => {
    if (o.inside()) return ok({ ...ASKED, unasked, joins: false });
    if (pushes !== null) return err(pushes);
    const started = await tryCatch(async () => own?.asYou?.start(() => sandboxOn(folders)));
    if (!started.ok) return err(started.error.message);
    if (started.value === undefined) return err('git cannot ask at a push in this chat');
    const { env } = started.value;
    done = started.value.done;
    return ok({ alone: false, unasked, joins: false, shell: givenTo(keeps, env) });
  };
  return {
    known: () => on !== null,
    heard: (way, under) => { heard.set(way, under.said); },
    told: (way) => {
      const fresh = [whyOn.get(way) ?? [], heard.get(way) ?? []].flat().filter((line) => !said.has(line));
      fresh.forEach((line) => said.add(line));
      return fresh;
    },
    changed: async (server, answer) => {
      if (own === null || asksEveryCall(answer)) return false;
      on = found(answer, await imposedOn(server, o.cwd));
      return true;
    },
    way: async () => {
      if (on === null) return ASKED;
      const mine = own?.typed?.() === true ? await (typed ??= typedWay(on)) : null;
      if (mine?.ok === true) { whyOn.set(mine.value, typedSaid(on.why, { inside: o.inside() })); return mine.value; }
      whyOn.set(ALONE, aloneSaid(mine === null ? on.why : `${on.why}, and ${mine.error}`));
      return ALONE;
    },
    close: async () => { await typed; done(); },
  };
};
