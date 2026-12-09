// E66's golden file: regenerate src/evals/e66/snapshots.json from the live client, driven by the real event
// streams. Run by hand after a deliberate change to the conversation — never by the eval itself, since a gate
// that can rewrite its own expectation is not a gate.
//   bun scripts/e66-record.mts
//
// **It records into a home of its own**, the way `scripts/evals.sh` gives every eval one. Without that it reads
// the developer's own `~/.briefy`: the sidebar's saved width and the mark style are settings, so the golden came
// out one column narrower with `o` where the eval draws `*` — 160 rows of diff, none of it the change being
// recorded, and every one of them would have been committed as the new expectation (§27 P8, found re-recording).
import { mkdtempSync } from 'node:fs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

process.env['BRIEFY_HOME'] ??= join(mkdtempSync(join(homedir(), '.briefy-e66-record.')), 'home');
mkdirSync(process.env['BRIEFY_HOME'], { recursive: true });

const { conversationOf } = await import('../src/evals/e66/conversation.js');
const { STREAMS } = await import('../src/evals/e66/turns.js');

const out: Record<string, readonly string[]> = {};
for (const name of Object.keys(STREAMS)) out[name] = await conversationOf(name);
writeFileSync('src/evals/e66/snapshots.json', `${JSON.stringify(out, null, 1)}\n`, 'utf8');
console.log(`wrote ${Object.keys(out).length} conversations into ${process.env['BRIEFY_HOME']}`);
