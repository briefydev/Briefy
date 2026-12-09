// Row 41's follow-ups (2026-10-01): what this machine can run is asked without popping a system dialog. On a Mac
// without the command-line developer tools, `/usr/bin/python3`, `make` and `swift` are xcode-select's shims, and
// running one opens Apple's "install the command line developer tools" dialog — just for looking at a repo.
import { describe, expect, it, vi } from 'vitest';
import { DETECT } from '../core/budgets.js';
import { runnableOn, xcodeShim } from './runnable.js';

/** A machine by hand: where each tool is, whether the developer tools are there, and which tools exit 0 when run —
 *  with every command it was asked to run. A tool in `/usr/bin` other than java's stub is xcode-select's shim. */
const machine = (o: { readonly at: Readonly<Record<string, string>>; readonly tools: boolean; readonly answering: readonly string[] }) => {
  const ran: string[] = [];
  const can = runnableOn({
    where: (file) => o.at[file] ?? null,
    answers: (file, args) => {
      ran.push([file, ...args].join(' '));
      return Promise.resolve(o.answering.includes(file));
    },
    shim: (path) => path.startsWith('/usr/bin/') && path !== '/usr/bin/java',
    developerTools: () => Promise.resolve(o.tools),
  });
  return { can, ran };
};

const SHIMS = { python3: '/usr/bin/python3', make: '/usr/bin/make', swift: '/usr/bin/swift' };

describe('a Mac without the developer tools', () => {
  it('never runs a shim: pytest, make and swift are not here, and nothing was run to find that out', async () => {
    const { can, ran } = machine({ at: SHIMS, tools: false, answering: ['python3'] });
    expect([await can('pytest'), await can('make'), await can('swift')]).toEqual([null, null, null]);
    expect(ran).toEqual([]);
  });

  it('asks a python of its own ahead of the shim, as ever, and java’s stub, which is no shim', async () => {
    const { can, ran } = machine({ at: { ...SHIMS, python3: '/opt/homebrew/bin/python3', java: '/usr/bin/java' }, tools: false, answering: ['python3'] });
    expect([await can('pytest'), await can('java')]).toEqual(['python3 -m pytest', null]);
    expect(ran).toEqual(['python3 -c import pytest', 'java -version']);
  });
});

describe('a Mac with them', () => {
  it('runs the shims, which hand themselves to the real tools', async () => {
    const { can, ran } = machine({ at: SHIMS, tools: true, answering: ['python3'] });
    expect([await can('pytest'), await can('make'), await can('swift')]).toEqual(['python3 -m pytest', 'make', 'swift']);
    expect(ran).toEqual(['python3 -c import pytest']);
  });
});

describe('a runner installed while the daemon runs', () => {
  // Briefy says "pytest is not installed — nothing runs them", which asks the person to install it: a miss believed
  // for the daemon's life would go on saying so over the pytest they just installed.
  it('is believed missing for DETECT.missMs, then asked again — and once found, is kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const answering: string[] = [];
      const { can, ran } = machine({ at: { python3: '/opt/homebrew/bin/python3' }, tools: true, answering });
      expect([await can('pytest'), await can('pytest')]).toEqual([null, null]);
      expect(ran).toHaveLength(1);
      answering.push('python3');
      const later = (): Promise<string | null> => {
        vi.setSystemTime(Date.now() + DETECT.missMs);
        return can('pytest');
      };
      expect([await later(), await later()]).toEqual(['python3 -m pytest', 'python3 -m pytest']);
      expect(ran).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe.runIf(process.platform === 'darwin')('this Mac’s own /usr/bin', () => {
  // Measured on macOS 26.5: 78 tools there are one shim (python3, make, swift and git among them), and 29 more load
  // xcode-select's library (xcrun, xcodebuild…); java's stub and ruby's tools load nothing of it.
  it('reads python3, make and swift as xcode-select’s shims, and java, bundle and any other folder’s tool as not', () => {
    expect(['/usr/bin/python3', '/usr/bin/make', '/usr/bin/swift'].map(xcodeShim)).toEqual([true, true, true]);
    expect(['/usr/bin/java', '/usr/bin/bundle', '/opt/homebrew/bin/python3'].map(xcodeShim)).toEqual([false, false, false]);
  });
});
