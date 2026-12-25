import { expect, it } from 'vitest';
import { shownAddress, signInsBack, signInsHidden } from './git-address.js';

it.each([
  ['https://ann:held@host.example/team/app.git', 'https://host.example/team/app.git'],
  ['https://held@host.example:8443/app.git', 'https://host.example:8443/app.git'],
  // The account an ssh address goes to is part of where it goes; its password is not.
  ['ssh://ann:held@host.example/app.git', 'ssh://ann@host.example/app.git'],
  ['ssh://bob@host.example/app.git', 'ssh://bob@host.example/app.git'],
  ['helper::https://ann:held@host.example/app.git', 'helper::https://host.example/app.git'],
  // What follows the path of a web address may hold a key.
  ['https://host.example/app.git?key=held#held', 'https://host.example/app.git'],
  ['http://ann:held@host.example/app.git?key=held', 'http://host.example/app.git'],
  ['helper::https://host.example/app.git?key=held', 'helper::https://host.example/app.git'],
  // Nothing to take out: as it was written.
  ['ssh://bob@host.example/a?b#c.git', 'ssh://bob@host.example/a?b#c.git'],
  ['https://host.example/app.git', 'https://host.example/app.git'],
  ['https://[::1]/app.git', 'https://[::1]/app.git'],
  ['git@host.example:team/app.git', 'git@host.example:team/app.git'],
  ['/srv/git/app.git', '/srv/git/app.git'],
  ['../app.git', '../app.git'],
  // Not one that can be read, so not one that is shown.
  ['https://ann:held/1@host.example/app.git', null],
])('shows %s with nothing in it that may hold a sign-in', (address, shown) => {
  expect(shownAddress(address)).toBe(shown);
});

it.each([
  ['git push https://ann:held@host.example/app.git HEAD:main', 'git push https://host.example/app.git HEAD:main'],
  ['sh -c "git push --repo=https://held@host.example/app.git"', 'sh -c "git push --repo=https://host.example/app.git"'],
  ['git push https://ann:abc==@host.example/app.git HEAD:main', 'git push https://host.example/app.git HEAD:main'],
  [`git push 'https://ann:a;b&c d@host.example/app.git' HEAD:main`, `git push 'https://host.example/app.git' HEAD:main`],
  ['git push https://ann:held/1@host.example/app.git HEAD:main', 'git push address-not-shown HEAD:main'],
  [`cat <<'EOF'\nhttps://ann:held@host.example/app.git\nEOF`, `cat <<'EOF'\nhttps://host.example/app.git\nEOF`],
  ['make # https://held@host.example/app.git', 'make # https://host.example/app.git'],
  [`sed 's|https://||' hosts.txt`, `sed 's|https://||' hosts.txt`],
  ['git push git@host.example:app.git && curl https://host.example/', 'git push git@host.example:app.git && curl https://host.example/'],
])('takes the sign-in out of each address in %s', (command, shown) => {
  expect(signInsHidden(command)).toBe(shown);
});

it('takes a query out of an address in a command only where that is asked for', () => {
  const command = "git push 'https://ann:held@host.example/app.git?key=held#held' HEAD:main && curl 'https://host.example/list?page=2'";
  expect(signInsHidden(command)).toBe("git push 'https://host.example/app.git?key=held#held' HEAD:main && curl 'https://host.example/list?page=2'");
  expect(signInsHidden(command, 'all')).toBe("git push 'https://host.example/app.git' HEAD:main && curl 'https://host.example/list'");
});

const PUSHES = 'git push https://ann:held@host.example/app.git?key=held HEAD:main';
it.each([
  ['left as it was shown', PUSHES, 'git push -v https://host.example/app.git HEAD:next', 'git push -v https://ann:held@host.example/app.git?key=held HEAD:next'],
  ['that cannot be shown, left so', 'git push --repo=https://ann:held/1@host.example/app.git HEAD:main', 'git push --repo=address-not-shown HEAD:next', 'git push --repo=https://ann:held/1@host.example/app.git HEAD:next'],
  ['changed', PUSHES, 'git push https://host.example/other.git HEAD:main', 'git push https://host.example/other.git HEAD:main'],
  ['made longer', PUSHES, 'git push https://host.example/app.git.old HEAD:main', 'git push https://host.example/app.git.old HEAD:main'],
  ['that stood for two', `${PUSHES} && git push https://bob:held@host.example/app.git`, 'git push https://host.example/app.git', 'git push https://host.example/app.git'],
])('runs an edited command with an address %s as its owner means it', (_how, command, edited, run) => {
  expect(signInsBack(edited, command, 'all')).toBe(run);
});
