#!/usr/bin/env node
// `npm run link` — put *this* checkout on your PATH, and say so.
//
// Plain `npm link` does nothing when another clone already claimed the name: it prints "up to date" and leaves
// the command pointing at the other copy, which then runs its code from your directory (R27, the owner hit it).
// This drops the old name first, links this one, and checks the command a new shell would actually find.
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const say = (line) => process.stdout.write(`${line}\n`);
const npm = (args) => execFileSync('npm', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const quiet = (args) => {
  try {
    return npm(args);
  } catch {
    return '';
  }
};

quiet(['unlink', '-g', 'briefy']);
try {
  npm(['link']);
} catch (cause) {
  say(`could not link: ${cause instanceof Error ? cause.message.split('\n')[0] : 'npm link failed'}`);
  process.exit(1);
}

const prefix = quiet(['prefix', '-g']).trim();
const bin = join(prefix, 'bin', 'briefy');
if (!existsSync(bin)) {
  say(`npm link reported success but ${bin} is not there — run \`npm link\` yourself and read what it says`);
  process.exit(1);
}

const points = realpathSync(bin);
const here = points.startsWith(realpathSync(root));
say(`briefy → ${here ? root : points}`);
if (!here) {
  say(`  ✗ that is not this checkout. Another install owns the name: remove it and run this again.`);
  process.exit(1);
}

// A new shell finds the command only if the bin directory this Node uses is on its PATH — with nvm that
// directory belongs to one Node version, which is the other half of "command not found" (R27).
const onPath = (process.env.PATH ?? '').split(':').some((d) => d !== '' && existsSync(join(d, 'briefy')));
if (onPath) say(`  ✓ on your PATH — open any repo and run \`briefy\``);
else {
  say(`  ! ${join(prefix, 'bin')} is not on your PATH, so a new shell will not find \`briefy\`. Add it:`);
  say(`      echo 'export PATH="$(npm prefix -g)/bin:$PATH"' >> ~/.zshrc`);
  say(`    With nvm that directory belongs to Node ${process.versions.node}; \`nvm alias default ${process.versions.node.split('.')[0]}\` keeps it.`);
}
