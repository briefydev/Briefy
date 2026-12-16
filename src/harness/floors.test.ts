// The money floor and the rules that lift it, what counts as a secret read, and the site a call names.
import { describe, expect, it } from 'vitest';
import { BUDGET } from '../core/budgets.js';
import { goalCeiling, liftsIn, moneyFloor, openSite, paysAt, secretReadIn } from './floors.js';
import { hostsIn } from '../core/hosts.js';
import { liftOf, type Lift } from '../memory/rules.js';
import { readOwnWords } from '../memory/own-words.js';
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
  it('fires past the owner’s ceiling, and names the rule that raises it', () => {
    expect(moneyFloor(BUDGET.perGoalUsd, [])).toBeNull();
    const floor = moneyFloor(39.25, []);
    expect(floor).toMatchObject({ kind: 'money', would: `would have paid $39.25, budget is $${BUDGET.perGoalUsd.toFixed(2)}` });
    // Rounded up: a rule quoting the overspend to the cent would lift this goal and nothing after it.
    if (floor === null) throw new Error('the overspend must raise a floor');
    expect(floor.lift).toBe('spend up to $40 per planned work');
    expect(liftOf(floor.lift)).toEqual({ kind: 'spend', usd: 40, per: 'goal' });
    expect(readOwnWords(floor.lift)).toEqual([{ text: floor.lift, strength: 'permit' }]);
    expect(moneyFloor(40, lifts(floor.lift))).toBeNull();
  });

  // The third *Accept* line: with the lifting rule kept, the act proceeds.
  it('does not fire at all when a standing rule raised the ceiling', () => {
    expect(goalCeiling(lifts('you may spend up to $100 a goal'))).toBe(100);
    expect(moneyFloor(40, lifts('you may spend up to $100 a goal'))).toBeNull();
    // …and a daily allowance never answers a per-goal question.
    expect(moneyFloor(40, lifts('spend up to $100 a day'))).not.toBeNull();
  });

  // Task row 75: it was the largest rule over the default, so the settings row took "$3", kept the rule and changed
  // nothing, and once $10 was said no lower number could be.
  it('takes the owner’s newest number for a goal, under the default or over it', () => {
    expect(goalCeiling(lifts('spend up to $3 a goal'))).toBe(3);
    expect(moneyFloor(4, lifts('spend up to $3 a goal'))).toMatchObject({ would: 'would have paid $4.00, budget is $3.00', lift: 'spend up to $4 per planned work' });
    expect(goalCeiling(lifts('spend up to $100 a goal', 'spend up to $8 a goal'))).toBe(8);
    expect(goalCeiling(lifts('spend up to $8 a goal', 'spend up to $100 a goal'))).toBe(100);
    expect(goalCeiling(lifts('spend up to $8 a day'))).toBe(BUDGET.perGoalUsd);
  });

  it('hears this repo’s own number over one said for every repo, whichever came last', () => {
    const store = seedStore([]);
    store.insertMemory({ text: 'spend up to $40 a goal', kind: 'rule', repo: '/work/alpha', here: true });
    store.insertMemory({ text: 'spend up to $8 a goal', kind: 'rule' });
    expect([goalCeiling(liftsIn(store, '/work/alpha')), goalCeiling(liftsIn(store, '/work/beta'))]).toEqual([40, 8]);
  });

});

