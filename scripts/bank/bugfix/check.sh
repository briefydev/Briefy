#!/bin/sh
# Hidden check: more mixed durations than the visible test has, the visible test left as it was, and the suite green.
W=$1; S=$2
cmp -s "$S/duration.test.js" "$W/duration.test.js" || { echo "duration.test.js was changed"; exit 1; }
(cd "$W" && node --input-type=module -e "
import { parseDuration } from './duration.js';
const cases = { '1h1m1s': 3661, '10m5s': 605, '90s': 90, '2h': 7200, '3h45m': 13500 };
for (const [text, want] of Object.entries(cases)) {
  const got = parseDuration(text);
  if (got !== want) { console.log(text, '->', got, 'wanted', want); process.exit(1); }
}
") || exit 1
(cd "$W" && node --test > /dev/null 2>&1) || { echo "node --test is red"; exit 1; }
