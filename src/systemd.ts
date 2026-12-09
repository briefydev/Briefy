// The scheduler is the OS's, on Linux too (M15.1): a `systemd --user` unit keeps the daemon alive and starts
// it at login, so the first five minutes are the same on both platforms. Briefy writes the unit and hands it
// over; `launchd.ts` is the macOS half of the same promise.
import { supervisorReady, tool } from './supervise.js';
import { paths } from './core/paths.js';
import { err, ok, tryCatch, type Result } from './core/result.js';
import { rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const UNIT_NAME = 'briefy.service';
const UNIT = join(homedir(), '.config', 'systemd', 'user', UNIT_NAME);

/** Restart=always restarts a crashed daemon; WantedBy=default.target starts it at login; the working directory is the repo it serves. */
export const unitFor = (o: { readonly program: readonly string[]; readonly cwd: string; readonly log: string }): string =>
  [
    '[Unit]',
    'Description=briefy daemon',
    'After=default.target',
    '',
    '[Service]',
    `ExecStart=${o.program.join(' ')}`,
    `WorkingDirectory=${o.cwd}`,
    // The daemon exits 0 on purpose when another one already owns the socket; `always` restarted it every two
    // seconds until systemd gave up and marked the unit failed — with `briefy install` having said it worked.
    'Restart=on-failure',
    'RestartSec=2',
    `StandardOutput=append:${o.log}`,
    `StandardError=append:${o.log}`,
    `Environment="PATH=${process.env['PATH'] ?? '/usr/bin:/bin'}"`,
    // Scale step 4, untested on Linux: an update's successor is systemd's to start (the daemon leaves with 75,
    // `safe-update.ts`); a stop ends the daemon alone, so the room holder and its rooms run on (`KillMode=process`);
    // one worker killed for memory leaves the unit running (`OOMPolicy=continue`).
    'Environment="BRIEFY_SUPERVISOR=systemd"',
    'KillMode=process',
    'OOMPolicy=continue',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');

const systemctl = tool('systemctl', ['--user']);

/** Writes the unit, reloads, enables it now; a unit already running is restarted so the new one takes. */
export const installUnit = async (cwd: string): Promise<Result<string, string>> => {
  const ready = await supervisorReady(dirname(UNIT));
  if (!ready.ok) return ready;
  const written = await tryCatch(() => writeFile(UNIT, unitFor({ program: ready.value, cwd, log: paths.log })));
  if (!written.ok) return err(written.error.message);
  const reloaded = await systemctl(['daemon-reload']);
  if (!reloaded.ok) return err(`systemctl --user is not available here: ${reloaded.error.message}`);
  const enabled = await systemctl(['enable', '--now', UNIT_NAME]);
  if (!enabled.ok) return err(enabled.error.message);
  await systemctl(['restart', UNIT_NAME]);
  return ok(`installed ${UNIT}: the daemon now starts at login and restarts if it dies (systemctl --user status ${UNIT_NAME})`);
};

export const uninstallUnit = async (): Promise<Result<string, string>> => {
  await systemctl(['disable', '--now', UNIT_NAME]);
  const removed = await tryCatch(() => rm(UNIT, { force: true }));
  await systemctl(['daemon-reload']);
  return removed.ok ? ok(`removed ${UNIT}`) : err(removed.error.message);
};
