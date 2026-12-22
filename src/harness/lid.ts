// **Work goes on with the lid closed** (the owner, 2026-12-04). `awake.ts` holds idle sleep off while work runs, but on
// a Mac closing the lid sleeps the machine whatever a power assertion says, so a phone's task or a goal left overnight
// stopped the moment the laptop was shut. The only switch past that is `pmset -a disablesleep 1`, and only root may
// flip it — and, flipped, it stays flipped through a crash, a kill -9 or a reboot of whatever flipped it.
//
// So the switch is never the daemon's. A root launchd job runs a short sh script every `RUN_EVERY_S` seconds; the
// script reads two plain files in the owner's Briefy home and decides from them alone, against fixed words:
//   - `want`: `plugged` (only on the charger) or `battery` (on battery too, above `BATTERY_FLOOR` percent);
//   - `beat`: its modified time is the daemon's heartbeat, touched every `BEAT_EVERY_MS` while work holds the machine.
// Sleep is held off only while the beat is fresher than `FRESH_S`, the power allows it and the Mac reports no heat
// warning; anything else — the work over, the daemon killed, a restart that never came back, a reboot, low battery,
// heat — puts `disablesleep 0` back within `FRESH_S + RUN_EVERY_S` seconds. The script never runs or evaluates what
// the files hold, writes nothing in the home, and calls pmset only when the state should change. No socket, no sudoers
// line: the one admin prompt is the install (`briefy lid on`), and `briefy lid off` takes it all away again.
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Hold } from './awake.js';
import { writeWhole } from '../core/paths.js';

/** The two answers `briefy lid on` gives: on the charger only (the default), or on battery too (`--battery`). */
export type LidWant = 'plugged' | 'battery';
const LID_WANTS: readonly LidWant[] = ['plugged', 'battery'];
const isWant = (s: string): s is LidWant => LID_WANTS.some((w) => w === s);

/** The job's name, and where the install puts its two files. */
export const LID_LABEL = 'sh.briefy.lid';
export const LID_SCRIPT = `/Library/PrivilegedHelperTools/${LID_LABEL}`;
export const LID_PLIST = `/Library/LaunchDaemons/${LID_LABEL}.plist`;

/** How often launchd runs the script, how often the daemon touches the beat, and how old a beat may be. */
const RUN_EVERY_S = 10;
const BEAT_EVERY_MS = 5000;
export const FRESH_S = 20;
/** Below this, on battery, the Mac sleeps with the lid shut as it always did. */
export const BATTERY_FLOOR = 10;

/** The folder of the lid's plain files in a Briefy home: `mode` is the owner's choice (written by `briefy lid on`),
 *  `want` and `beat` are what the daemon says while work holds the machine. */
export const lidFiles = (home: string): { readonly dir: string; readonly mode: string; readonly want: string; readonly beat: string } => {
  const dir = join(home, 'lid');
  return { dir, mode: join(dir, 'mode'), want: join(dir, 'want'), beat: join(dir, 'beat') };
};

/** One word for sh, in single quotes: a home with a quote in its name is still one word. */
export const shWord = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** **The root script.** `pmset` is a parameter only so a test can hand it a fake; the install always bakes in
 *  `/usr/bin/pmset`. The home's folder is baked in too, so the job reads no environment of anybody's. */
