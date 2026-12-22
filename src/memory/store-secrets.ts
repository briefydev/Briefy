// A site's login, kept so the planner never sees it (T43): per origin, a username and a password, each sealed
// with AES-256-GCM under a key of this machine's own — `secrets.key` beside the store, thirty-two random bytes
// made on the first write, mode 0600 — and a fresh nonce per field. The rows are written by `/login <site>` in
// the chat alone, read by the daemon at the moment it fills a field (`browser/execute.ts`), and never printed:
// what leaves this file in clear is the value on its way into the page, and the list of origins that have one.
// A store with no file beside it — `:memory:`, a test's — seals under a key it made for itself and forgets.
// A door's token — Linear's key, Slack's two (plan step 2c) — is sealed the same way, under the same key, in a table
// of its own: the planner reads which sites have a login, and a door is not a site anyone signs in to.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { attempt, type Result } from '../core/result.js';
import { OWNER_ONLY } from '../core/paths.js';
import type { Db } from './db.js';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const ALGORITHM = 'aes-256-gcm';

type Login = { readonly username: string; readonly password: string };

export type SecretStore = {
  /** The login kept for a site, or null: the values in clear, for the hand that fills a field and nobody else. */
  readonly loginOf: (origin: string) => Login | null;
  /** A site's login kept, sealed; a second `/login` on the same site replaces the first. */
  readonly keepLogin: (origin: string, login: Login, at: number) => Result<void, Error>;
  readonly forgetLogin: (origin: string) => Result<boolean, Error>;
  /** The sites with a login kept — the origins alone, for `/login` with no site and for the planner's word. */
  readonly loginOrigins: () => readonly string[];
  /** A door's token in clear, for the door that dials with it and nothing else; null where none is kept. */
  readonly doorOf: (name: string) => string | null;
  /** Whether a door has a token kept, **without opening it**: what a surface that only says `connected` asks (the
   *  settings dialog), so the token is never decrypted for a question that does not need it. */
  readonly hasDoor: (name: string) => boolean;
  /** A door's token kept, sealed; a second keep of the same name replaces the first. */
  readonly keepDoor: (name: string, token: string, at: number) => Result<void, Error>;
  readonly forgetDoor: (name: string) => Result<boolean, Error>;
};

/** v26 (T43): a site's login, sealed. */
export const SECRETS_V26: readonly string[] = ['CREATE TABLE IF NOT EXISTS secrets (origin TEXT PRIMARY KEY, at INTEGER NOT NULL, username BLOB NOT NULL, password BLOB NOT NULL)'];
/** v33 (plan step 2c): a door's token, sealed. */
export const DOORS_V33: readonly string[] = ['CREATE TABLE IF NOT EXISTS doors (name TEXT PRIMARY KEY, at INTEGER NOT NULL, token BLOB NOT NULL)'];

/** The key beside the store: read when it is there, made — and kept for the owner alone — when it is not. Named only once
 *  it is whole: half a key would open nothing sealed under it, at every start after. */
const keyAt = (file: string | null): Buffer => {
  if (file === null) return randomBytes(KEY_BYTES);
  const kept = attempt(() => readFileSync(file));
  if (kept.ok) return kept.value;
  if (!('code' in kept.error) || kept.error.code !== 'ENOENT') throw kept.error;
  const key = randomBytes(KEY_BYTES), made = `${file}.${randomUUID()}.new`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(made, key, { mode: OWNER_ONLY, flag: 'wx', flush: true });
  renameSync(made, file);
  return key;
};

/** One value sealed: nonce · tag · ciphertext, in one blob. */
const seal = (key: Buffer, value: string): Buffer => {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce);
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
};
const TAG_BYTES = 16;
const open = (key: Buffer, blob: Buffer): string => {
  const nonce = blob.subarray(0, NONCE_BYTES);
  const tag = blob.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
  const decipher = createDecipheriv(ALGORITHM, key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(blob.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
};

const asBlob = (v: unknown): Buffer | null => (Buffer.isBuffer(v) ? v : v instanceof Uint8Array ? Buffer.from(v) : null);

/** `keyFile`: where the key lives, beside the store; null for a store with no file, whose key lives as long as it. */
export const secretStore = (db: Db, keyFile: string | null): SecretStore => {
  const one = db.prepare('SELECT username, password FROM secrets WHERE origin = ?');
  const put = db.prepare('INSERT INTO secrets (origin, at, username, password) VALUES (?, ?, ?, ?) ON CONFLICT (origin) DO UPDATE SET at = excluded.at, username = excluded.username, password = excluded.password');
  const drop = db.prepare('DELETE FROM secrets WHERE origin = ?');
  const all = db.prepare('SELECT origin FROM secrets ORDER BY origin ASC');
  const door = db.prepare('SELECT token FROM doors WHERE name = ?');
  const putDoor = db.prepare('INSERT INTO doors (name, at, token) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET at = excluded.at, token = excluded.token');
  const dropDoor = db.prepare('DELETE FROM doors WHERE name = ?');
  let key: Buffer | null = null;
  const theKey = (): Buffer => (key ??= keyAt(keyFile));
  return {
    loginOf: (origin) => {
      const row = one.get(origin);
      const username = asBlob(row?.['username']);
      const password = asBlob(row?.['password']);
      if (username === null || password === null) return null;
      const opened = attempt(() => ({ username: open(theKey(), username), password: open(theKey(), password) }));
      return opened.ok ? opened.value : null;
    },
    keepLogin: (origin, login, at) =>
      attempt(() => {
        put.run(origin, at, seal(theKey(), login.username), seal(theKey(), login.password));
      }),
    forgetLogin: (origin) => attempt(() => Number(drop.run(origin).changes) > 0),
    loginOrigins: () => all.all().map((row) => String(row['origin'])),
    doorOf: (name) => {
      const token = asBlob(door.get(name)?.['token']);
      const opened = token === null ? null : attempt(() => open(theKey(), token));
      return opened?.ok === true ? opened.value : null;
    },
    hasDoor: (name) => (door.get(name) ?? null) !== null,
    keepDoor: (name, token, at) =>
      attempt(() => {
        putDoor.run(name, at, seal(theKey(), token));
      }),
    forgetDoor: (name) => attempt(() => Number(dropDoor.run(name).changes) > 0),
  };
};
