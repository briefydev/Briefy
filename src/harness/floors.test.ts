// The money floor and the rules that lift it, what counts as a secret read, and the site a call names.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUDGET } from '../core/budgets.js';
import { goalCeiling, liftsIn, moneyFloor, openSite, paysAt, secretReadIn } from './floors.js';
import { hostsIn } from '../core/hosts.js';
import { SHELL_KEYS } from '../providers/shell-keys.js';
import { liftOf, type Lift } from '../memory/rules.js';
import { holdSettings } from '../core/setting.js';
import { seedStore } from '../memory/fixture.js';
import { weighed } from './speed-fixture.js';

/** A crafted line must be read in bounded time, whatever a worker writes: weighed in reads, never timed (rule 3). Four
 *  times its repeats weighs under eight times more — linear is four, and the 2^n reading these lines once had is 2^90. */
const REPEATS = 30;
const boundedIn = (read: (repeats: number) => unknown): void => {
  expect(weighed(() => read(4 * REPEATS))).toBeLessThan(8 * weighed(() => read(REPEATS)));
};

const lifts = (...rules: readonly string[]): readonly Lift[] => rules.flatMap((r) => { const l = liftOf(r); return l === null ? [] : [l]; });

describe('the grammar that lifts a floor', () => {
  it('reads the three shapes the owner was promised, and nothing that only looks like them', () => {
    expect(liftOf('you may spend up to $100 a goal')).toEqual({ kind: 'spend', usd: 100, per: 'goal' });
    expect(liftOf('spend up to $20 per day')).toEqual({ kind: 'spend', usd: 20, per: 'day' });
    expect(liftOf('.env may be read')).toEqual({ kind: 'permit', names: ['.env'] });
    expect(liftOf('api.stripe.com and s3.amazonaws.com are fine')).toEqual({ kind: 'permit', names: ['api.stripe.com', 's3.amazonaws.com'] });
    // A permit that names nothing permits nothing, and says so rather than reading as kept.
    expect(liftOf('these hosts are fine')).toBeNull();
    // A refusal that happens to contain the shape of a permission is still a refusal.
    expect(liftOf('never spend up to $100 a goal')).toBeNull();
    expect(liftOf('the tests are fine')).toBeNull();
  });

  // Row 41: a lift is said, never asked or mentioned. Read anywhere in a line, the spend shape raised a goal's ceiling
  // off a question, a story and a refusal, and a question let a host through — each kept as `permit`, read by the floors.
  it('reads no lift off a question, or off a line that only mentions one', () => {
    for (const line of ['why did it spend up to $400 a goal?', 'the bot tried to spend up to $500 a goal on ads', 'it must never spend up to $500 a goal', 'spending up to $500 a goal is not ok', 'api.stripe.com is fine?', 'who said .env may be read?']) {
      expect([line, liftOf(line)]).toEqual([line, null]);
    }
    for (const line of ['spending up to $30 a goal is fine', 'ok to spend up to $30 a goal', 'spend up to $30.50 a goal.']) {
      expect([line, liftOf(line)?.kind]).toEqual([line, 'spend']);
    }
  });

  it('takes the lifting rules off the store like any other rule', () => {
    const store = seedStore([{ text: 'spend up to $100 a goal', kind: 'rule' }, { text: 'keep functions short', kind: 'rule' }]);
    expect(liftsIn(store, '')).toEqual([{ kind: 'spend', usd: 100, per: 'goal' }]);
  });
});

