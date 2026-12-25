// The report on the real builds: an entry is proven only by a build that fails without it for its own reason.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CASES, ENTRIES, planFor, type Run } from './cases.js';
import { reportOf, saidIn, type Ended, type Outcome } from './table.js';

const HOME = '/home/dev';
const step = (over: Partial<Ended>): Ended => ({ step: 'gradle', by: 'worker', ok: true, why: '', asked: [], tail: '', said: [], ...over });
const outcome = (over: Partial<Outcome>): Outcome => ({ case: 'java', side: 'with', left: '', on: 'linux', steps: [step({})], ...over });
const rowOf = (outcomes: readonly Outcome[], entry: string): string => reportOf(outcomes).split('\n').find((line) => line.startsWith(`| ${entry} |`)) ?? '';
/** The row of `GRADLE_USER_HOME`, where the run without it failed and printed `text`. */
const without = (text: string, whole: readonly Outcome[] = [outcome({})]): string =>
  rowOf([...whole, outcome({ left: 'GRADLE_USER_HOME', steps: [step({ ok: false, said: saidIn('java', text, HOME) })] })], 'GRADLE_USER_HOME');
const wholeSaying = (text: string): readonly Outcome[] => [outcome({ steps: [step({ said: saidIn('java', text, HOME) })] })];

describe('the report on the real builds', () => {
  it('names a site by the case that asked for it, and shows the refusal of a build without it', () => {
    const asked = [{ host: 'repo.maven.apache.org', port: 443, may: true }], refused = [{ host: 'repo.maven.apache.org', port: 443, may: false }];
    const row = rowOf([outcome({ steps: [step({ asked })] }), outcome({ left: 'repo.maven.apache.org', steps: [step({ ok: false, asked: refused })] })], 'repo.maven.apache.org');
    expect(row).toBe('| repo.maven.apache.org | site | java | linux | java | passes | not run | fails: `refused repo.maven.apache.org:443` |');
  });

  it('shows the line in which a build names what it missed, wherever in the output it stands', () => {
    const line = 'Could not create parent directory for lock file /home/dev/.gradle/wrapper/dists/a.lck';
    expect(without(`first\n${line}\n${'later\n'.repeat(5000)}`)).toContain(`| fails: \`${line}\` |`);
  });

  it('counts a build that failed for another reason as not proven', () => {
    expect(without('no space left on device')).toContain('| fails, not proven |');
  });

  it('counts a line the whole run printed too as not proven', () => {
    const line = 'Starting a Gradle Daemon (subsequent builds will be faster)', said = [{ entry: 'GRADLE_OPTS', line }];
    expect(rowOf([outcome({ steps: [step({ said })] }), outcome({ left: 'GRADLE_OPTS', steps: [step({ ok: false, said })] })], 'GRADLE_OPTS')).toContain('| fails, not proven |');
  });

  it('knows an ordinary line again by another time, process id or temporary path', () => {
    const whole = wholeSaying('12:03:04.120 [pid 71] /tmp/briefy-aXbQ/log: read /home/dev/.gradle in 1m 3s');
    expect(without('9:41:07.003 [pid 20415] /tmp/briefy-kPzR/log: read /home/dev/.gradle in 58s', whole)).toContain('| fails, not proven |');
    expect(without('9:41:07.003 [pid 20415] /tmp/briefy-kPzR/log: cannot write /home/dev/.gradle', whole)).toContain('| fails: `');
  });

  it('proves nothing where the whole run is missing or red', () => {
    const line = 'cannot write /home/dev/.gradle';
    expect(without(line, [])).toContain('| not run | not run | fails, not proven |');
    expect(without(line, [outcome({ steps: [step({}), step({ ok: false })] })])).toContain('| fails, not proven | not run | fails, not proven |');
    const refused = [{ host: 'plugins.gradle.org', port: 443, may: false }];
    expect(rowOf([outcome({ left: 'plugins.gradle.org', steps: [step({ ok: false, asked: refused })] })], 'plugins.gradle.org')).toContain('| fails, not proven |');
  });

  it('takes the site a build asks for without a variable as its refusal', () => {
    const own = (over: Partial<Outcome>): Outcome => outcome({ case: 'own-tools', ...over }), name = 'DOTNET_SDK_VULNERABILITY_CHECK_DISABLE';
    const left = (host: string): string => rowOf([own({}), own({ left: name, steps: [step({ ok: false, asked: [{ host, port: 443, may: false }] })] })], name);
    expect(left('builds.dotnet.microsoft.com')).toContain('| fails: `refused builds.dotnet.microsoft.com:443`');
    expect(left('example.com')).toContain('| fails, not proven |');
  });

  it('reads an entry of one system from the runs there alone', () => {
    const rust = (on: Outcome['on'], side: Outcome['side'], text: string): Outcome => outcome({ case: 'rust', side, on, steps: [step({ ok: text === '', said: saidIn('rust', text, HOME) })] });
    const row = rowOf([rust('linux', 'without', 'out of pty devices'), rust('macos', 'with', ''), rust('macos', 'without', 'OSError: out of pty devices')], 'pseudo-terminals');
    expect(row).toBe('| pseudo-terminals | sandbox rule | rust | macos |  | passes | fails: `OSError: out of pty devices` | by side only |');
  });

  it('counts a run with no step as one that did not start', () => {
    expect(reportOf([outcome({ steps: [] })])).toContain('| java | linux | with |  | did not start |');
  });
});

describe('the plan of the real builds', () => {
  const planned = (o: { readonly compare: boolean }): readonly Run[] => (['linux', 'macos'] as const).flatMap((on) => planFor(on, { ...o, macs: true }));

  it('has a project for each case, and a case for each entry', () => {
    expect(CASES.filter((c) => !existsSync(join(import.meta.dirname, 'projects', c.id))).map((c) => c.id)).toEqual([]);
    expect(ENTRIES.filter((e) => !CASES.some((c) => c.id === e.case)).map((e) => e.name)).toEqual([]);
  });

  it('runs the change alone, and the other side and each entry taken away only when asked to compare', () => {
    const whole = planned({ compare: false }), compared = planned({ compare: true });
    expect(whole.every((r) => r.side === 'with' && r.left === '')).toBe(true);
    expect(compared.filter((r) => r.left !== '').map((r) => r.left).sort()).toEqual(ENTRIES.filter((e) => e.kind !== 'rule').map((e) => e.name).sort());
    expect(compared.filter((r) => r.side === 'without')).toHaveLength(whole.length);
  });

  it('runs the Linux cases alone where the Macs are left out', () => {
    expect(planFor('macos', { compare: false, macs: false })).toEqual([]);
    expect(planFor('linux', { compare: false, macs: false })).toEqual(planFor('linux', { compare: false, macs: true }));
    expect(planFor('macos', { compare: false, macs: true })).not.toEqual([]);
  });
});
