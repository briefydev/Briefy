// Loads a JSON config file and checks the keys every config needs.
import { readFileSync } from 'node:fs';

const REQUIRED = ['name'];

export function loadConfig(path) {
  const config = JSON.parse(readFileSync(path, 'utf8'));
  for (const key of REQUIRED) {
    if (!(key in config)) throw new Error(`${path}: missing "${key}"`);
  }
  return config;
}
