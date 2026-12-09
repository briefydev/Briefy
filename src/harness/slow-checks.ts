// Slow verdicts are durable observations of an existing run, never receipts or requests to execute a check.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import type { DeclaredSlowCheck } from './checks.js';

const HOME = '~/';
const MAX_BYTES = 65_536;
const fullTree = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u);
const bodySchema = z.object({
  name: z.string(),
  tree: fullTree,
  status: z.enum(['pending', 'green', 'red']),
  evidence: z.string().refine((text) => text.trim() !== '', { error: 'evidence must not be blank' }),
});
export type SlowVerdict = Readonly<z.infer<typeof bodySchema>> & { readonly path: string };

/** A declaration's location for this tree. Relative paths belong to the repo, never the daemon's cwd. */
const verdictPath = (cwd: string, verdict: string, tree: string): string => {
  const path = verdict.replaceAll('{tree}', tree);
  return resolve(cwd, path === '~' ? homedir() : path.startsWith(HOME) ? join(homedir(), path.slice(HOME.length)) : path);
};

const usableDeclaration = (d: DeclaredSlowCheck): boolean =>
  d.name.trim() !== '' && d.verdict.trim() !== '' && !d.verdict.includes('\0') &&
  (!d.verdict.startsWith('~') || d.verdict === '~' || d.verdict.startsWith(HOME));

const requestedPath = (cwd: string, declared: DeclaredSlowCheck, tree: string): Result<string, string> => {
  if (!fullTree.safeParse(tree).success) return err(`${declared.name} verdict: expected a full Git tree hash`);
  if (!usableDeclaration(declared)) return err('invalid slow verdict declaration: a name and usable verdict path are required');
  return ok(verdictPath(cwd, declared.verdict, tree));
};

/** One bounded buffer, including a sentinel byte: a growing file cannot turn this into an unbounded read.
 *  Nonblocking open also bounds the wait for a pipe's peer; fstat then refuses every non-regular handle.
 *  Only ENOENT at open means unpublished: failures after opening remain explicit read problems. */
const readBody = async (path: string): Promise<Result<string | null, Error>> => {
  const opened = await tryCatch(() => open(path, constants.O_RDONLY | constants.O_NONBLOCK));
  if (!opened.ok) return 'code' in opened.error && opened.error.code === 'ENOENT' ? ok(null) : opened;
  const handle = opened.value;
  return tryCatch(async () => {
    try {
      if (!(await handle.stat()).isFile()) throw new Error('not a regular file');
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let bytes = 0;
      while (bytes < buffer.length) {
        const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes, null);
        if (bytesRead === 0) break;
        bytes += bytesRead;
      }
      if (bytes > MAX_BYTES) throw new Error(`exceeds ${String(MAX_BYTES)} bytes`);
      const text = attempt(() => new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytes)));
      if (!text.ok) throw new Error('invalid UTF-8');
      return text.value;
    } finally {
      await handle.close();
    }
  });
};

/** Observe a declared slow check; the repo is responsible for publishing its verdict. */
export const readSlowCheck = async (cwd: string, declared: DeclaredSlowCheck, tree: string): Promise<Result<SlowVerdict, string>> => {
  const requested = requestedPath(cwd, declared, tree);
  if (!requested.ok) return requested;
  const path = requested.value;
  const problem = (why: string): Result<never, string> => err(`${declared.name} verdict at ${path}: ${why}`);
  const read = await readBody(path);
  if (!read.ok) return problem(read.error.message);
  const text = read.value;
  if (text === null) return ok({ name: declared.name, tree, path, status: 'pending', evidence: 'No verdict published for this tree' });
  const json = attempt((): unknown => JSON.parse(text));
  if (!json.ok) return problem('invalid JSON');
  const body = bodySchema.safeParse(json.value);
  if (!body.success) return problem(`invalid verdict: ${body.error.message}`);
  if (body.data.name !== declared.name || body.data.tree !== tree) return problem('identity mismatch: expected the declared name and requested tree');
  return ok({ ...body.data, path });
};
