// The one downloader (R2, R7): a URL as bytes, or one line saying why not. Two things Briefy fetches for a
// user who asked for them — the phone helper's APK (T22) and the local eye's model and server (T6) — and both
// say the same thing when a network is not there, with their own word in front of it.
import { err, ok, type Result } from './result.js';

/** The bytes at a URL, redirects followed, or why not. `who` is the word the caller's errors already start
 *  with, so a line reads `device: …` or `eye: …` and a person knows which download it was. */
export const download = async (who: string, url: string): Promise<Result<Buffer, string>> => {
  try {
    const res = await fetch(url, { redirect: 'follow' });
    return res.ok ? ok(Buffer.from(await res.arrayBuffer())) : err(`${who}: ${url} answered ${String(res.status)}`);
  } catch (e: unknown) {
    return err(`${who}: ${url} could not be fetched — ${e instanceof Error ? e.message : String(e)}`);
  }
};
