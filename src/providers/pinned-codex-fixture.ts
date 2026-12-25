// The pinned Codex release as CI installs it, started as Briefy starts it: for the tests of what that release answers.
import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { vi, type TestContext } from 'vitest';
import type { AppServer } from './codex-app.js';
import { onPath } from './cli-bins.js';
import { nativeOwner } from './native-owner.js';
import { nativePolicy } from './native-policy.js';
import { NATIVE_RUNTIME_IDENTITY } from './native-runtime.js';
import { ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { needs } from '../workers/jail-fixture.js';
import * as fences from '../workers/keeper-lock.js';

const PINNED = `codex-${NATIVE_RUNTIME_IDENTITY.version}`;

/** The lifetime lock is macOS's alone. Elsewhere a plain open file takes its place: these cases are about the server. */
const lockHere = (profile: string): void => {
  if (process.platform === 'darwin') return;
  const fd = openSync(join(profile, 'briefy-owner.lock'), 'w');
  vi.spyOn(fences, 'lifetimeLock').mockResolvedValue(ok({ fd, close: () => { closeSync(fd); } }));
};

/** The server in a home of the test's own, on Briefy's policy with `config` beside it. The case is left out where the
 *  release, or one of `facts`, is not here. The caller ends it with `stopNativeOwner`. */
export const pinnedOwner = async (ctx: Pick<TestContext, 'skip'>, o: { readonly config?: Readonly<Record<string, unknown>>; readonly facts?: Readonly<Record<string, boolean>> } = {}): Promise<AppServer> => {
  const bin = onPath(PINNED);
  needs(ctx, { [`Codex ${NATIVE_RUNTIME_IDENTITY.version} on the PATH as ${PINNED}`]: bin !== null, ...o.facts });
  if (bin === null) throw new Error(`${PINNED} is not on the PATH`);
  const profile = await tempDir();
  vi.stubEnv('HOME', await tempDir());
  lockHere(profile);
  const policy = await nativePolicy(bin, profile);
  if (!policy.ok) throw new Error(policy.error);
  const owner = await nativeOwner({ profile, bin, generation: PINNED, config: { ...policy.value.config, ...o.config } });
  if (!owner.ok) throw new Error(owner.error);
  return owner.value;
};
