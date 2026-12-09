# Inspect task sizing

`scripts/size-agreement.mts` reads a JSON snapshot from stdin and compares stored task sizes with the current
sizing functions in `src/harness/estimate.ts`. It is an investigation tool, not a build gate or an agent policy.
The input schema lives in the script; the regression fixture is `scripts/fixtures/size-agreement.json`.

For a live snapshot, use a read-only connection and choose the date range appropriate to the investigation.
The following example includes compile events from 2026-11-09 onward:

```sh
sqlite3 -readonly ~/.briefy/briefy.sqlite "
SELECT json_object(
  'events', json((SELECT json_group_array(json_object(
    'seq', seq, 'at', at, 'body', json(body)
  )) FROM (
    SELECT seq, at, body FROM events
    WHERE type = 'task.compiled'
      AND at >= CAST(strftime('%s', '2026-11-09') AS INTEGER) * 1000
    ORDER BY seq
  ))),
  'tasks', json((SELECT json_group_array(json_object(
    'id', id, 'mode', mode, 'repo', repo, 'brief', brief, 'summary', summary,
    'updatedAt', updated_at, 'report', report
  )) FROM tasks)),
  'usage', json((SELECT json_group_array(json_object(
    'task_id', task_id, 'worker_id', worker_id,
    'input', input, 'output', output,
    'cache_read', cache_read, 'cache_write', cache_write
  )) FROM usage))
);" | bun scripts/size-agreement.mts
```

The script reports observed and compared populations, call counts, a table
whose rows are rule sizes and columns are call sizes, and the largest
disagreement cells with actual task lines, the rule's reason and estimator
evidence. Missing
task rows, repositories, size fields, unsupported modes and unusable briefs
or caps are counted explicitly. Unsupported modes are also counted by task
row, including old `builder` rows; they never become implementation tasks.
A nullable
repository is valid store data; its events are excluded rather than grouped
into an invented shared project. Empty inputs produce a
zero-population report with null medians; malformed inputs fail visibly.

For actual outcomes, a task is counted once using its latest usable compiled
event. Sum `input + output + cache_read + cache_write` over all usage rows
with its `task_id`, excluding `worker_id = 'aside'`. This is the export's raw
token sum, not the runtime's weighted spending or current context size.
Changed files are unique paths in the task report's `changes`, including
added and deleted files. Missing usage or unusable/missing report changes
are counted and excluded from that metric, never replaced with zero.
Each size has its own token and file sample counts and medians for both
call and rule. Big means the top third by measured actual tokens, with all
ties at the boundary included. Each side reports caught, wrongly-large and
missed big-task counts. The raw agreement table still counts compile events,
so repeats do not inflate the outcome population.

The fixture can be supplied instead of live data:

```sh
bun scripts/size-agreement.mts < scripts/fixtures/size-agreement.json
```

The existing assertions in `src/harness/estimate.test.ts` cover its arithmetic and parsing. Fixture results
are not a current performance benchmark. This report's raw token sum is not provider-normalized usage;
do not use it to claim token or cost savings without validating the provider's accounting semantics.