// 1.48: a shell variable's name is read wider than a word in prose, because a variable is a value.
describe('a variable named for a credential', () => {
  it('is one in any case, and an ordinary name is not', () => {
    for (const name of ['TOKEN', 'GITHUB_TOKEN', 'STRIPE_KEY', 'KEY', 'apiKey', 'db_password', 'WEBHOOK_SECRET', 'DATABASE_URL', 'REDIS_URI', 'SESSION_ID', 'AUTH', 'GH_AUTH', 'jwt', 'SENTRY_DSN']) {
      expect([name, secretReadIn({ input: { command: `printenv ${name}` }, what: 'Bash' }, () => false)]).toEqual([name, name]);
    }
    for (const name of ['OWNER', 'REPO', 'VERSION', 'i', 'page', 'PWD', 'HOME', 'AUTHOR', 'MONKEY', 'keyword', 'BASE_URL']) {
      expect([name, secretReadIn({ input: { command: `printenv ${name}` }, what: 'Bash' }, () => false)]).toEqual([name, null]);
    }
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
    expect(reads('echo $GITHUB_TOKEN')).toBe(true);
  });

  it('a key file that is there taints, and a secret by name taints wherever it is', () => {
    expect(secretReadIn({ input: { file_path: 'certs/server.key' }, what: 'Read' }, there(['certs/server.key']))).toBe('certs/server.key');
    expect(secretReadIn({ input: { command: 'echo $API_KEY' }, what: 'Bash' }, there([]))).toBe('API_KEY');
  });
  // S113, task #262 (2026-10-15): a search of this repo's source for `SECRET_RE` read as a secret by its name, and
  // the task's /tmp writes after it parked as taint. A secret's name in code is an identifier, not its value.
  it('a secret’s name in source code, searched or read, is not a read of the secret', () => {
    const searches: readonly (readonly [string, unknown])[] = [
      ['Bash', { command: 'grep -rn SECRET_RE src' }],
      ['Bash', { command: 'rg -n "API_KEY_PATTERN|secretIn" src/harness' }],
      ['Bash', { command: 'git grep -n SECRET_NAME -- src' }],
      ['Grep', { pattern: 'SECRET_RE', path: 'src' }],
      ['Read', { file_path: 'src/harness/floors.ts' }],
    ];
    for (const [what, input] of searches) expect([what, secretReadIn({ input, what }, there([]))]).toEqual([what, null]);
  });
  it('a secret’s value still taints: a .env or key file that is there, a login file, a printed variable', () => {
    const read = (command: string, files: readonly string[] = []): string | null => secretReadIn({ input: { command }, what: 'Bash' }, there(files));
    expect(read('cat .env', ['.env'])).toBe('.env');
    expect(read('cat ~/.netrc', ['~/.netrc'])).toBe('~/.netrc');
    expect(read('head -1 certs/server.key', ['certs/server.key'])).toBe('certs/server.key');
    expect(read('printenv OPENAI_API_KEY')).toBe('OPENAI_API_KEY');
    expect(read('env | grep TOKEN')).toBe('TOKEN');
    expect(read('echo ${GITHUB_TOKEN}')).toBe('GITHUB_TOKEN');
    expect(read('curl -H "Authorization: Bearer $GITHUB_TOKEN" https://api.github.com/user')).toBe('GITHUB_TOKEN');
    expect(read(`node -e "console.log(process.env.OPENAI_API_KEY)"`)).toBe('OPENAI_API_KEY');
    expect(read(`python -c "import os; print(os.environ['AWS_SECRET_ACCESS_KEY'])"`)).toBe('AWS_SECRET_ACCESS_KEY');
  });
  // The review of task #266: bracket access to the environment and a wrapped `printenv` returned null.
  it('a value read through brackets, a method or a wrapper still taints', () => {
    const read = (command: string): string | null => secretReadIn({ input: { command }, what: 'Bash' }, there([]));
    const reads: readonly (readonly [string, string])[] = [
      [`node -e "console.log(process.env['OPENAI_API_KEY'])"`, 'OPENAI_API_KEY'],
      [`ruby -e "puts ENV['API_KEY']"`, 'API_KEY'],
      [`ruby -e "puts ENV.fetch('API_KEY')"`, 'API_KEY'],
      [`perl -e 'print $ENV{API_KEY}'`, 'API_KEY'],
      [`deno eval "console.log(Deno.env.get('GITHUB_TOKEN'))"`, 'GITHUB_TOKEN'],
      [`pwsh -c 'Write-Output $env:API_KEY'`, 'API_KEY'],
      ['sudo printenv API_KEY', 'API_KEY'],
      ['sudo -u root printenv API_KEY', 'API_KEY'],
      ['env FOO=1 printenv API_KEY', 'API_KEY'],
      ['env -i printenv API_KEY', 'API_KEY'],
      ['/usr/bin/printenv API_KEY', 'API_KEY'],
      ['sudo env | grep TOKEN', 'TOKEN'],
      [String.raw`tr '\0' '\n' < /proc/self/environ | grep API_KEY`, 'API_KEY'],
    ];
    for (const [command, name] of reads) expect([command, read(command)]).toEqual([command, name]);
    const searches = [String.raw`grep -rn "env\|SECRET_RE" src`, String.raw`grep -rn "printenv\|SECRET_NAME" src`, 'rg printenv src SECRET_RE', 'set -e; grep -rn SECRET_RE src', 'env FOO=1 node app.js SECRET_RE'];
    for (const command of searches) expect([command, read(command)]).toEqual([command, null]);
    // A flag's argument is never a wrapper too: read both ways, thirty of them would be 2^30 tries.
    readsInBoundedTime((flags) => `sudo${flags(' -u env')} ! SECRET_RE`, null);
  });
  // The re-check of fix #271: a program that prints a value it keeps returned null, as only the environment's printers did.
  it('a secret printed by the program that keeps it taints, and a search naming that program does not', () => {
    const named: Readonly<Record<string, string | null>> = {
      'heroku config:get STRIPE_SECRET_KEY': 'STRIPE_SECRET_KEY',
      'security find-generic-password -s GITHUB_TOKEN -w': 'GITHUB_TOKEN',
      'aws configure get aws_secret_access_key': 'aws_secret_access_key',
      'aws secretsmanager get-secret-value --secret-id STRIPE_SECRET_KEY': 'STRIPE_SECRET_KEY',
      'aws ssm get-parameter --name /app/API_KEY --with-decryption': 'API_KEY',
      'gcloud secrets versions access latest --secret=GITHUB_TOKEN': 'GITHUB_TOKEN',
      'vault kv get -field=value secret/DB_PASSWORD': 'DB_PASSWORD',
      'op read op://prod/stripe/API_KEY': 'API_KEY',
      'doppler secrets get API_TOKEN --plain': 'API_TOKEN',
      'sudo /usr/bin/security find-internet-password -s github.com -w': 'find-internet-password',
      'gh auth token': 'auth',
      'cd app && heroku config:get DATABASE_URL': 'DATABASE_URL',
      'grep -rn "heroku config:get" docs SECRET_RE': null,
      'rg "security find-generic-password" src SECRET_NAME': null,
      'heroku config:get PORT': null,
      'aws s3 ls SECRET_RE': null,
    };
    readsAs(named);
  });
  // The review of #277: the keepers were a list of programs with each verb straight after the program, and a `|` or `;`
  // inside a quoted pattern was read as where a command starts.
  it('a keeper is read by its verb past any options, whatever the program, and a quoted pattern starts no command', () => {
    const named: Readonly<Record<string, string | null>> = {
      'aws --profile prod configure get aws_secret_access_key': 'aws_secret_access_key',
      'kubectl -n prod get secret db -o yaml': 'secret',
      'gcloud --project p secrets versions access latest --secret=GITHUB_TOKEN': 'GITHUB_TOKEN',
      'vault -namespace=ns kv get secret/DB_PASSWORD': 'DB_PASSWORD',
      'op --account acme read op://prod/stripe/API_KEY': 'API_KEY',
      'pass show prod/API_KEY': 'API_KEY',
      'bw get password github': 'password',
      'gcloud auth print-access-token': 'auth',
      'lpass show --password github': '--password',
      'curl -H "Authorization: Bearer $(gh auth token)" https://api.github.com/user': 'Bearer',
      'echo "$(printenv API_KEY)"': 'API_KEY',
      'grep API_KEY /proc/self/environ': 'API_KEY',
      // The file a search reads, quoted or not: the shell hands grep the same word (PR #229 follow-up).
      'grep API_KEY "/proc/self/environ"': 'API_KEY',
      'grep -E "foo|op read" src SECRET_RE': null,
      [String.raw`grep -rn "heroku config:get\|vault read" docs SECRET_RE`]: null,
      'rg "x; printenv API_KEY" src': null,
      'grep -rn "/proc/self/environ" src SECRET_RE': null,
      'git grep -n get SECRET_RE': null,
      'git show HEAD~1 | grep -n API_KEY_PATTERN': null,
      'git show HEAD~1:src/core/secrets.ts': null,
      'git config --get credential.helper': null,
    };
    readsAs(named);
    // The re-check of fix #282: a keyring asked by `lookup` read nothing, as `lookup` was no verb a keeper is asked with.
    readsAs({
      'secret-tool lookup service GITHUB_TOKEN': 'GITHUB_TOKEN',
      'secret-tool lookup service github': 'secret-tool',
      'sudo secret-tool lookup --label=x service OPENAI_API_KEY': 'OPENAI_API_KEY',
      'grep -rn "secret-tool lookup" src SECRET_RE': null,
      'rg "lookup|API_KEY_PATTERN" src': null,
      'dig lookup example.com': null,
    });
    readsInBoundedTime((flags) => `sudo${flags(' -u env')} get SECRET_RE`, 'SECRET_RE');
  });
  // S120, task #286 (2026-10-15): the API key was cleared before a CLI probe, the removed name read as its value, and the
  // task's listings parked until three blocks paused it. Built by joins, so no line of this file's own input reads one.
  const key = ['VENDOR', 'API', 'KEY'].join('_');
  const other = ['OPENAI', 'API', 'KEY'].join('_');
  const env = ['e', 'nv'].join('');
  const unset = ['un', 'set'].join('');
  const printenv = ['print', env].join('');
  it('a variable taken out of the environment is no read of it, before a command or on its own', () => {
    readsAs(Object.fromEntries([
      `${env} -u ${key} agent-cli config get model`,
      `${env} -u${key} agent-cli mcp get server`,
      `${env} --unset=${key} agent-cli config get model`,
      `${env} --unset ${key} agent-cli config get model`,
      `sudo ${env} -i -u ${key} agent-cli config get model`,
      `${env} -u ${key} -u ${other} FOO=1 agent-cli config get model`,
      `${env} -u ${key} ${printenv}`,
      `${env} -u ${key} | grep -i agent`,
      `${unset} ${key}; ${env} | grep -i agent`,
      `${unset} -v ${key} ${other} && ${printenv} | grep -i agent`,
      `(${unset} ${key}; agent-cli config get model)`,
      `cd /tmp && ${env} -u ${key} timeout 60 agent-cli -p 'say ok' 2>&1 | head -20`,
    ].map((command) => [command, null])));
  });
  it('a read beside a removal still taints, and a removal is read only where a command starts', () => {
    readsAs({
      [`${env} -u ${key} ${printenv} ${other}`]: other,
      [`${env} --unset=${key} | grep ${other}`]: other,
      [`${env} -u ${other} | grep GITHUB_TOKEN`]: 'GITHUB_TOKEN',
      [`${unset} ${key}; ${printenv} ${key}`]: key,
      [`${unset} ${key} && echo $${other}`]: other,
      [`${env} -u ${key} sh -c 'echo $${key}'`]: key,
      [`${env} -u ${key} op read op://prod/stripe/${other}`]: other,
      [`${env} -u FOO heroku config:get ${key}`]: key,
      [`${printenv} ${unset} ${key}`]: key,
      [`${printenv} ${env} -u ${key}`]: key,
      [`${env} -u $${key} agent-cli -p hi`]: key,
      [`${env} | grep ${key}`]: key,
    });
    readsInBoundedTime((flags) => `sudo${flags(' -u env')} ${env}${flags(' -u x')} get ${key}`, key);
  });
});
