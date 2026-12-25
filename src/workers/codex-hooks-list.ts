// The hooks Codex itself says there are. Where the user has turned hooks off, Briefy's own still need the feature on, and Codex
// then asks whether to trust every other hook it finds: each of those is named off for the session, by the key and hash it is
// listed with.
import { join } from 'node:path';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { inTime, releaseServer, warmServer } from '../providers/codex-app.js';
import { trustFlags, type HookTrust } from './codex-hooks.js';
import type { OwnStart } from './own-start.js';
import { BORN } from './owner-mark.js';
import { objectIn, writeMade } from './room-home.js';

const LISTED = z.object({ data: z.array(z.object({ hooks: z.array(z.object({ key: z.string(), currentHash: z.string(), enabled: z.boolean(), trustStatus: z.string() })) })) });
const TRUST = z.record(z.string(), z.object({ trusted_hash: z.string(), enabled: z.boolean() }));
const fileIn = (home: string): string => join(home, 'briefy-hooks-off.json');
const ASKED = 'your Codex settings turn hooks off, and Codex may ask you about hooks as this tab opens: “Continue without trusting” keeps them off';
/** How long Codex may take to list them; its answer came in well under a second. */
const LIST_S = 10;

type Where = { readonly home: string; readonly cwd: string; readonly file: string; /** The session's own variables, so that Codex reads what the session does. */ readonly env?: NodeJS.ProcessEnv | undefined };
/** `trust`: what the session's command line has Codex trust. */
export const listed = async ({ home, cwd, file, trust, env }: Where & { readonly trust?: HookTrust }): Promise<Result<z.infer<typeof LISTED>, string>> => {
  // It may be at work in the user's shared plugin folder, so it ends by itself.
  const owner = {}, { PATH = '/usr/bin:/bin', HOME = home } = process.env;
  try {
    const server = await warmServer(file, { features: { hooks: true } }, { ownLogin: true, owner, ends: true, confined: { key: `${home}${trust === undefined ? '' : ' with its trust'}`, program: file, jail: { wrap: (program, args) => ({ file: program, args: [...args, ...(trust === undefined ? [] : trustFlags(trust))] }) }, env: { ...(env ?? { PATH, HOME }), CODEX_HOME: home, [BORN]: '1' } } });
    if (!server.ok) return server;
    const said = await inTime(LIST_S, server.value.call('hooks/list', { cwds: [cwd] }));
    if (!said.ok) return said;
    const read = LISTED.safeParse(said.value);
    return read.success ? ok(read.data) : err('its list could not be read');
  } finally {
    releaseServer(owner);
  }
};

/** Has Codex list the hooks there are, and keeps them for the session's start. Answers what to say where it could not, or
 *  where the project's are not among them: it lists those of a project the user trusts. */
export const hooksListed = async ({ trusts, ...where }: Where & Pick<OwnStart, 'trusts'>): Promise<readonly string[]> => {
  const said = await listed(where);
  writeMade(fileIn(where.home), JSON.stringify(said.ok ? Object.fromEntries(said.value.data.flatMap(({ hooks }) => hooks).map(({ key, currentHash }) => [key, { trusted_hash: currentHash, enabled: false }])) : {}));
  return said.ok && trusts !== null ? [] : [ASKED];
};
/** Each of them, known to Codex and off. */
export const hooksOff = (home: string): HookTrust => {
  const read = TRUST.safeParse(objectIn(fileIn(home)));
  return read.success ? read.data : {};
};
