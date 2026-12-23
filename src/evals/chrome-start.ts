// A browser started in a test. The first start on a CI machine reads the whole binary off a cold disk, which can take
// longer than the launch waits; the next start finds it in memory.
import { NO_ANSWER } from '../browser/cdp.js';
import type { Result } from '../core/result.js';

/** The start, and one more where the browser only had not answered in time, said and counted. Any other failure — it
 *  exited, its pipe closed, its profile is taken — stands as it is. */
export const chromeStarted = async <T>(start: () => Promise<Result<T, string>>, say: (line: string) => void): Promise<Result<T, string>> => {
  const first = await start();
  if (first.ok || !first.error.endsWith(NO_ANSWER)) return first;
  say(`  browser: start retried, 1 of 1 · ${first.error}`);
  return start();
};
