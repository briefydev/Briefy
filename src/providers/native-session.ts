import type { NativeLaunchIdentity } from '../core/native-assignment.js';
// Every lease rechecks the private profile and exact runtime; workers and chat then share the same native owner.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { join } from 'node:path';
import { briefyCodexProfile } from './login-homes.js';
import { nativeRuntime } from './native-runtime.js';
import { NATIVE_CATALOG_FILE, nativePolicy } from './native-policy.js';
import { settleProfile } from './native-profile.js';
import { readNativeFile } from './native-files.js';
import { nativeOwner, nativeOwnerIdentity } from './native-owner.js';
import type { AppServer } from './codex-app.js';

export type NativeSession = { readonly server: AppServer; readonly bin: string; readonly profile: string; readonly owner?: NativeLaunchIdentity | null };
let policy: { readonly key: string; readonly ready: ReturnType<typeof nativePolicy> } | null = null;

const prepared = async () => {
  const profile = await briefyCodexProfile();
  if (!profile.ok) return profile;
  const runtime = await nativeRuntime();
  if (!runtime.ok) return runtime;
  const settled = await settleProfile(profile.value, runtime.value.bin);
  if (!settled.ok) return settled;
  const key = `${runtime.value.generation}:${profile.value}`;
  if (policy?.key !== key) policy = { key, ready: nativePolicy(runtime.value.bin, profile.value) };
  const checked = await policy.ready;
  if (!checked.ok) return checked;
  const catalog = await tryCatch(() => readNativeFile(join(profile.value, NATIVE_CATALOG_FILE)));
  if (!catalog.ok || catalog.value !== checked.value.catalog) return err('Briefy’s pinned Codex catalog changed. Restart Briefy to restore its verified catalog, then retry; the login choice is unchanged.');
  return ok({ profile: profile.value, bin: runtime.value.bin, key, policy: checked.value });
};

export const nativeCatalog = async (): Promise<Result<string, string>> => {
  const next = await prepared();
  return next.ok ? ok(next.value.policy.catalog) : next;
};

export const nativeSession = async (): Promise<Result<NativeSession, string>> => {
  const next = await prepared();
  if (!next.ok) return next;
  const { profile, bin, key, policy } = next.value;
  const server = await nativeOwner({ profile, bin, generation: key, config: policy.config });
  if (!server.ok) return server;
  return ok({ server: server.value, bin, profile, owner: nativeOwnerIdentity(server.value) });
};
