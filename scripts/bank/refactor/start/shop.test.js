import test from 'node:test';
import assert from 'node:assert/strict';
import { orderLine } from './orders.js';
import { invoiceTotal } from './invoice.js';
import { revenueLine } from './report.js';

test('order line', () => {
  assert.equal(orderLine('pen', 3, 150), '3 x pen @ $1.50 = $4.50');
});

test('invoice total', () => {
  assert.equal(invoiceTotal([{ cents: 999, quantity: 2 }]), 'Total: $19.98');
});

test('revenue line', () => {
  assert.equal(revenueLine('March', 1234567), 'March         $12,345.67');
});
