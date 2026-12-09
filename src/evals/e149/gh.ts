// E149's GitHub: a `gh` on PATH that answers the calls Briefy makes, from one JSON file the eval writes. The real
// `gh.ts` runs it as a process, exactly as it runs the real one, and the pushes it reads heads from are real pushes
// to a bare `origin` — so everything Briefy does is real except the website.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isObject } from '../../core/schema.js';

/** What GitHub holds about the one PR, and every call it was asked. */
export type Hub = {
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  review: string;
  checks: { readonly name: string; readonly fail: boolean; readonly url: string }[];
  said: { readonly id: number; readonly body: string; readonly author: string }[];
  /** '' merges; anything else is GitHub's refusal. */
  refuse: string;
  branch: string;
  calls: string[][];
};

const EMPTY: Hub & Asked = { state: 'OPEN', review: '', checks: [], said: [], refuse: '', branch: '', calls: [], attached: [], body: '', posted: [] };

/** The script itself: plain Node, reading and writing the hub file named by `E149_HUB`. */
const SCRIPT = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const file = process.env.E149_HUB;
const hub = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
hub.calls.push(args);
const flag = (name) => args[args.indexOf(name) + 1];
// What each attached file is, read when GitHub would upload it: its size, whether it is an MP4, its hash.
const uploaded = {};
args.forEach((a, i) => {
  if (args[i - 1] !== '--attach') return;
  const path = a.split('#')[0];
  const bytes = readFileSync(path);
  const sha = require('node:crypto').createHash('sha1').update(bytes).digest('hex');
  hub.attached.push({ path, size: bytes.length, mp4: bytes.subarray(4, 8).toString() === 'ftyp', sha });
  uploaded[path] = 'https://github.com/user-attachments/assets/' + sha;
});
// gh's own rewrite: a reference to an attached file points at its upload — a video’s whole ![](path) becomes
// the bare URL, GitHub's player — and a file no reference names is appended.
const posted = () => {
  let body = args.includes('--body') ? flag('--body') : hub.body;
  for (const [path, url] of Object.entries(uploaded)) {
    if (!body.includes('](' + path + ')')) body += '\\n\\n' + url;
    else body = path.endsWith('.mp4') ? body.split('![](' + path + ')').join(url) : body.split('](' + path + ')').join('](' + url + ')');
  }
  return body;
};
if (args[0] === 'pr' && (args[1] === 'create' || args[1] === 'edit')) hub.body = posted();
if (args[0] === 'pr' && args[1] === 'comment') hub.posted.push(posted());
const save = () => writeFileSync(file, JSON.stringify(hub));
const out = (text) => { save(); process.stdout.write(text); process.exit(0); };
const fail = (text) => { save(); process.stderr.write(text); process.exit(1); };
if (args[0] === 'auth') out('Logged in\\n');
if (args[0] === '--version') out('gh version 2.101.0 (2026-09-15)\\n');
if (args[0] === 'pr' && args[1] === 'list') out('[]');
if (args[0] === 'pr' && args[1] === 'view') out(hub.body);
if (args[0] === 'pr' && args[1] === 'create') { hub.branch = flag('--head'); out('https://github.com/briefy-eval/app/pull/12\\n'); }
if (args[0] === 'pr' && args[1] === 'merge') { if (hub.refuse !== '') fail(hub.refuse); hub.state = 'MERGED'; out(''); }
if (args[0] === 'run' && args[1] === 'view') out('lint: 3 problems\\nsrc/a.js:1 no-var\\nexit 1\\n');
if (args[0] === 'api' && args.some((a) => a.startsWith('query=query'))) {
  const line = execFileSync('git', ['ls-remote', 'origin', 'refs/heads/' + hub.branch], { encoding: 'utf8' });
  const pr = {
    state: hub.state, isCrossRepository: false, headRefOid: line.split(/\\s/)[0], reviewDecision: hub.review, mergeStateStatus: hub.review === '' ? 'CLEAN' : 'BLOCKED',
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: hub.checks.map((c) => ({ __typename: 'CheckRun', name: c.name, conclusion: c.fail ? 'FAILURE' : 'SUCCESS', detailsUrl: c.url })) } } } }] },
    reviewThreads: { nodes: [] },
    // Everyone who comments here is one of the repo's own: a stranger's word is never a fix (pr-read.ts TRUSTED).
    comments: { nodes: hub.said.map((s) => ({ databaseId: s.id, body: s.body, authorAssociation: 'COLLABORATOR', author: { __typename: 'User', login: s.author } })) },
    reviews: { nodes: [] },
  };
  out(JSON.stringify({ data: { repository: { pullRequest: pr } } }));
}
out('');
`;

/** Owner, group and others may run it; only the owner writes it. */
const RUNNABLE = 0o755;

/** A file `--attach` handed GitHub, as it was when it was handed. */
export type Attached = { readonly path: string; readonly size: number; readonly mp4: boolean; readonly sha: string };

/** What the eval reads back: every call GitHub was asked, in order, every file attached, the PR's body as GitHub
 *  holds it, and every comment posted — the uploads' URLs in both where gh put them. */
type Asked = { readonly calls: readonly (readonly string[])[]; readonly attached: readonly Attached[]; readonly body: string; readonly posted: readonly string[] };

const attachedOf = (v: unknown): readonly Attached[] =>
  Array.isArray(v) ? v.filter(isObject).map((a) => ({ path: String(a['path']), size: Number(a['size']), mp4: a['mp4'] === true, sha: String(a['sha']) })) : [];

/** A `gh` on PATH for this process, and the file its GitHub lives in. */
export const standGh = (dir: string): { readonly read: () => Asked; readonly set: (patch: Partial<Hub>) => void } => {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'gh'), SCRIPT);
  chmodSync(join(bin, 'gh'), RUNNABLE);
  const file = join(dir, 'hub.json');
  writeFileSync(file, JSON.stringify(EMPTY));
  process.env['E149_HUB'] = file;
  process.env['PATH'] = `${bin}:${process.env['PATH'] ?? ''}`;
  const now = (): Record<string, unknown> => {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return isObject(v) ? v : {};
  };
  const read = (): Asked => {
    const hub = now();
    const calls = hub['calls'];
    const posted = hub['posted'];
    return { calls: Array.isArray(calls) ? calls.filter((c): c is unknown[] => Array.isArray(c)).map((c) => c.map(String)) : [], attached: attachedOf(hub['attached']), body: typeof hub['body'] === 'string' ? hub['body'] : '', posted: Array.isArray(posted) ? posted.map(String) : [] };
  };
  return {
    read,
    set: (patch) => {
      writeFileSync(file, JSON.stringify({ ...now(), ...patch }));
    },
  };
};
