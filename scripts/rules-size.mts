// **The rules folder only shrinks** (the owner, 2026-12-05: "the rules code (src/harness) must not grow"). That was a
// written rule with nothing behind it, and the folder grew by 598 lines in the three days after it. This is the guard:
// the static gate fails when the folder holds more lines than CEILING. A change that shrinks the folder lowers CEILING
// to the number printed here, in the same change. Only the owner raises it.
// Usage: bun scripts/rules-size.mts
import { rulesLines } from './rules-lines.mjs';

const CEILING = 80_553;

const lines = rulesLines();
const said = (n: number): string => n.toLocaleString('en-US');
if (lines > CEILING) {
  console.error(`Rules code grew: src/harness (not tests or their helpers) holds ${said(lines)} lines, and its ceiling is ${said(CEILING)}. Take ${said(lines - CEILING)} lines out of src/harness; only the owner raises the ceiling in scripts/rules-size.mts.`);
  process.exit(1);
}
console.log(`Rules code (src/harness, not tests or their helpers): ${said(lines)} lines · ceiling ${said(CEILING)}${lines < CEILING ? ` · lower the ceiling to ${String(lines)} in scripts/rules-size.mts` : ''}`);
