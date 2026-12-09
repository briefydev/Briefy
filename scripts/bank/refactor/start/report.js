// A month's revenue for the report.
function dollars(cents) {
  const sign = cents < 0 ? '-' : '';
  const whole = Math.floor(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = String(Math.abs(cents) % 100).padStart(2, '0');
  return `${sign}$${whole}.${rest}`;
}

export function revenueLine(month, cents) {
  return `${month.padEnd(9)} ${dollars(cents).padStart(14)}`;
}
