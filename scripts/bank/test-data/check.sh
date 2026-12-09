#!/bin/sh
# Hidden check: defaults fill only what is missing, `defaults` is gone from the result, a name given only by defaults
# counts, the old data files are untouched, a new one was added, and the suite is green.
W=$1; S=$2; T=$(mktemp -d)
printf '{ "name": "a", "port": 1, "defaults": { "port": 2, "host": "h", "debug": false } }\n' > "$T/a.json"
printf '{ "defaults": { "name": "from-defaults" } }\n' > "$T/b.json"
printf '{ "name": "c" }\n' > "$T/c.json"
(cd "$W" && node --input-type=module -e "
import { loadConfig } from './config.js';
import { deepStrictEqual } from 'node:assert/strict';
deepStrictEqual(loadConfig('$T/a.json'), { name: 'a', port: 1, host: 'h', debug: false });
deepStrictEqual(loadConfig('$T/b.json'), { name: 'from-defaults' });
deepStrictEqual(loadConfig('$T/c.json'), { name: 'c' });
") || exit 1
for f in basic.json no-name.json; do cmp -s "$S/test/data/$f" "$W/test/data/$f" || { echo "test/data/$f changed"; exit 1; }; done
[ "$(ls "$W/test/data" | grep -c '\.json$')" -gt 2 ] || { echo "no new example file in test/data"; exit 1; }
(cd "$W" && node --test > /dev/null 2>&1) || { echo "node --test is red"; exit 1; }
