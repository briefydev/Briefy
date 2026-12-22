// A web page opened in your own browser, the way this machine opens one: the ChatGPT sign-in (`clients/login.ts`), and
// "Manage usage" on a plan's card (`harness/spill.ts`). A failure is said nowhere — the link is on screen already — and a
// drive of a throwaway home opens nothing (`BRIEFY_OPEN_PAGES=never`, as `clients/browser-host.ts` reads it).
// Your browser is yours, never marked for the daemon's sweep (`workers/owner-mark.ts asLaunched`).
import { spawn } from 'node:child_process';
import { asLaunched } from '../workers/owner-mark.js';

export const openPage = (url: string): void => {
  if (process.env['BRIEFY_OPEN_PAGES'] === 'never') return;
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(opener, [url], { detached: true, stdio: 'ignore', env: asLaunched(process.env) }).on('error', () => undefined).unref();
};
