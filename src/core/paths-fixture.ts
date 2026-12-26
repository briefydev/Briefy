import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

/** `paths.ts` with a settings file of the test file's own, for one that writes it or reads it whole. The files of a run
 *  share one home and run side by side, so a setting one of them wrote there is read by any other. */
export const ownConfig = async (real: <T>() => Promise<T>): Promise<typeof import('./paths.js')> => {
  const all = await real<typeof import('./paths.js')>();
  return { ...all, paths: { ...all.paths, config: join(all.paths.home, `config-${randomUUID()}.json`) } };
};