export const lidScript = (dir: string, pmset = '/usr/bin/pmset'): string => `#!/bin/sh
# Briefy lid-closed mode, written by \`briefy lid on\`; \`briefy lid off\` removes it.
# Holds sleep off (pmset disablesleep 1) only while Briefy's heartbeat is fresh, the power allows it and the Mac
# reports no heat warning; otherwise puts normal sleep back. It reads two plain files and never runs what they hold.
PATH=/usr/bin:/bin:/usr/sbin:/sbin
DIR=${shWord(dir)}
PMSET=${shWord(pmset)}
FRESH=${String(FRESH_S)}
FLOOR=${String(BATTERY_FLOOR)}
want=''
if [ -f "$DIR/want" ] && [ ! -L "$DIR/want" ]; then want=$(head -c 16 "$DIR/want" 2>/dev/null | tr -d '\\n'); fi
on=0
if [ "$want" = plugged ] || [ "$want" = battery ]; then
  beat=0
  if [ -f "$DIR/beat" ] && [ ! -L "$DIR/beat" ]; then beat=$(stat -f %m "$DIR/beat" 2>/dev/null || echo 0); fi
  age=$(( $(date +%s) - beat ))
  therm=$("$PMSET" -g therm 2>/dev/null)
  hot=0
  limit=$(printf '%s\\n' "$therm" | sed -n 's/.*CPU_Speed_Limit[^0-9]*\\([0-9][0-9]*\\).*/\\1/p' | head -n 1)
  if [ -n "$limit" ] && [ "$limit" -lt 100 ]; then hot=1; fi
  level=$(printf '%s\\n' "$therm" | sed -n 's/.*[Tt]hermal warning level set to \\([0-9][0-9]*\\).*/\\1/p' | head -n 1)
  if [ -n "$level" ] && [ "$level" -gt 0 ]; then hot=1; fi
  if [ "$age" -ge 0 ] && [ "$age" -lt "$FRESH" ] && [ "$hot" = 0 ]; then
    batt=$("$PMSET" -g batt 2>/dev/null)
    if printf '%s\\n' "$batt" | grep -q "AC Power"; then on=1
    elif [ "$want" = battery ]; then
      pct=$(printf '%s\\n' "$batt" | sed -n 's/.*[^0-9]\\([0-9][0-9]*\\)%.*/\\1/p' | head -n 1)
      if [ -n "$pct" ] && [ "$pct" -ge "$FLOOR" ]; then on=1; fi
    fi
  fi
fi
now=$("$PMSET" -g 2>/dev/null | awk '/SleepDisabled/ { print $2 }')
[ -n "$now" ] || now=0
if [ "$now" != "$on" ]; then "$PMSET" -a disablesleep "$on"; fi
`;

/** **The launchd job**: the script, run at load and every `RUN_EVERY_S` seconds, as root. */
export const lidPlist = (): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LID_LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${LID_SCRIPT}</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>${String(RUN_EVERY_S)}</integer>
</dict>
</plist>
`;

/** The owner's choice as `briefy lid on` wrote it, or null: lid mode is off. */
export const lidMode = async (home: string): Promise<LidWant | null> => {
  const said = (await readFile(lidFiles(home).mode, 'utf8').catch(() => '')).trim();
  return isWant(said) ? said : null;
};

/** **The daemon's half**: while work holds the machine (`awake.ts`), say what the owner chose in `want` and touch
 *  `beat` every `BEAT_EVERY_MS`. Released, the beat stops and goes stale: sleep comes back within `FRESH_S` plus a run,
 *  and a daemon that restarts inside that time leaves no gap. With lid mode off it writes nothing. */
export const lidHold = (home: string, every = BEAT_EVERY_MS): Hold => () => {
  const f = lidFiles(home);
  let stopped = false;
  const beat = async (): Promise<void> => {
    const want = await lidMode(home);
    if (want === null || stopped) return;
    await mkdir(f.dir, { recursive: true });
    await writeWhole(f.want, want);
    const now = new Date();
    await utimes(f.beat, now, now).catch(async () => writeFile(f.beat, ''));
  };
  const tick = (): void => {
    void beat().catch(() => undefined);
  };
  tick();
  const timer = setInterval(tick, every);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
};

/** `briefy lid off`'s own tidy-up of the plain files: with no `want` the script puts sleep back on its next run. */
export const forgetLid = async (home: string): Promise<void> => {
  await rm(lidFiles(home).dir, { recursive: true, force: true });
};
