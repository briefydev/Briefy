// What a process really holds of this machine's memory (scale step 5; the owner 2026-10-23: "System call"). Resident
// size undercounts a worker macOS has compressed — S246/S260 saw a CLI's RSS drop from 210 MB to 13 MB while it held
// the same pages — so the count read too many workers into the same memory. macOS's physical footprint counts the
// compressed pages too: `proc_pid_rusage`'s `ri_phys_footprint`, the number `footprint` and `vmmap` print, read in
// 0.001 ms where `footprint -p` takes 42 ms and `vmmap` 1.35 s (measured 2026-10-23: 101 MB each, RSS 75 MB). Linux's
// nearest is the proportional set size (`/proc/<pid>/smaps_rollup` Pss; untested here). Anywhere else, or a process
// that has gone or is not ours to read, says null and its resident size stands.
import { readFile } from 'node:fs/promises';
import { tryCatch } from '../core/result.js';

/** `RUSAGE_INFO_V4` and where `ri_phys_footprint` sits in it, in 64-bit words: a 16-byte uuid, then user and system
 *  time, idle and interrupt wakeups, pageins, wired size, resident size, physical footprint. */
const RUSAGE_INFO_V4 = 4;
const PHYS_FOOTPRINT = 9;
const INFO_WORDS = 64;
const KB = 1024;
const PSS = /^Pss:\s+(\d+) kB$/mu;

export type Footprint = (pid: number) => Promise<number | null>;

const NONE: Footprint = () => Promise.resolve(null);

const darwin = async (): Promise<Footprint> => {
  const loaded = await tryCatch(async () => {
    const { dlopen } = await import('bun:ffi');
    return dlopen('/usr/lib/libSystem.B.dylib', { proc_pid_rusage: { args: ['i32', 'i32', 'ptr'], returns: 'i32' } });
  });
  if (!loaded.ok) return NONE;
  const lib = loaded.value;
  const info = new BigUint64Array(INFO_WORDS);
  return (pid) => Promise.resolve(lib.symbols.proc_pid_rusage(pid, RUSAGE_INFO_V4, info) === 0 ? Number(info[PHYS_FOOTPRINT]) : null);
};

const linux: Footprint = async (pid) => {
  const rollup = await tryCatch(() => readFile(`/proc/${String(pid)}/smaps_rollup`, 'utf8'));
  const pss = rollup.ok ? PSS.exec(rollup.value)?.[1] : undefined;
  return pss === undefined ? null : Number(pss) * KB;
};

let reader: Promise<Footprint> | null = null;
/** This machine's reader, made once. */
export const footprintReader = (): Promise<Footprint> => {
  reader ??= process.platform === 'darwin' ? darwin() : Promise.resolve(process.platform === 'linux' ? linux : NONE);
  return reader;
};
