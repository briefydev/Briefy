// **The worker's declaration, offered** — the ratchet's second half (`declared-ratchet.ts`). A merge that kept your
// `.briefy.json` has already landed the rest of the work; this asks, once, whether to take the worker's version. It
// is asked on every dial, full-auto too, because nothing waits on the answer: the work is in either way.
//
// **It outlives a restart.** A card lives in the daemon's memory (`ask.ts`), so it is gone when the daemon is — the
// plan card's fate (`restart.ts`). This question is kept in git instead: a ref in Briefy's own namespace,
// `refs/briefy/declared/<id>`, at the worker's commit. The ref *is* the question — written when yours is kept, read
// back at every start (`reofferDeclared`, from the merge road's boot), deleted when the card is answered — and it
// keeps the worker's version readable (`git show refs/briefy/declared/4:.briefy.json`) whatever becomes of the branch.
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { NO_CLIENT, type Asker } from './ask.js';
import { commitDeclaration, DECLARATION } from './checks.js';
import { movedBetween, type Ratchet } from './declared-ratchet.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

export type Offer = { readonly git: Git; readonly repo: string; readonly asker: Asker | undefined; readonly bus: EventBus };

const REFS = 'refs/briefy/declared/';
const TAKE = 'take it';
const LEAVE = 'leave it';

const question = (id: string, m: Ratchet): string =>
  `#${id}'s worker changed ${DECLARATION}, and a worker may tighten it but never loosen it on its own: its version ${[...m.looser, ...m.tighter].join(', ')}. Your ${DECLARATION} was kept and the rest of the work merged. Take the worker's version?`;

/** Take it: the worker's file written and committed the way `/checks write` commits one (`checks.ts`), on the
 *  checkout's lock, and only over the file your branch holds — never over an edit of yours not yet committed. */
const take = (o: Offer, ref: string): Promise<Result<string, string>> =>
  oneAtATime(o.repo, async () => {
    const path = join(o.repo, DECLARATION);
    const [mine, theirs] = await Promise.all([o.git(o.repo, ['show', `HEAD:${DECLARATION}`]), o.git(o.repo, ['show', `${ref}:${DECLARATION}`])]);
    const onDisk = existsSync(path) ? await readFile(path, 'utf8') : null;
    if (onDisk !== (mine.ok ? mine.value : null)) return err(`${DECLARATION} · the worker's version was not taken: yours has changes not yet committed — it stays at ${ref} and is asked again at the next start`);
    await (theirs.ok ? writeFile(path, theirs.value) : rm(path, { force: true }));
    const committed = await commitDeclaration(o.repo, `Take the ${DECLARATION} a worker proposed`, null);
    if (!committed.ok) return committed;
    await o.git(o.repo, ['update-ref', '-d', ref]);
    return ok(`${DECLARATION} · took the worker's version`);
  });

const leave = async (o: Offer, ref: string): Promise<Result<string, string>> => {
  const dropped = await o.git(o.repo, ['update-ref', '-d', ref]);
  return dropped.ok ? ok(`${DECLARATION} · kept yours; the worker's version was left`) : dropped;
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
  const answer = await o.asker.ask(question(id, moved), [TAKE, LEAVE], {
    consequences: { [TAKE]: `writes the worker's ${DECLARATION} and commits it on your branch`, [LEAVE]: `your ${DECLARATION} stays as it is, and the worker's is dropped` },
    // The ref it is kept in outlives the daemon, and the next boot asks it again (`reofferDeclared`).
    kept: true,
  });
  if (answer === NO_CLIENT) {
    await ask(o, id);
    return;
  }
  const said = answer === TAKE ? await take(o, ref) : await leave(o, ref);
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
