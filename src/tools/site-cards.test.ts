// The cards of the chat's own commands for a site off the list: which sites share one, how long each stands, and what
// its answer lets through.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { SITE_CARD_GATHER_MS } from '../core/budgets.js';
import { createBus } from '../core/events.js';
import { createAsker } from '../harness/ask.js';
import { allowSite } from '../memory/grants.js';
import { toolCtx } from './fixture.js';
import { cardOf, EACH, harnessCards } from './site-cards.js';

const TURN = 'turn:t1';
/** The cards of a chat whose harness runs its own commands, on a real asker: the sites it reaches, and the cards up. */
const chat = () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const asker = createAsker(createBus()), ctx = toolCtx();
  const calls: (string | undefined)[] = [];
  const cards = harnessCards(() => ({ ...ctx, ask: (text, options, extra) => { calls.push(extra?.callId); return asker.ask(text, options, { ...extra, stopsWithTurn: TURN }); } }));
  return {
    asker, cards,
    /** The call each card asked so far names. */
    calls,
    /** An “always for this repo” given on some other card. */
    allow: (host: string): void => { allowSite({ store: ctx.store, asker, repo: ctx.repo }, { host, port: 443, source: 'egress:w-1' }); },
    runs: (id: string, background = false): void => { cards.started(id, { kind: 'shell', command: `run ${id}`, ...(background ? { background: true } : {}) }); },
    reach: (host: string): Promise<boolean> => cards.reach({ host, port: 443 }),
    /** Each card up, once what is wanted together has gathered: its text. */
    up: async (): Promise<readonly string[]> => { await vi.advanceTimersByTimeAsync(SITE_CARD_GATHER_MS); return asker.pending().map((q) => q.text); },
    answer: (said: string): boolean => asker.answer(asker.pending()[0]?.questionId ?? '', said, 'owner'),
  };
};
/** A card for these sites, wanted by these commands. */
const card = (sites: readonly string[], ...ids: readonly string[]): string => cardOf(sites.map((s) => `${s}:443`), ids.map((id) => ({ id, command: `run ${id}` })));
/** A chat whose command `a` waits on this site. */
const wanting = (host: string) => {
  const c = chat();
  c.runs('a');
  return { c, first: c.reach(host) };
};

describe('a site’s card and the command it is for', () => {
  it('comes down when the command ends, lets nothing through, and is asked again for the next one', async () => {
    const { c, first } = wanting('one.example');
    expect(await c.up()).toEqual([card(['one.example'], 'a')]);
    const id = c.asker.pending()[0]?.questionId ?? '';
    c.cards.ended('a', false);
    expect([c.asker.pending(), await first, c.asker.answer(id, 'y', 'owner')]).toEqual([[], false, false]);
    c.runs('b');
    const second = c.reach('one.example');
    expect(await c.up()).toEqual([card(['one.example'], 'b')]);
    c.answer('y');
    expect(await second).toBe(true);
  });

  it('stands while another command it may be for still runs, and then goes with that one', async () => {
    const c = chat(), both = card(['one.example'], 'a', 'b');
    c.runs('a');
    c.runs('b');
    const asked = c.reach('one.example');
    expect(await c.up()).toEqual([both]);
    c.cards.ended('a', true);
    // A command that reaches the site while its card is up waits on it too.
    c.runs('c');
    const joined = c.reach('one.example');
    c.cards.ended('b', false);
    expect(await c.up()).toEqual([both]);
    c.cards.ended('c', false);
    expect([c.asker.pending(), await asked, await joined]).toEqual([[], false, false]);
  });

  it('names the call of the one command that waits on it, and none where two do', async () => {
    const { c } = wanting('one.example');
    // Running by the time the card goes up, and waiting on nothing.
    c.runs('b');
    const alone = await c.up();
    c.answer('n');
    void c.reach('two.example');
    expect([alone, await c.up(), c.calls]).toEqual([[card(['one.example'], 'a')], [card(['two.example'], 'a', 'b')], ['a', undefined]]);
  });

  it('stands past the answer of a command left running, until that command is over', async () => {
    const c = chat();
    c.runs('server', true);
    const asked = c.reach('one.example');
    c.cards.ended('server', false);
    expect(await c.up()).toEqual([card(['one.example'], 'server')]);
    c.cards.over('server');
    expect([c.asker.pending(), await asked]).toEqual([[], false]);
  });

  it('stands past the answer of a command its CLI moved to the background, whose site a yes still lets through', async () => {
    const c = chat();
    c.runs('build');
    const asked = c.reach('one.example');
    c.cards.left('build');
    c.cards.ended('build', false);
    expect(await c.up()).toEqual([card(['one.example'], 'build')]);
    c.answer('y');
    expect(await asked).toBe(true);
    const next = c.reach('two.example');
    expect(await c.up()).toEqual([card(['two.example'], 'build')]);
    c.cards.over('build');
    expect([c.asker.pending(), await next]).toEqual([[], false]);
  });

  it('keeps an answer for the turn after its command ends, and a card no running command raised until the turn’s end', async () => {
    const c = chat();
    c.runs('a');
    const no = c.reach('no.example');
    await c.up();
    c.answer('n');
    expect(await no).toBe(false);
    c.cards.ended('a', false);
    expect([await c.reach('no.example'), await c.up()]).toEqual([false, []]);
    const stray = c.reach('stray.example');
    c.runs('b');
    c.cards.ended('b', false);
    expect(await c.up()).toEqual([card(['stray.example'])]);
    c.asker.withdraw(TURN);
    expect(await stray).toBe(false);
  });
});

