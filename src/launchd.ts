// The scheduler is the OS's (research: "don't build a scheduler"): launchd keeps the daemon alive and starts it
// at login; Briefy only writes the plist and hands it over.
import { rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { paths } from './core/paths.js';
import { err, ok, tryCatch, type Result } from './core/result.js';
import { supervisorReady, tool } from './supervise.js';

const LABEL = 'dev.briefy.daemon';
const PLIST = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);

const escapeXml = (s: string): string => s.replace(/&/gu, '&amp;').replace(/</gu, '&lt;');

/** KeepAlive restarts a crashed daemon, never one that exited 0 on purpose — idle (`harness/idle.ts`), or another
 *  owning the socket — as systemd's on-failure does; RunAtLoad starts it at login; the working directory is the repo it serves. */
export const plistFor = (o: { readonly program: readonly string[]; readonly cwd: string; readonly log: string }): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    `  <key>Label</key><string>${LABEL}</string>`,
    `  <key>ProgramArguments</key><array>${o.program.map((word) => `<string>${escapeXml(word)}</string>`).join('')}</array>`,
    `  <key>WorkingDirectory</key><string>${escapeXml(o.cwd)}</string>`,
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
    `  <key>StandardOutPath</key><string>${escapeXml(o.log)}</string>`,
    `  <key>StandardErrorPath</key><string>${escapeXml(o.log)}</string>`,
    `  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${escapeXml(process.env['PATH'] ?? '/usr/bin:/bin')}</string><key>BRIEFY_SUPERVISOR</key><string>launchd</string></dict>`,
    // An update's successor is launchd's to start (scale step 4, `safe-update.ts`): the daemon leaves with 75, and is
    // started again within two seconds, not launchd's ten.
    '  <key>ThrottleInterval</key><integer>2</integer>',
    '</dict></plist>',
    '',
  ].join('\n');

const launchctl = tool('launchctl');

/** Writes the agent and loads it; a plist already loaded is unloaded first so the new one takes. */
export const installDaemon = async (cwd: string): Promise<Result<string, string>> => {
  const ready = await supervisorReady(dirname(PLIST));
  if (!ready.ok) return ready;
  const written = await tryCatch(() => writeFile(PLIST, plistFor({ program: ready.value, cwd, log: paths.log })));
  if (!written.ok) return err(written.error.message);
  await launchctl(['unload', PLIST]);
  const loaded = await launchctl(['load', '-w', PLIST]);
  return loaded.ok ? ok(`installed ${PLIST}: the daemon now starts at login and restarts if it dies`) : err(loaded.error.message);
};

export const uninstallDaemon = async (): Promise<Result<string, string>> => {
  await launchctl(['unload', PLIST]);
  const removed = await tryCatch(() => rm(PLIST, { force: true }));
  return removed.ok ? ok(`removed ${PLIST}`) : err(removed.error.message);
};
