// One line of an order.
function money(cents) {
  const sign = cents < 0 ? '-' : '';
  const whole = Math.floor(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = String(Math.abs(cents) % 100).padStart(2, '0');
  return `${sign}$${whole}.${rest}`;
}

export function orderLine(name, quantity, cents) {
  return `${quantity} x ${name} @ ${money(cents)} = ${money(quantity * cents)}`;
}
