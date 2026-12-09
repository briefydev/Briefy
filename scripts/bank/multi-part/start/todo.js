#!/usr/bin/env node
// A tiny todo list kept in todo.json in the current folder.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const FILE = 'todo.json';
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : []);
const save = (items) => writeFileSync(FILE, JSON.stringify(items, null, 2) + '\n');

const [command, ...rest] = process.argv.slice(2);

if (command === 'add') {
  const items = load();
  items.push(rest.join(' '));
  save(items);
} else if (command === 'list') {
  for (const item of load()) console.log(`- ${item}`);
} else {
  console.error('usage: todo add <text> | todo list');
  process.exit(1);
}
