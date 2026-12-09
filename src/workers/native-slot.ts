// Fixed environment names bound registry growth across hosts/restarts. A kernel fence is inherited by each executor.
import { join } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { lifetimeLock } from './keeper-lock.js';
import { executorAuthorityRefusal, nativeExecutor, type NativeExecutor, type ExecutorCloser } from './native-executor.js';
import type { SpawnOptions } from './adapter.js';
import type { AppServer } from '../providers/codex-app.js';

const SLOTS = 64;
export type NativeSlot = NativeExecutor & { readonly environment: { readonly environmentId: string; readonly cwd: string } };

export const nativeSlot = async (o: SpawnOptions, session: { readonly server: AppServer; readonly bin: string; readonly profile: string }): Promise<Result<NativeSlot, string>> => {
  for (let i = 0; i < SLOTS; i += 1) {
    const environmentId = `briefy-slot-${String(i)}`;
    const fence = await lifetimeLock(join(session.profile, `${environmentId}.lock`));
    if (!fence.ok) {
      if (fence.error.kind === 'busy') continue;
      return err(fence.error.message);
    }
    const runner = await nativeExecutor(o, session.bin, fence.value.fd);
    if (!runner.ok) { fence.value.close(); return runner; }
    const close = async (who?: ExecutorCloser): Promise<void> => {
      try { await runner.value.close(who); }
      finally { fence.value.close(); }
    };
    const added = await session.server.call('environment/add', { environmentId, execServerUrl: runner.value.url, authBearerToken: runner.value.token });
    if (!added.ok) {
      await close('environment-add-failed');
      const refusal = executorAuthorityRefusal(await runner.value.gone);
      return refusal === null ? added : err(refusal);
    }
    return ok({ ...runner.value, close, environment: { environmentId, cwd: o.cwd } });
  }
  return err('Briefy’s native Codex executor slots are still busy or closing. Wait for the current workers, or restart Briefy and retry.');
};
