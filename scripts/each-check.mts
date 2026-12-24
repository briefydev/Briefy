// Every npm script named, run in order whatever the ones before it said, so one run names every failure.
// Usage: bun scripts/each-check.mts <npm script>...
import { spawnSync } from 'node:child_process';

const names = process.argv.slice(2);
const failed = names.filter((name) => spawnSync('npm', ['run', name], { stdio: 'inherit' }).status !== 0);
if (names.length === 0 || failed.length > 0) {
  console.error(names.length === 0 ? 'usage: bun scripts/each-check.mts <npm script>...' : `\nfailed: ${failed.join(', ')} (${String(failed.length)} of ${String(names.length)} checks)`);
  process.exitCode = 1;
} else console.log(`\nall ${String(names.length)} checks passed`);
