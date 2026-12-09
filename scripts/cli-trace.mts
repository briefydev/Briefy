// A new CLI's login, traced on fakes (keyless rooms, task row 26, P6): `src/workers/cli-trace.ts` says how. Prints a
// draft `Profile` for review, never applies one. Nothing the CLI sends goes past the trace; every login is a fake.
//
//   bun scripts/cli-trace.mts --login AMP_API_KEY [--login GEMINI_API_KEY=AIza] [--ms 45000] [--trust NODE_EXTRA_CA_CERTS] -- amp -x "say ok"
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Briefy's own home is never this run's: whatever a module reads of it is a throwaway one.
process.env['BRIEFY_HOME'] = mkdtempSync(join(tmpdir(), 'briefy-trace-'));
const { draftOf, trace } = await import('../src/workers/cli-trace.js');

const argv = process.argv.slice(2);
const cut = argv.indexOf('--');
const [file, ...args] = cut < 0 ? [] : argv.slice(cut + 1);
const own = cut < 0 ? argv : argv.slice(0, cut);
const logins: Record<string, string> = {};
const trust: string[] = [];
let ms = 45_000;
for (let i = 0; i < own.length; i += 2) {
  const [flag, value = ''] = [own[i], own[i + 1]];
  if (flag === '--login') {
    const [name = '', prefix = ''] = value.split('=');
    logins[name] = prefix;
  } else if (flag === '--ms') ms = Number(value);
  else if (flag === '--trust') trust.push(value);
}
if (file === undefined || Object.keys(logins).length === 0) {
  console.error('usage: bun scripts/cli-trace.mts --login NAME[=prefix]... [--ms N] [--trust VAR]... -- <cli> [args...]');
  process.exit(2);
}
const seen = await trace({ file, args, logins, ms, ...(trust.length === 0 ? {} : { trust }) });
console.log(`named: ${seen.named.join(' ') || 'none'}`);
for (const c of seen.calls) console.log(`call: ${c.host} ${c.method} ${c.path}${c.rode.length === 0 ? '' : ` ← ${c.rode.map(([n, w]) => `${n} in ${w}`).join(', ')}`}`);
console.log(`its last words: ${seen.said.replace(/\s+/gu, ' ').trim()}`);
console.log(`\n${draftOf(seen)}`);
process.exit(0);