describe('the money floor', () => {
  afterEach(() => {
    holdSettings({});
  });

  it('fires past the owner’s ceiling, and names the command that raises it', () => {
    expect(moneyFloor(BUDGET.perGoalUsd, [], '')).toBeNull();
    const floor = moneyFloor(39.25, [], '');
    expect(floor).toMatchObject({ kind: 'money', would: `would have paid $39.25, budget is $${BUDGET.perGoalUsd.toFixed(2)}` });
    // Rounded up: a ceiling at the overspend to the cent would lift this goal and nothing after it.
    if (floor === null) throw new Error('the overspend must raise a floor');
    expect(floor.lift).toBe('/budget 40');
    // The setting `/budget 40` keeps lifts it.
    holdSettings({ '': { goalUsd: 40 } });
    expect(moneyFloor(40, [], '')).toBeNull();
    expect(moneyFloor(40.5, [], '')).toMatchObject({ would: 'would have paid $40.50, budget is $40.00', lift: '/budget 41' });
  });

  it('reads the setting over a rule, and this repo’s setting over every project’s', () => {
    holdSettings({ '': { goalUsd: 8 }, '/work/alpha': { goalUsd: 40 } });
    expect([goalCeiling(lifts('spend up to $100 a goal'), '/work/beta'), goalCeiling([], '/work/alpha')]).toEqual([8, 40]);
  });

  // The third *Accept* line: with the lifting rule kept, the act proceeds.
  it('does not fire at all when a standing rule raised the ceiling', () => {
    expect(goalCeiling(lifts('you may spend up to $100 a goal'), '')).toBe(100);
    expect(moneyFloor(40, lifts('you may spend up to $100 a goal'), '')).toBeNull();
    // …and a daily allowance never answers a per-goal question.
    expect(moneyFloor(40, lifts('spend up to $100 a day'), '')).not.toBeNull();
  });

  // Task row 75: it was the largest rule over the default, so the settings row took "$3", kept the rule and changed
  // nothing, and once $10 was said no lower number could be.
  it('takes the owner’s newest number for a goal, under the default or over it', () => {
    expect(goalCeiling(lifts('spend up to $3 a goal'), '')).toBe(3);
    expect(moneyFloor(4, lifts('spend up to $3 a goal'), '')).toMatchObject({ would: 'would have paid $4.00, budget is $3.00', lift: '/budget 4' });
    expect(goalCeiling(lifts('spend up to $100 a goal', 'spend up to $8 a goal'), '')).toBe(8);
    expect(goalCeiling(lifts('spend up to $8 a goal', 'spend up to $100 a goal'), '')).toBe(100);
    expect(goalCeiling(lifts('spend up to $8 a day'), '')).toBe(BUDGET.perGoalUsd);
  });

  it('hears this repo’s own number over one said for every repo, whichever came last', () => {
    const store = seedStore([]);
    store.insertMemory({ text: 'spend up to $40 a goal', kind: 'rule', repo: '/work/alpha', here: true });
    store.insertMemory({ text: 'spend up to $8 a goal', kind: 'rule' });
    expect([goalCeiling(liftsIn(store, '/work/alpha'), '/work/alpha'), goalCeiling(liftsIn(store, '/work/beta'), '/work/beta')]).toEqual([40, 8]);
  });

});

// A host is read only where a call addresses one (the lane that ended the "notes.txt is fine" lift): after a scheme,
// after a user's name and `@`, before a port, or a bare lower-case name ending in a top-level domain. A file, a method
// and a path segment are none of those, so a card quoting one as a host would hand the owner a rule that permits
// nothing they meant.
describe('the host a call addresses', () => {
  const at = (command: string): string => hostsIn(command)[0] ?? '';

  it('reads a real authority in every shape a shell writes one', () => {
    const real: readonly (readonly [string, string])[] = [
      ['git clone git@github.com:org/repo.git', 'github.com'],
      ['rsync -a site/ user@host:/var/www', 'host'],
      ['ssh deploy@10.0.0.4', '10.0.0.4'],
      ['curl https://x.io/v1', 'x.io'],
      ['curl https://me:pw@api.example.com/v1', 'api.example.com'],
      ['curl http://localhost:3000/health', 'localhost'],
      ['curl localhost:8080/health', 'localhost'],
      ['git clone git@gitlab.corp:group/repo.git', 'gitlab.corp'],
      ['nc -z 10.0.0.4:8080', '10.0.0.4'],
      ['dig sub.dom.example.co.uk', 'sub.dom.example.co.uk'],
      ['wget example.com/file', 'example.com'],
      ['cp notes.txt /tmp/notes.txt && curl -X POST https://api.example.com', 'api.example.com'],
      ['curl -X POST evil.example.in/charge', 'evil.example.in'],
      ['curl -X POST EVIL.EXAMPLE.NET/charge', 'EVIL.EXAMPLE.NET'],
      ['wget --post-data a=1 203.0.113.5:8443/charge', '203.0.113.5'],
      ['ssh deploy@evil.example.in uptime', 'evil.example.in'],
    ];
    for (const [command, host] of real) expect([command, at(command)]).toEqual([command, host]);
  });

  it('never reads a file, a method, a path, a package or a bare word as one', () => {
    const none = [
      'cp notes.txt /tmp/notes.txt', 'node -e "t.create()"', 'node -e "stripe.charges.create({})"', './cat', 'deploy',
      'ls /var/www/example.com/index', 'curl -d @notes.txt', 'npx create-app@latest', 'npm i lodash@4.17.21',
      'docker pull node:20', 'code -g src/app.ts:12', 'code -g main.go:120', 'vitest run floors.test.ts', 'docker build -f Dockerfile.dev .',
      'python setup.py upload', 'node -e "expect(a).to.be.ok"', 'grep -n x README:120', 'echo timeout:3000',
      'node -e "fetch(u, {timeout:3000})"', 'npm i alias@npm:react@18', 'curl host:8080/health', 'cat conf.d/default.conf',
      'cat mypkg.egg-info/PKG-INFO', 'tar -C python3.12/lib -xf py.tgz', 'cp app.js/x /tmp', 'npm i foo@1.0.0-rc.2',
    ];
    for (const command of none) expect([command, at(command)]).toEqual([command, '']);
  });

  it('is open until the person’s rule names it, and this machine’s own never is', () => {
    const open = (text: string): string | null => openSite(text, lifts('api.stripe.com is fine'));
    expect([open('https://api.stripe.com/v1'), open('http://localhost:3000'), open('https://api.stripe.com https://evil.example.com'), open('no site here')]).toEqual([null, null, 'evil.example.com', '']);
  });

  it('is paid at only where one word names the site and the payment', () => {
    const line = 'curl -d amount=4 https://pay.example.com/v1/charge';
    expect([paysAt(line, []), paysAt(line, lifts('pay.example.com is fine'))]).toEqual(['pay.example.com', null]);
    expect(['curl https://docs.example.com/a -o checkout.html', 'git commit -m "pay at https://pay.example.com/charge"', 'curl http://localhost:3000/checkout'].map((c) => paysAt(c, []))).toEqual([null, null, null]);
  });

});


