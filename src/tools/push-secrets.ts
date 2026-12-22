// **What a push the chat makes would publish is read for secrets before it goes** (`landed-secrets.ts`): git's own dry
// run says where the push goes and which commits it sends, so a refspec, a default and an alias all read alike.
import { git } from '../core/git-output.js';
import { err, ok, type Result } from '../core/result.js';
import { shutGit } from '../harness/git-shut.js';
import { secretPushing } from '../workers/landed-secrets.js';
import type { Push } from './push-ask.js';

const shut = async (cwd: string, args: readonly string[]): Promise<Result<string, string>> => {
  const ran = await shutGit(cwd, args);
  return ran.ok ? ok(ran.value) : err(ran.error.message);
};

/** The line as a dry run that lists every ref it would send (`git help push`, OUTPUT): its own flags go last but before
 *  any `--`, so a `-q` of the line's cannot hide the list. */
const dryRunOf = (lead: readonly string[], rest: readonly string[]): readonly string[] => {
  const at = rest.includes('--') ? rest.indexOf('--') : rest.length;
  return [...lead, 'push', ...rest.slice(0, at), '--dry-run', '--porcelain', '--no-quiet', ...rest.slice(at)];
};

/** Each place the push goes (`To <url>`), with what it sends there: a deletion sends nothing, nor a ref already there. */
const sentIn = (porcelain: string): ReadonlyMap<string, readonly string[]> => {
  const sent = new Map<string, string[]>();
  let to = '';
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('To ')) to = line.slice('To '.length);
    const [flag, refs = ''] = line.split('\t'), from = refs.slice(0, refs.indexOf(':'));
    if (line.startsWith('To ') || flag === '-' || flag === '=' || from === '') continue;
    sent.set(to, [...(sent.get(to) ?? []), from]);
  }
  return sent;
};

/** The commit a pushed source names; why not, where it names none. */
const commitOf = async (repo: string, from: string): Promise<Result<string, string>> => {
  const read = await shut(repo, ['rev-parse', '--verify', '--end-of-options', `${from}^{commit}`]);
  return read.ok ? ok(read.value.trim()) : err(`${from} names no commit Briefy can read for secrets: ${read.error}`);
};

/** **Why the push `lead push rest` must not go**, or null: a commit it would send past every branch its remote has holds
 *  a secret (`secretPushing`), or what it sends could not be told. */
export const pushHeld = async (repo: string, line: { readonly lead: readonly string[]; readonly rest: readonly string[] }): Promise<string | null> => {
  const dry = await shut(repo, dryRunOf(line.lead, line.rest));
  if (!dry.ok) return `what it would publish could not be read for secrets: ${dry.error}`;
  for (const [to, froms] of sentIn(dry.value)) {
    const shas: string[] = [];
    for (const commit of await Promise.all(froms.map((from) => commitOf(repo, from)))) {
      if (!commit.ok) return commit.error;
      shas.push(commit.value);
    }
    const held = await secretPushing(shut, repo, to, shas);
    if (held !== null) return held;
  }
  return null;
};

/** A deletion's local side: git names no object (`githooks(5)`, pre-push). */
const NONE = /^0+$/u;
/** **Why a push git started must not go**, read at its own signal (`push-ask.ts`): the commits each ref line sends. Read
 *  with the person's own git, as the push itself runs: the shell's line is theirs, unjailed. */
export const pushedSecret = (push: Push): Promise<string | null> => {
  const sent = push.refs.map((line) => line.split(' ')[1] ?? '').filter((sha) => sha !== '' && !NONE.test(sha));
  return sent.length === 0 ? Promise.resolve(null) : secretPushing(git, push.at, push.url, sent);
};
