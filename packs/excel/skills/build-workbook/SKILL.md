---
name: build-workbook
description: Use when the task is to make or change an Excel workbook, a spreadsheet, a financial or business model, a budget, a forecast or any .xlsx file. Not for reading a number out of an existing file, and not for a CSV.
---

# Build an Excel workbook

The workbook is built by a script from a description of its sheets. The script works every formula out and stores
the value, so the file opens right in any program, and it fails by itself where a formula comes to an error or an
input is wired to nothing. Briefy runs it as the repo's check, keeps the file and counts its sheets, formulas and
errors itself. You write the model; you never type a result.

## Files

Write each file below yourself, line for line. This skill's folder holds no file to copy, and a command that names a
folder outside the repo is declined to you and stops the work while it waits.

`workbook/build.mjs` — `book` and `finish` are yours to change. Leave the rest.

```js
// Builds out/model.xlsx from `book`, with every formula worked out and stored. The model is `book`: change that.
import { mkdirSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { CellType, Model } from '@ironcalc/nodejs';

// A sheet is its rows; a cell is text, a number, or a formula (a string that starts with "=").
// Every number a person may want to change stands on Inputs. Everything else is a formula over it.
const book = {
  Inputs: [
    ['Price', 12.5],
    ['Units a month', 400],
    ['Cost per unit', 7],
    ['Months', 12],
  ],
  Model: [
    ['Revenue a month', '=Inputs!B1*Inputs!B2'],
    ['Cost a month', '=Inputs!B3*Inputs!B2'],
    ['Profit a month', '=B1-B2'],
    ['Profit a year', '=B3*Inputs!B4'],
    ['Margin', '=B3/B1'],
  ],
};

// How the finished workbook looks: widths, number formats, bold. Plain ExcelJS.
const finish = (workbook) => {
  for (const sheet of workbook.worksheets) { sheet.getColumn(1).width = 26; sheet.getColumn(1).font = { bold: true }; sheet.getColumn(2).width = 16; }
  workbook.getWorksheet('Model').getCell('B5').numFmt = '0.0%';
};

// ---- the rest works every formula out, shakes the inputs and writes the file ----
const isFormula = (cell) => typeof cell === 'string' && cell.startsWith('=');
const letters = (col) => (col <= 26 ? '' : letters(Math.floor((col - 1) / 26))) + String.fromCharCode(65 + ((col - 1) % 26));
const name = (sheet, row, col) => `${sheet}!${letters(col)}${row}`;
const cells = (sheets) => Object.entries(sheets).flatMap(([sheet, rows]) => rows.flatMap((cols, r) => cols.map((cell, c) => ({ sheet, row: r + 1, col: c + 1, cell }))));
const fail = (lines) => { console.error(lines.join('\n')); process.exit(1); };
const put = { number: 'updateCellWithNumber', string: 'updateCellWithText', boolean: 'updateCellWithBool' };
// Every formula's value, by its cell, and the formula as the engine read it, which the file keeps: worked out the way
// Excel does, dates as Excel's own day numbers, an error as its name.
const worked = (sheets) => {
  const engine = new Model('workbook', 'en', 'UTC');
  const names = Object.keys(sheets);
  names.forEach((sheet, i) => (i === 0 ? engine.renameSheet(0, sheet) : engine.addSheet(sheet)));
  for (const { sheet, row, col, cell } of cells(sheets)) {
    const how = isFormula(cell) ? 'updateCellWithFormula' : put[typeof cell];
    if (how) engine[how](names.indexOf(sheet), row, col, cell);
  }
  engine.evaluate();
  return new Map(cells(sheets).filter(({ cell }) => isFormula(cell)).map(({ sheet, row, col }) => {
    const at = [names.indexOf(sheet), row, col];
    const value = engine.getCellType(...at) === CellType.ErrorValue ? { error: engine.getFormattedCellValue(...at) } : engine.getCellValue(...at);
    return [name(sheet, row, col), { value, formula: engine.getCellFormula(...at) }];
  }));
};

const values = worked(book);
const broken = [...values].filter(([, { value }]) => value === null || typeof value === 'object');
if (broken.length > 0) fail(broken.map(([at, { value }]) => `${at} comes to ${value === null ? 'nothing' : value.error}`));

// Shake: move each input a tenth. One that moves no formula is not wired into the model.
const unwired = cells(book).filter(({ cell }) => typeof cell === 'number').filter(({ sheet, row, col, cell }) => {
  const shaken = structuredClone(book);
  shaken[sheet][row - 1][col - 1] = cell === 0 ? 1 : cell * 1.1;
  const moved = worked(shaken);
  return [...values].every(([at, { value }]) => moved.get(at).value === value);
});
if (unwired.length > 0) fail(unwired.map(({ sheet, row, col }) => `${name(sheet, row, col)} is a number no formula reads: wire it in, take it out, or write it as text if it is a label`));

const workbook = new ExcelJS.Workbook();
for (const [sheet, rows] of Object.entries(book)) {
  const ws = workbook.addWorksheet(sheet);
  rows.forEach((cols, r) => cols.forEach((cell, c) => {
    const at = values.get(name(sheet, r + 1, c + 1));
    ws.getCell(r + 1, c + 1).value = isFormula(cell) ? { formula: at.formula.slice(1), result: at.value } : cell;
  }));
}
finish(workbook);
mkdirSync('out', { recursive: true });
await workbook.xlsx.writeFile('out/model.xlsx');
// Read these against what was asked, number by number.
for (const { sheet, row, col } of cells(book).filter(({ cell }) => isFormula(cell))) console.log(`${name(sheet, row, col)}  ${book[sheet][row - 1][0]}  =  ${values.get(name(sheet, row, col)).value}`);
```