describe('a site’s card closed with nobody’s answer', () => {
  it('is asked again, as the model is told', async () => {
    const { c, first } = wanting('one.example');
    await c.up();
    c.asker.denyAll();
    expect([await first, c.asker.pending()]).toEqual([false, []]);
    const again = c.reach('one.example');
    expect(await c.up()).toEqual([card(['one.example'], 'a')]);
    c.answer('n');
    expect([await again, await c.reach('one.example'), await c.up()]).toEqual([false, false, []]);
  });
});

describe('the sites a chat’s commands want together', () => {
  const EIGHT = ['hnrss.org', 'lobste.rs', 'simonwillison.net', 'blog.rust-lang.org', 'jvns.ca', 'xkcd.com', 'lwn.net', 'danluu.com'];

  it.each([['y', true], ['n', false]] as const)('ask on one card that names each, and %s answers for all of them', async (said, through) => {
    const c = chat();
    c.runs('a');
    const asked = EIGHT.map((host) => c.reach(host));
    expect(await c.up()).toEqual([card(EIGHT, 'a')]);
    c.answer(said);
    expect(await Promise.all(asked)).toEqual(EIGHT.map(() => through));
    // Asked once in the turn.
    expect([await Promise.all(EIGHT.map((host) => c.reach(host))), await c.up()]).toEqual([EIGHT.map(() => through), []]);
  });

  it('let no site through that the card did not name: those wanted while it is up share the next one', async () => {
    const c = chat();
    c.runs('a');
    const first = [c.reach('one.example'), c.reach('two.example')];
    await c.up();
    const later = [c.reach('three.example'), c.reach('four.example')], done = vi.fn();
    void Promise.all(later).then(done);
    expect(await c.up()).toEqual([card(['one.example', 'two.example'], 'a')]);
    c.answer('y');
    expect(await Promise.all(first)).toEqual([true, true]);
    expect([await c.up(), done.mock.calls.length]).toEqual([[card(['three.example', 'four.example'], 'a')], 0]);
    c.answer('n');
    expect(await Promise.all(later)).toEqual([false, false]);
  });

  it('leave out one allowed for this repo before their card goes up, and take a yes for all once every one is', async () => {
    const { c, first } = wanting('one.example');
    const later = [c.reach('two.example'), c.reach('three.example')];
    c.allow('one.example');
    expect(await c.up()).toEqual([card(['two.example', 'three.example'], 'a')]);
    expect(await first).toBe(true);
    c.allow('two.example');
    expect(c.asker.pending()).toHaveLength(1);
    c.allow('three.example');
    expect([await Promise.all(later), c.asker.pending()]).toEqual([[true, true], []]);
  });

  it('are asked one by one where the person says so, each with an answer of its own', async () => {
    const c = chat();
    c.runs('a');
    const [one, two] = [c.reach('one.example'), c.reach('two.example')];
    await c.up();
    const later = c.reach('three.example');
    c.answer(EACH);
    const [first, second] = [card(['one.example'], 'a'), card(['two.example'], 'a')];
    expect(await c.up()).toEqual([first, second]);
    c.answer('n');
    // A site wanted meanwhile waits for every one of them.
    expect([await one, await c.up()]).toEqual([false, [second]]);
    c.answer('y');
    expect([await two, await c.up()]).toEqual([true, [card(['three.example'], 'a')]]);
    c.answer('n');
    expect(await later).toBe(false);
  });

  it('are asked for only by commands still running: one that ended leaves the card yet to go up, and one that is up goes with the last', async () => {
    const c = chat();
    c.runs('a');
    const gone = c.reach('gone.example');
    c.cards.ended('a', false);
    c.runs('b');
    const [one, two] = [c.reach('one.example'), c.reach('two.example')];
    expect(await c.up()).toEqual([card(['one.example', 'two.example'], 'b')]);
    c.cards.ended('b', false);
    expect([c.asker.pending(), await Promise.all([gone, one, two])]).toEqual([[], [false, false, false]]);
  });

  it('name a raw connection to a port as one, which an “always” for that port’s web pages does not answer', async () => {
    const asker = createAsker(createBus()), ctx = toolCtx(), at = { host: 'one.example', port: 8080 };
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    allowSite({ store: ctx.store, asker, repo: ctx.repo }, { ...at, source: 'egress:w-1' });
    const cards = harnessCards(() => ({ ...ctx, ask: (text, options, extra) => asker.ask(text, options, { ...extra, stopsWithTurn: TURN }) }));
    cards.started('a', { kind: 'shell', command: 'run a' });
    expect(await cards.reach(at)).toBe(true);
    void cards.reach({ ...at, tunnel: true });
    await vi.advanceTimersByTimeAsync(SITE_CARD_GATHER_MS);
    expect(asker.pending().map((q) => q.text)).toEqual([cardOf(['one.example:8080/tcp'], [{ id: 'a', command: 'run a' }])]);
    asker.withdraw(TURN);
  });

  it('say to the model of a site not asked about yet that it was not', async () => {
    const c = chat();
    c.runs('a');
    void c.reach('one.example');
    await c.up();
    void c.reach('two.example');
    await vi.advanceTimersByTimeAsync(2000);
    const [one, two] = (c.cards.waited('a') ?? '').split('\n');
    expect(one).toContain('Briefy asked the user about one.example:443 while this ran');
    expect(two).toContain('Briefy had yet to ask the user about two.example:443 while this ran');
    c.asker.withdraw(TURN);
  });
});
