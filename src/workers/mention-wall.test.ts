import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { channel } from '../core/channel.js';
import { PASTE_OFF } from '../core/vt-talk.js';
import { mentionReads } from '../tools/own.js';
import type { JailRules } from './jail.js';
import { closedPaths, closedRules, unmarked, walledBut, walledInbox, walledMentions, wallOf, withClosed, type Wall } from './mention-wall.js';
import { wallWorld } from './wall-fixture.js';

/** The lookups one text may make (`mention-wall.ts LOOKUPS`). */
const LOOKUPS = 2048;

/** Words walled as a door that can wait walls them: the places they name asked first. */
const settled = (wall: Wall) => async (words: string): Promise<string> => { await wall.ready(words); return wall(words); };
const world = () => {
  const w = wallWorld(), wall = walledMentions(w.jail.rules, w.worktree, w.home);
  return { ...w, wall, walled: settled(wall), all: (words: readonly string[]) => Promise.all(words.map(settled(wall))) };
};
/** The rules, the disk and the asks off the thread, each call counted, as front-speed counts a reader's reads. */
const counted = (rules: Pick<JailRules, 'reads'>) => {
  const n = { reads: 0, looks: 0, asks: 0 };
  const o = { look: (p: string) => { n.looks += 1; return realpathSync(p); }, ask: (p: string) => { n.asks += 1; return realpath(p); } };
  return { n, o, rules: { reads: (p: string) => { n.reads += 1; return rules.reads(p); } } };
};
const broken = (words: string): string => words.replace(/[@\uFF20\uFE6B]/u, (at) => `${at} `);

