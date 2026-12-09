// E71 — one session, every repo (M17 17.1 "spaces"), over a real socket. Two repos on one shared boot; the daemon's
// own serve loop and fan-out on a unix socket; the real client from `ui/client.ts` on the other end. What is
// asserted is the wire: a second `repo.attach` moves the connection's event stream, a card from another repo
// still reaches it and is answered where it was raised (an explicit repo on the call beats the attached stamp),
// the theme crosses, a worker's words and a repo's dial do not, and a folder that is not a repo does not move the wire at all.
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Shared } from '../../harness/boot.js';
import type { Repos } from '../../harness/repos.js';
import { attachedResult } from '../../core/rpc.js';
import type { Stamped } from '../../core/events.js';
import { connect, type Client } from '../../ui/client.js';
import { tempRepo } from '../../workers/fixture.js';
import { listen, scoreChecks, standUp, type Asked, type Check, type Metrics } from '../daemon-fixture.js';
import { OK_COLUMN, runEval } from '../kit.js';


const WAIT_MS = 1500;
const POLL_MS = 10;

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

/** Wait for a condition the wire has to deliver, or give up after a while — never a fixed sleep. */
const until = async (cond: () => boolean): Promise<boolean> => {
  const start = Date.now();
  while (!cond() && Date.now() - start < WAIT_MS) await sleep(POLL_MS);
  return cond();
};

type Wired = { readonly shared: Shared; readonly repos: Repos; readonly client: Client; readonly heard: Stamped[]; readonly a: string; readonly b: string; readonly path: string; readonly close: () => Promise<void> };

/** A daemon's serve loop on a unix socket, the real client on the other end. */
const wire = async (): Promise<Wired> => {
  const [a, b] = await Promise.all([tempRepo(), tempRepo()]);
  const stood = await standUp(a);
  const { shared, repos } = stood;
  const socket = await listen(stood, 'b71-');
  const client = await connect(socket.path);
  if (!client.ok) throw new Error(client.error);
  const heard: Stamped[] = [];
  client.value.onEvent((e) => {
    heard.push(e);
  });
  const close = async (): Promise<void> => {
    client.value.close();
    await socket.close();
    await stood.close();
  };
  return { shared, repos, client: client.value, heard, a, b, path: socket.path, close };
};

const attachOn = async (client: Client, cwd: string): Promise<string> => {
  const r = await client.call('repo.attach', { cwd });
  const parsed = r.ok ? attachedResult.safeParse(r.value) : null;
  const repo = parsed?.success ? parsed.data.repo : '';
  if (repo !== '') client.attach(repo);
  return repo;
};
const attachTo = (w: Wired, cwd: string): Promise<string> => attachOn(w.client, cwd);

const words = (w: Wired, repo: string, text: string): void => {
  w.shared.bus.forRepo(repo).emit({ type: 'worker.text', taskId: '1', workerId: 'w', text });
};
const heardText = (w: Wired, text: string): boolean => w.heard.some((e) => e.type === 'worker.text' && e.text === text);

/** 1. The move: a second attach on the same connection, and the stream that follows it. */
const moves = async (w: Wired): Promise<{ readonly repoA: string; readonly repoB: string; readonly checks: readonly Check[] }> => {
  const repoA = await attachTo(w, w.a);
  const repoB = await attachTo(w, w.b);
  words(w, repoB, 'from b, while on b');
  words(w, repoA, 'from a, while on b');
  const onB = await until(() => heardText(w, 'from b, while on b'));
  return {
    repoA,
    repoB,
    checks: [
      ['e71-moves', 'a second repo.attach on the same connection moves it to the other repo', repoA !== '' && repoB !== '' && repoA !== repoB],
      ['e71-moves', "the moved connection hears the other repo's work and not this one's", onB && !heardText(w, 'from a, while on b')],
    ],
  };
};

/** 2–3. Back on A: a card raised in B crosses stamped B, B's words do not, and the answer typed on A lands in B. */
const cards = async (w: Wired, repoA: string, repoB: string): Promise<readonly Check[]> => {
  await attachTo(w, repoA);
  const asked = w.repos.of(repoB)?.asker.ask('in-memory bucket, or add ioredis?', ['in-memory', 'ioredis']) ?? Promise.resolve('');
  const arrived = await until(() => w.heard.some((e) => e.type === 'question.asked'));
  const card = arrived ? w.heard.find((e): e is Asked => e.type === 'question.asked') : undefined;
  words(w, repoB, 'from b, while on a');
  await until(() => heardText(w, 'from b, while on a'));
  const answered = card === undefined ? { ok: false } : await w.client.call('question.answer', { questionId: card.questionId, answer: 'in-memory', repo: repoB });
  const resolved = await Promise.race([asked, sleep(WAIT_MS).then(() => '(unanswered)')]);
  return [
    ['e71-card-crosses', 'a card raised in B reaches the client attached to A, stamped with B', card?.repo === repoB],
    ['e71-card-crosses', "B's words do not reach the client attached to A", !heardText(w, 'from b, while on a')],
    ['e71-answered-there', 'the answer typed on A resolves the ask in B', answered.ok && resolved === 'in-memory'],
  ];
};

