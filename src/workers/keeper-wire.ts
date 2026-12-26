// Only data crosses the holder's socket. Callbacks and account credentials never enter its journal.
import { z } from 'zod';
import { MODES } from '../core/intent.js';
import { tabNote } from '../core/board-row.js';
import { meterSchema } from '../core/meter.js';
import type { RoomNews } from './adapter.js';
import type { JailSpec } from './jail.js';
import { ownStart, type OwnStart } from './own-start.js';
import type { HeldPush } from './session-calls.js';
import { TerminalEnvironment } from './terminal-env.js';

const MAX_COLS = 500;
const MAX_ROWS = 200;
const paths = z.array(z.string());
const optionalPaths = paths.optional();
export const keeperSize = z.object({ cols: z.number().int().positive().max(MAX_COLS), rows: z.number().int().positive().max(MAX_ROWS) });
const jailShape = z.object({
  backend: z.enum(['seatbelt', 'bwrap', 'off']), worktree: z.string(), writable: paths,
  net: z.enum(['none', 'local', 'loopback', 'https', 'proxied']), home: z.string(), denied: paths, guarded: paths, vendor: paths,
  port: z.number().optional(), proxy: z.number().optional(), closed: optionalPaths,
  shared: optionalPaths, programs: z.array(z.object({ real: z.string(), named: z.string() })).optional(), cliOutside: z.object({ open: paths, shut: z.object({ folder: z.string(), but: paths }).optional() }).optional(), answers: z.string().optional(),
  pinned: optionalPaths, blanks: optionalPaths, scratch: z.string().optional(), goalFiles: z.string().optional(), linked: optionalPaths, reads: optionalPaths, named: optionalPaths, noTaskPort: z.literal(true).optional(),
  // Added in scale step 2, optional: a holder that reads none holds its room's jail open to the whole block, as before.
  doors: z.array(z.number()).optional(),
});
type ReadJail = z.infer<typeof jailShape>;
const jailRoots = (s: ReadJail): Pick<JailSpec, 'closed' | 'shared' | 'programs' | 'pinned' | 'blanks' | 'linked' | 'reads' | 'named'> => ({
  ...(s.closed === undefined ? {} : { closed: s.closed }), ...(s.linked === undefined ? {} : { linked: s.linked }),
  ...(s.reads === undefined ? {} : { reads: s.reads }),
  ...(s.shared === undefined ? {} : { shared: s.shared }), ...(s.pinned === undefined ? {} : { pinned: s.pinned }),
  ...(s.blanks === undefined ? {} : { blanks: s.blanks }), ...(s.named === undefined ? {} : { named: s.named }), ...(s.programs === undefined ? {} : { programs: s.programs }),
});
const jail = jailShape.transform((s): JailSpec => ({
  backend: s.backend, worktree: s.worktree, writable: s.writable, net: s.net, home: s.home,
  denied: s.denied, guarded: s.guarded, vendor: s.vendor, ...jailRoots(s), ...(s.noTaskPort === undefined ? {} : { noTaskPort: s.noTaskPort }),
  ...(s.port === undefined ? {} : { port: s.port }), ...(s.proxy === undefined ? {} : { proxy: s.proxy }),
  ...(s.cliOutside === undefined ? {} : { cliOutside: s.cliOutside }), ...(s.answers === undefined ? {} : { answers: s.answers }),
  ...(s.scratch === undefined ? {} : { scratch: s.scratch }), ...(s.goalFiles === undefined ? {} : { goalFiles: s.goalFiles }), ...(s.doors === undefined ? {} : { doors: s.doors }),
}));
/** A session asked for with no sandbox, and the environment of the terminal it was asked in. Read as unknown: an error over
 *  a named shape would quote a variable's name. */