`package.json` — add the script and the two dependencies, at exactly these versions: `exceljs` (MIT licence) writes
the file, and `@ironcalc/nodejs`, the IronCalc engine (MIT or Apache-2.0), works the formulas out. It runs only in
the build and is no part of the workbook.

```json
{
  "name": "workbook",
  "private": true,
  "type": "module",
  "scripts": { "workbook": "node workbook/build.mjs" },
  "devDependencies": { "@ironcalc/nodejs": "0.9.1", "exceljs": "4.4.0" }
}
```

`.gitignore` — add `node_modules/` and `out/`.

`.briefy.json` — add the check, once.

```json
{ "name": "workbook", "run": "npm run -s workbook", "minutes": 5,
  "covers": ["workbook/**", "package.json", "package-lock.json"],
  "keeps": [{ "file": "out/model.xlsx", "errors": 0 }] }
```

A later task is held to this check as the branch it lands on has it: changing the check in a task does not change
what that task must meet. So declare only what stays true as the work changes. A workbook holds no
error whatever it grows into; a number of sheets or formulas does not stay true, so leave those out.

## Then

1. Write `book` from what was asked. Put every number the request gives on `Inputs`, each with its name beside it,
   and copy each one from the request digit by digit: most wrong results come from an input read wrong, not from a
   wrong formula. Everything else is a formula over those cells. Never type a number you worked out yourself.
2. `npm install` (commit `package-lock.json`), then `npm run -s workbook`. It prints every formula cell with its
   value. Read each line against the request; where the request states a result, the line must match it.
3. Commit everything but what `.gitignore` names. In your report, say the results as the build printed them.

## If the build fails

- `… comes to #DIV/0!` (or `#REF!`, `#VALUE!`, `#N/A`, `#NUM!`): fix the formula or the input it reads. Do not wrap
  it in `IFERROR` to hide it.
- `… comes to #ERROR!`: the formula does not read as one (`=B1+*2`). Fix how it is written.
- `… is a number no formula reads`: the model does not use that input. Wire it in, or take it out. A number that
  is only a label (a year, a phone number) is written as text: `'2026'`.
- `… comes to #CIRC!`: two cells need each other. Break the circle.
- `… comes to #NAME?`: the build does not know a function or a name in that formula. Check its spelling; where the
  function is a new one, write it with older ones (`INDEX` and `MATCH` for a lookup).
- `Cannot find native binding`: npm fetched no IronCalc program for this machine (Alpine's Linux has none). Run
  `npm install` once more. Where it still fails, keep `package-lock.json` whatever the message says, and say so in
  your report.
- `npm install` or the build is declined to you: do not reword the command. Commit the files and say so in your
  report. Briefy runs the build itself.

## When not to use this

The task is to change a workbook somebody else made and its look must stay: say so in your report; this builds a
workbook from a description, it does not edit one in place. The result is a chart, a pivot table or a macro: say
so; this builds values and formulas.
