// Grant records (M14.0, plan §0e): what an "always" on a card actually means, written down — scoped to one repo,
// expiring, listable, revocable, and matched exactly. The old form was a `rule` memory that applied to every repo,
// never expired, and matched a command's first two words, so allowing `git push` allowed `git push --force`
// (§12). A grant is none of those things: it is one tool, one exact target, one repo, until a date — and, for the
// one card that covers a whole session rather than a call, one machine (`EVERY_REPO`, T61).
import type { Db } from './db.js';
import { GRANT } from '../core/budgets.js';
import { siteOf } from '../core/site.js';
import { localDate } from '../core/time.js';
import { attempt, type Result } from '../core/result.js';

export type Grant = {
  readonly id: number;
  readonly repo: string;
  readonly tool: string;
  /** Exactly what was allowed: the whole command for a shell tool, the tool's blast radius otherwise. */
  readonly target: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly used: number;
  readonly lastUsedAt: number | null;
  readonly revokedAt: number | null;
  /** Who asked for it: the worker on the card. */
  readonly source: string;
};

export type GrantStore = {
  readonly grant: (g: Omit<Grant, 'id' | 'used' | 'lastUsedAt' | 'revokedAt'>) => Result<number, Error>;
  /** The live grant that matches exactly, if one does — and it is counted as used. */
  readonly matchGrant: (o: { readonly repo: string; readonly tool: string; readonly target: string; readonly now: number }) => Result<Grant | null, Error>;
  readonly grants: (repo: string) => Result<readonly Grant[], Error>;
  readonly revokeGrant: (id: number, now: number) => Result<boolean, Error>;
};

/** **The repo column of a grant that is not about one repo** (T61). A card covering a worker's whole session asks
 *  the same question in every checkout — its target is the *kind* of reach, not a path — so the "always" that
 *  answers it is the machine's, not one repo's: the drive answered it three times in thirty minutes and the third
 *  was a folder it had never seen. It is written under this mark, listed by every repo's `/grants`, and revoked
 *  from any of them. No real repo is spelled `*` — a repo is an absolute path — which is what makes the column
 *  safe to share.
 *
 *  It widens nothing else: a match is still tool *and* exact target, so a machine-wide row can only ever answer
 *  the card it was given at. */
export const EVERY_REPO = '*';

export const GRANTS_V18: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS grants (id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, tool TEXT NOT NULL, target TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, last_used_at INTEGER, revoked_at INTEGER, source TEXT NOT NULL DEFAULT \'\')',
  'CREATE INDEX IF NOT EXISTS grants_scope ON grants (repo, tool, target)',
];

const grantRow = (row: Record<string, unknown>): Grant => ({
  id: Number(row['id']),
  repo: String(row['repo']),
  tool: String(row['tool']),
  target: String(row['target']),
  createdAt: Number(row['created_at']),
  expiresAt: Number(row['expires_at']),
  used: Number(row['used']),
  lastUsedAt: row['last_used_at'] === null ? null : Number(row['last_used_at']),
  revokedAt: row['revoked_at'] === null ? null : Number(row['revoked_at']),
  source: String(row['source']),
});

export const grantStore = (db: Db): GrantStore => {
  const insert = db.prepare('INSERT INTO grants (repo, tool, target, created_at, expires_at, source) VALUES (?, ?, ?, ?, ?, ?)');
  const find = db.prepare('SELECT * FROM grants WHERE repo IN (?, ?) AND tool = ? AND target = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1');
  const use = db.prepare('UPDATE grants SET used = used + 1, last_used_at = ? WHERE id = ?');
  const list = db.prepare('SELECT * FROM grants WHERE repo IN (?, ?) ORDER BY id DESC');
  const revoke = db.prepare('UPDATE grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL');
  return {
    grant: (g) => attempt(() => Number(insert.run(g.repo, g.tool, g.target, g.createdAt, g.expiresAt, g.source).lastInsertRowid)),
    matchGrant: ({ repo, tool, target, now }) =>
      attempt(() => {
        const row = find.get(repo, EVERY_REPO, tool, target, now);
        if (row === undefined) return null;
        const found = grantRow(row);
        use.run(now, found.id);
        return { ...found, used: found.used + 1, lastUsedAt: now };
      }),
    grants: (repo) => attempt(() => list.all(repo, EVERY_REPO).map(grantRow)),
    revokeGrant: (id, now) => attempt(() => revoke.run(now, id).changes > 0),
  };
};

