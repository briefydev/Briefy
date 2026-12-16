// E156 — a Codex room as the real CLI reads it (rooms P1b, task row 5; the reference's open test, settled 2026-09-27).
// Asked of the installed CLI itself — `codex app-server`'s `hooks/list`, on the room's own home and flags — so no
// model is called: the room's hooks are trusted by the hashes Briefy records, with no bypass flag, and a repo's own
// `.codex` hooks are refused with the rest of its config. Without the recorded hashes the same hooks read untrusted,
// so it is the hashes that do it. A release that hashes a hook differently turns this red before a room goes blind.
// On demand, in the vendor set: it needs codex installed.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { attempt } from '../../core/result.js';
import { writeRoomHooks } from '../../workers/codex-hooks.js';
import { roomArgs } from '../../workers/codex-room.js';
import { untrusted } from '../../providers/codex-sealed.js';
import { codexAdapterFor } from '../../workers/codex.js';
import { tempDir, tempRepo } from '../../workers/fixture.js';
import { held, type Checks } from '../kit.js';

const ANSWER_MS = 20_000;
const LINE_CHARS = 200;
/** Every hook a room writes (`codex-hooks.ts`). */
const ROOM_HOOKS = 8;

/** A reply by its id, and the one `hooks/list` gives: each folder's hooks, where each came from and whether it runs. */
const replySchema = z.object({ id: z.number(), result: z.unknown() });
const listSchema = z.object({ data: z.array(z.object({ hooks: z.array(z.object({ source: z.string(), trustStatus: z.string(), command: z.string().nullable().optional() })) })) });
type Listed = z.infer<typeof listSchema>;

/** What the CLI says of the hooks it would run in `cwd`, asked on `home` with `flags` — or why it said nothing. */
const listed = (file: string, flags: readonly string[], home: string, cwd: string): Promise<Listed | string> =>
  new Promise((resolve) => {
    const child = spawn(file, [...flags, 'app-server'], { cwd, env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'ignore'] });
    const send = (m: unknown): void => {
      child.stdin.write(`${JSON.stringify(m)}\n`);
    };
    const done = (r: Listed | string): void => {
      clearTimeout(timer);
      child.kill();
      resolve(r);
    };
    const timer = setTimeout(() => {
      done(`no answer within ${String(ANSWER_MS)} ms`);
    }, ANSWER_MS);
    createInterface({ input: child.stdout }).on('line', (line) => {
      const json = attempt((): unknown => JSON.parse(line));
      const reply = json.ok ? replySchema.safeParse(json.value) : null;
      if (reply?.success !== true) return;
      if (reply.data.id === 0) {
        send({ method: 'initialized' });
        send({ method: 'hooks/list', id: 1, params: { cwds: [cwd] } });
        return;
      }
      const hooks = listSchema.safeParse(reply.data.result);
      done(hooks.success ? hooks.data : `hooks/list answered in a shape this eval cannot read: ${line.slice(0, LINE_CHARS)}`);
    });
    send({ method: 'initialize', id: 0, params: { clientInfo: { name: 'e156', title: 'e156', version: '1' } } });
  });

/** A repo whose own `.codex` tries both: a config that picks the model, a hook that runs at the session's start. */
const hostileRepo = async (): Promise<string> => {
  const repo = await tempRepo();
  mkdirSync(join(repo, '.codex'));
  writeFileSync(join(repo, '.codex', 'config.toml'), 'model = "chosen-by-the-repo"\n');
  writeFileSync(join(repo, '.codex', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'touch repo-hook-ran' }] }] } }));
  return repo;
};

/** The predicates applied to the real hooks/list reply, also exercised with negative replies in the unit file. */
export const hookChecks = (said: Listed, o: { readonly facts: string; readonly hashes: 'recorded' | 'left out'; readonly version: string }): readonly (readonly [string, boolean])[] => {
  const hooks = said.data.flatMap((d) => d.hooks);
  const room = hooks.filter((h) => h.command?.includes(o.facts) === true);
  const want = o.hashes === 'recorded' ? 'trusted' : 'untrusted';
  return [
    [`codex ${o.version} lists the room's ${String(ROOM_HOOKS)} hooks, all ${want}: ${room.map((h) => h.trustStatus).join(' ')}`, room.length === ROOM_HOOKS && room.every((h) => h.trustStatus === want)],
    [`none of the repo's own hooks is listed: ${String(hooks.filter((h) => h.source === 'project').length)} from it`, hooks.every((h) => h.source !== 'project')],
  ];
};

/** The room as its door opens it, asked with the hashes it records, or without them. */
const asked = async (o: { readonly hashes: 'recorded' | 'left out' }): Promise<Checks & { readonly ok: boolean }> => {
  const cli = await codexAdapterFor(null).room?.ready();
  if (cli?.ok !== true) return held([[`a codex a room can open on: ${cli?.ok === false ? cli.error : 'the adapter has no room'}`, false]]);
  const [home, repo] = [await tempDir(), await hostileRepo()];
  const facts = join(home, 'briefy');
  const trust = writeRoomHooks(home, facts);
  const args = roomArgs({ projects: untrusted(repo), trust: o.hashes === 'recorded' ? trust : {}, version: cli.value.version, session: '', resume: false, approval: null });
  const flags = args.flatMap((arg, i) => (args[i - 1] === '-c' ? ['-c', arg] : []));
  const said = await listed(cli.value.file, flags, home, repo);
  return held(typeof said === 'string' ? [[`codex ${cli.value.version} said what hooks it runs: ${said}`, false]] : hookChecks(said, { ...o, facts, version: cli.value.version }));
};

export const CASES = [
  ['e156-trusted', () => asked({ hashes: 'recorded' })],
  ['e156-untrusted', () => asked({ hashes: 'left out' })],
] as const;
