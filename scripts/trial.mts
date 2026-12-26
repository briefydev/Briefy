// Test-only: the built program driven on real terminals, on the stand-in of `trial-model.mts`.
//   bun scripts/trial.mts <binary> <project> <dial|unset>      one project, built, checked and landed
//   bun scripts/trial.mts <binary> steady <minutes> <seconds>  small tasks alone, weighed; steady-cli: on a stand-in CLI's worker
//   bun scripts/trial.mts <binary> night <minutes> <seconds>   small tasks in two projects, one filed every <seconds>
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileOf } from './trial-files.mjs';
import { openDb } from '../src/memory/db.js';
import { TRIAL_CLI } from '../src/workers/trial-cli-names.js';

const [given = '', what = '', third = '', fourth = ''] = process.argv.slice(2);
const binary = resolve(given), reds = what.startsWith('reds'), nones = what === 'nones', steady = what.startsWith('steady'), idling = what.startsWith('idle'), night = what.startsWith('night') || steady || idling || reds || nones;
const CHECK: Readonly<Record<string, string>> = {
  rust: 'cargo build && target/debug/tally build answer.tally answer && ./answer | grep -x 42',
  electron: 'npm install --ignore-scripts --no-audit --no-fund && npm run package && test -n "$(find dist -name app.asar)"',
  android: 'cd wrapper && gradle -q wrapper --gradle-version 9.7.1 && cd .. && sh wrapper/gradlew -p . assembleDebug && test -f app/build/outputs/apk/debug/app-debug.apk',
};
const NOTES = '! grep -rqs bad notes';
const base = mkdtempSync(join(homedir(), '.t-')), home = join(base, 'h'), log = join(base, 'model.log'), PORT = '11999';
mkdirSync(home); writeFileSync(log, '');
const cli = what === 'steady-cli', bin = join(base, 'bin');
if (cli) { mkdirSync(bin); writeFileSync(join(bin, TRIAL_CLI.command), `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, '..', 'src', 'workers', 'trial-cli.ts')}' '${log}' "$@"\n`, { mode: 0o755 }); }
const env = { ...process.env, ...(cli ? { PATH: `${bin}:${process.env['PATH'] ?? ''}` } : {}), TERM: 'xterm-256color', BRIEFY_HOME: home, BRIEFY_OPEN_PAGES: 'never', OLLAMA_HOST: `127.0.0.1:${PORT}` } as Record<string, string>;
const git = (repo: string, ...args: readonly string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
/** What a project of this kind has before a task: its manifest, or its wrapper. */
const STARTS: Readonly<Record<string, readonly string[]>> = { rust: ['Cargo.toml'], electron: ['package.json'], android: ['wrapper/settings.gradle'] };
const project = (name: string, check: string): string => {
  const repo = join(base, name);
  mkdirSync(repo);
  writeFileSync(join(repo, 'README.md'), `# ${name}\n`);
  writeFileSync(join(repo, '.gitignore'), ['node_modules', 'dist', 'build', 'target', '.gradle', ...(name === 'rust' ? ['/answer', '/answer.c'] : []), ''].join('\n'));
  writeFileSync(join(repo, '.briefy.json'), `${JSON.stringify({ checks: [{ name: 'build', run: check }] }, null, 2)}\n`);
  if (third === 'dial') for (const path of STARTS[name] ?? []) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), fileOf(name, path)); }
  if (third === 'dial' && name === 'android') execFileSync('gradle', ['-q', 'wrapper', '--gradle-version', '9.7.1'], { cwd: join(repo, 'wrapper'), stdio: 'inherit' });
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'Start');
  return repo;
};
const model = spawn(process.execPath, [join(import.meta.dirname, 'trial-model.mts'), PORT, log], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, SLOW_S: nones ? '20' : Number(third) > 60 ? '240' : '90', BESIDE: what === 'reds-beside' ? 'on' : '', REVIEW_S: reds ? '25' : '0' } });
const sleep = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
const drive = (repo: string, ...args: readonly string[]): string => execFileSync(process.execPath, [join(import.meta.dirname, 'drive.mts'), ...args], { env: { ...env, INIT_CWD: repo }, encoding: 'utf8' });
const run = (repo: string, ...args: readonly string[]): string => { try { return execFileSync(binary, args, { env, cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (cause) { return `failed: ${String((cause as { stderr?: string }).stderr ?? cause)}`; } };
const say = (line: string): void => { console.log(`${new Date().toISOString().slice(11, 19)} ${line}`); };
const show = (repo: string, title: string): void => { console.log(`\n===== ${title}\n${drive(repo, 'screen', nameOf(repo)).split('\n').filter((l) => l.trim() !== '').join('\n')}\n`); };
const nameOf = (repo: string): string => repo.split('/').at(-1) ?? '';
const type = async (repo: string, line: string): Promise<void> => { drive(repo, 'keys', nameOf(repo), line); await sleep(400); drive(repo, 'keys', nameOf(repo), 'Enter'); };
const seen = async (repo: string, texts: readonly string[], ms = 60_000): Promise<string> => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { const screen = drive(repo, 'screen', nameOf(repo)), found = texts.find((t) => screen.includes(t)); if (found !== undefined) return found; }
  show(repo, `never saw ${texts.join(' / ')}`);
  return '';
};
const open = async (repo: string): Promise<void> => {
  drive(repo, 'start', nameOf(repo), '--cols', '150', '--rows', '46', '--', binary);
  if (await seen(repo, ['Choose who answers', 'Chat model:']) === 'Choose who answers') { drive(repo, 'keys', nameOf(repo), 'Enter'); await sleep(3000); }
};
const rows = (sql: string, ...args: readonly (string | number)[]): readonly Record<string, unknown>[] => { const db = openDb(join(home, 'briefy.sqlite')); try { return db.prepare(sql).all(...args) as readonly Record<string, unknown>[]; } finally { db.close(); } };
type Told = { readonly id: number; readonly type: string; readonly body: Record<string, unknown> };
const told = (after: number): readonly Told[] => rows('select id, type, body from events where id > ? order by id', after).map((r) => ({ id: Number(r['id']), type: String(r['type']), body: JSON.parse(String(r['body'])) as Record<string, unknown> }));
const wrong: string[] = [], FIRST = 'warning: the base does not have what this check runs';
let noted = 0;
const hold = (that: boolean, otherwise: string): void => { if (!that) wrong.push(otherwise); };

/** Follows the daemon's events until `done`, each card answered with ↵ where `answers`. */
const follow = async (o: { readonly repo: string; readonly from: number; readonly minutes: number; readonly answers: boolean; readonly done: (e: Told) => boolean }): Promise<{ readonly last: number; readonly cards: number }> => {
  let last = o.from, cards = 0;
  for (const end = Date.now() + o.minutes * 60_000; Date.now() < end; await sleep(1000)) {
    for (const e of told(last)) {
      last = e.id;
      if (/^(?:task\.(?:alert|created|started|verified|correction|done|failed|merged|reviewed)|question|profile|shadow|worker\.tool)/u.test(e.type)) say(`${e.type} ${JSON.stringify(e.body).slice(0, 360)}`);
      if (e.type === 'task.verified') for (const c of e.body['checks'] as readonly { name: string; ok: boolean; evidence: string }[]) { if (!c.ok) say(`red ${c.name}: ${c.evidence}`); else if (c.evidence.startsWith(FIRST)) { noted += 1; say(`note ${c.name}: ${c.evidence.split('\n', 1).join('')}`); } }
      if (e.type === 'question.asked') { cards += 1; await sleep(1500); if (cards === 1) show(o.repo, 'the first card'); if (o.answers) drive(o.repo, 'keys', nameOf(o.repo), 'Enter'); }
      if (o.done(e)) return { last, cards };
    }
  }
  wrong.push(`${String(o.minutes)} minutes were not enough`);
  return { last, cards };
};
const ended = (e: Told): boolean => e.type === 'task.merged' || e.type === 'task.failed';

const one = async (): Promise<void> => {
  const repo = project(what, CHECK[what] ?? NOTES), title = `Add the ${what} project`;
  await open(repo);
  if (third === 'dial') { await type(repo, '/mode full-auto'); await sleep(2000); }
  await type(repo, `delegate: trial-${what}: build the project`);
  const first = await follow({ repo, from: 0, minutes: 25, answers: false, done: ended });
  show(repo, 'the first task ended');
  hold(first.cards === 0, `${String(first.cards)} cards on the first task`);
  hold(git(repo, 'log', '--format=%s', 'main').split('\n').filter((s) => s === title).length === 1, 'the work is not on main once');
  if (what === 'electron') hold((noted > 0) === (third === 'unset'), `the note on the check's row came ${String(noted)} times`);
  if (what === 'rust') hold(git(repo, 'ls-files').includes('Cargo.lock'), 'Cargo.lock is not in the commit');
  hold(git(repo, 'status', '--porcelain') === '', `the checkout is not clean: ${git(repo, 'status', '--porcelain')}`);
  const facts = String(rows("select facts from work_origins where facts <> '' limit 1")[0]?.['facts']);
  console.log(`the first task's origin: ${facts}\n${git(repo, 'log', '--stat', '--format=%h %s', 'main')}`);
  hold((JSON.parse(facts) as { open?: boolean }).open === true, 'the store does not say that its worker ran with no sandbox');
  hold(/first process: (?!bwrap)\S/u.test(readFileSync(log, 'utf8')), 'the worker did not say its first process');
  if (what !== 'rust' || third === 'dial') return;
  await type(repo, '/mode manual'); await sleep(2000);
  await type(repo, 'delegate: trial-small-1: write a note');
  const second = await follow({ repo, from: first.last, minutes: 5, answers: true, done: (e) => e.type === 'task.reviewed' });
  hold(second.cards > 0, 'no card at manual');
  await sleep(3000); show(repo, 'the second task is ready');
  const id = String(told(first.last).find((e) => e.type === 'task.created')?.body['taskId']);
  await type(repo, `/merge ${id}`);
  await follow({ repo, from: second.last, minutes: 3, answers: true, done: ended });
  hold(git(repo, 'log', '--format=%s', 'main').includes('Add note 1\n'), 'the second task is not on main');
};

/** Every process that carries this trial's home, but the terminals' and the model's. */
const ours = (): readonly string[] => readdirSync('/proc').filter((p) => /^\d+$/u.test(p) && Number(p) !== process.pid).flatMap((pid) => {
  try { return readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`BRIEFY_HOME=${home}`) ? [`${pid} ${readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').slice(0, 160)}`] : []; } catch { return []; }
});
type Sample = { readonly minute: number; readonly mb: number; readonly files: number; readonly processes: number; readonly worktrees: number };
const sampled = (began: number, repos: readonly string[]): Sample => {
  const pid = readFileSync(join(home, 'daemon.pid'), 'utf8').trim(), kb = Number(/VmRSS:\s+(\d+)/u.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]);
  const s = { minute: Math.round((Date.now() - began) / 60_000), mb: Math.round(kb / 1024), files: readdirSync(`/proc/${pid}/fd`).length, processes: ours().length, worktrees: repos.reduce((n, r) => n + git(r, 'worktree', 'list').trim().split('\n').length - 1, 0) };
  say(`daemon ${pid} · ${JSON.stringify(s)} · tasks ${JSON.stringify(rows('select state, count(*) as n from tasks group by state').map((r) => `${String(r['state'])} ${String(r['n'])}`))}`);
  return s;
};
const whole = async (): Promise<void> => {
  const minutes = Number(third), every = Number(fourth) * 1000, repos = [project('one', NOTES), project('two', NOTES)] as const, began = Date.now();
  if (cli) writeFileSync(join(home, 'config.json'), `${JSON.stringify({ pins: Object.fromEntries(repos.map((repo) => [repo, TRIAL_CLI.adapter])) })}\n`);
  for (const repo of repos) await open(repo);
  if (steady || idling) writeFileSync(join(home, 'probe'), what.endsWith('-look') ? 'look' : 'gc');
  const samples: Sample[] = [], look = Math.max(60_000, minutes * 1000);
  let n = 0, next = began, looked = 0, restarted = false, last = 0;
  const cards = new Map<string, string>(), merged = new Map<string, number>(), failed: string[] = [], corrected = new Set<string>(), reviews = new Map<string, string>(), work: string[] = [], again: { readonly id: string; readonly repo: string; readonly at: number }[] = [], idle: string[] = [], older: string[] = [], others: string[] = [];
  /** Where a finished task's row says it began, and where its branch did: read before it lands. */
  const based = (id: string, repo: string, completion: unknown): void => {
    const row = rows(`select base, branch, state, lands_on from tasks where id = '${id}'`)[0] ?? {}, branch = String(row['branch']), base = String(row['base']), head = String((completion as { head?: string } | undefined)?.head);
    const read = (...args: readonly string[]): string => { try { return git(repo, ...args).trim().replaceAll('\n', ' '); } catch { return 'unread'; } };
    const tip = read('rev-parse', head), fork = read('merge-base', head, 'main'), common = read('merge-base', base, fork), n = branch.split('-').at(-1) ?? '';
    const files = (from: string): string => read('diff', '--no-renames', '--name-only', `${from}..${head}`), wrote = branch.includes('-none-') ? '' : `notes/${n}.txt`;
    const stands = base === fork ? 'base is the fork' : common === base ? 'BASE IS OLDER THAN THE FORK' : common === fork ? 'BASE IS NEWER THAN THE FORK' : 'BASE IS NOT ON THE FORK\'S LINE';
    say(`task ${id} ${branch} · base ${base.slice(0, 9)} · fork ${fork.slice(0, 9)} · tip ${tip.slice(0, 9)} · ${stands} · wrote [${wrote}] · from base [${files(base)}] · from fork [${files(fork)}] · completion ${JSON.stringify(completion)}`);
    if (base !== fork) older.push(`${id} (${stands.toLowerCase()})`);
    if (files(base) !== wrote) others.push(`${id} [${files(base)}]`);
  };
  const hear = (): void => {
    for (const e of told(last)) {
      last = e.id;
      if (e.type === 'question.asked') { cards.set(String(e.body['questionId']), String(e.body['text'])); say(`card ${String(e.body['text'])}`); }
      if (e.type === 'question.answered') cards.delete(String(e.body['questionId']));
      if (e.type === 'task.merged' && typeof e.body['taskId'] === 'string') merged.set(e.body['taskId'], (merged.get(e.body['taskId']) ?? 0) + 1);
      if (again[0] !== undefined && merged.size >= again[0].at) { execFileSync('sleep', ['3']); show(again[0].repo, `two landings after task ${again[0].id} ended with no change`); again.shift(); }
      if (e.type === 'task.failed') { failed.push(String(e.body['taskId'])); say(`failed ${JSON.stringify(e.body).slice(0, 400)}`); }
      if (e.type === 'task.created') { const id = String(e.body['taskId']), of = e.body['reviewOf']; if (typeof of === 'string') reviews.set(id, of); else work.push(id); }
      if (e.type === 'task.alert' && String(e.body['detail']).includes('finished with no change')) { say(`${e.type} ${JSON.stringify(e.body)}`); execFileSync('sleep', ['3']); show(String(e.body['repo']), `task ${String(e.body['taskId'])} ended with no change`); idle.push(String(e.body['taskId'])); again.push({ id: String(e.body['taskId']), repo: String(e.body['repo']), at: merged.size + 2 }); }
      if (e.type === 'task.done' && typeof e.body['reviewOf'] !== 'string') based(String(e.body['taskId']), String(e.body['repo']), e.body['completion']);
      if (e.type === 'task.alert' && String(e.body['detail']).startsWith('review: ') && nones) say(`task ${String(e.body['taskId'])} ${String(e.body['detail'])}`);
      if (e.type === 'task.correction') corrected.add(String(e.body['taskId']));
      if (/^daemon\./u.test(e.type)) say(`${e.type} ${JSON.stringify(e.body).slice(0, 200)}`);
    }
  };
  const file = async (kind: string): Promise<void> => { n += 1; await type(repos[nones ? 0 : n % 2] ?? repos[0], `delegate: trial-${kind}-${String(n)}: write note ${String(n)}`); };
  for (const end = began + minutes * 60_000; Date.now() < end; await sleep(1000)) {
    hear();
    if (!idling && Date.now() >= next) { next += every; if (nones && n === 0) for (const kind of ['slow', 'slow', 'slow', 'slow', 'none', 'small', 'none', 'small', 'none']) await file(kind);
      await file(nones || steady ? 'small' : reds || n % 10 === 4 ? 'red' : n % 10 === 9 ? 'slow' : 'small'); }
    if (!steady && !idling && !reds && !nones && !restarted && Date.now() > began + minutes * 30_000) {
      restarted = true;
      await file('slow'); await file('slow'); await sleep(15_000);
      sampled(began, repos); say(`restart: ${run(repos[0], 'restart', ...(what === 'night-forced' ? ['--force'] : []))}`); await sleep(10_000); sampled(began, repos);
    }
    if (Date.now() - looked > look) { looked = Date.now(); samples.push(sampled(began, repos)); }
  }
  const landed = (): readonly string[] => repos.flatMap((r) => git(r, 'ls-tree', '--name-only', 'main', 'notes/').split('\n').filter((s) => s !== ''));
  const unfinished = (): boolean => rows("select 1 from tasks where state not in ('done', 'merged', 'failed', 'dropped') limit 1").length > 0;
  for (const end = Date.now() + 20 * 60_000; Date.now() < end && landed().length < n && unfinished(); await sleep(5000)) hear();
  if (steady || idling) { writeFileSync(join(home, 'probe'), steady ? 'snap' : 'gc'); await sleep(130_000); }
  await sleep(60_000); hear();
  samples.push(sampled(began, repos));
  if (steady) {
    const last = JSON.parse(readFileSync(join(home, 'probe.log'), 'utf8').trim().split('\n').at(-1) ?? '{}') as { live?: object };
    say(`after the idle minutes: ${JSON.stringify(last.live)}`);
  }
  if (cli) hold(/ cli \d+ worker /u.test(readFileSync(log, 'utf8')), 'no task ran on the stand-in CLI');
  const all = landed(), missing = Array.from({ length: n }, (_, i) => `notes/${String(i + 1)}.txt`).filter((s) => !all.includes(s));
  const calledMerged = idle.filter((id) => merged.has(id));
  hold(calledMerged.length === 0, `changed nothing and called merged: ${calledMerged.join(', ')}`);
  hold(merged.size === all.length, `merged ${String(merged.size)}, on main ${String(all.length)}`);
  hold(older.length === 0, `base not the fork: ${older.join(', ')}`);
  hold(others.length === 0, `files from the base are not those the task wrote: ${others.join(', ')}`);
  if (nones) hold(idle.length === 3 && missing.length === 3, `${String(idle.length)} ended with no change, not on main: ${missing.join(', ')}`);
  else hold(missing.length === 0, `not on main: ${missing.join(', ')}`);
  const twice = [...merged].filter(([, times]) => times > 1).map(([id]) => id), stayed = work.filter((id) => !merged.has(id)), lost = failed.filter((id) => !merged.has(reviews.get(id) ?? id));
  hold(twice.length === 0, `merged twice: ${twice.join(', ')}`);
  if (!nones) hold(stayed.length === 0, `not merged: ${stayed.join(', ')}`);
  for (const id of new Set([...stayed, ...calledMerged, ...(reds ? [...corrected].slice(0, 1) : [])])) { console.log(`\n===== every event of task ${id}`); for (const e of told(0)) if (e.body['taskId'] === id || reviews.get(String(e.body['taskId'])) === id) say(`${e.type} ${JSON.stringify(e.body).slice(0, 700)}`); }
  hold(cards.size === 0, `cards still wait: ${[...cards.values()].join(' | ')}`);
  hold(lost.length === 0, `failed: ${lost.join(', ')}`);
  if (failed.length > 0) say(`failed and asked again: ${failed.filter((id) => !lost.includes(id)).map((id) => `${id}, the review of ${reviews.get(id) ?? '?'}`).join(' · ')}`);
  say(`filed ${String(n)} · on main ${String(all.length)} · sent back ${String(corrected.size)} · merged ${String(merged.size)}`);
  for (const repo of repos) { show(repo, 'at the end'); console.log(git(repo, 'worktree', 'list')); }
  const part = Math.max(1, Math.floor(samples.length / 5)), mean = (of: readonly Sample[], key: 'mb' | 'files'): number => Math.round(of.reduce((sum, s) => sum + s[key], 0) / of.length);
  for (const key of ['mb', 'files'] as const) say(`${key}: first fifth ${String(mean(samples.slice(0, part), key))} · last fifth ${String(mean(samples.slice(-part), key))}`);
};

