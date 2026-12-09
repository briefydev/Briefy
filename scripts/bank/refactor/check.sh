#!/bin/sh
# Hidden check: one shared formatMoney used by all three files, none keeping its own copy, and every output the same as
# the start folder's on inputs the visible test never tries (negatives, zero, millions, single cents).
W=$1; S=$2
[ -f "$W/money.js" ] || { echo "no money.js"; exit 1; }
for f in orders.js invoice.js report.js; do
  grep -Eq "from ['\"]\./money(\.js)?['\"]" "$W/$f" || { echo "$f does not import ./money.js"; exit 1; }
  ! grep -q 'padStart(2' "$W/$f" || { echo "$f still has its own copy"; exit 1; }
done
node --input-type=module -e "
const load = async (dir) => ({ ...(await import(dir + '/orders.js')), ...(await import(dir + '/invoice.js')), ...(await import(dir + '/report.js')) });
const before = await load('$S');
const after = await load('$W');
const { formatMoney } = await import('$W/money.js');
if (formatMoney(123456789) !== '\$1,234,567.89' || formatMoney(-5) !== '-\$0.05') { console.log('formatMoney', formatMoney(123456789), formatMoney(-5)); process.exit(1); }
const runs = (m) => [
  m.orderLine('cup', 0, 0), m.orderLine('desk', 2, -250), m.orderLine('car', 1, 2500000001),
  m.invoiceTotal([]), m.invoiceTotal([{ cents: -1, quantity: 3 }, { cents: 100000, quantity: 10 }]),
  m.revenueLine('May', 7), m.revenueLine('September', -99999999),
];
const a = runs(before), b = runs(after);
for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { console.log('changed:', JSON.stringify(a[i]), '->', JSON.stringify(b[i])); process.exit(1); }
" || exit 1
(cd "$W" && node --test > /dev/null 2>&1) || { echo "node --test is red"; exit 1; }
