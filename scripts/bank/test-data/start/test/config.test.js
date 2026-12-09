import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.js';

const data = (name) => fileURLToPath(new URL(`./data/${name}`, import.meta.url));

test('loads a plain config', () => {
  assert.deepEqual(loadConfig(data('basic.json')), { name: 'basic', port: 8080 });
});

test('a config without a name is refused', () => {
  assert.throws(() => loadConfig(data('no-name.json')), /missing "name"/);
});
