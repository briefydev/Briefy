// **Talk back to the review, and it learns** (the owner, 2026-09-26: ahead of a review product). Briefy's review of
// a PR was a monologue: a teammate who replied "this is on purpose, the API wants cents" got silence, and the next PR
// got the same comment. Now a reply in a thread Briefy's review started, from someone with a say in the repo, is
// answered in that thread — the code, the comment and the reply read together — and where the reply teaches
// something about this repo, it is kept (`curator.ts`, a project fact: this repo's alone) and every later review
// here reads it (`reviewNotes`). A reply that asks is answered; one that corrects is thanked and kept; one that
// is wrong is told why, with the code. **Kept is the dial's** (plan step 2a): on every dial but full-auto the lesson
// waits on the owner's `y` before any review holds to it (`keep-or-ask.ts`) — a teammate's one sentence no longer
// steers every later review of the repo unread.
import { z } from 'zod';
import { attempt, err, ok, toError, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import type { Curator } from '../memory/curator.js';
import type { Store } from '../memory/store.js';
import type { Gh } from './gh.js';
import { OWN_MARK } from './pr-read.js';
import { keepOrAsk, type KeepDeps } from './keep-or-ask.js';
import { reviewerAsk, reviewerOutput, type ReviewerJob } from './review-session.js';
import { namedJob } from './review-name.js';

const TRUSTED: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const TOKENS = 1500;
const HUNK_CHARS = 3000;
/** What a kept note opens with: the shape `dismiss.ts` keeps a dismissed finding in, so both are read as one list. */
const NOTE_HEAD = 'Reviewing ';
const NOTES_READ = 30;
const DISMISSALS_READ = 10;

const lineComment = z.object({ id: z.number(), body: z.string().default(''), path: z.string().default(''), line: z.number().nullable().default(null), reply: z.number().nullable().default(null), assoc: z.string().default(''), hunk: z.string().default(''), who: z.string().default('') });
type LineComment = z.infer<typeof lineComment>;
const said = z.object({ answer: z.string().default(''), learn: z.string().default('') });

const commentsOn = async (gh: Gh, cwd: string, n: number): Promise<readonly LineComment[]> => {
  const got = await gh(cwd, ['api', `repos/{owner}/{repo}/pulls/${String(n)}/comments`, '--paginate', '--jq', '[.[] | {id, body, path, line, reply: .in_reply_to_id, assoc: .author_association, hunk: .diff_hunk, who: (.user.login // "")}]']);
  // One list a page, each on its own line.
  const json = got.ok ? attempt((): unknown => got.value.split('\n').filter((page) => page !== '').flatMap((page): unknown => JSON.parse(page))) : null;
  const read = json?.ok === true ? z.array(lineComment).safeParse(json.value) : null;
  return read?.success === true ? read.data : [];
};

/** Each teammate reply in a thread Briefy started that Briefy has not answered yet — answered is on GitHub itself,
 *  Briefy's own reply after it in the thread, so a restart never answers twice. */
export const unanswered = (all: readonly LineComment[]): readonly { readonly root: LineComment; readonly reply: LineComment }[] =>
  all
    .filter((c) => c.reply === null && c.body.includes(OWN_MARK))
    .flatMap((root) => {
      const thread = all.filter((c) => c.reply === root.id);
      const answered = Math.max(0, ...thread.filter((c) => c.body.includes(OWN_MARK)).map((c) => c.id));
      const open = thread.filter((c) => c.id > answered && TRUSTED.has(c.assoc) && !c.body.includes(OWN_MARK)).at(-1);
      return open === undefined ? [] : [{ root, reply: open }];
    });

const ASK = [
  'You reviewed a pull request and left the comment below on a line. A teammate replied. Read the code, your comment and the reply together.',
  'If the reply asks something, answer it plainly. If it corrects you and is right, say so in a sentence. If it is wrong, say why, with the code. 1-3 sentences, no greeting.',
  '`learn`: one sentence worth remembering for every future review of this repo — a convention, an intent, a known exception — only when the reply teaches one; else "".',
  'Answer with this JSON object and nothing else: {"answer":"…","learn":""}',
].join('\n');

/** The notes this repo's team has left on past reviews: a `/dismiss`'s, feedback, and a GitHub reply's, a fact, each
 *  about this repo alone — a dismissal kept before 2026-11-24 belongs everywhere. The team's go last and
 *  fill what is left: a few places stay the newest dismissals', so a dismissed finding does not come back. */
export const reviewNotes = (store: Pick<Store, 'byKind'>, repo: string): readonly string[] => {
  const notes = (kind: 'feedback' | 'project'): readonly string[] => {
    const rows = store.byKind(kind, repo);
    return rows.ok ? rows.value.map((m) => m.text).filter((text) => text.startsWith(NOTE_HEAD)) : [];
  };
  const team = notes('project');
  const dismissals = notes('feedback').slice(-Math.max(DISMISSALS_READ, NOTES_READ - team.length));
  return [...dismissals, ...team.slice(Math.max(0, team.length - NOTES_READ + dismissals.length))];
};

type TalkDeps = KeepDeps & { readonly gh: Gh; readonly cwd: string; readonly curator: Pick<Curator, 'propose'>; readonly job?: ReviewerJob; readonly store: Pick<Store, 'aboutPr'>; readonly bus: Pick<EventBus, 'emit'> };

/** What the reply tells the teammate about their lesson: kept now on full-auto, or once the owner says yes. */
const NOTED = { kept: ' Noted for every review of this repo from now on.', asked: ' Noted — it applies to every review of this repo once approved.' } as const;

/** One reply, read with its code and its comment, answered in its thread — and, where it teaches, kept or put to the
 *  owner. The card is never waited on here: a look goes on to the next reply while it is up. */
const answerOne = async (d: TalkDeps, o: { readonly n: number; readonly root: LineComment; readonly reply: LineComment }): Promise<string> => {
  const { root, reply } = o;
  const got = await reviewerAsk(namedJob(d.job, `Reply on PR #${String(o.n)}`, root.path), [ASK, `File ${root.path}, line ${String(root.line ?? 0)}:`, root.hunk.slice(-HUNK_CHARS), 'Your comment:', root.body.replace(OWN_MARK, '').trim(), 'Their reply:', reply.body.trim()].join('\n\n'), TOKENS);
  const workers = d.job !== undefined;
  const schema = workers ? said.extend({ answer: z.string(), learn: z.string() }) : said;
  const read = reviewerOutput(got, schema, { strict: workers, invalid: 'PR thread reply: the reviewer left no usable reply', failedPrefix: 'PR thread reply: ' });
  if (read === null || read.answer.trim() === '') return 'nothing to say';
  const learn = read.learn.trim();
  const note = `${NOTE_HEAD}${root.path}: ${learn}`;
  const by = reply.who === '' ? 'a teammate' : `@${reply.who}`;
  const noted = learn === '' ? '' : NOTED[d.auto() ? 'kept' : 'asked'];
  const posted = await d.gh(d.cwd, ['api', '--method', 'POST', `repos/{owner}/{repo}/pulls/${String(o.n)}/comments/${String(root.id)}/replies`, '-f', `body=${read.answer.trim()}${noted} ${OWN_MARK}`]);
  if (!posted.ok) throw new Error(`PR thread reply did not post: ${posted.error}`);
  if (learn === '') return 'answered';
  const keep = (): Promise<Result<string, string>> => {
    const kept = d.curator.propose({ text: note, kind: 'project', tags: ['review'], source: `github:pr#${String(o.n)} ${by}` });
    return Promise.resolve(kept.ok ? ok(`kept for every review here: ${note}`) : err(kept.error));
  };
  void keepOrAsk(d, { question: `PR #${String(o.n)}: ${by} taught this in a review thread. Hold every review of this repo to it?\n  ${note}` }, keep);
  return 'answered';
};

export type Talk = { readonly look: (pr: { readonly number: number }) => Promise<void> };

/** Replies read on each look; each answered in its thread, and what it teaches kept for this repo. A reply is a paid
 *  call: once done with — answered, nothing to say, or failed twice — the store remembers it, so no look asks again, and
 *  a store that cannot be read ends the look before any call. */
export const reviewTalk = (d: TalkDeps): Talk => {
  const handled = (n: number): ((reply: number) => boolean) => {
    const rows = d.store.aboutPr('pr.replied', n);
    if (!rows.ok) throw rows.error;
    const said = rows.value.flatMap((e) => (e.type === 'pr.replied' ? [e] : []));
    return (reply) => said.some((e) => e.reply === reply && e.failed !== true) || said.filter((e) => e.reply === reply).length > 1;
  };
  return {
    look: async (pr) => {
      if (d.job === undefined) return;
      const done = handled(pr.number);
      for (const open of unanswered(await commentsOn(d.gh, d.cwd, pr.number)).filter((o) => !done(o.reply.id))) {
        const said = await answerOne(d, { n: pr.number, ...open }).catch((error: unknown) => {
          // One retry at a later look, a restart between them or not, with the reason said by the caller each time.
          d.bus.emit({ type: 'pr.replied', number: pr.number, reply: open.reply.id, said: toError(error).message, failed: true });
          throw error;
        });
        d.bus.emit({ type: 'pr.replied', number: pr.number, reply: open.reply.id, said });
      }
    },
  };
};
