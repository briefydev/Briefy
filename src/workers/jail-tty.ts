// The terminals a sandboxed command uses: the one it runs on, and those its sandbox opened.
import { sbString } from './jail-net.js';

/** A terminal by its name, as the profile's rules spell it. */
const terminalNamed = (name: string): string => `(literal ${sbString(name)})`;
/** Stands in the profile for the worker's own tty until the wrapper learns it (`tty(1)`) and writes it in: the whole
 *  filter, which no path in the profile can spell, as a quote in a path is escaped. */
export const TTY_MARK = terminalNamed('/dev/__briefy_tty__');
/** Reaching the process's own controlling terminal by name: the same tty, under the name every process has for it. */
const OWN_TTY = '/dev/tty';
/** Every terminal by its own name: macOS's, with the BSD pairs it keeps, and Linux's with its text consoles. A serial port (`tty.*`, `cu.*`, `ttyS*`, `ttyUSB*`) is none. */
const MAC_TTYS = '^/dev/[pt]ty[p-w][0-9a-f]+$', TERMINAL = new RegExp(`${MAC_TTYS}|^/dev/pts/[0-9]+$|^/dev/tty[0-9]+$`, 'u');
export const isTerminal = (path: string): boolean => TERMINAL.test(path);

/** What a command sizes and sets: its own terminal, and a pseudo-terminal its sandbox opened, which macOS marks with that extension. */
const OPENED_HERE = '(extension "com.apple.sandbox.pty")';
export const TERMINALS: readonly string[] = [
  `(allow file-ioctl ${TTY_MARK} ${terminalNamed(OWN_TTY)})`,
  '(allow pseudo-tty)', `(allow file-ioctl ${terminalNamed('/dev/ptmx')} (require-all (regex ${sbString(MAC_TTYS)}) ${OPENED_HERE}))`,
];

/** A terminal is read and written by what runs on it, by its name too (Node opens its stdin's again), or by the sandbox
 *  that opened it. Metadata stays readable (`ttyname`), and a terminal handed
 *  over open stays usable: a rule is asked as a file is opened. */
export const OWN_TERMINAL = `(deny file-read-data file-write* (require-all (regex ${sbString(MAC_TTYS)}) (require-not ${TTY_MARK}) (require-not ${OPENED_HERE})))`;
