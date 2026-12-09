// Whether a terminal's programs are working (row 5): the CPU time its whole process tree has used, read twice a
// moment apart. A program silent on the screen is either thinking — tsx compiling, a daemon starting — or waiting
// for a key, and only its processes' clock tells which: measured on Briefy's own start (2026-09-24), the tree used
// 340–490 ms of CPU a quarter second while it started, then 0–20 ms once its screen waited. A terminal is idle only
// when its screen and that clock are both still.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { platform } from 'node:os';
import { attempt } from '../core/result.js';

type Proc = { readonly pid: number; readonly ppid: number; readonly cpuMs: number };

const MS_PER_S = 1000;
const MINUTE = 60;
/** Linux counts CPU in ticks of its USER_HZ, 100 a second everywhere Briefy runs. */
const TICK_MS = 10;
/** `/proc/<pid>/stat` after the command's closing paren: state, ppid … utime (12th), stime (13th). */
const PPID_AT = 1;
const UTIME_AT = 11;
const STIME_AT = 12;
/** The `) ` that closes the command's name: the fields start after it. */
const AFTER_PAREN = 2;

/** `ps`'s `time`, `m:ss.cc` or `h:mm:ss.cc`, in ms. */
const msOf = (time: string): number => time.split(':').reduce((acc, part) => acc * MINUTE + Number(part), 0) * MS_PER_S;

/** Every process on macOS: one `ps`, its CPU time to the hundredth. */
const darwin = (): readonly Proc[] => {
  const listed = attempt(() => execFileSync('ps', ['-Ao', 'pid=,ppid=,time='], { encoding: 'utf8' }));
  if (!listed.ok) return [];
  return listed.value.split('\n').flatMap((line) => {
    const [pid, ppid, time] = line.trim().split(/\s+/u);
    return pid === undefined || ppid === undefined || time === undefined ? [] : [{ pid: Number(pid), ppid: Number(ppid), cpuMs: msOf(time) }];
  });
};

/** Every process on Linux, from `/proc`: `ps` there counts whole seconds, too coarse to see a quarter. */
const linux = (): readonly Proc[] =>
  readdirSync('/proc').filter((d) => /^\d+$/u.test(d)).flatMap((d) => {
    const stat = attempt(() => readFileSync(`/proc/${d}/stat`, 'utf8'));
    if (!stat.ok) return [];
    const fields = stat.value.slice(stat.value.lastIndexOf(') ') + AFTER_PAREN).split(' ');
    return [{ pid: Number(d), ppid: Number(fields[PPID_AT]), cpuMs: (Number(fields[UTIME_AT]) + Number(fields[STIME_AT])) * TICK_MS }];
  });

/** The CPU time, in ms, the tree at `root` has used so far — `root` too: a shell told one command becomes it. */
export const treeCpuMs = (root: number): number => {
  const procs = platform() === 'linux' ? linux() : darwin();
  const children = new Map<number, Proc[]>();
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const under = (pid: number): number => (children.get(pid) ?? []).reduce((ms, c) => ms + c.cpuMs + under(c.pid), 0);
  return (procs.find((p) => p.pid === root)?.cpuMs ?? 0) + under(root);
};