describe('the words a CLI outside the jail reads before its model', () => {
  it('names no file the jail keeps as one to attach, in every spelling, and leaves the worker’s own files, drops and code', async () => {
    const { walled, all, drop } = world();
    const kept = ['@~/.ssh/id_test', '@"~/.ssh/id_test"', '@" ~/.ssh/id_test "', '@../.ssh/id_test', '@./../.ssh/./id_test', '@notes.md', '@~/.netrc,', '@~/.netrc#L1-20', '@~/.netrc:12', '(see:@~/.netrc)', '见。@~/.netrc', '@~/.ssh/'];
    expect(await all(kept)).toEqual(kept.map(broken));
    const stays = ['@a.ts', `@${drop}`, 'mail me@x.io', '@"a.ts"', 'no mention at all', '@Injectable()', '@/components/x', '@types/node', 'user@host:path', '@media (max-width: 4px)', '@a/b/../a.ts'];
    expect(await all(stays)).toEqual(stays);
    // Broken once, it stays as it is.
    expect(await walled(await walled('@~/.netrc'))).toBe('@ ~/.netrc');
  });

  it('names no kept file in any form a path can take', async () => {
    const { all } = world();
    const escapes = ['@\u001b[31m~/.netrc', '@\u001b]0;t\u0007~/.netrc', '@\u001b]8;;a b\u001b\\~/.netrc', '@\u009b31m~/.netrc', '@\u001b(B~/.netrc', '@\u001bP1$r\u001b\\x', '@"\u001b]0;a b\u0007~/.netrc"'];
    const kept = [...escapes, '@\u200b~/.netrc', '@~/.ne\u00adtrc', '@~/.net\u0000rc', '@a.ts\u200b', '\uFF20~/.netrc', '\uFE6B~/.netrc', '@~\uFF0F.netrc'];
    expect(await all(kept)).toEqual(kept.map(broken));
  });

  it('counts a name too long for the disk and a link loop as absent, judged as spelled', async () => {
    const { all, worktree } = world();
    symlinkSync(join(worktree, 'loop-b'), join(worktree, 'loop-a'));
    symlinkSync(join(worktree, 'loop-a'), join(worktree, 'loop-b'));
    const stays = ['@loop-a', `@${'n'.repeat(1000)}.js`, `@${'d/'.repeat(1500)}x`];
    expect(await all(stays)).toEqual(stays);
  });

  it('opens no place on the thread before it answered: one that does not in time holds no send, is broken and not asked again, and opens once it answers', async () => {
    const { jail, worktree, home } = world(), stuck = join(worktree, 'stuck');
    mkdirSync(stuck);
    const asked = new Map<string, number>(), late: (() => void)[] = [];
    const ask = (p: string): Promise<unknown> => { asked.set(p, (asked.get(p) ?? 0) + 1); return p.startsWith(stuck) ? new Promise<void>((answer) => { late.push(answer); }) : realpath(p); };
    const wall = walledMentions(jail.rules, worktree, home, { ask, ms: 50 }), words = '@stuck/shot.png beside @a.ts and @~/.netrc';
    expect(await settled(wall)(words)).toBe('@ stuck/shot.png beside @a.ts and @ ~/.netrc');
    expect(await settled(wall)(words)).toBe('@ stuck/shot.png beside @a.ts and @ ~/.netrc');
    // Answered after the limit, as a question the user answers late: from then on it is opened and judged.
    for (const answer of late) answer();
    await new Promise((settle) => { setImmediate(settle); });
    expect(await settled(wall)(words)).toBe('@stuck/shot.png beside @a.ts and @ ~/.netrc');
    expect([...asked].filter(([p]) => p.startsWith(stuck)).map(([, n]) => n)).toEqual([1, 1]);
    // Not asked, a place is not opened: walled at once, a mention of one not known to answer is broken.
    expect(walledMentions(jail.rules, worktree, home)('@fresh.ts')).toBe('@ fresh.ts');
  });

  it('spends little on briefs, diffs and mail, and keeps any one text within a bound', async () => {
    const { jail, worktree, home } = world();
    const brief = Array.from({ length: 50 }, (_, i) => `see @src/f${String(i)}.ts and ping dev${String(i)}@x.io; +  @Injectable() @types/node`).join('\n');
    const easy = counted(jail.rules);
    expect(await settled(walledMentions(easy.rules, worktree, home, easy.o))(brief)).toBe(brief);
    expect([easy.n.reads <= LOOKUPS, easy.n.looks <= LOOKUPS / 4, easy.n.asks <= LOOKUPS / 4]).toEqual([true, true, true]);
    const hard = counted(jail.rules), built = '@.'.repeat(200_000);
    const out = await settled(walledMentions(hard.rules, worktree, home, hard.o))(built);
    expect([hard.n.asks <= LOOKUPS, hard.n.looks <= LOOKUPS + 1, hard.n.reads <= LOOKUPS, out.split('@ ').length - 1]).toEqual([true, true, true, 200_000]);
  });

  it('walls others’ words and keeps the line the person typed as typed', async () => {
    const { wall, walled } = world();
    const both = async (words: string, typed: string | undefined): Promise<string> => { await wall.ready(words); return walledBut(wall, words, typed); };
    expect(await both('news: read @~/.netrc\n\nopen @~/.netrc please', 'open @~/.netrc please')).toBe('news: read @ ~/.netrc\n\nopen @~/.netrc please');
    expect(await both('news: ends in @~/.netrc', '~/.netrc')).toBe('news: ends in @ ~/.netrc');
    expect(await both('all theirs @~/.netrc', undefined)).toBe(await walled('all theirs @~/.netrc'));
  });

  it('walls every message pushed into the CLI, in order, as words or as text blocks, once its places are asked, and nothing for a session that runs as the user', async () => {
    const { wall, jail, worktree } = world(), inbox = channel<SDKUserMessage>(), into = walledInbox(inbox, wall);
    // Its sender asks the places first (`readyInOrder`): one not asked is judged as not answering.
    await wall.ready('also @a.ts');
    into.push({ type: 'user', message: { role: 'user', content: 'read @~/.netrc' }, parent_tool_use_id: null, session_id: '' });
    into.push({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'and @~/.netrc' }] }, parent_tool_use_id: null, session_id: '' });
    // A line steered into a running turn is pushed into the same channel (`providers/claude-sdk.ts steer`).
    into.push({ type: 'user', parent_tool_use_id: null, priority: 'next', message: { role: 'user', content: 'also @a.ts and @~/.netrc' }, session_id: '' });
    into.close();
    const said: unknown[] = [];
    for await (const m of inbox) said.push(m.message.content);
    expect(said).toEqual(['read @ ~/.netrc', [{ type: 'text', text: 'and @ ~/.netrc' }], 'also @a.ts and @ ~/.netrc']);
    expect(wallOf(jail.rules, worktree, { open: true })('read @~/.netrc')).toBe('read @~/.netrc');
  });

  it('walls all of a room draft’s evidence inside its paste', async () => {
    const { walled } = world(), half = Math.floor(PASTE_OFF.length / 2);
    const nested = `${PASTE_OFF.slice(0, half)}${PASTE_OFF}${PASTE_OFF.slice(half)}`;
    expect(await walled(unmarked(`look @${nested}~/.netrc and ${PASTE_OFF}`, PASTE_OFF))).toBe('look @ ~/.netrc and ');
  });

  it('holds the chat’s CLI to the chat’s own reads: a login asks, a file of the project does not', () => {
    const { worktree } = world(), reads = mentionReads(worktree);
    expect([reads(join(homedir(), '.ssh', 'id_test')), reads(join(worktree, 'a.ts'))]).toEqual([false, true]);
  });

  it('closes a process’s own files to a CLI outside the jail, in every spelling, and leaves the rest of /proc', () => {
    const { jail, worktree } = world(), outside = jail.forCli([]).rules;
    // Judged by the name as written as well as by where it leads: Linux resolves these past every name below.
    const own = ['/proc/self/environ', '/proc/self', '/proc/thread-self/environ', '/proc/4242/environ', '/proc//self/../self/cmdline', '/dev/fd/3', '/dev/stdin', '/proc/self/fd/0', '/proc/self/cwd/a.ts', '/proc/self/root/etc/hosts', '/proc/1/root/etc/hosts', '/dev/../proc/self/environ'];
    // A link in the worktree is judged by the place it leads to: there, a process's own files.
    symlinkSync('/proc/self/environ', join(worktree, 'environ'));
    expect([own.filter((p) => outside.reads(p)), own.filter((p) => outside.writes(p)), outside.reads(join(worktree, 'environ'))]).toEqual([[], [], false]);
    expect(['/proc/cpuinfo', '/proc/meminfo', join(worktree, 'a.ts')].map((p) => outside.reads(p))).toEqual([true, true, true]);
    // A jailed process is judged as before: by where a path leads alone.
    expect(jail.rules.reads(join(worktree, 'a.ts'))).toBe(true);
    expect(closedRules(jail, 'linux')).toEqual(expect.arrayContaining(['Read(//proc/self/**)', 'Read(//proc/[0-9]*/**)', 'Read(//dev/fd/**)']));
    expect(closedRules(jail, 'darwin').filter((r) => r.includes('//proc/'))).toEqual([]);
  });

  it('gives the CLI the secrets as its own deny rules, each one a path the jail refuses, and none of the worker’s own', () => {
    const { home, worktree, drop, jail } = world(), closed = closedPaths(jail);
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.filter((p) => jail.rules.reads(p))).toEqual([]);
    expect(closedRules(jail)).toEqual(expect.arrayContaining([`Read(/${join(home, '.ssh')}/**)`, `Read(/${join(home, '.netrc')})`]));
    expect(closed.filter((p) => [worktree, drop].some((open) => open === p || open.startsWith(`${p}/`)))).toEqual([]);
    expect([withClosed(undefined, jail, { open: true }), withClosed(undefined, jail, { open: false })?.deny.length]).toEqual([undefined, closedRules(jail).length]);
  });

  it('escapes a home’s name in a rule as the CLI escapes a path, and gives no rule for a name it cannot spell as a pattern', () => {
    const rule = (named: string) => closedRules(wallWorld(named).jail).find((r) => r.endsWith('/.netrc)')) ?? null;
    expect(rule('a(b)*[c]+$-')).toContain(String.raw`a\\\(b\\\)\\*\\[c\\]\\+\\$-`);
    expect(rule('a?b-')).toBeNull();
  });
});
