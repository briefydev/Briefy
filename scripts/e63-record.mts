// E63's golden file (plan.md 25.12): regenerate src/evals/shared/paint/snapshots.jsonl from the current renderers.
// Run by hand after a deliberate change to a screen or the palette — never by the eval itself, since a script
// that could rewrite its own gate is not a gate.
//   bun scripts/e63-record.mts
// Pass screen ids to refresh only those records: bun scripts/e63-record.mts S1
import { readFile, writeFile } from 'node:fs/promises';
import { allResolved, forDisk } from '../src/evals/shared/paint/snapshot.js';

const PATH = 'src/evals/shared/paint/snapshots.jsonl';
// `forDisk` swaps live adapter ids for placeholders in a *line* (R18: no vendor id in a tracked file), so the
// row is serialised first and masked second. The other order hands a string function an object, which bun does
// not typecheck and only fails when the script is actually run — as it did the first time the palette moved.
const screens = process.argv.slice(2);
const resolved = allResolved();
for (const id of screens) {
  if (!resolved.some((r) => r.id === id)) throw new Error(`unknown screen: ${id}`);
}
const replacements = resolved.filter((r) => screens.includes(r.id)).map((r) => forDisk(JSON.stringify(r)));
const lines = screens.length === 0 ? resolved.map((r) => forDisk(JSON.stringify(r))) :
  (await readFile(PATH, 'utf8')).trimEnd().split('\n').map((line) =>
    replacements.find((next) => {
      const a = JSON.parse(line);
      const b = JSON.parse(next);
      return a.id === b.id && a.theme === b.theme && a.depth === b.depth;
    }) ?? line);
await writeFile(PATH, `${lines.join('\n')}\n`, 'utf8');
console.log(`wrote ${lines.length} snapshots to ${PATH}${screens.length === 0 ? '' : ` (refreshed ${replacements.length}: ${screens.join(', ')})`}`);
