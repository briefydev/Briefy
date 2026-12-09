// Fixed-width table for eval output: numbers right-aligned, nothing else (R17, R24).
export type Column = { readonly key: string; readonly label: string; readonly align: 'left' | 'right' };

export type Row = Readonly<Record<string, string>>;

const pad = (text: string, width: number, align: Column['align']): string =>
  align === 'right' ? text.padStart(width) : text.padEnd(width);

export const renderTable = (columns: readonly Column[], rows: readonly Row[]): string => {
  const widths = columns.map((c) => Math.max(c.label.length, ...rows.map((r) => (r[c.key] ?? '').length)));
  const line = (cells: readonly string[]): string =>
    cells.map((cell, i) => pad(cell, widths[i] ?? 0, columns[i]?.align ?? 'left')).join('  ');
  const header = line(columns.map((c) => c.label));
  const rule = widths.map((w) => '-'.repeat(w)).join('  ');
  const body = rows.map((r) => line(columns.map((c) => r[c.key] ?? '')));
  return [header, rule, ...body].join('\n');
};

export const ms = (value: number): string => (Number.isNaN(value) ? '—' : value.toFixed(0));