// The owner's run of 2026-09-25: a search for `event.key` — keyboard code — read as a private key file (`*.key`),
// tainted the Users page, and parked its `vite preview` as an outward call carrying a secret.
describe('what a task has read that is a secret (the taint)', () => {
  // A key Briefy holds, by where it came from: the vendor variable it reads, and a copy of that value under another name.
  const HELD = 'OPENAI_API_KEY', COPY = 'DEPLOY_SECRET', VALUE = 'sk-held-key-value-0123456789';
  beforeEach(() => {
    for (const { env } of Object.values(SHELL_KEYS)) vi.stubEnv(env, '');
    vi.stubEnv(HELD, VALUE);
    vi.stubEnv(COPY, VALUE);
    vi.stubEnv('GITHUB_TOKEN', 'a value Briefy never held');
  });
  afterEach(() => { vi.unstubAllEnvs(); });
  const there = (files: readonly string[]) => (path: string): boolean => files.includes(path);
  const readsAs = (named: Readonly<Record<string, string | null>>): void => {
    for (const [command, name] of Object.entries(named)) expect([command, secretReadIn({ input: { command }, what: 'Bash' }, there([]))]).toEqual([command, name]);
  };
  const readOf = (command: string): string | null => secretReadIn({ input: { command }, what: 'Bash' }, there([]));
  /** Its flags repeated, read as `name`, in bounded time. */
  const readsInBoundedTime = (line: (flags: (unit: string) => string) => string, name: string | null): void => {
    expect(readOf(line((unit) => unit.repeat(REPEATS)))).toBe(name);
    boundedIn((n) => readOf(line((unit) => unit.repeat(n))));
  };
  const value = (name: string): string => ['$', name].join('');
  it('a word shaped like a key file is not a read of one where no such file is there', () => {
    expect(secretReadIn({ input: { pattern: 'event.key' }, what: 'Grep' }, there([]))).toBeNull();
    expect(secretReadIn({ input: { command: 'grep -rn "event.key" src' }, what: 'Bash' }, there([]))).toBeNull();
  });
  // #2188 (2026-10-27): a grep whose pattern held `.*\.key` read as a key file nothing could rule out (a glob counts as
  // there), and the taint parked the task's own render steps. A search's pattern is no read; its paths still are.
  it('a search pattern is never a file read, and the files a search reads still taint', () => {
    const unsettled = (path: string): boolean => /[*?$`{}[\]]/u.test(path) || ['id.key', '~/.ssh/id_rsa'].includes(path);
    const read = (command: string): string | null => secretReadIn({ input: { command }, what: 'Bash' }, unsettled);
    const said: Readonly<Record<string, string | null>> = {
      [String.raw`grep -rn -E "Ready: |(.*\.key)|Failed: " src/ui src/engine`]: null,
      [String.raw`rg -n -e '.*\.pem' --regexp='id_.*' src`]: null,
      [String.raw`git grep -n '.*\.key' -- src`]: null,
      [String.raw`cd src && grep -c '*.key' a.ts | head -1`]: null,
      'cat id.key': 'id.key', 'grep -n token ~/.ssh/id_rsa': '~/.ssh/id_rsa', 'grep -f id.key src': 'id.key', 'grep -e token id.key': 'id.key',
      'grep -- -e id.key': 'id.key', 'grep token < id.key': 'id.key', 'sudo grep token id.key': 'id.key',
    };
    expect(Object.fromEntries(Object.keys(said).map((command) => [command, read(command)]))).toEqual(said);
  });
  it('a line that only names a secret’s file reads nothing of it, and one that opens it or hands its name on does', () => {
    const reads = (command: string): boolean => secretReadIn({ input: { command }, what: 'Bash' }, (path) => path.endsWith('.env')) !== null;
    const names = ['ls -la .env', 'git check-ignore -v .env', 'echo .env >> .gitignore', '[ -f .env ] || touch .env', 'cp .env.example .env', 'echo PORT=1 > .env', 'find . -name .env'];
    expect(names.filter(reads)).toEqual([]);
    const opens = ['cat .env', 'cat < .env', 'cp .env /tmp/x', 'mv .env a.txt', 'source .env', 'ls .env | xargs cat', 'echo "$(cat .env)"', 'find . -name .env -exec cat {} +', 'ls .env; cat .env', 'git add .env'];
    expect(opens.filter((l) => !reads(l))).toEqual([]);
    expect([reads(`echo ${value(HELD)}`), reads(`echo ${value('GITHUB_TOKEN')}`)]).toEqual([true, false]);
  });
  it('a key file that is there taints, and a held key’s variable taints wherever it is', () => {
    expect(secretReadIn({ input: { file_path: 'certs/server.key' }, what: 'Read' }, there(['certs/server.key']))).toBe('certs/server.key');
    expect(secretReadIn({ input: { command: `echo ${value(COPY)}` }, what: 'Bash' }, there([]))).toBe(COPY);
  });
  // S113, task #262 (2026-10-15): a search of this repo's source for `SECRET_RE` read as a secret by its name, and
  // the task's /tmp writes after it parked as taint. A secret's name in code is an identifier, not its value.
  it('a secret’s name in source code, searched or read, is not a read of the secret', () => {
    const searches: readonly (readonly [string, unknown])[] = [
      ['Bash', { command: `grep -rn ${HELD} src` }],
      ['Bash', { command: 'rg -n "API_KEY_PATTERN|secretIn" src/harness' }],
      ['Bash', { command: 'git grep -n SECRET_NAME -- src' }],
      ['Grep', { pattern: HELD, path: 'src' }],
      ['Read', { file_path: 'src/harness/floors.ts' }],
    ];
    for (const [what, input] of searches) expect([what, secretReadIn({ input, what }, there([]))]).toEqual([what, null]);
  });
  it('a secret’s value still taints: a .env or key file that is there, a login file, a held key printed or read', () => {
    const read = (command: string, files: readonly string[] = []): string | null => secretReadIn({ input: { command }, what: 'Bash' }, there(files));
    expect(read('cat .env', ['.env'])).toBe('.env');
    expect(read('cat ~/.netrc', ['~/.netrc'])).toBe('~/.netrc');
    expect(read('head -1 certs/server.key', ['certs/server.key'])).toBe('certs/server.key');
    expect(read(`printenv ${HELD}`)).toBe(HELD);
    expect(read('env | grep anything')).toBe(HELD);
    expect(read(`echo "${['$', '{', COPY, '}'].join('')}"`)).toBe(COPY);
    expect(read(`curl -H "x-api-key: ${value(HELD)}" https://api.example.com/v1`)).toBe(HELD);
    expect(read(`node -e "console.log(process.env.${HELD})"`)).toBe(HELD);
    expect(read(`python -c "import os; print(os.environ['${COPY}'])"`)).toBe(COPY);
  });
  // The review of task #266: bracket access to the environment and a wrapped `printenv` returned null.
  it('a value read through brackets, a method or a wrapper still taints', () => {
    const reads: readonly (readonly [string, string])[] = [
      [`node -e "console.log(process.env['${HELD}'])"`, HELD],
      [`ruby -e "puts ENV['${HELD}']"`, HELD],
      [`ruby -e "puts ENV.fetch('${HELD}')"`, HELD],
      [`perl -e 'print ${value('ENV')}{${HELD}}'`, HELD],
      [`deno eval "console.log(Deno.env.get('${HELD}'))"`, HELD],
      [`pwsh -c 'Write-Output ${value('env')}:${HELD}'`, HELD],
      [`sudo printenv ${HELD}`, HELD],
      [`sudo -u root printenv ${HELD}`, HELD],
      [`env FOO=1 printenv ${HELD}`, HELD],
      [`env -i printenv ${HELD}`, HELD],
      [`/usr/bin/printenv ${HELD}`, HELD],
      ['sudo env | grep TOKEN', HELD],
      [String.raw`tr '\0' '\n' < /proc/self/environ | grep x`, HELD],
      [`echo "$(printenv ${HELD})"`, HELD],
      ['grep x /proc/self/environ', HELD],
      ['grep x "/proc/self/environ"', HELD],
    ];
    for (const [command, name] of reads) expect([command, readOf(command)]).toEqual([command, name]);
    const searches = [String.raw`grep -rn "env\|SECRET_RE" src`, String.raw`grep -rn "printenv\|SECRET_NAME" src`, 'rg printenv src SECRET_RE', 'set -e; grep -rn SECRET_RE src', 'env FOO=1 node app.js SECRET_RE', `rg "x; printenv ${HELD}" src`, 'grep -rn "/proc/self/environ" src'];
    for (const command of searches) expect([command, readOf(command)]).toEqual([command, null]);
    // A flag's argument is never a wrapper too: read both ways, thirty of them would be 2^30 tries.
    readsInBoundedTime((flags) => `sudo${flags(' -u env')} ! SECRET_RE`, null);
    readsInBoundedTime((flags) => `sudo${flags(' -u env')} printenv`, HELD);
  });
  // Audit 28: a word in a command is no secret. `bun test token` and `git checkout token` read nothing, nor does a variable
  // whose name sounds like one but whose value Briefy never held.
  it('reads no secret off what a program or a variable is called', () => {
    readsAs({
      'bun test token': null, 'git checkout token': null, 'kubectl -n prod get secret db': null, 'aws configure get region': null,
      [`echo ${value('GITHUB_TOKEN')}`]: null, 'printenv GITHUB_TOKEN': null, 'printenv HOME': null, 'node -e "process.env.STRIPE_SECRET_KEY"': null,
    });
  });
  // A variable whose value is a credential by its own format counts though Briefy never held it; its name never does.
  it('reads a variable whose value is a credential by its format, and still no word', () => {
    vi.stubEnv('GITHUB_TOKEN', `ghp_${'d'.repeat(36)}`);
    readsAs({ [`echo ${value('GITHUB_TOKEN')}`]: 'GITHUB_TOKEN', 'printenv GITHUB_TOKEN': 'GITHUB_TOKEN', 'node -e "process.env.GITHUB_TOKEN"': 'GITHUB_TOKEN', 'bun test token': null, 'git checkout token': null, 'git checkout GITHUB_TOKEN': null });
    vi.stubEnv(HELD, 'ollama');
    vi.stubEnv(COPY, '');
    readsAs({ [`echo ${value(HELD)}`]: null });
  });
  it('printing the environment counts whatever the line takes out of it', () => {
    vi.stubEnv(COPY, '');
    readsAs({
      [`env -u ${HELD} printenv`]: HELD,
      [`printenv | sort; unset ${HELD}`]: HELD,
      [`unset ${HELD}; env | grep -i agent`]: HELD,
      [`env -u ${HELD} agent-cli config get model`]: null,
      ['env -u OTHER printenv']: HELD,
      [`unset ${HELD}; printenv ${HELD}`]: HELD,
      [`env -u ${HELD} sh -c 'echo ${value(HELD)}'`]: HELD,
    });
  });
});
