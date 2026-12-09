// The total line of an invoice.
const formatCents = (cents) => {
  const sign = cents < 0 ? '-' : '';
  const whole = Math.floor(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = String(Math.abs(cents) % 100).padStart(2, '0');
  return `${sign}$${whole}.${rest}`;
};

export function invoiceTotal(items) {
  const sum = items.reduce((total, item) => total + item.cents * item.quantity, 0);
  return `Total: ${formatCents(sum)}`;
}
