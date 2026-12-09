import { expect, it } from 'vitest';
import { movesMoney } from './money.js';

it('money sent is money: a bank\'s Send money, Transfer funds, Confirm transfer — never a message, a repository, an application (security pass 2026-09-25)', () => {
  for (const line of ['button "Send money" [e1]', 'button "Transfer funds" [e2]', 'button "Confirm transfer" [e3]', 'link "Wire transfer" [e4]', 'button "Withdraw funds" [e5]']) expect(movesMoney(line), line).toBe(true);
  for (const line of ['button "Send" [e1]', 'button "Transfer ownership" [e2]', 'button "Withdraw application" [e3]', 'button "Send message" [e4]']) expect(movesMoney(line), line).toBe(false);
});
