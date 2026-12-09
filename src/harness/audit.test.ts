// The audit reads the manager's own JSON — captured here from a real `npm audit` and `bun audit` of a checkout
// pinned to a vulnerable lodash and minimist — and folds the two shapes into one list of advisories. No manager
// is run here: the parsing and the report are what could be wrong, and they are pure.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { auditFor, auditReport, parseAudit } from './audit.js';

// From `npm audit --json`: a wrapper with `vulnerabilities`, each package's `via` an advisory object (or a
// package name, for a chain), and `fixAvailable` the version to move to or a bare boolean.
const NPM = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {
    lodash: { name: 'lodash', severity: 'high', isDirect: true, via: [{ source: 1, name: 'lodash', title: 'Command Injection in lodash', url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm', severity: 'high', cwe: ['CWE-77', 'CWE-94'], cvss: { score: 7.2 } }], range: '<=4.17.23', fixAvailable: { name: 'lodash', version: '4.17.21' } },
    minimist: { name: 'minimist', severity: 'critical', isDirect: true, via: [{ source: 2, name: 'minimist', title: 'Prototype Pollution in minimist', url: 'https://github.com/advisories/GHSA-xvch-5gv4-984h', severity: 'critical', cwe: ['CWE-1321'], cvss: { score: 9.8 } }], range: '1.0.0 - 1.2.5', fixAvailable: true },
  },
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 1, total: 2 } },
});

// From `bun audit --json`: a bare map of package name to its advisories, no wrapper, no `fixAvailable`.
const BUN = JSON.stringify({
  lodash: [
    { id: 1106913, url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm', title: 'Command Injection in lodash', severity: 'high', vulnerable_versions: '<4.17.21', cwe: ['CWE-77', 'CWE-94'], cvss: { score: 7.2 } },
    { id: 1108258, url: 'https://github.com/advisories/GHSA-29mw-wpgm-hmr9', title: 'ReDoS in lodash', severity: 'moderate', vulnerable_versions: '>=4.0.0 <4.17.21', cwe: ['CWE-400'], cvss: { score: 5.3 } },
  ],
});

describe('the audit read to one list, whichever manager wrote it', () => {
  it('reads the npm shape: an advisory per `via` object, with the fix version', () => {
    const adv = parseAudit(NPM) ?? [];
    expect(adv.map((a) => a.pkg)).toEqual(['lodash', 'minimist']);
    expect(adv.find((a) => a.pkg === 'minimist')?.severity).toBe('critical');
    expect(adv.find((a) => a.pkg === 'lodash')?.fix).toBe('fix: lodash@4.17.21');
    expect(adv.find((a) => a.pkg === 'minimist')?.fix).toBe('a fix is available');
    expect(adv.find((a) => a.pkg === 'lodash')?.cwe).toEqual(['CWE-77', 'CWE-94']);
  });

  it('reads the bun shape: the bare map, an advisory per entry, no fix word', () => {
    const adv = parseAudit(BUN) ?? [];
    expect(adv).toHaveLength(2);
    expect(adv.map((a) => a.severity)).toEqual(['high', 'moderate']);
    expect(adv[0]?.fix).toBe('');
  });

  // A `via` entry that is a package name (a chain to another vulnerable package), not an advisory object, is not
  // a finding of its own — only the objects are.
  it('drops a `via` that is a chain, not an advisory', () => {
    const chained = JSON.stringify({ vulnerabilities: { a: { severity: 'high', fixAvailable: false, via: ['b', { title: 'the real one', url: 'u', severity: 'high', cwe: [] }] } } });
    const adv = parseAudit(chained) ?? [];
    expect(adv).toHaveLength(1);
    expect(adv[0]?.title).toBe('the real one');
    expect(adv[0]?.fix).toBe('no fix yet');
  });

  it('dedupes a package reported for the same advisory twice', () => {
    const twice = JSON.stringify({ dupe: [{ title: 't', url: 'u', severity: 'low', cwe: [] }, { title: 't', url: 'u', severity: 'low', cwe: [] }] });
    expect(parseAudit(twice)).toHaveLength(1);
  });

  it('is null on text that is not JSON', () => {
    expect(parseAudit('npm warn deprecated\nnot json')).toBeNull();
  });
});

describe('the audit report', () => {
  it('names the count in each severity’s own word and lists the worst first', () => {
    const report = auditReport('npm', parseAudit(NPM) ?? []);
    expect(report.split('\n')[0]).toBe('npm audit — 2 advisories: 1 critical · 1 high');
    // Sorted worst-first: minimist (critical) before lodash (high).
    expect(report.indexOf('minimist')).toBeLessThan(report.indexOf('lodash'));
    expect(report).toContain('fix: lodash@4.17.21');
  });

  it('says so plainly when nothing is known', () => {
    expect(auditReport('bun', [])).toBe('bun audit: no known vulnerabilities');
  });
});

describe('which audit a checkout has', () => {
  it('picks the manager from the lockfile that is there, npm before bun', () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-audit-'));
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    writeFileSync(join(dir, 'bun.lock'), '');
    expect(auditFor(dir)?.pm).toBe('npm');
  });

  it('knows yarn but does not pretend to read it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-audit-'));
    writeFileSync(join(dir, 'yarn.lock'), '');
    const a = auditFor(dir);
    expect(a?.pm).toBe('yarn');
    expect(a?.args).toEqual([]);
    expect(a?.note).toContain('yarn npm audit');
  });

  it('is null where no lockfile Briefy reads is present', () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-audit-'));
    expect(auditFor(dir)).toBeNull();
  });
});
