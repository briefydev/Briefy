#!/usr/bin/env node
// `npm run build:safari` — Briefy's extension as Safari takes it (2026-09-24, the owner: "the extension should be
// connected to any of them"): inside a small Mac app, built by Xcode and signed. The app's project is generated
// fresh from the extension's Safari build by Apple's converter every time (nothing generated is kept in git), then
// given Briefy's own handler — the native host Safari talks to, answering the daemon's key — and its entitlements,
// and built with the first Apple Development identity in the keychain (`BRIEFY_SIGN_IDENTITY` names another).
// `--install` puts the app in ~/Applications and opens it once, which is what registers the extension with Safari;
// the person then turns it on in Safari → Settings → Extensions.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'extension', 'dist-safari');
const own = join(root, 'extension', 'safari');
const project = join(root, 'extension', 'safari-app');
const derived = join(project, 'build');
const run = (file, args) => execFileSync(file, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });

/** The signing identity and its team, off the keychain: `Apple Development: … (…)` and the certificate's OU. */
const identity = () => {
  const named = process.env['BRIEFY_SIGN_IDENTITY'];
  const listed = run('security', ['find-identity', '-v', '-p', 'codesigning']);
  const found = listed.split('\n').map((l) => /"(Apple Development: [^"]+)"/u.exec(l)?.[1]).find((n) => n !== undefined && (named === undefined || n === named));
  if (found === undefined) throw new Error('no Apple Development identity in the keychain — sign in to Xcode with your Apple ID once');
  const pem = run('security', ['find-certificate', '-c', found, '-p']);
  const subject = execFileSync('openssl', ['x509', '-noout', '-subject'], { input: pem, encoding: 'utf8' });
  const team = /OU=([A-Z0-9]+)/u.exec(subject)?.[1];
  if (team === undefined) throw new Error(`no team in ${found}`);
  return { name: found, team };
};

run(process.execPath, [join(root, 'scripts', 'extension.mjs')]);
rmSync(project, { recursive: true, force: true });
run('xcrun', ['safari-web-extension-converter', source, '--project-location', project, '--app-name', 'Briefy', '--bundle-identifier', 'dev.briefy.Briefy', '--swift', '--macos-only', '--no-open', '--no-prompt', '--force']);
const app = join(project, 'Briefy');
cpSync(join(own, 'SafariWebExtensionHandler.swift'), join(app, 'Briefy Extension', 'SafariWebExtensionHandler.swift'));
const entitlements = join(own, 'Briefy.entitlements');
const who = identity();
run('xcodebuild', ['-project', join(app, 'Briefy.xcodeproj'), '-scheme', 'Briefy', '-configuration', 'Release', '-derivedDataPath', derived, 'CODE_SIGN_STYLE=Manual', `CODE_SIGN_IDENTITY=${who.name}`, `DEVELOPMENT_TEAM=${who.team}`, `CODE_SIGN_ENTITLEMENTS=${entitlements}`, 'ENABLE_HARDENED_RUNTIME=YES', 'build']);
const built = join(derived, 'Build', 'Products', 'Release', 'Briefy.app');
if (!existsSync(built)) throw new Error(`xcodebuild left no app at ${built}`);
process.stdout.write(`safari app built → ${built} (signed: ${who.name})\n`);

if (process.argv.includes('--install')) {
  const apps = join(homedir(), 'Applications');
  mkdirSync(apps, { recursive: true });
  const target = join(apps, 'Briefy.app');
  rmSync(target, { recursive: true, force: true });
  cpSync(built, target, { recursive: true });
  run('open', [target]);
  process.stdout.write(`installed → ${target}; opened once — Safari → Settings → Extensions → turn on Briefy\n`);
}
