// E149's video cases (row 1, step 10), on the real extension in a throwaway Chrome (`browser-stand.ts`), through
// the browser the daemon picks for itself: a task that changes the page, published on full-auto — the app run
// from the base and from the branch, the same goal walked on both, the goal's tab filmed, encoded and attached,
// each side named where its player lands in the body; and then a reviewer's comment fixed on the page, the fix
// filmed the same way and posted under Briefy's mark. The planner is scripted and counted: planned once per goal, on the
// branch — a page is reached, then used — and the base side runs those kept steps with no model at all. Never faked: the files GitHub is handed are read back as they were
// handed — real MP4s, not the same film twice.
import { existsSync } from 'node:fs';
import { gh } from '../../harness/gh.js';
import { OWN_MARK } from '../../harness/pr-read.js';
import { filmer, keepFilmer } from '../../harness/pr-video.js';
import { held, type Checks } from '../kit.js';
import { drove, git, prOf, read, until, type Drove } from './stand.js';
import type { Attached } from './gh.js';

const MAX_BYTES = 10_485_760;
const ASSET = 'https://github.com/user-attachments/assets/';

/** Both sides handed to GitHub: `--attach` twice. */
const SIDES = 2;

const isFilm = (f: Attached | undefined): f is Attached => f !== undefined && f.mp4 && f.size > 0 && f.size <= MAX_BYTES;
type Pair = readonly [Attached, Attached];
/** The two files handed GitHub for one film: real MP4s, and not the same film twice — or null. */
const pairOf = (files: readonly Attached[]): Pair | null => {
  const [b, a] = files;
  return isFilm(b) && isFilm(a) && b.sha !== a.sha ? [b, a] : null;
};

/** Each side named, and GitHub's player for it right under its name — no local path left behind. */
const named = (text: string, p: Pair | null): boolean => {
  if (p === null) return false;
  const [b, a] = p;
  const before = text.indexOf('**Before**');
  const after = text.indexOf('**After**');
  return before >= 0 && after > before && text.indexOf(`${ASSET}${b.sha}`) > before && text.indexOf(`${ASSET}${a.sha}`) > after && !text.includes('](/');
};

/** A drive with the filmer the daemon keeps. */
const filming = async (o: { readonly program?: 'node' | 'go' } = {}): Promise<{ readonly d: Drove; readonly planned: () => number }> => {
  // A film runs in a worker's session now (`pr-video.ts sessionFor`); this stand hands the filmer none, so it refuses
  // until the stand drives a worker film session, and nothing is planned here.
  const d = await drove({ ...(o.program === undefined ? { ui: true } : { program: o.program }), before: (b, repo) => { keepFilmer(b.repo, filmer({ store: b.store, repo: b.repo, cwd: repo, gh })); } });
  return { d, planned: () => 0 };
};

/** Planner turns a film takes: a page is reached, then used from the page it reached (`pr-walk.ts`), a turn each; a
 *  terminal's walk is one goal. The base side runs every one as the branch side kept it. */
const PAGE_PLANS = 2;
const plansOf = (o: { readonly program?: 'node' | 'go' }): number => (o.program === undefined ? PAGE_PLANS : 1);

const filmChecks = async (d: Drove, planned: { readonly turns: number; readonly plans: number }): Promise<readonly (readonly [string, boolean])[]> => {
  const hub = d.hub.read();
  const create = hub.calls.find((c) => c[1] === 'create') ?? [];
  const pair = pairOf(hub.attached);
  const opened = d.said.find((l) => l.includes('opened PR')) ?? d.said.join(' | ');
  // A second publish rewrites the body: the players GitHub put there must still be in it.
  await d.b.prs.merge(d.id);
  const kept = d.hub.read().body;
  return [
    [`the PR opened with both sides attached: ${opened}`, create.filter((a) => a === '--attach').length === SIDES],
    [`two real MP4s under 10 MB, not the same film twice: ${hub.attached.map((f) => String(f.size)).join(' and ')} bytes`, pair !== null],
    ['the body names each side, its player right under its name', named(hub.body, pair)],
    [`planned once per goal on the branch, the base side its kept steps: ${String(planned.turns)} planner turn(s) for ${String(planned.plans)} goal(s)`, planned.turns === planned.plans],
    ['the line says so', opened.includes('before/after video')],
    ['a second publish keeps the players', d.said.some((l) => l.includes('updated PR #12')) && named(kept, pair)],
    ['the files are gone, and nothing was committed', pair !== null && pair.every((f) => !existsSync(f.path)) && git(d.repo, ['status', '--porcelain']) === '' && prOf(d) !== null],
  ];
};

const filmCase = (o: { readonly program?: 'node' | 'go' }) => async (): Promise<Checks & { readonly ok: boolean }> => {
  const { d, planned } = await filming(o);
  const checks = held(await filmChecks(d, { turns: planned(), plans: plansOf(o) }));
  await d.b.stop();
  return checks;
};

export const filmed = filmCase({});
/** Row 5: a program's change, filmed the same way — its command typed at a jailed shell's prompt, its screen on a
 *  page in the recorder's tab — with the same proof held. */
export const terminalFilmed = filmCase({ program: 'node' });
/** Row 7: a Go program found from its files, built before the film in the film's jail, then filmed the same way. */
export const goFilmed = filmCase({ program: 'go' });

/** A reviewer asks for a change to the page; the fix is pushed, answered, and filmed — the PR as it was against
 *  the fix — in one comment under Briefy's mark. */
export const fixFilmed = async (): Promise<Checks & { readonly ok: boolean }> => {
  const { d } = await filming();
  await read(d, { said: [{ id: 77, body: 'end the greeting with a bang', author: 'ana' }] });
  await until(() => d.said.some((l) => l.includes('fix #') && (l.includes('posted') || l.includes('no video'))));
  const hub = d.hub.read();
  const pair = pairOf(hub.attached.slice(SIDES));
  const post = hub.posted.find((p) => p.includes('before and after')) ?? '';
  const line = d.said.find((l) => l.includes('fix #') && (l.includes('posted') || l.includes('no video'))) ?? d.said.join(' | ');
  const checks = held([
    ['the fix was pushed and the comment answered', d.said.some((l) => l.includes('pushed fix')) && hub.posted.some((p) => p.startsWith('Fixed in'))],
    [`the fix got its own before/after, two more real MP4s: ${line}`, pair !== null],
    ['posted as one comment under Briefy’s mark, each side named over its player', post.includes(OWN_MARK) && named(post, pair)],
    ['the line says so', line.includes('before/after video') && line.includes('posted')],
  ]);
  await d.b.stop();
  return checks;
};
