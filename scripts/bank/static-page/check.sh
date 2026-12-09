#!/bin/sh
# Hidden check, no browser: the page's shape read as text, and tip.js's math run under node.
W=$1; T=$(mktemp -d)
P="$W/index.html"
[ -f "$P" ] || { echo "no index.html"; exit 1; }
[ "$(grep -oi '<input' "$P" | wc -l)" -ge 2 ] || { echo "fewer than two inputs"; exit 1; }
grep -Eiq '<script[^>]*type=["'"'"']?module' "$P" || grep -Eiq 'import[^;]*tip\.js' "$W"/*.js 2>/dev/null || { echo "no module script"; exit 1; }
grep -q 'tip\.js' "$P" "$W"/*.js 2>/dev/null || { echo "the page never loads tip.js"; exit 1; }
! grep -Eiq '<(script|link)[^>]*(src|href)=["'"'"']?(https?:)?//' "$P" || { echo "loads something from the network"; exit 1; }
[ -f "$W/tip.js" ] || { echo "no tip.js"; exit 1; }
cp "$W/tip.js" "$T/tip.mjs"
node --input-type=module -e "
import { tipAndTotal } from '$T/tip.mjs';
const same = (a, b) => Math.abs(Number(a) - b) < 0.001;
const cases = [[100, 15, 15, 115], [33.33, 18, 6, 39.33], [0, 20, 0, 0], [59.99, 0, 0, 59.99]];
for (const [bill, pct, tip, total] of cases) {
  const r = tipAndTotal(bill, pct);
  if (!same(r?.tip, tip) || !same(r?.total, total)) { console.log('tipAndTotal', bill, pct, '->', JSON.stringify(r)); process.exit(1); }
}
" || exit 1
