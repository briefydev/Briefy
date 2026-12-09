// Why the merge queue sent work back, as its runner wrote it (front-door E5, docs/research/front-door-2026-10-27.md).
// The runner notes each send-back in its own folder (`scripts/gate.sh out`: `<date> <time> out queue/<name> <sha8>
// <why>`), naming the full run's log where the suite went red. Briefy heard only "sent back", so the task sat done until
// someone typed its resume with the red lines pasted in by hand (#2051, 2026-10-27). Read here, the lines go back with it:
// a send-back that carries them is resumed by the recovery that already resumes host-test failures (`disposition.ts`).
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { gateState } from '../test-near.js';
import { withoutAnsi } from '../workers/filter.js';
import { redLinesOf } from './red-alone.js';

/** The red lines a send-back carries at most: each FAIL, its first error and where it was thrown. */
const RED_LINES = 40;
/** Match the PR repair brief's log tail (`pr-read.ts`), alongside failures that may be earlier in the run. */
const TAIL_LINES = 20;
/** How much of the entry's commit a note names (`scripts/gate.sh`: `${2:0:8}`). */
const NOTED_SHA = 8;
/** The log a note names, last on its line: `… (/path/full-<sha>.log)`. */
const LOG = /\(([^()\r\n]+\.log)\)\s*$/u;

/** Read on the host, before filing: the worker gets the evidence, never a host path it has to open. */
const evidenceOf = async (log: string): Promise<readonly string[]> => {
  if (!isAbsolute(log)) return ['Queue log unavailable: the runner did not name an absolute log path.'];
  const said = await tryCatch(() => readFile(log, 'utf8'));
  if (!said.ok) return [`Queue log could not be read: ${said.error.message.replaceAll(log, 'the queue log')}`];
  const text = withoutAnsi(said.value).replaceAll(log, '[queue log]').trimEnd();
  if (text === '') return ['Queue log is empty; no red lines or log tail were recorded.'];
  const red = redLinesOf(text).slice(0, RED_LINES);
  return [
    ...(red.length === 0 ? ['No structured red lines were recorded.'] : ['Red lines:', ...red]),
    'Log tail:', ...text.split('\n').slice(-TAIL_LINES),
  ];
};

/** What the runner said when it sent `entry` (its name under `queue/`) back at `sha`, and the red lines of the log it
 *  names; null where it noted no such send-back — an older runner, another machine's — and the send-back stays as said. */
export const sentBackWhy = async (o: { readonly entry: string; readonly sha: string; readonly state?: string }): Promise<string | null> => {
  const notes = await tryCatch(() => readFile(join(o.state ?? gateState(), 'queue'), 'utf8'));
  const mark = ` out queue/${o.entry} ${o.sha.slice(0, NOTED_SHA)} `;
  const line = notes.ok ? notes.value.split('\n').findLast((l) => l.includes(mark)) : undefined;
  if (line === undefined) return null;
  const why = line.slice(line.indexOf(mark) + mark.length).trim();
  const log = LOG.exec(why)?.[1];
  return [
    `The merge queue sent this back: ${why.replace(LOG, '').trimEnd()}`,
    ...(log === undefined ? [] : await evidenceOf(log)),
  ].join('\n');
};
