// **The worker's declaration, offered** — the ratchet's second half (`declared-ratchet.ts`). A merge that kept your
// `.briefy.json` has already landed the rest of the work; this asks, once, whether to take the worker's version, on
// every dial, since nothing waits on the answer. A card dies with the daemon (`ask.ts`), so the question is a ref,
// `refs/briefy/declared/<id>` at the worker's commit: written when yours is kept, asked again at every start
// (`reofferDeclared`), deleted on an answer, and readable as `git show refs/briefy/declared/4:.briefy.json` meanwhile.
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { err, mapOk, ok, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { NO_CLIENT, type Asker } from './ask.js';
import { KEPT_NO, OFFERS as REFS, offerWords } from '../core/declared-keep.js';
import { commitDeclaration, DECLARATION } from './checks.js';
import { movedBetween } from './declared-ratchet.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

export type Offer = { readonly git: Git; readonly repo: string; readonly asker: Asker | undefined; readonly bus: EventBus };

const TAKE = 'take it';
const LEAVE = 'leave it';

/** Take it: the worker's file written and committed the way an added check commits one (`checks.ts`), on the
 *  checkout's lock, and only over the file your branch holds — never over an edit of yours not yet committed. */
const take = (o: Offer, ref: string): Promise<Result<string, string>> =>
  oneAtATime(o.repo, async () => {
    const path = join(o.repo, DECLARATION);
    const [mine, theirs] = await Promise.all([o.git(o.repo, ['show', `HEAD:${DECLARATION}`]), o.git(o.repo, ['show', `${ref}:${DECLARATION}`])]);
    const onDisk = existsSync(path) ? await readFile(path, 'utf8') : null;
    if (onDisk !== (mine.ok ? mine.value : null)) return err(`${DECLARATION} · the worker's version was not taken: yours has changes not yet committed — it stays at ${ref} and is asked again at the next start`);
    await (theirs.ok ? writeFile(path, theirs.value) : rm(path, { force: true }));
    const committed = await commitDeclaration(o.repo, `Take the ${DECLARATION} a worker proposed`);
    if (!committed.ok) return committed;
    await o.git(o.repo, ['update-ref', '-d', ref]);
    await o.git(o.repo, ['update-ref', '-d', KEPT_NO]);
    return ok(`${DECLARATION} · took the worker's version`);
  });

/** Left: on a first offer, as it reads when answered, the project's no is kept, at the commit that was offered. */
const leave = async (o: Offer, ref: string, { first }: { readonly first: boolean }): Promise<Result<string, string>> => {
  const at = first ? await o.git(o.repo, ['rev-parse', ref]) : ok('');
  const kept = first && at.ok ? await o.git(o.repo, ['update-ref', KEPT_NO, at.value.trim()]) : at;
  if (!kept.ok) return err(`${DECLARATION} · the worker's version was left, but this project's no could not be kept, so a first check file is asked about again: ${kept.error}`);
  return mapOk(await o.git(o.repo, ['update-ref', '-d', ref]), () => (first ? `${DECLARATION} · this project stays without checks; Briefy does not ask again; /checks ci adds them` : `${DECLARATION} · kept yours; the worker's version was left`));
};

/** The card for one kept version. Nothing left to ask — yours already says what the worker's does — drops it. With
 *  nobody there to answer (the last client left), it waits for the next one. */
const ask = async (o: Offer & { readonly asker: Asker }, id: string): Promise<void> => {
  const ref = `${REFS}${id}`;
  const moved = await movedBetween(o.git, o.repo, 'HEAD', ref);
  if (moved === null) {
    await o.git(o.repo, ['update-ref', '-d', ref]);
    return;
  }
  const words = offerWords(id, moved);
  const answer = await o.asker.ask(words.question, [TAKE, LEAVE], {
    consequences: { [TAKE]: words.take, [LEAVE]: words.leave },
    // The ref it is kept in outlives the daemon, and the next boot asks it again (`reofferDeclared`).
    kept: true,
  });
  if (answer === NO_CLIENT) {
    await ask(o, id);
    return;
  }
  // A closed card, a cut-off or a restart is no answer: the ref stays, the next start asks again, and no no is kept.
  if (answer !== TAKE && answer !== LEAVE) return;
  const said = answer === TAKE ? await take(o, ref) : await leave(o, ref, { first: moved.first === true });
  o.bus.emit({ type: 'task.alert', taskId: id, kind: 'declared', detail: said.ok ? said.value : said.error });
};

/** Asked without the caller waiting, and never a crash: what goes wrong is said where the answer would have been. */
const asked = (o: Offer, id: string): Promise<void> => {
  const { asker } = o;
  if (asker === undefined) return Promise.resolve();
  return tryCatch(() => ask({ ...o, asker }, id)).then((r) => {
    if (!r.ok) o.bus.emit({ type: 'task.alert', taskId: id, kind: 'declared', detail: `${DECLARATION} · the worker's version could not be offered: ${r.error.message}` });
  });
};

/** Keep the question in git, then ask it: the ref is written before this returns, the answer is not waited for. */
export const offerDeclared = async (o: Offer, id: string, theirs: string): Promise<void> => {
  const kept = await o.git(o.repo, ['update-ref', `${REFS}${id}`, theirs]);
  if (kept.ok) void asked(o, id);
};

/** Every question a merge here left, asked again: at each start, since a card does not outlive the daemon. */
export const reofferDeclared = async (o: Offer): Promise<void> => {
  const listed = await o.git(o.repo, ['for-each-ref', '--format=%(refname)', REFS]);
  for (const ref of listed.ok ? listed.value.split('\n').filter((r) => r.startsWith(REFS)) : []) void asked(o, ref.slice(REFS.length));
};
