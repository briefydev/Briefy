// `briefy lid on [--battery] | off | status`: lid-closed mode (`harness/lid.ts`). It needs root to flip the one switch
// past a shut lid, so it is never on by itself: `on` installs a root launchd job with ONE macOS admin prompt, and `off`
// takes it away with one more and puts normal sleep back. macOS only — elsewhere the answer says so.
import { execFile } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { paths, writeWhole } from './core/paths.js';
import { err, ok, type Result } from './core/result.js';
import { BATTERY_FLOOR, forgetLid, LID_LABEL, LID_PLIST, LID_SCRIPT, lidFiles, lidMode, lidPlist, lidScript, shWord, type LidWant } from './harness/lid.js';

const run = promisify(execFile);

/** One file installed by its text, in base64: a new file `beside` gets the text, its owner and mode, and then the name
 *  `to`. A step that fails takes the new file away and fails the line. */
export const placeLine = (text: string, o: { readonly to: string; readonly mode: string; readonly beside: string; readonly owner?: string }): string => `{ ${[
  `made=$(/usr/bin/mktemp ${shWord(`${o.beside}.XXXXXXXX`)})`,
  `/bin/echo ${Buffer.from(text).toString('base64')} | /usr/bin/base64 -D > "$made"`,
  `/usr/sbin/chown ${o.owner ?? 'root:wheel'} "$made"`,
  `/bin/chmod ${o.mode} "$made"`,
  `/bin/mv -f "$made" ${shWord(o.to)}`,
].join(' && ')} || { /bin/rm -f "$made"; false; }; }`;

/** The shell line the admin prompt runs to install: both files root-owned, the job (re)loaded. */
export const installLine = (script: string, plist: string): string => [
  '/bin/mkdir -p -m 755 /Library/PrivilegedHelperTools',
  placeLine(script, { to: LID_SCRIPT, mode: '755', beside: LID_SCRIPT }),
  placeLine(plist, { to: LID_PLIST, mode: '644', beside: LID_SCRIPT }),
  `(/bin/launchctl bootout system/${LID_LABEL} 2>/dev/null; true)`,
  `/bin/launchctl bootstrap system ${LID_PLIST}`,
].join(' && ');

/** The shell line the admin prompt runs to remove it all and put normal sleep back. */
export const removeLine = (): string =>
  `(/bin/launchctl bootout system/${LID_LABEL} 2>/dev/null; true); /bin/rm -f ${LID_PLIST} ${LID_SCRIPT}; /usr/bin/pmset -a disablesleep 0`;

/** The AppleScript that asks for the admin password once and runs `line` as root. */
export const adminScript = (line: string): string => `do shell script "${line.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" with administrator privileges`;

const asAdmin = async (line: string): Promise<Result<string, string>> => {
  try {
    await run('/usr/bin/osascript', ['-e', adminScript(line)]);
    return ok('');
  } catch (cause) {
    const said = cause instanceof Error ? cause.message : String(cause);
    return err(/User canceled|-128/u.test(said) ? 'the admin prompt was cancelled: nothing changed' : `macOS refused: ${said.trim()}`);
  }
};

const installed = (): Promise<boolean> => access(LID_PLIST).then(() => true, () => false);

/** Whether sleep is held off right now, read off `pmset -g` (read-only). */
const heldNow = async (): Promise<boolean> => {
  const r = await run('/usr/bin/pmset', ['-g']).catch(() => ({ stdout: '' }));
  return /SleepDisabled\s+1/u.test(r.stdout);
};

const SAID: Readonly<Record<LidWant, string>> = {
  plugged: 'while work runs and the Mac is on its charger',
  battery: `while work runs, on the charger or on battery above ${String(BATTERY_FLOOR)}%`,
};

const on = async (want: LidWant): Promise<Result<string, string>> => {
  const done = await asAdmin(installLine(lidScript(lidFiles(paths.home).dir), lidPlist()));
  if (!done.ok) return done;
  await mkdir(lidFiles(paths.home).dir, { recursive: true });
  await writeWhole(lidFiles(paths.home).mode, want);
  return ok(`lid-closed mode on: the Mac stays awake with the lid shut ${SAID[want]}, and sleeps normally within 30 s of the work ending. It also sleeps on low battery or when hot. briefy lid off takes it away.`);
};

const off = async (): Promise<Result<string, string>> => {
  await forgetLid(paths.home);
  if (!(await installed())) return ok('lid-closed mode is off: closing the lid sleeps the Mac');
  const done = await asAdmin(removeLine());
  return done.ok ? ok('lid-closed mode off: the helper is removed and normal sleep is back') : done;
};

const status = async (): Promise<Result<string, string>> => {
  const [mode, there, held] = [await lidMode(paths.home), await installed(), await heldNow()];
  if (!there) return ok(`lid-closed mode is off: closing the lid sleeps the Mac and pauses work. briefy lid on keeps it working (one admin prompt)${held ? ' — note: sleep is held off right now by something else' : ''}`);
  const how = mode === null ? 'installed, but turned off (briefy lid on turns it back on)' : `on ${SAID[mode]}`;
  return ok(`lid-closed mode: ${how}. Right now sleep is ${held ? 'held off: work is running' : 'normal'}.`);
};

/** `briefy lid …`, from the words after it. */
export const lidVerb = async (args: readonly string[]): Promise<Result<string, string>> => {
  if (process.platform !== 'darwin') return err('lid-closed mode is for macOS only; on Linux set HandleLidSwitch=ignore in logind.conf yourself');
  const [word, ...rest] = args;
  if (word === 'on' && rest.every((a) => a === '--battery')) return on(rest.includes('--battery') ? 'battery' : 'plugged');
  if (word === 'off' && rest.length === 0) return off();
  if ((word === 'status' || word === undefined) && rest.length === 0) return status();
  return err('usage: briefy lid on [--battery] | off | status');
};