const openShape = z.object({ environment: z.unknown(), own: ownStart.nullable(), joins: z.boolean() }).transform((sent) => ({ ...sent, environment: TerminalEnvironment.from(sent.environment) }));
export const keeperOpen = z.object({
  /** `jail` is the sandbox the session has whenever it is not open. */
  open: openShape.nullable().default(null),
  workerId: z.string(), adapter: z.string(), cwd: z.string(), mode: z.enum(MODES), jail,
  /** Its checkout's git dirs, where that has a store of its own (`daemon-git.ts storeAt`). */
  store: z.object({ gitdir: z.string(), common: z.string(), takenIn: z.boolean() }).nullable().default(null),
  vendorHome: z.string().nullable(), port: z.number(), profile: z.enum(['manual', 'auto-edits', 'full-auto', 'plan']),
  model: z.string().nullable(), fast: z.boolean(), ground: z.object({ fg: z.string(), bg: z.string() }).nullable(),
  context: z.array(z.object({ name: z.string(), command: paths, url: z.string() })),
  room: z.object({
    session: z.string(), resume: z.boolean(), cli: z.object({ file: z.string(), version: z.string(), note: z.string(), modelCatalog: z.string().optional() }),
    token: z.string().nullable(), first: z.string().nullable(), effort: z.string().nullable(), memory: z.string().nullable(),
    retune: z.boolean(), chat: z.array(z.object({ asked: z.string(), said: z.string() })).nullable(),
  }),
});
export type KeeperOpen = z.infer<typeof keeperOpen>;
/** The same as the daemon sends it: the variables are written out for the holder's socket alone. */
export type KeeperSent = Omit<KeeperOpen, 'open'> & { readonly open?: { readonly environment: Readonly<Record<string, string>> | null; readonly own: OwnStart | null; readonly joins: boolean } };

/** How the holder refuses an `open` whose boundary or login is not the one its live program runs under: that program is
 *  closed, and the room is to be opened again on the current one (`keeper-host.ts previousRoom`). The daemon opens it
 *  again at once on hearing this (`keeper-client.ts`). */
export const BOUNDARY_CHANGED = 'the room’s containment or login changed';
/** …and an `open` that ended before any program was started for it. */
export const NOT_STARTED = 'no program was started';
/** …for want of what signs it in there. The user gives it before the tab opens again. */
export const NEEDS_LOGIN = `${NOT_STARTED}: the tab has the sandbox, and its CLI signs in there on what is given to Briefy`;

/** A push the holder asks the daemon about, as git's own hook gives it. */
export const keeperPush = z.object({ at: z.string(), remote: z.string().nullable(), url: z.string().nullable(), refs: z.array(z.string()), whole: z.boolean(), exact: z.string(), allowed: z.string().nullable() }) satisfies z.ZodType<HeldPush>;

const roomNews = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reading'), state: z.enum(['starting', 'working', 'needs you', 'idle', 'unknown', 'closed']), line: z.string() }),
  z.object({ kind: z.literal('ended'), how: z.enum(['done', 'failed']) }),
  z.object({ kind: z.literal('session'), id: z.string() }), z.object({ kind: z.literal('asked'), prompt: z.string() }),
  z.object({ kind: z.literal('claimed'), text: z.string() }), z.object({ kind: z.literal('refused'), words: z.string() }),
  z.object({ kind: z.literal('signed-out') }), z.object({ kind: z.literal('model'), model: z.string(), effort: z.string().optional() }),
  z.object({ kind: z.literal('meter'), meter: meterSchema }), z.object({ kind: z.literal('exit'), code: z.number().nullable(), said: z.string() }),
  z.object({ kind: z.literal('setup'), said: z.string(), tab: tabNote.optional() }), z.object({ kind: z.literal('move') }),
]);
export const keeperNews = roomNews.transform((news): RoomNews => news.kind === 'model'
  ? { kind: 'model', model: news.model, ...(news.effort === undefined ? {} : { effort: news.effort }) }
  : news);

/** Account limits heard by the surviving forwarder reach the daemon’s existing quota bus. */
export const keeperLimit = z.object({ adapter: z.string(), status: z.enum(['allowed', 'allowed_warning', 'rejected']), utilization: z.number().nullable(), resetsAt: z.number().nullable(), window: z.string() });
