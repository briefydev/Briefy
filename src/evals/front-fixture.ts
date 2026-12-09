// A front for evals: in-memory store, no workers, every question answered with its first option.
import type { Booted } from '../harness/boot.js';
import { mustBoot } from './scripted.js';
import { fixtureRepo, tempRepo } from '../workers/fixture.js';
import { refreshCard } from '../memory/scan.js';
import type { AuthStatus } from '../providers/auth.js';
import type { EvalCase } from './runner.js';

/** `auth` is what the machine offers; passing one is how an eval that must have **no** model on the path says so,
 *  rather than depending on whether whoever is running it happens to be signed in (E78). `front`: the chat a live
 *  eval's every case runs on (`chosenFront`), taken through the chat's own selector where the boot stands elsewhere. */
export const openEvalFront = async (cwd: string, auth?: AuthStatus, front?: string): Promise<Booted> => {
  const booted = await mustBoot({ cwd, db: ':memory:', workers: 'none', preferred: null, ...(auth === undefined ? {} : { auth }) });
  booted.bus.subscribe((e) => {
    if (e.type === 'question.asked') booted.asker.answer(e.questionId, e.options[0] ?? 'y');
  });
  if (front !== undefined && booted.front.candidate !== front) {
    const chosen = await booted.front.select(front);
    if (!chosen.ok) throw new Error(`the eval's chat could not start on ${front}: ${chosen.error}`);
  }
  return booted;
};

/** The front a machine with no model stands on (`providers/offline.ts`), and every boot with own calls on until a chat
 *  is chosen. */
const NO_FRONT = 'none:';

/** **The front a live eval runs on**, as a boot here picks it: BRIEFY_EVAL_FRONT's candidate, else the one Briefy
 *  chooses — named before the first case, so a case that answered on another is caught (E165, E167).
 *
 *  **With own calls on, a boot chooses none** (the default since 2026-11-16, `providers/front.ts startingFront`): the
 *  first turn asks which installed CLI chats, and until then the boot stands on the offline front. Read here before
 *  any turn, that front was "none:no-model": every case of E165 and E167 was then "answered elsewhere", and no plain
 *  CLI stood beside it (found 2026-11-29 by a run of no cases, before a paid one). An eval answers every card with
 *  its first row, so this takes the first row `/models` lists — the installed CLIs stand first there — and each case
 *  boots on it (`openEvalFront`'s `front`). A machine that lists none keeps the offline front, which says what to do. */
export const chosenFront = async (): Promise<string> => {
  const b = await openEvalFront(await tempRepo());
  if (b.front.candidate.startsWith(NO_FRONT)) {
    // The installed CLIs are found behind the boot; their sign-ins are read once they are.
    await b.front.loginStatus();
    const first = b.front.list()[0];
    if (first !== undefined) await b.front.select(first.id);
  }
  const chosen = b.front.candidate;
  await b.stop();
  return chosen;
};

/** The cases a run asks for, in the set's order, narrowed by `--only` (E165, E167). */
export const askedCases = <C extends { readonly id: string }>(cases: readonly EvalCase[], all: readonly C[], only?: string): readonly C[] => {
  const byId = new Map(all.map((c) => [c.id, c]));
  return cases.flatMap((ec) => byId.get(ec.id) ?? []).filter((c) => only === undefined || c.id.includes(only));
};

/** **One line run on a booted front**, answered in the command's own words — the door the composer's line takes,
 *  so an eval says `/merge 1` the way a developer would. One owner rather than one per eval (R7, and jscpd is a
 *  gate): E95 asks it for `/models`, E134 hands it to a tool context as `command`. */
export const said = async (b: Booted, line: string): Promise<string> => {
  const r = await b.front.run(line);
  return r.ok ? r.value.text : r.error;
};

/** A front with something to answer *from*: a tiny package, scanned into the project card. Two evals ask this
 *  front twenty questions each (E20, E37) and neither is about the repo — it is a backdrop, so it is one. */
export const askingFront = async (): Promise<{ readonly b: Booted; readonly cwd: string }> => {
  const cwd = await fixtureRepo(
    {
      'package.json': JSON.stringify({ name: 'front-fixture', type: 'module', scripts: { test: 'node --test src/', lint: 'eslint .' } }, null, 1),
      'README.md': '# front fixture\n\nA tiny ESM package; tests run with node --test.\n',
      'src/index.ts': 'export const identity = (n: number): number => n;\n',
      'src/index.test.ts': "import { test } from 'node:test';\nimport { identity } from './index.ts';\ntest('identity', () => identity(1));\n",
    },
    'fixture',
  );
  const b = await openEvalFront(cwd);
  // Without the card there is nothing to answer from, and the front would be right to go looking (E19).
  await refreshCard({ store: b.store, curator: b.curator }, cwd, cwd);
  return { b, cwd };
};
