// **The rules folder only shrinks**: the static gate fails when `src/harness` holds more lines than CEILING. A change that
// shrinks the folder lowers CEILING to the number printed here, in the same change. Only a maintainer raises it.
// Usage: bun scripts/rules-size.mts
import { rulesLines } from './rules-lines.mjs';

const CEILING = 58_803;

const lines = rulesLines();
const said = (n: number): string => n.toLocaleString('en-US');
if (lines > CEILING) {
  console.error(`Rules code grew: src/harness (not tests or their helpers) holds ${said(lines)} lines, and its ceiling is ${said(CEILING)}. Take ${said(lines - CEILING)} lines out of src/harness; only a maintainer raises the ceiling in scripts/rules-size.mts.`);
  process.exit(1);
}
console.log(`Rules code (src/harness, not tests or their helpers): ${said(lines)} lines · ceiling ${said(CEILING)}${lines < CEILING ? ` · lower the ceiling to ${String(lines)} in scripts/rules-size.mts` : ''}`);
