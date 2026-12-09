import type { Page } from 'playwright-core';
import { BROWSER } from '../core/budgets.js';
import { isObject } from '../core/schema.js';

const interactive = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'slider', 'spinbutton']);

const selectorOf = (node: Record<string, unknown>): string | null => {
  const role = node['role'];
  if (typeof role !== 'string' || !interactive.has(role) || node['disabled'] === true) return null;
  const name = typeof node['name'] === 'string' ? node['name'] : '';
  return name.length > BROWSER.controls.nameChars ? null : `role=${role}[name=${JSON.stringify(name)}s]`;
};

/** Only accessible names and choices are sent. Static text and field contents belong to the ordinary page read. */
export const pageControls = async (page: Page): Promise<string> => {
  const tree: unknown = await page.locator('body').ariaSnapshotJSON({ timeout: BROWSER.actMs });
  const controls = new Map<string, number>();
  const visit = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!isObject(node)) continue;
      const selector = selectorOf(node);
      if (selector !== null) controls.set(selector, (controls.get(selector) ?? 0) + 1);
      if (node['role'] !== 'iframe') visit(node['children']);
    }
  };
  visit(tree);
  const ordered = [...controls].sort(([a], [b]) => Number(a.startsWith('role=link[')) - Number(b.startsWith('role=link[')));
  const rows = ordered.slice(0, BROWSER.controls.rows).map(([selector, count]) => count === 1 ? selector : `${selector} (${String(count)} matches; scope to one)`);
  if (controls.size > rows.length) rows.push(`… ${String(controls.size - rows.length)} more`);
  return rows.length === 0 ? '' : `Page controls\n${rows.join('\n')}`;
};
