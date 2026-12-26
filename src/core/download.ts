// The one downloader (R2, R7): a URL as bytes, or one line saying why not, with the caller's own word in front of it.
// Briefy fetches the phone helper's APK through it, for a user who asked for it.
import { err, ok, type Result } from './result.js';

/** The bytes at a URL, redirects followed, or why not. `who` is the word the caller's errors already start
 *  with, so a line reads `device: …` and a person knows which download it was. */
export const download = async (who: string, url: string): Promise<Result<Buffer, string>> => {
  try {
    const res = await fetch(url, { redirect: 'follow' });
    return res.ok ? ok(Buffer.from(await res.arrayBuffer())) : err(`${who}: ${url} answered ${String(res.status)}`);
  } catch (e: unknown) {
    return err(`${who}: ${url} could not be fetched — ${e instanceof Error ? e.message : String(e)}`);
  }
};