try { await sleep(1000); await (night ? whole() : one()); } catch (cause) { wrong.push(String(cause)); }
finally {
  const repo = join(base, night ? 'one' : what);
  say(`stop: ${run(repo, 'stop', '--force')}`);
  for (const name of night ? ['one', 'two'] : [what]) try { drive(repo, 'stop', name); } catch { say(`the terminal of ${name} had ended`); }
  await sleep(5000);
  const left = ours();
  hold(left.length === 0, `still running after the stop: ${left.join(' | ')}`);
  const listed = (words: string): void => { console.log(`\n===== on disk: ${words}\n${execFileSync('sh', ['-c', `${words} 2>/dev/null; true`], { encoding: 'utf8', env: { ...process.env, H: home, B: base } })}`); };
  listed('du -h --max-depth=1 "$H" | sort -k2');
  listed('for d in "$H"/*/; do echo "$d $(ls -A "$d" | wc -l) entries: $(ls -A "$d" | head -12 | tr "\\n" " ")"; done');
  listed('ls -la "$H" "$B"');
  listed('ls -la "${TMPDIR:-/tmp}"');
  if (steady) console.log(`\n===== held by\n${execFileSync(process.execPath, [join(import.meta.dirname, 'held-by.mts'), join(home, 'heap.json')], { encoding: 'utf8', maxBuffer: 1 << 26 })}`);
  if (steady || idling) console.log(`\n===== probe\n${readFileSync(join(home, 'probe.log'), 'utf8')}===== probe end`);
  model.kill();
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  console.log(`\n===== the model's log, ${String(lines.length)} lines\n${lines.slice(-60).join('\n')}`);
}
console.log(wrong.length === 0 ? `TRIAL ${process.argv.slice(3).join(' ')}: held` : `TRIAL ${process.argv.slice(3).join(' ')}: ${wrong.join('\n  ')}`);
process.exitCode = wrong.length === 0 ? 0 : 1;