/** The tool a site's grant is recorded under: its target is the site and port. */
export const EGRESS_GRANT = 'egress';
/** The tool an "any site for this task" is recorded under (`any-site.ts`): its target is the task. */
export const ANY_SITE_GRANT = 'any-site';
/** The end of a grant its task's close ends, not a date. */
export const NO_DATE = Number.MAX_SAFE_INTEGER;
export const siteTarget = (host: string, port: number, tunnel?: true): string => `${host.includes(':') ? `[${host}]` : host}:${String(port)}${tunnel === true ? '/tcp' : ''}`;
const HTTP = 80, HTTPS = 443;
/** Where a site is reached. `tunnel`: a raw connection to a port but 443 (`workers/egress.ts EgressAsk`). */
export type SiteAt = { readonly host: string; readonly port: number; readonly tunnel?: true | undefined };
/** **Whether an "always for this repo" covers this host and port**, for a worker's reach and the chat's alike: given for
 *  its site, which takes in its hosts. An old grant that names no port covers the web's own ports, never another, and one for
 *  a port's web pages no `tunnel` to it. */
export const siteGranted = (store: Pick<GrantStore, 'matchGrant'>, { repo, host, port, tunnel }: { readonly repo: string } & SiteAt): boolean =>
  [...new Set([siteOf(host), host].flatMap((at) => [siteTarget(at, port, tunnel), ...(tunnel !== true && (port === HTTP || port === HTTPS) ? [at] : [])]))].some((target) => {
    const g = store.matchGrant({ repo, tool: EGRESS_GRANT, target, now: Date.now() });
    return g.ok && g.value !== null;
  });

/** The sites a card asks about, and the repo whose grants of them are its yes. */
export type SitesAsked = { readonly repo: string; readonly at: readonly SiteAt[] };
type Cards = { readonly pending?: () => readonly { readonly questionId: string; readonly sites?: SitesAsked }[]; readonly answer?: (questionId: string, answer: string) => boolean };
/** **Your "always for this repo" for a site**, kept, and the yes of every card up whose sites this repo's grants now all
 *  cover: a card for one more site than that still asks. A card that cannot be answered stays up. */
export const allowSite = (d: { readonly store: Pick<GrantStore, 'grant' | 'matchGrant'>; readonly asker: Cards; readonly repo: string }, { host, port, tunnel, source }: SiteAt & { readonly source: string }): void => {
  const now = Date.now(), { store, asker, repo } = d;
  store.grant({ repo, tool: EGRESS_GRANT, target: siteTarget(host, port, tunnel), createdAt: now, expiresAt: now + GRANT.ttlMs, source });
  for (const { questionId, sites } of [...(asker.pending?.() ?? [])]) {
    if (sites?.repo === repo && sites.at.length > 0 && sites.at.every((at) => siteGranted(store, { repo, ...at }))) attempt(() => asker.answer?.(questionId, 'y'));
  }
};

/** Whether a grant still holds, in the few words a person needs: revoked, run out on its own, or good until a date or
 *  the landing of its task's work. One owner, because `/grants` says it in a line and the memory modal says it in a column (R7). */
export const grantState = (g: Grant, now: number): string =>
  g.revokedAt !== null ? 'revoked' : g.expiresAt === NO_DATE ? 'until its work lands' : g.expiresAt <= now ? 'expired' : `until ${localDate(g.expiresAt)}`;