/** 4–5. A folder that is not a repo **joins the room** and takes the wire with it; the theme crosses.
 *
 *  This was the opposite check until §4b: the attach was refused outright and the wire stayed on A, because
 *  every bare folder attached under the key `''` and a second one would have been the same attachment. Keyed by
 *  their own folder they are attachments like any other, so the connection moves there, A's words stop reaching
 *  it, and nothing is asked — the git question waits for the first task line. */
const edges = async (w: Wired, repoA: string, repoB: string): Promise<readonly Check[]> => {
  const folder = await mkdtemp(join(tmpdir(), 'b71-not-a-repo-'));
  await writeFile(join(folder, 'notes.txt'), 'something to commit\n');
  const joined = await w.client.call('repo.attach', { cwd: folder });
  const heardBefore = w.heard.length;
  words(w, repoA, 'from a, after the move');
  const stayedOnA = await until(() => heardText(w, 'from a, after the move'));
  const asked = w.heard.slice(heardBefore).some((e) => e.type === 'question.asked');
  w.shared.bus.forRepo(repoB).emit({ type: 'theme.changed', theme: 'paper' });
  const themed = await until(() => w.heard.some((e) => e.type === 'theme.changed'));
  return [
    ['e71-refuses-a-folder', 'a folder that is not a repo joins the room, and the wire moves there with it', joined.ok && !stayedOnA],
    ['e71-offers-instead', 'nothing is asked by joining it — the git question waits for the first task line', !asked],
    ['e71-theme-crosses', 'theme.changed from B reaches the client attached to A', themed],
  ];
};

/** 6. **The dial is a repo's, and stays in it** (27.1 row 1.49). It is `attachRepo`'s, one per repo. This check used
 *  to read "the dial crosses like the theme", and it was green *because* it crossed: its call went to A while its
 *  wire sat on the folder, so it heard A's dial only by the hole. Now two clients stand on two repos, B dials, and
 *  A dials after it: A's own word arriving is the proof B's had its turn on the same wire first, so the silence
 *  is not a short wait. */
const dials = async (w: Wired, repoA: string, repoB: string): Promise<readonly Check[]> => {
  const other = await connect(w.path);
  if (!other.ok) return [['e71-dial-stays', `a second client connects: ${other.error}`, false]];
  const onB = (await attachOn(other.value, repoB)) === repoB && (await attachTo(w, repoA)) === repoA;
  const dialledB = await other.value.call('profile.set', { profile: 'full-auto' });
  const dialledHere = await w.client.call('profile.set', { profile: 'plan' });
  const own = await until(() => w.heard.some((e) => e.type === 'profile.changed' && e.profile === 'plan'));
  const crossed = w.heard.some((e) => e.type === 'profile.changed' && (e.repo === repoB || e.profile === 'full-auto'));
  const kept = await other.value.call('profile.get');
  other.value.close();
  return [
    ['e71-dial-stays', "profile.set puts profile.changed on this repo's bus, so this client's bar moves with it", dialledHere.ok && own],
    ['e71-dial-stays', 'a dial moved in B moves B, and never reaches the client attached to A', onB && dialledB.ok && kept.ok && kept.value === 'full-auto' && !crossed],
  ];
};

const run = async (w: Wired): Promise<readonly Check[]> => {
  const { repoA, repoB, checks } = await moves(w);
  return [...checks, ...(await cards(w, repoA, repoB)), ...(await edges(w, repoA, repoB)), ...(await dials(w, repoA, repoB))];
};

await runEval<Metrics>({
  id: 'e71',
  casesPath: 'src/evals/sets/e71.jsonl',
  defaultLimit: 7,
  columns: [OK_COLUMN, { key: 'steps', label: 'steps held', align: 'right' }],
  footer: 'gate: over a real socket, one connection moves between repos, a card from another repo reaches the client and is answered where it was raised, the theme crosses, work and a repo’s dial do not, a non-repo folder never moves the wire and raises the offer instead',
  run: async (cases) => {
    const w = await wire();
    let results: readonly Check[] = [];
    try {
      results = await run(w);
    } finally {
      await w.close();
    }
    return scoreChecks({ evalId: 'e71', candidate: 'spaces', title: 'two repos, one session, one socket', cases, results });
  },
});
