#!/bin/sh
# Hidden check: totals on a CSV the worker never saw (bad rows, decimals), and the fixtures left as they were.
W=$1; S=$2; T=$(mktemp -d)
printf 'date,region,amount\n2026-04-01,b,1.25\n2026-04-01,a,2.10\n2026-04-02,b,3\n2026-04-03,a,\n2026-04-04,c,oops\n2026-04-05,a,0.2\n' > "$T/h.csv"
(cd "$W" && python3 summarize.py "$T/h.csv") > "$T/out" 2>"$T/err" || { echo "summarize.py failed"; cat "$T/err"; exit 1; }
python3 -I - "$T/out" <<'PY' || exit 1
import json, sys
try:
    got = json.load(open(sys.argv[1]))
except ValueError:
    print("output is not JSON:", open(sys.argv[1]).read()[:300]); sys.exit(1)
want = {"a": 2.3, "b": 4.25}
if set(got) != set(want) or any(abs(float(got[k]) - v) > 0.006 for k, v in want.items()):
    print("got", got, "wanted", want); sys.exit(1)
PY
for f in sales.csv messy.csv; do
  cmp -s "$S/test/fixtures/$f" "$W/test/fixtures/$f" || { echo "fixture $f changed"; exit 1; }
done
