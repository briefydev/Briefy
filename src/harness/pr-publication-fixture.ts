// Existing PR fixtures keep their own responses/call logs; add explicit target and artifact readbacks.
import { z } from 'zod';
import { attempt, ok, type Result } from '../core/result.js';
import type { Gh } from './gh.js';
import { git } from './task-fixture.js';

type RemotePr = { readonly number: number; readonly url: string; readonly baseRefName: string; readonly headRefName: string; readonly headRefOid: string; readonly body: string; readonly headRepository: { readonly nameWithOwner: string }; readonly state: 'OPEN' };
type Options = { readonly committed?: boolean; readonly url?: string };
type Call = { readonly cwd: string; readonly args: readonly string[]; readonly result: Result<string, string> };
const option = (args: readonly string[], name: string): string => args[args.indexOf(name) + 1] ?? '';
const snapshot = (cwd: string, args: readonly string[], value: { readonly number: number; readonly url: string; readonly baseRefName: string }): RemotePr => ({ ...value, headRefName: option(args, '--head'), headRefOid: git(cwd, ['rev-parse', option(args, '--head')]).trim(), body: '', headRepository: { nameWithOwner: 'o/r' }, state: 'OPEN' });
const baseSha = (cwd: string, base: string): string => {
  const remote = attempt(() => git(cwd, ['rev-parse', '--verify', `refs/remotes/origin/${base}`]));
  return (remote.ok ? remote.value : git(cwd, ['rev-parse', base])).trim();
};
const rest = (pr: RemotePr, cwd: string) => ({ number: pr.number, html_url: pr.url, body: pr.body, state: 'open', merged_at: null, head: { ref: pr.headRefName, sha: pr.headRefOid, repo: { full_name: pr.headRepository.nameWithOwner } }, base: { ref: pr.baseRefName, sha: baseSha(cwd, pr.baseRefName), repo: { full_name: 'o/r' } } });
const remoteHead = (cwd: string, pr: RemotePr): RemotePr => {
  const value = git(cwd, ['ls-remote', '--refs', 'origin', `refs/heads/${pr.headRefName}`]).trim().split(/\s/u)[0];
  return value === undefined || value === '' ? pr : { ...pr, headRefOid: value };
};
const createUrl = (result: Result<string, string>, o: Options): string => o.url ?? (result.ok ? result.value.trim().split('\n').at(-1) ?? '' : '');
const recordCreate = (call: Call, o: Options): RemotePr | undefined => {
  if (call.args[1] !== 'create' || (!call.result.ok && o.committed !== true)) return undefined;
  const url = createUrl(call.result, o);
  return { ...snapshot(call.cwd, call.args, { number: Number(url.split('/').at(-1)), url, baseRefName: option(call.args, '--base') }), body: option(call.args, '--body') };
};
const recordEdit = (call: Call, prior: RemotePr | undefined): RemotePr | undefined => call.args[1] === 'edit' && call.result.ok && prior !== undefined ? { ...prior, body: option(call.args, '--body') } : prior;
const listReply = (call: Call): readonly RemotePr[] | null => {
  if (!call.result.ok) return null;
  try {
    const json: unknown = JSON.parse(call.result.value);
    const rows = z.array(z.object({ number: z.number(), url: z.string(), baseRefName: z.string() })).parse(json);
    return rows.map((row) => snapshot(call.cwd, call.args, row));
  } catch { return null; }
};
type State = { readonly call: Call; readonly created: RemotePr | undefined; readonly adopted: RemotePr | undefined };
const REPLIES: readonly { readonly when: (s: State) => boolean; readonly say: (s: State) => Result<string, string> }[] = [
  { when: (s) => s.call.args[0] === 'repo' && s.call.result.ok && s.call.result.value === '', say: () => ok(JSON.stringify({ nameWithOwner: 'o/r', url: 'https://github.com/o/r' })) },
  { when: (s) => s.call.args[1] === 'view' && option(s.call.args, '--json').includes('headRefOid'), say: (s) => ok(JSON.stringify(s.created ?? s.adopted ?? null)) },
  { when: (s) => s.call.args[0] === 'api' && s.call.args.includes('--paginate') && s.call.args.some((arg) => arg.includes('/pulls?state=all')) && s.call.result.ok && s.call.result.value === '', say: (s) => ok(JSON.stringify([s.created === undefined ? [] : [rest(s.created, s.call.cwd)]])) },
  { when: (s) => s.call.args[0] === 'api' && s.call.args.some((arg) => /\/pulls\/\d+$/u.test(arg)) && s.call.result.ok && s.call.result.value === '', say: (s) => {
    const pr = s.created ?? s.adopted;
    return ok(JSON.stringify(pr === undefined ? null : rest(remoteHead(s.call.cwd, pr), s.call.cwd)));
  } },
];
export const publicationGh = (next: Gh, o: Options = {}): Gh => {
  let created: RemotePr | undefined, adopted: RemotePr | undefined;
  return async (cwd, args, how): Promise<Result<string, string>> => {
    const call = { cwd, args, result: await next(cwd, args, how) };
    created = recordCreate(call, o) ?? recordEdit(call, created);
    adopted = recordEdit(call, adopted);
    if (!call.result.ok) return call.result;
    if (args[1] === 'list' && option(args, '--json').includes('isCrossRepository')) {
      const full = created === undefined ? listReply(call) : [created];
      if (full === null) return call.result;
      if (created === undefined) adopted = full[0];
      return ok(JSON.stringify(full.map((row) => ({ ...row, isCrossRepository: false }))));
    }
    const state = { call, created, adopted };
    return REPLIES.find((reply) => reply.when(state))?.say(state) ?? call.result;
  };
};

/** Service-shaped responses retain remote state across a lost client response. */
export const publicationService = (o: { readonly open?: string; readonly url?: string } = {}): { readonly gh: Gh; readonly calls: string[][] } => {
  const calls: string[][] = [];
  const gh: Gh = (_cwd, args) => {
    calls.push([...args]);
    return Promise.resolve(ok(args[1] === 'create' ? `Creating pull request\n${o.url ?? 'https://github.com/o/r/pull/7'}\n` : args[1] === 'list' ? o.open ?? '[]' : ''));
  };
  return { gh: publicationGh(gh), calls };
};
