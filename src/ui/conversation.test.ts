import { describe, expect, it, vi } from 'vitest';
import { liveRowsOf, tailRows, transcriptLines, transcriptRows } from './conversation.js';
import { tailLines } from './screen-fixture.js';
import { emptyWatched, reduceWatched } from './screens/live-worker.js';
import { emptyTree, reduceTree } from './tree.js';
import { stampedSchema, type Stamped } from '../core/events.js';
import { paintRow } from './paint/paint.js';
import { inSpan, widthOf, type Row } from './paint/model.js';
import type { Keyed, Screen } from './state.js';
import { compose, renderGrid } from '../engine/grid.js';
import { planFrame } from './screens/frame.js';
import { initial, reduce } from './state.js';
import { titleOf } from './work-title.js';
import { FRONT_ONLY, shownNews, TAKEN } from '../core/words.js';
import { attentionLine } from '../engine/say.js';
import { taskFailed } from '../harness/fault.js';
import { wakeLine } from '../harness/front-wake.js';
import { createActions, createLater, endedNews, laterRunning } from '../harness/front-actions.js';
import { local } from '../harness/front-local.js';
import { freshStore, recording } from '../harness/fixture.js';
import { approvedGoalDone } from '../harness/accepted-goal-fixture.js';
import { createDisposition } from '../harness/disposition.js';
import { goalIn, type Store } from '../memory/store.js';
import { err, ok, type Result } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { workerEvents } from '../workers/codex-events.js';
import type { WorkerEvent } from '../workers/adapter.js';
import type { ThreadEvent } from '@openai/codex-sdk';
import { latestOffer } from './offer.js';
import { taskGuess } from './fix-guess.js';
import { unsaid } from './screens/dock-above.js';
import { frameInput, rowTexts } from '../evals/frame-fixture.js';
import { cockpitScreen } from './screens/cockpit.js';
import { cockpitFrom, dockFieldOf } from './screens/cockpit-live.js';
import { talkCols } from './screens/cockpit-dock.js';
import type { Peek } from './screens/task-card.js';

const text = (lines: ReturnType<typeof transcriptLines>): string[] => lines.map((l) => l.map((s) => s.text).join('').trimEnd());

describe('chat reflow on resize', () => {
  const look = { depth: 'truecolor', theme: 'clay' } as const;
  const title = 'Research and design only; attend to the complete retry and recovery behavior in every client';
  const failure = "goal g165 failed — the goal branch fails its own checks: test ✗ (FAIL src/harness/front-wake.test.ts > the goal news > names a waiting goal · AssertionError: expected 'g11 waits on #166' to be 'goal g11 waits on #166')";
  const news = (words: string): Screen => ({
    ...initial('front'),
    lines: [{ kind: 'note', text: `event: ${words}`, news: 't1', seq: 1 }, { kind: 'reply', turnId: 't1', text: words, done: true, seq: 2 }],
  });
  const feed: Screen = { ...initial('front'), lines: [{ kind: 'pair', key: 'done:2085', task: '2085', ink: 'accent', verb: '#2085', subject: 'paused for an update', fact: '', result: '', right: '', seq: 1 }] };
  const offer = [{ key: 'r', label: 'Resume?', line: '/resume 2085' }];
  const reply: Screen = { ...initial('front'), lines: [{ kind: 'reply', turnId: 't2', text: `## ${title}\n\n${title} ${title}`, done: true, seq: 1 }] };
  const memo: Screen = { ...initial('front'), lines: [{ kind: 'memo', text: title, seq: 1 }] };
  const compiled: Screen = { ...initial('front'), lines: [{ kind: 'compiled', taskId: '2085', task: title, constraints: [title], doneWhen: [title], mode: 'implement', started: false, seq: 1 }] };
  const compiledCard: Screen = { ...compiled, lines: [...compiled.lines, { kind: 'pair', key: 'filed:2085', task: '2085', ink: 'accent', verb: '#2085', subject: 'filed', fact: '', result: '', right: '', seq: 2 }] };
  const language = 'typescript'.repeat(20);
  const code: Screen = { ...initial('front'), lines: [{ kind: 'reply', turnId: 't3', text: `\`\`\`${language}\nconst result = true;\n\`\`\``, done: true, seq: 1 }] };
  const retry = reduce(reduce(initial('front'), { type: 'turn.started', turnId: 't4', kind: 'chat', input: 'hello', seq: 1, at: 0, repo: '' }), { type: 'turn.retry', turnId: 't4', reason: `Service unavailable: ${title}`, attempt: 3, of: 10, inMs: 3_000, seq: 2, at: 0, repo: '' });
  const login = reduce(initial('front'), { type: 'login.lapsed', candidate: 'local:model', model: title, signIn: null, alternative: null, seq: 1, at: 0, repo: '' });
  const table: Screen = { ...initial('front'), lines: [{ kind: 'reply', turnId: 't5', text: `| Task |\n| --- |\n| ${title} |`, done: true, seq: 1 }] };
  const titledReply: Screen = { ...initial('front'), lines: [{ kind: 'reply', turnId: 't6', text: '#2085 is paused.', done: true, seq: 1 }] };
  const wideTable: Screen = { ...initial('front'), lines: [{ kind: 'reply', turnId: 't7', text: `| First | Second | Third | Fourth | Fifth | Sixth | Seventh | Eighth |\n|---|---|---|---|---|---|---|---|\n| ${title} | two | three | four | five | six | seven | eight |`, done: true, seq: 1 }] };

  it('fits long live and completed calls and folded lookups to the resized pane', () => {
    const arg = 'the complete retry and recovery behavior in every client including wide text 界面 and a final sentinel';
    const call = { kind: 'call', callId: 'c1', name: 'shell', arg, doing: 'running', turnId: 'resize', at: 0, seq: 1 } as const;
    const live: Screen = { ...initial('front'), busy: true, turn: 'resize', lines: [call] };
    const done: Screen = { ...live, lines: [call, { kind: 'result', callId: 'c1', fact: 'finished', ms: 1400, at: 1400, seq: 2 }] };
    const lookup: Screen = { ...live, lines: [{ ...call, look: true }] };
    const defaults = frameInput().ui;
    const ui = { ...defaults, motion: true, cockpit: { ...defaults.cockpit, front: true } };
    // A call's row is its own words; what it was given waits behind a press on it.
    const given = { 'front:given:1': true };
    const shut = { kind: 'call', id: 'given:1', open: false } as const;
    const opened = { ...shut, open: true } as const;
    const cases = [
      { state: 'live', screen: live, folds: {}, hit: shut, sees: '▸' },
      { state: 'completed', screen: done, folds: {}, hit: shut, sees: '▸' },
      { state: 'live-open', screen: live, folds: given, hit: opened, sees: 'sentinel' },
      { state: 'completed-open', screen: done, folds: given, hit: opened, sees: 'sentinel' },
      { state: 'lookup-folded', screen: lookup, folds: {}, hit: { kind: 'call', id: 'look:c1', open: false, next: true }, sees: 'Running' },
      { state: 'lookup-open', screen: lookup, folds: { 'front:look:c1': true, ...given }, hit: { kind: 'call', id: 'look:c1', open: true, next: false }, sees: 'sentinel' },
    ] as const;
    for (const columns of [80, 120, 200]) {
      const rows = columns === 80 ? 24 : 40;
      const width = talkCols(dockFieldOf({ columns, rows, ui }));
      for (const { state, screen, folds, hit, sees } of cases) {
        const at = `${state} at ${String(columns)}`;
        const talk = transcriptRows(screen, width, [], { look, now: 0, alive: true, folds });
        const words = talk.map((r) => r.cells.map((cell) => cell.text).join(''));
        expect(words.filter((s) => widthOf(s) > width), at).toEqual([]);
        expect(talk.find((r) => r.hit?.kind === 'call')?.hit, at).toEqual(hit);
        // The argument is drawn whole only where its fold is open.
        expect(words.join(' ').replace(/\s+/gu, ' ').includes(arg), at).toBe(sees === 'sentinel');
        const drawn = renderGrid(compose(planFrame(frameInput({ ui, size: { columns, rows }, look, talk })), { cols: columns, rows, ground: '' }));
        expect(drawn.join('\n'), at).toContain(sees);
      }
    }
  });

  const tableDetails = (talk: readonly Row[], words: readonly string[]) => {
    const divider = words.findIndex((s) => s.startsWith('─'));
    if (divider < 0) {
      expect(words.join(' ').replace(/\s+/gu, ' ')).toContain(`First: ${title}`);
      expect(words.join(' ')).toContain('Eighth: eight');
    } else {
      const firstWidth = words[divider]?.split('  ')[0]?.length ?? 0;
      const body = talk.slice(divider + 1).filter((r) => r.cells.some((cell) => cell.ink === 't2')).map((r) => r.cells.map((cell) => cell.text).join(''));
      expect(body.map((s) => s.slice(2, 2 + firstWidth).trim()).filter((s) => s !== '').join(' ')).toBe(title);
      expect(body.join(' ')).toContain('eight');
    }
  };

  const details = (state: string, talk: readonly Row[], o: { readonly width: number; readonly words: readonly string[] }) => {
    switch (state) {
      case 'asking':
        expect(o.words.find((s) => /^─+$/u.test(s))?.length).toBe(o.width - 2);
        break;
      case 'code-caption':
        expect(talk.find((r) => r.hit?.kind === 'copy')?.hit).toEqual({ kind: 'copy', text: 'const result = true;' });
        break;
      case 'compiled':
        expect(o.words.slice(o.words.findIndex((s) => s.includes('done when')), -1).every((s) => s.startsWith('│'))).toBe(true);
        break;
      case 'titled-reply':
        expect(talk.find((r) => r.cells.some((cell) => cell.text.includes('#2085')))?.hit).toMatchObject({ kind: 'task', id: '2085' });
        break;
      case 'wide-table':
        tableDetails(talk, o.words);
        break;
      default:
        break;
    }
  };

  const cases = [
    ['failure', news(failure), [], failure],
    ['feed', feed, [], `${title}: paused for an update`],
    ['asking', news('The task is paused.'), offer, 'Resume #2085?'],
    ['reply', reply, [], title],
    ['memory', memo, [], title],
    ['compiled', compiled, [], title],
    ['compiled-card', compiledCard, [], title],
    ['long-asking', news('The task is paused.'), [{ key: 'r', label: `Resume ${title}?`, line: '/resume 2085' }], `Resume #2085 ${title}?`],
    ['code-caption', code, [], language],
    ['retry', retry, [], `Service unavailable: ${title} · retrying in 3s · attempt 3/10`],
    ['login', login, [], `${title} is not signed in`],
    ['table', table, [], title],
    ['titled-reply', titledReply, [], '#2085 is paused.'],
    ['wide-table', wideTable, [], title],
  ] as const;
  it('rewraps every state in the drawn 80-, 120- and 200-column frames', () => {
    const frames = Object.fromEntries(cases.flatMap(([state, screen, chips, wanted]) => [80, 120, 200].map((columns) => ({ state, screen, chips, wanted, columns }))).map(({ state, screen, chips, wanted, columns }) => {
      const base = frameInput();
      const rows = 40;
      const ui = { ...base.ui, motion: true, cockpit: { ...base.ui.cockpit, front: true } };
      const width = talkCols(dockFieldOf({ columns, rows, ui }));
      const talk = [...transcriptRows(screen, width, [], { look, offer: chips, alive: true, titled: (id) => id === '2085' ? title : '' }), ...(screen.busy || screen.login !== null ? tailRows({ screen, width, now: 0, turnStartedAt: 0, queue: [], welcome: [], look }) : [])];
      const words = talk.map((r) => r.cells.map((cell) => cell.text).join('').trim());
      const said = words.join(' ').replace(/[│╭╰╮╯─━]/gu, '');
      if (state !== 'wide-table') expect(state === 'code-caption' ? said.replace(/\s/gu, '') : said.replace(/\s+/gu, ' ')).toContain(wanted);
      expect(talk.every((r) => r.cells.reduce((n, cell) => n + widthOf(cell.text), 0) <= width)).toBe(true);
      details(state, talk, { width, words });
      const drawn = renderGrid(compose(planFrame(frameInput({ ui, size: { columns, rows }, look, talk })), { cols: columns, rows, ground: '' }));
      expect(drawn.every((line) => widthOf(line) === columns)).toBe(true);
      return [`${state} ${String(columns)}`, drawn.join('\n')];
    }));
    expect(frames).toMatchInlineSnapshot(`
      {
        "asking 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ⏺ The task is paused.                                                                     │ 
                               ││                                                                                           │ 
                               ││   ──────────────────────────────────────────────────────────────────────────────────────  │ 
                               ││   Resume #2085?                                                                           │ 
                               ││                                                                                           │ 
                               ││     1. Resume                                                                             │ 
                               ││     2. Not now   esc                                                                      │ 
                               ││     press a number to choose, twice for 1                                                 │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "asking 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ⏺ The task is paused.                                                                                   ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││   ────────────────────────────────────────────────────────────────────────────────────────────────────  ││                                                                 │
                               ││   Resume #2085?                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││     1. Resume                                                                                           ││                                                                 │
                               ││     2. Not now   esc                                                                                    ││                                                                 │
                               ││     press a number to choose, twice for 1                                                               ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "asking 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││ ⏺ The task is paused.                             │ 
                               ││                                                   │ 
                               ││   ──────────────────────────────────────────────  │ 
                               ││   Resume #2085?                                   │ 
                               ││                                                   │ 
                               ││     1. Resume                                     │ 
                               ││     2. Not now   esc                              │ 
                               ││     press a number to choose, twice for 1         │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "code-caption 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ⏺ typescripttypescripttypescripttypescripttypescripttypescripttypescripttypescripttypesc  │ 
                               ││   ripttypescripttypescripttypescripttypescripttypescripttypescripttypescripttypescriptty  │ 
                               ││   pescripttypescripttypescript                                                            │ 
                               ││        1  const result = true;                                                            │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "code-caption 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ⏺ typescripttypescripttypescripttypescripttypescripttypescripttypescripttypescripttypescripttypescript  ││                                                                 │
                               ││   typescripttypescripttypescripttypescripttypescripttypescripttypescripttypescripttypescripttypescript  ││                                                                 │
                               ││        1  const result = true;                                                                          ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "code-caption 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││ ⏺ typescripttypescripttypescripttypescripttypesc  │ 
                               ││   ripttypescripttypescripttypescripttypescriptty  │ 
                               ││   pescripttypescripttypescripttypescripttypescri  │ 
                               ││   pttypescripttypescripttypescripttypescripttype  │ 
                               ││   scripttypescript                                │ 
                               ││        1  const result = true;                    │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "compiled 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││  ├  ⏺ Filed as #2085                                                           implement  │ 
                               ││  │    held to     Research and design only; attend to the complete retry and recovery     │ 
                               ││  │                behavior in every client                                                │ 
                               ││  │    done when   Research and design only; attend to the complete retry and recovery     │ 
                               ││  │                behavior in every client                                                │ 
                               ││  ╰                                                                                        │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "compiled 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││  ├  ⏺ Filed as #2085                                                                         implement  ││                                                                 │
                               ││  │    held to     Research and design only; attend to the complete retry and recovery behavior in       ││                                                                 │
                               ││  │                every client                                                                          ││                                                                 │
                               ││  │    done when   Research and design only; attend to the complete retry and recovery behavior in       ││                                                                 │
                               ││  │                every client                                                                          ││                                                                 │
                               ││  ╰                                                                                                      ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "compiled 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││  ├  ⏺ Filed as #2085                   implement  │ 
                               ││  │    held to     Research and design only;       │ 
                               ││  │                attend to the complete retry    │ 
                               ││  │                and recovery behavior in every  │ 
                               ││  │                client                          │ 
                               ││  │    done when   Research and design only;       │ 
                               ││  │                attend to the complete retry    │ 
                               ││  │                and recovery behavior in every  │ 
                               ││  │                client                          │ 
                               ││  ╰                                                │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "compiled-card 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ╭────────────────────────────────────────────────────────────────────────────── filed ─╮  │ 
                               ││ │ ⏺ #2085 Research and design only; attend to the complete retry and recovery behavior │  │ 
                               ││ │         in every client                                                              │  │ 
                               ││ │      +1 earlier ▸                                                                    │  │ 
                               ││ │      held to · Research and design only; attend to the complete retry and recovery   │  │ 
                               ││ │      behavior in every client                                                        │  │ 
                               ││ │      filed                                                                           │  │ 
                               ││ ╰──────────────────────────────────────────────────────────────────────────────────────╯  │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "compiled-card 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ╭──────────────────────────────────────────────────────────────────────────────────────────── filed ─╮  ││                                                                 │
                               ││ │ ⏺ #2085 Research and design only; attend to the complete retry and recovery behavior in every      │  ││                                                                 │
                               ││ │         client                                                                                     │  ││                                                                 │
                               ││ │      +1 earlier ▸                                                                                  │  ││                                                                 │
                               ││ │      held to · Research and design only; attend to the complete retry and recovery behavior in     │  ││                                                                 │
                               ││ │      every client                                                                                  │  ││                                                                 │
                               ││ │      filed                                                                                         │  ││                                                                 │
                               ││ ╰────────────────────────────────────────────────────────────────────────────────────────────────────╯  ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "compiled-card 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││ ╭────────────────────────────────────── filed ─╮  │ 
                               ││ │ ⏺ #2085 Research and design only; attend to  │  │ 
                               ││ │         the complete retry and recovery      │  │ 
                               ││ │         behavior in every client             │  │ 
                               ││ │      +1 earlier ▸                            │  │ 
                               ││ │      held to · Research and design only;     │  │ 
                               ││ │      attend to the complete retry and        │  │ 
                               ││ │      recovery behavior in every client       │  │ 
                               ││ │      filed                                   │  │ 
                               ││ ╰──────────────────────────────────────────────╯  │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "failure 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ✕ goal g165 failed — the goal branch fails its own checks: test ✗ (FAIL                   │ 
                               ││   src/harness/front-wake.test.ts > the goal news > names a waiting goal ·                 │ 
                               ││   AssertionError: expected 'g11 waits on #166' to be 'goal g11 waits on #166')            │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "failure 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ✕ goal g165 failed — the goal branch fails its own checks: test ✗ (FAIL src/harness/front-wake.test.ts  ││                                                                 │
                               ││   > the goal news > names a waiting goal · AssertionError: expected 'g11 waits on #166' to be 'goal     ││                                                                 │
                               ││   g11 waits on #166')                                                                                   ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "failure 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││ ✕ goal g165 failed — the goal branch fails its    │ 
                               ││   own checks: test ✗ (FAIL                        │ 
                               ││   src/harness/front-wake.test.ts > the goal news  │ 
                               ││   > names a waiting goal · AssertionError:        │ 
                               ││   expected 'g11 waits on #166' to be 'goal g11    │ 
                               ││   waits on #166')                                 │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "feed 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ╭───────────────────────────────────────────────────────────────────────────── paused ─╮  │ 
                               ││ │ ⏺ Research and design only; attend to the complete retry and recovery behavior in    │  │ 
                               ││ │   every client: paused for an update                                                 │  │ 
                               ││ ╰──────────────────────────────────────────────────────────────────────────────────────╯  │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "feed 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ╭─────────────────────────────────────────────────────────────────────────────────────────── paused ─╮  ││                                                                 │
                               ││ │ ⏺ Research and design only; attend to the complete retry and recovery behavior in every client:    │  ││                                                                 │
                               ││ │   paused for an update                                                                             │  ││                                                                 │
                               ││ ╰────────────────────────────────────────────────────────────────────────────────────────────────────╯  ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "feed 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││ ╭───────────────────────────────────── paused ─╮  │ 
                               ││ │ ⏺ Research and design only; attend to the    │  │ 
                               ││ │   complete retry and recovery behavior in    │  │ 
                               ││ │   every client: paused for an update         │  │ 
                               ││ ╰──────────────────────────────────────────────╯  │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "login 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││  ┃  sign in needed                                                                        │ 
                               ││     Research and design only; attend to the complete retry and recovery behavior in       │ 
                               ││     every client is not signed in                                                         │ 
                               ││     l  sign in now  sign in with its CLI, then /use it again                              │ 
                               ││     n  not now                                                                            │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "login 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││  ┃  sign in needed                                                                                      ││                                                                 │
                               ││     Research and design only; attend to the complete retry and recovery behavior in every client is     ││                                                                 │
                               ││     not signed in                                                                                       ││                                                                 │
                               ││     l  sign in now  sign in with its CLI, then /use it again                                            ││                                                                 │
                               ││     n  not now                                                                                          ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "login 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││  ┃  sign in needed                                │ 
                               ││     Research and design only; attend to the       │ 
                               ││     complete retry and recovery behavior in       │ 
                               ││     every client is not signed in                 │ 
                               ││     l  sign in now  sign in with its CLI, then    │ 
                               ││     /use it again                                 │ 
                               ││     n  not now                                    │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "long-asking 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ⏺ The task is paused.                                                                     │ 
                               ││                                                                                           │ 
                               ││   ──────────────────────────────────────────────────────────────────────────────────────  │ 
                               ││   Resume #2085 Research and design only; attend to the complete retry and recovery        │ 
                               ││   behavior in every client?                                                               │ 
                               ││                                                                                           │ 
                               ││     1. Resume Research and design only; attend to the complete retry and recovery         │ 
                               ││        behavior in every client                                                           │ 
                               ││     2. Not now                                                                       esc  │ 
                               ││     press a number to choose, twice for 1                                                 │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "long-asking 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ⏺ The task is paused.                                                                                   ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││   ────────────────────────────────────────────────────────────────────────────────────────────────────  ││                                                                 │
                               ││   Resume #2085 Research and design only; attend to the complete retry and recovery behavior in every    ││                                                                 │
                               ││   client?                                                                                               ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││     1. Resume Research and design only; attend to the complete retry and recovery behavior in           ││                                                                 │
                               ││        every client                                                                                     ││                                                                 │
                               ││     2. Not now                                                                                     esc  ││                                                                 │
                               ││     press a number to choose, twice for 1                                                               ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "long-asking 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││ ⏺ The task is paused.                             │ 
                               ││                                                   │ 
                               ││   ──────────────────────────────────────────────  │ 
                               ││   Resume #2085 Research and design only; attend   │ 
                               ││   to the complete retry and recovery behavior in  │ 
                               ││   every client?                                   │ 
                               ││                                                   │ 
                               ││     1. Resume Research and design only;           │ 
                               ││        attend to the complete retry and           │ 
                               ││        recovery behavior in every client          │ 
                               ││     2. Not now                               esc  │ 
                               ││     press a number to choose, twice for 1         │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "memory 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ # Research and design only; attend to the complete retry and recovery behavior in every   │ 
                               ││   client                                                                                  │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "memory 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ # Research and design only; attend to the complete retry and recovery behavior in every client          ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "memory 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││ # Research and design only; attend to the         │ 
                               ││   complete retry and recovery behavior in every   │ 
                               ││   client                                          │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "reply 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ⏺ ▍Research and design only; attend to the complete retry and recovery behavior in every  │ 
                               ││   client                                                                                  │ 
                               ││                                                                                           │ 
                               ││   Research and design only; attend to the complete retry and recovery behavior in every   │ 
                               ││   client Research and design only; attend to the complete retry and recovery behavior in  │ 
                               ││   every client                                                                            │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "reply 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ⏺ ▍Research and design only; attend to the complete retry and recovery behavior in every client         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││   Research and design only; attend to the complete retry and recovery behavior in every client          ││                                                                 │
                               ││   Research and design only; attend to the complete retry and recovery behavior in every client          ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "reply 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││ ⏺ ▍Research and design only; attend to the        │ 
                               ││   complete retry and recovery behavior in every   │ 
                               ││   client                                          │ 
                               ││                                                   │ 
                               ││   Research and design only; attend to the         │ 
                               ││   complete retry and recovery behavior in every   │ 
                               ││   client Research and design only; attend to the  │ 
                               ││   complete retry and recovery behavior in every   │ 
                               ││   client                                          │ 
                               ││   9 lines — scroll up for the start               │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "retry 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ❯ hello                                                                                   │ 
                               ││                                                                                           │ 
                               ││ ✳ Thinking… (0s)                                                                          │ 
                               ││   ⎿  Service unavailable: Research and design only; attend to the complete retry and      │ 
                               ││      recovery behavior in every client · retrying in 3s · attempt 3/10                    │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "retry 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ❯ hello                                                                                                 ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ✳ Thinking… (0s)                                                                                        ││                                                                 │
                               ││   ⎿  Service unavailable: Research and design only; attend to the complete retry and recovery behavior  ││                                                                 │
                               ││      in every client · retrying in 3s · attempt 3/10                                                    ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "retry 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││ ❯ hello                                           │ 
                               ││                                                   │ 
                               ││ ✳ Thinking… (0s)                                  │ 
                               ││   ⎿  Service unavailable: Research and design     │ 
                               ││      only; attend to the complete retry and       │ 
                               ││      recovery behavior in every client ·          │ 
                               ││      retrying in 3s · attempt 3/10                │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "table 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ⏺ Task                                                                                    │ 
                               ││   ──────────────────────────────────────────────────────────────────────────────────────  │ 
                               ││   Research and design only; attend to the complete retry and recovery behavior in every   │ 
                               ││   client                                                                                  │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "table 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ⏺ Task                                                                                                  ││                                                                 │
                               ││   ────────────────────────────────────────────────────────────────────────────────────────────          ││                                                                 │
                               ││   Research and design only; attend to the complete retry and recovery behavior in every client          ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "table 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││ ⏺ Task                                            │ 
                               ││   ──────────────────────────────────────────────  │ 
                               ││   Research and design only; attend to the         │ 
                               ││   complete retry and recovery behavior in every   │ 
                               ││   client                                          │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "titled-reply 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ⏺ #2085 is paused.                                                                        │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "titled-reply 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ⏺ #2085 is paused.                                                                                      ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "titled-reply 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││ ⏺ #2085 is paused.                                │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
        "wide-table 120": " repos              + new│  briefy      1     +                                                               ▸ agents  
                               │┌ p-map ────────────────────────────────────────────────────────────────────────────────────┐ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ┃│                                                                                           │ 
                               ┃│                                                                                           │ 
      ─────────────────────────┃│                                                                                           │ 
       workers           All ▾ ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││ ⏺ First                             Second  Third  Fourth  Fifth  Sixth  Seventh  Eighth  │ 
                               ││   ────────────────────────────────  ──────  ─────  ──────  ─────  ─────  ───────  ──────  │ 
                               ││   Research and design only; attend  two     three  four    five   six    seven    eight   │ 
                               ││   to the complete retry and                                                               │ 
                               ││   recovery behavior in every                                                              │ 
                               ││   client                                                                                  │ 
                               ││                                                                                           │ 
                               ││                                                                                           │ 
                               ││╭─────────────────────────────────────────────────────────────────────────────────────────╮│ 
                               │││❯                                                                                        ││ 
                               ││╰─────────────────────────────────────────────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map                                                     front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────────────────────────────────────────────┘«",
        "wide-table 200": " repos              + new│  briefy      1     +                                                                                                                                               ▸ agents  
                               │┌ p-map ──────────────────────────────────────────────────────────────────────────────────────────────────┐┌ Board   Changes   Review   Checks ──────────────────────────────┐
                               ││                                                                                                         ││ ─────                                                           │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Needs you  0                                                  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   Working  0                                                    │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││   No tasks yet                                                  │
                               ││                                                                                                         ││   Tell Briefy in the chat what to build; each task shows here.  │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
                               ┃│                                                                                                         ││                                                                 │
      ─────────────────────────┃│                                                                                                         ││                                                                 │
       workers           All ▾ ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││ ⏺ First                                           Second  Third  Fourth  Fifth  Sixth  Seventh  Eighth  ││                                                                 │
                               ││   ──────────────────────────────────────────────  ──────  ─────  ──────  ─────  ─────  ───────  ──────  ││                                                                 │
                               ││   Research and design only; attend to the         two     three  four    five   six    seven    eight   ││                                                                 │
                               ││   complete retry and recovery behavior in every                                                         ││                                                                 │
                               ││   client                                                                                                ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││                                                                                                         ││                                                                 │
                               ││╭───────────────────────────────────────────────────────────────────────────────────────────────────────╮││                                                                 │
                               │││❯                                                                                                      │││                                                                 │
                               ││╰───────────────────────────────────────────────────────────────────────────────────────────────────────╯││                                                                 │
                               ││ ▸ auto-edits · shift+tab  p-map                                                                   front ││ tab moves the keys here                                         │
       ≡ settings      ✕ exit «│└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘└────────────────────────────────────────────────────────────────»┘",
        "wide-table 80": " repos              + new│  briefy      1     +                       ▸ agents  
                               │┌ p-map ────────────────────────────────────────────┐ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ┃│                                                   │ 
                               ┃│                                                   │ 
      ─────────────────────────┃│                                                   │ 
       workers           All ▾ ││                                                   │ 
                               ││ ⏺ First: Research and design only; attend to the  │ 
                               ││   complete retry and recovery behavior in every   │ 
                               ││   client                                          │ 
                               ││   Second: two                                     │ 
                               ││   Third: three                                    │ 
                               ││   Fourth: four                                    │ 
                               ││   Fifth: five                                     │ 
                               ││   Sixth: six                                      │ 
                               ││   Seventh: seven                                  │ 
                               ││   Eighth: eight                                   │ 
                               ││   10 lines — scroll up for the start              │ 
                               ││                                                   │ 
                               ││                                                   │ 
                               ││╭─────────────────────────────────────────────────╮│ 
                               │││❯                                                ││ 
                               ││╰─────────────────────────────────────────────────╯│ 
                               ││ ▸ auto-edits · shift+tab  p-map             front │ 
       ≡ settings      ✕ exit «│└───────────────────────────────────────────────────┘«",
      }
    `);
  });

  it('uses the whole pane for prose and preserves a decision’s long words and plain chips', () => {
    const wide = text(transcriptLines(reply, 200, [], { look }));
    expect(wide).toContain(`  ${title} ${title}`);
    const label = `Resume ${title}?`;
    const decision = text(transcriptLines(news('Paused.'), 40, [], { look, offer: [{ key: 'r', label, line: '/resume 2085' }] })).join(' ').replace(/\s+/gu, ' ');
    expect(decision).toContain(`Resume #2085 ${title}?`);
    // Not stepped onto: no `→`, no letter that would only be typed, and the card says how to reach it.
    expect(decision).toContain(` 1. Resume ${title} 2. Not now esc`);
    expect(decision).not.toContain('→');
    expect(decision).toContain('press a number to choose');
    const plain = text(transcriptLines(news('Paused.'), 40, [], { look, offer: [{ key: 'd', label: title, line: '/report 2085' }] })).join(' ').replace(/\s+/gu, ' ');
    expect(plain).toContain(`${title} ↓ to choose`);
  });
});

describe('the conversation on the screens layer', () => {
  // Another agent's `briefy say` lines are not drawn as the user's own.
  it('draws a line another sender sent on its name, never on your caret', () => {
    const s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'finish task #1911 on its branch', from: 'briefy say', seq: 1, at: 0, repo: '' });
    const rows = text(transcriptLines(s, 28, [], { look: { depth: 'truecolor', theme: 'clay' } })).map((r) => r.trimEnd());
    expect(rows.slice(0, 3)).toEqual(['› finish task #1911 on its', '  branch', '  sent from the command line']);
  });
  it('draws your turn as the reference CLI does: `❯`, the words near-white, the whole row on a faint ground', () => {
    const at = new Date(2026, 7, 30, 14, 2).getTime();
    const s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why does the upload route bypass the limiter?', seq: 1, at, repo: '' });
    const lines = transcriptLines(s, 80, [], { look: { depth: 'truecolor', theme: 'clay' } });
    const rows = text(lines);
    // One row, from column nought: no block, no side, no clock, and no border either.
    expect(rows[0]).toBe('❯ why does the upload route bypass the limiter?');
    expect(rows.join('\n')).not.toContain('╭');
    expect(rows.join('\n')).not.toMatch(/\d{2}:\d{2}/u);
    // The ground is one shade above the canvas and reaches the row's end; the glyph is the structure step on it,
    // the words the bright step without its weight: the reference's own user line.
    expect(lines[0]?.[0]).toMatchObject({ text: '❯ ', color: '#545a57', bg: '#1f1e2e' });
    expect(lines[0]?.[1]).toMatchObject({ color: '#ebf9f2', bg: '#1f1e2e' });
    expect(lines[0]?.[1]?.bold).not.toBe(true);
    expect(lines[0]?.every((span) => span.bg === '#1f1e2e')).toBe(true);
    expect(lines[0]?.reduce((n, span) => n + span.text.length, 0)).toBe(80);
  });

  // Task row 117: a failure is drawn on its glass — what failed as the title beside the one red mark, why under it.
  it('draws a failed turn on the failure’s glass, its one red mark beside what failed', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.error', turnId: 't1', message: 'Failed to authenticate: the session expired', seq: 2, at: 0, repo: '' });
    const lines = transcriptLines(s, 80, [], { look: { depth: 'truecolor', theme: 'clay' } });
    const said = lines.map((l) => l.map((span) => span.text).join(''));
    const title = lines.find((l) => l.some((span) => span.text === '✕'));
    expect(title?.map((span) => span.text).join('')).toContain('Failed to authenticate');
    expect(said.some((t) => t.includes('The session expired.'))).toBe(true);
    expect(said.join('\n')).not.toContain('error: ');
    expect(title?.find((span) => span.text === '✕')?.color).toBe('#ff6b6b');
    // The body keeps the pane's ground (2026-12-11, `fault-card.ts`): a blush fill of its own left a seam inside the line.
    expect(title?.some((span) => span.bg === '#251a24')).toBe(false);
  });

  it('draws the login card with its three keys, and the vendor command it will run', () => {
    const s = reduce(initial('x'), { type: 'login.lapsed', candidate: 'plan-a:model-a', model: 'model-a', signIn: { command: 'vendor', args: ['login'] }, alternative: { id: 'plan-b:model-b', model: 'model-b' }, seq: 1, at: 0, repo: '' });
    const rows = text(tailLines({ screen: s, width: 100, now: 0, turnStartedAt: null, queue: [], welcome: [], look: { depth: 'truecolor', theme: 'clay' } }));
    expect(rows.join('\n')).toContain('sign in needed');
    expect(rows.join('\n')).toContain('model-a is not signed in');
    expect(rows.join('\n')).toContain('l  sign in now  runs `vendor login` here');
    expect(rows.join('\n')).toContain('u  use model-b instead');
    expect(rows.join('\n')).toContain('n  not now');
    // Signed in again: the card goes with the front's own word.
    const back = reduce(s, { type: 'front.selected', candidate: 'plan-a:model-a', reason: 'signed in again', seq: 2, at: 0, repo: '' });
    expect(back.login).toBeNull();
  });

  it('says a key of yours was refused, and pastes a new one — no sign-in mends a key (2026-10-14)', () => {
    const s = reduce(initial('x'), { type: 'login.lapsed', candidate: 'vendor-api:model-k', model: 'model-k', signIn: null, alternative: { id: 'plan-b:model-b', model: 'model-b' }, key: { name: 'Vendor API key', word: 'vendor' }, seq: 1, at: 0, repo: '' });
    const rows = text(tailLines({ screen: s, width: 100, now: 0, turnStartedAt: null, queue: [], welcome: [], look: { depth: 'truecolor', theme: 'clay' } })).join('\n');
    expect(rows).toContain('API key refused');
    expect(rows).toContain('your Vendor API key was refused — your line did not reach it');
    expect(rows).toContain('l  paste a new key  runs /key vendor here, then send your line again');
    expect(rows).not.toContain('sign in');
    expect(rows).not.toContain('not signed in');
  });
});

describe('the flow map (UITodo C)', () => {
  const at = 0;
  /** The transcript at eighty columns, as rows of text: what every case in here reads. */
  const drawn = (screen: Parameters<typeof transcriptLines>[0]): string[] => text(transcriptLines(screen, 80, [], { look: { depth: 'truecolor', theme: 'clay' } }));
  const turn = (input: string, seq = 1): Parameters<typeof reduce>[1] => ({ type: 'turn.started', turnId: 't1', kind: 'task', input, seq, at, repo: '' });
  const created = (taskId: string, seq: number): Parameters<typeof reduce>[1] => ({ type: 'task.created', taskId, brief: 'add a health endpoint', compiled: { task: 'add a health endpoint', constraints: ['keep the routes'], doneWhen: ['GET /health → 200'], mode: 'run' }, seq, at, repo: '' });
  const started = (taskId: string, seq: number): Parameters<typeof reduce>[1] => ({ type: 'task.started', taskId, workerId: 'w1', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq, at, repo: '' });

  /** A task line filed and compiled: the two events every task-turn case opens with. */
  const filed = (): ReturnType<typeof reduce> => reduce(reduce(initial('x'), turn('add a health endpoint')), created('1', 2));

  it('hangs a task turn\'s block off its own spine, and folds it into the task\'s card once the task starts', () => {
    let s = filed();
    const before = drawn(s);
    // The block hangs off the line it compiled from: no blank row between the two, where every other block has one.
    expect(before[0]).toBe('❯ add a health endpoint');
    expect(before[1]).toMatch(/^ ├  ⏺ Filed as #1\s+run$/u);
    expect(before.at(-1)).toBe(' ╰');
    expect(before.slice(2, -1)).toEqual([' │    held to     keep the routes', ' │    done when   GET /health → 200']);
    s = reduce(s, started('1', 3));
    const rows = drawn(s);
    // Started, the task is one card (the glass chat, 2026-10-14): a block of its own after your line, its state on the
    // frame's top edge, its row inside, and what the compiled block said — what done means, its limits — as its facts.
    expect(rows.slice(0, 2)).toEqual(['❯ add a health endpoint', '']);
    expect(rows[2]).toMatch(/^╭─+ starting ─╮$/u);
    expect(rows[3]).toMatch(/^│ ⏺ #1 +add a health endpoint +│$/u);
    expect(rows.slice(4, -1)).toEqual([expect.stringMatching(/^│ {6}done when · GET \/health → 200 +│$/u), expect.stringMatching(/^│ {6}held to · keep the routes +│$/u)]);
    expect(rows.at(-1)).toMatch(/^╰━+─+╯$/u);
    expect(rows.join('\n')).not.toContain('#1 started');
  });

  it('says only what there is to say of a filed task: the line as filed where it was rewritten, no empty rows', () => {
    const filedAs = (task: string, doneWhen: string[]): string[] => drawn(reduce(reduce(initial('x'), turn('add a health endpoint')), { type: 'task.created', taskId: '12', brief: task, compiled: { task, constraints: [], doneWhen, mode: 'implement' }, seq: 2, at, repo: '' })).slice(1);
    const head: unknown = expect.stringMatching(/^ ├  ⏺ Filed as #12\s+implement$/u);
    expect(filedAs('add a health endpoint', [])).toEqual([head, ' ╰']);
    expect(filedAs('Add GET /health to the server', ['npm test passes', 'the route answers 200'])).toEqual([head, ' │    task        Add GET /health to the server', ' │    done when   npm test passes', ' │                the route answers 200', ' ╰']);
  });

  it('stops the handed-over row at the task’s number where its block stands, and keeps every word where none does', () => {
    const limit = 'keep the public API of #7 as it is';
    const answer = `→ implement #12 · constraints: ${limit} · done when: npm test passes · /kill 12 stops it`;
    const called = reduce(reduce(initial('x'), turn('add a health endpoint')), { type: 'tool.called', turnId: 't1', callId: 'd1', name: 'delegate', input: { task: 'add a health endpoint' }, seq: 2, at, repo: '' });
    const answered = (s: ReturnType<typeof reduce>): string[] => drawn(reduce(s, { type: 'tool.result', turnId: 't1', callId: 'd1', name: 'delegate', output: answer, ms: 5, seq: 4, at, repo: '' }));
    const block = answered(reduce(called, { type: 'task.created', taskId: '12', brief: 'add a health endpoint', compiled: { task: 'add a health endpoint', constraints: [limit], doneWhen: ['npm test passes'], mode: 'implement' }, seq: 3, at, repo: '' }));
    expect(block.find((r) => r.includes('→'))?.trim()).toBe('⎿  → implement #12');
    expect(block.filter((r) => r.includes(limit))).toEqual([` │    held to     ${limit}`]);
    const none = answered(reduce(called, { type: 'task.created', taskId: '12', brief: 'add a health endpoint', compiled: null, seq: 3, at, repo: '' }));
    expect(none.join(' ').replace(/\s+/gu, ' ')).toContain('→ implement #12 · constraints: keep the public API');
  });

  // A failed task is no clipped pair, `#7 failed · The checks failed…`. It is its failure's glass card, in the words
  // the corner says and the composer's fix reads.
  it('draws a failed task as its failure’s card, in the corner’s words, the step you type in the accent', () => {
    const failed = { type: 'task.failed', taskId: '1', message: `verifier: npm test failed — ${'expected 200, got 404 '.repeat(5)}`, seq: 4, at, repo: '' } as const;
    const s = reduce(reduce(filed(), started('1', 3)), failed);
    const look = { depth: 'truecolor', theme: 'clay' } as const;
    const rows = drawn(s);
    expect(rows.find((r) => r.includes('✕'))).toMatch(/^│ {2}✕ {2}#1 failed +│$/u);
    // Why is whole, past the 72 columns the pair was cut to, and the frame and the `⎿` pair are gone.
    const words = rows.map((r) => r.replace(/^│|│$/gu, '').trim()).join(' ');
    expect(words).toContain(`The work didn’t pass its checks. Npm test failed — ${'expected 200, got 404 '.repeat(5).trim()}.`);
    expect(words).toContain('→ /report 1 says what failed');
    expect(rows.join('\n')).not.toMatch(/[▗▄▖▝▀▘▐▌⎿…]/u);
    expect(rows.filter((r) => /^╭─+╮$/u.test(r))).toHaveLength(1);
    expect(rows.filter((r) => /^╰─+╯$/u.test(r))).toHaveLength(1);
    expect(transcriptLines(s, 80, [], { look }).flat().find((span) => span.text === '/report 1')?.color).toBe('#d97757');
    // The corner says the same words, so the card at the conversation's end takes its place; the composer offers its step.
    const corner = attentionLine(failed);
    expect(corner).toEqual({ text: taskFailed('1', failed.message), note: 'fail' });
    expect(unsaid([{ text: corner?.text ?? '', note: 'fail' }], transcriptRows(s, 80, [], { look }).map((r) => r.cells))).toEqual([]);
    expect(taskGuess(failed, 't1')?.line).toBe('/report 1');
  });

  // The review of task #331: a finish's questions were joined with ` · ` and cut at 72, so only the first was seen.
  it('draws a finish as its headline and each open question on rows of its own, whole at 80 columns', () => {
    const long = 'Should a cancelled upload be retried on the next launch, or dropped with a note in the log for the user?';
    const s = reduce(reduce(filed(), started('1', 3)), { type: 'task.done', taskId: '1', summary: 'Added a health endpoint in 3f9a2c1d. I read the routes first.', confidence: 1, workerId: 'w1', kept: { facts: 1, decisions: 0 }, branch: 'briefy/task-1', firstDone: false, reviewOf: null, needs: ['Keep the old route?', long], seq: 4, at, repo: '' });
    const rows = drawn(s);
    const flat = rows.map((r) => r.replace(/[│╭╮╰╯─]/gu, ' ').trim()).join(' ').replace(/\s+/gu, ' ');
    expect(flat).toContain('Added a health endpoint.');
    // A note, never "needs you": nothing waits on it (developer drive, 2026-12-10).
    expect([flat.includes('open questions'), flat.includes('needs you')]).toEqual([true, false]);
    expect(rows.filter((r) => r.includes('• ')).length).toBe(2);
    expect(flat).toContain('• Keep the old route?');
    expect(flat).toContain(`• ${long}`);
    expect(flat).not.toMatch(/3f9a2c1d|I read the routes|verified|kept 1 fact/u);
  });

  /** A task whose worker quit with a dozen lines of its own on stderr, failed in the chat — with the fault the Codex
   *  worker's own catch says it in (`workers/codex.ts`), carried on the event as the runner carries it (`legs.ts`). */
  const VENDOR = `Codex Exec exited with code 1: Reading prompt from stdin...\n${Array.from({ length: 12 }, (_, i) => `stderr line ${String(i + 1)}`).join('\n')}`;
  const quitEvent = async (): Promise<Extract<Stamped, { type: 'task.failed' }>> => {
    const thrown = async function* (): AsyncGenerator<ThreadEvent> { await Promise.resolve(); yield* []; throw new Error(VENDOR); };
    const ended: WorkerEvent[] = [];
    for await (const e of workerEvents(thrown())) ended.push(e);
    const [last] = ended;
    if (ended.length !== 1 || last?.type !== 'error' || last.message !== VENDOR) throw new Error('the Codex worker said its quit otherwise');
    return { type: 'task.failed', taskId: '1', message: VENDOR, fault: last.fault, seq: 4, at, repo: '' };
  };
  const quit = async (): Promise<ReturnType<typeof reduce>> => reduce(reduce(filed(), started('1', 3)), await quitEvent());

  // Design task #286, slice 3: what runs past the card's rows folds behind slice 4's `+N ▸`, and the press on it is a
  // call fold's, in the front's own folds — so it opens the card whole, and the same press shuts it again.
  it('folds a failed task’s long output behind `+N ▸`, a press that opens it whole and shuts it again', async () => {
    const s = await quit();
    const id = `fault:${String(s.lines.find((l) => l.kind === 'pair' && l.key === 'done:1')?.seq)}`;
    const look = { depth: 'truecolor', theme: 'clay' } as const;
    const card = (folds: Readonly<Record<string, boolean>>): ReturnType<typeof transcriptRows> => transcriptRows(s, 80, [], { look, folds }).filter((r) => r.hit !== undefined);
    const said = (rows: ReturnType<typeof transcriptRows>): string => rows.map((r) => r.cells.map((cell) => cell.text).join('')).join('\n');
    // The card's title keeps the task it is: its `#1` is the press a reply's `#1` is, which opens the task.
    const task = { kind: 'task', id: '1', span: { from: 6, to: 8 } };
    const shut = card({});
    expect(shut.map((r) => r.hit)).toEqual(shut.map((_, i) => (i === 1 ? task : { kind: 'call', id, open: false })));
    expect([6, 7, 8].map((column) => inSpan(shut[1]?.hit ?? null, column))).toEqual([true, true, false]);
    expect(said(shut)).toMatch(/✕ {2}#1 failed[\s\S]*\+\d+ ▸ ctrl\+o[\s\S]*→ \/resume 1/u);
    expect(said(shut)).not.toContain('stderr line 12');
    const open = card({ [`front:${id}`]: true });
    expect(open.map((r) => r.hit)).toEqual(open.map((_, i) => (i === 1 ? task : { kind: 'call', id, open: true })));
    expect(said(open)).toContain('stderr line 12');
    expect(said(open)).not.toContain('▸');
  });

  // The two sizes: the card in the chat, drawn by the cockpit itself.
  it('draws a failed task in the chat as its card at 120x40, and keeps the corner’s at 80x24 where the chat cannot show it', async () => {
    const s = await quit();
    const look = { depth: 'truecolor', theme: 'clay' } as const;
    const corner = attentionLine(await quitEvent());
    const screen = (columns: number, rows: number): string => {
      const base = frameInput();
      const ui = { ...base.ui, cockpit: { ...base.ui.cockpit, front: true } };
      const talk = transcriptRows(s, talkCols(dockFieldOf({ columns, rows, ui })), [], { look });
      return rowTexts(cockpitScreen(cockpitFrom(frameInput({ ui, size: { columns, rows }, look, talk, extra: { ...base.extra, outcomes: [{ text: corner?.text ?? '', note: 'fail', undo: '', at: 0, ...(corner?.fault === undefined ? {} : { fault: corner.fault }) }] } })))).join('\n');
    };
    const wide = screen(120, 40);
    expect(wide.match(/✕ {2}#1 failed/gu)).toHaveLength(1);
    expect(wide).toMatch(/Codex stopped\. Its program quit with code 1:[\s\S]*stderr line 6[\s\S]*\+6 ▸ ctrl\+o[\s\S]*→ \/resume 1 takes it up again/u);
    // At 80x24 the dock is too short for the card's title, so the corner keeps its own (slice 2's rule).
    const narrow = screen(80, 24);
    expect(narrow).toMatch(/✕ {2}#1 failed[\s\S]*\+\d+ ▸ ctrl\+o[\s\S]*→ \/resume 1/u);
    expect(narrow).toContain('/resume 1');
  });

  it('puts one blank row between blocks and none inside one, and ends a turn that answered on its own line', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why', seq: 1, at, repo: '' });
    s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'read_file', input: { path: 'a.ts' }, seq: 2, at, repo: '' });
    s = reduce(s, { type: 'tool.result', turnId: 't1', callId: 'c1', name: 'read_file', output: '12 lines', ms: 1400, seq: 3, at, repo: '' });
    s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c2', name: 'search', input: { query: 'x' }, seq: 4, at, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'Because.', seq: 5, at, repo: '' });
    const ended = new Date(2026, 8, 16, 11, 35).getTime();
    // Twelve seconds: long enough that the turn ends on a line of its own (`TURN_SAID_MS`).
    s = reduce(s, { type: 'turn.done', turnId: 't1', usage: { input: 900, output: 300, cacheRead: 0, cacheWrite: 0 }, ttftMs: 300, totalMs: 12_200, seq: 6, at: ended, repo: '' });
    s = reduce(s, { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'fix it', seq: 7, at, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't2', text: 'Filed. ', seq: 8, at, repo: '' });
    const rows = drawn(s);
    // The reference CLI's spacing of lines: every block — your line, each call with its result, the reply, the turn's
    // end — has one blank row before it and none inside it. A result is its call's second row. The duration sits beside
    // what it timed, two columns along. The finished turn is the working row settled: the same glyph, its span and
    // the clock, dim — no token count. Briefy's look-ups fold to one dim line, past tense, their time and `▸` at the
    // right; the turn ends on the reference CLI's own words, `✻ Worked for 12s · done 11:35`. A call is said in its own
    // words, what it was given not run on after them — this search, given a `query` its tool does not name
    // (`tools/search.ts` takes a `pattern`), says it searched.
    expect(rows).toEqual([
      '❯ why',
      '',
      expect.stringMatching(/^ {2}Read a\.ts, searched · 2 lookups · 1\.4s ▸$/u),
      '',
      '⏺ Because.',
      '',
      '✻ Worked for 12s · done 11:35',
      '',
      '❯ fix it',
      '',
      '⏺ Filed.▍',
    ]);
    // The look-ups' line is dim, every word of it; Briefy's own mark is the accent, the one warm cell on its line (the
    // glass chat, 2026-10-14); the turn's end is dim.
    const [, , looked, , said, , end] = transcriptLines(s, 80, [], { look: { depth: 'truecolor', theme: 'clay' } });
    expect([looked, end].map((l) => l?.every((span) => span.text.trim() === '' || span.color === '#848c88'))).toEqual([true, true]);
    expect(said?.[0]).toMatchObject({ text: '⏺ ', color: '#d97757' });
  });

  // A refused or failed call is `{ error }` on the wire, and read as any payload it would paint its one key: `⎿ error`.
  // The row says the error's own words, the way a person reads them, in the fail ink.
  it('says a failed call in its own words, in the fail ink, never as the word error', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'init here', seq: 1, at, repo: '' });
    s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'git', input: { args: ['init'] }, seq: 2, at, repo: '' });
    s = reduce(s, { type: 'tool.result', turnId: 't1', callId: 'c1', name: 'git', output: { error: 'Command failed: git init -q /Users/you/f\nfatal: cannot mkdir /Users/you/f/.git: Permission denied\n' }, ms: 40, seq: 3, at, repo: '' });
    s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c2', name: 'search', input: { query: 'x' }, seq: 4, at, repo: '' });
    s = reduce(s, { type: 'tool.result', turnId: 't1', callId: 'c2', name: 'search', output: { error: 'denied by user: search' }, ms: 3, seq: 5, at, repo: '' });
    const rows = drawn(s);
    // Changed on purpose (the design, 2026-10-22): the call in its tense with its time on its own row, its dot red; a
    // look-up that failed says why under its folded line.
    // Walk 7, 2026-11-29: a call that failed is said as not done — `Ran` over its failure read as done.
    expect(rows[2]).toMatch(/^⏺ Could not run git init +40 ms$/u);
    expect(rows[3]).toBe('  ⎿  cannot mkdir /Users/you/f/.git: Permission denied');
    expect(rows[6]).toBe('  ⎿  denied by user: search');
    expect(rows.join('\n')).not.toMatch(/⎿ {2}error/u);
    const inkOf = (row: number, word: string): string | undefined => transcriptLines(s, 80, [], { look: { depth: 'truecolor', theme: 'clay' } })[row]?.find((span) => span.text.includes(word))?.color;
    expect(inkOf(3, 'Permission denied')).toBe('#ff6b6b');
    expect(inkOf(2, '⏺')).toBe('#ff6b6b');
  });

  // The shell's call row is not its input's keys, `⏺ shell command · background`, but the program it ran, and the
  // command behind a press on that row.
  it('draws a shell call as the program it ran, its command one press away', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'caffeinate the session for an hour', seq: 1, at, repo: '' });
    s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'shell', input: { command: 'caffeinate -t 3600', background: true }, seq: 2, at, repo: '' });
    s = reduce(s, { type: 'tool.result', turnId: 't1', callId: 'c1', name: 'shell', output: 'running on, pid 51479: kill 51479 stops it', ms: 30, seq: 3, at, repo: '' });
    expect(drawn(s).slice(2, 4)).toEqual([expect.stringMatching(/^⏺ Started caffeinate ▸ +30 ms$/u), '  ⎿  running on, pid 51479: kill 51479 stops it']);
  });

  it('ends no turn that answered with a block or in the corner: the working row keeps its two rows of air instead', () => {
    const s = reduce(filed(), { type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 900, seq: 3, at, repo: '' });
    expect(s.lines.some((l) => l.kind === 'ended')).toBe(false);
    // The live edge: a turn that ended on its own line spends no air; one that did not keeps A5's two rows.
    const edge = (screen: typeof s): number => tailLines({ screen, width: 80, now: 0, turnStartedAt: null, queue: [], welcome: [], look: { depth: 'truecolor', theme: 'clay' } }).length;
    expect(edge(s)).toBe(2);
    let chat = reduce(initial('x'), { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'why', seq: 1, at, repo: '' });
    chat = reduce(chat, { type: 'turn.delta', turnId: 't2', text: 'Because.', seq: 2, at, repo: '' });
    chat = reduce(chat, { type: 'turn.done', turnId: 't2', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 900, seq: 3, at, repo: '' });
    expect(edge(chat)).toBe(0);
  });

  it('draws a review as one pair, the verdict landing under the row that filed it, and a no-start in red', () => {
    let s = reduce(initial('x'), { type: 'review.priced', taskId: '23', reviewTaskId: '26', ms: 120_000, costUsd: 0, tokens: 305_587, seq: 1, at, repo: '' });
    s = reduce(s, { type: 'task.alert', taskId: '26', kind: 'no-start', detail: "raw-openai → raw-ollama · couldn't start", why: 'exit 127', seq: 2, at, repo: '' });
    s = reduce(s, { type: 'task.reviewed', taskId: '23', reviewTaskId: '26', adapter: 'raw-ollama', blockers: 0, blocking: 0, fixTaskId: '', findings: [{ path: 'a', line: 1, severity: 'nit', claim: 'x' }], seq: 3, at, repo: '' });
    const rows = drawn(s);
    expect(rows).toEqual([expect.stringMatching(/^⏺ review #23 → #26\s+~2 min · ~306k$/u), expect.stringMatching(/^  ⎿  no blockers · 1 note\s+raw-ollama$/u), '', '⏺ #26   raw-openai → raw-ollama', "  ⎿  couldn't start"]);
    const lines = transcriptLines(s, 80, [], { look: { depth: 'truecolor', theme: 'clay' } });
    expect(lines[3]?.find((span) => span.text === '⏺')?.color).toBe('#ff6b6b');
    // The transcript's longer form carries the vendor's own words; the room never does.
    expect(text(transcriptLines(s, 80, [], { look: { depth: 'truecolor', theme: 'clay' }, verbose: true }))[4]).toBe("  ⎿  couldn't start — exit 127");
  });

  it('draws the working row with its elapsed time — no token count, no queue count, no way out — and the queue in its box', () => {
    const s = reduce(initial('x'), turn('add a health endpoint'));
    const busy = { screen: { ...s, tokens: { input: 900, output: 300, cacheRead: 0 } }, width: 80, now: 4000, turnStartedAt: 0, welcome: [], look: { depth: 'truecolor', theme: 'clay' } } as const;
    const rows = text(tailLines({ ...busy, queue: ['also the export route', '!npm run lint'] }));
    // T19 row 6: a goal's estimate against its spend. Changed on purpose (the design, 2026-10-22): the queue is the
    // follow-ups box over the live line, with its own keys, and the way out is the composer's `ctrl+c to stop` — so the
    // live line says neither the queue's count nor `esc to interrupt`.
    expect(rows[1]).toMatch(/^ ┌ follow-ups +↑ edit {3}⏎ send now {3}esc stop *$/u);
    expect(rows[2]?.trimEnd()).toBe(' ○ also the export route');
    expect(rows[3]?.trimEnd()).toBe(' ○ ! npm run lint');
    expect(rows[5]).toMatch(/^[✻✽✶✳✢·] Thinking… \(4s\)$/u);
    expect(text(tailLines({ ...busy, queue: [] }))[1]).toMatch(/^[✻✽✶✳✢·] Thinking… \(4s\)$/u);
    // No line waits, yours or another's: no follow-ups box, nothing drawn for it (front-door E2's empty state).
    expect(text(tailLines({ ...busy, queue: [], waiting: [] }))[1]).toMatch(/^[✻✽✶✳✢·] Thinking… \(4s\)$/u);
    expect(text(tailLines({ ...busy, queue: [], estimate: { tokens: 64_000, spent: 12_000 } }))[1]).toMatch(/^[✻✽✶✳✢·] Thinking… \(4s\)   est 64k · spent 12k$/u);
    // A narrow dock keeps the box's first key and lets the rest go, never a row past its width.
    expect(text(tailLines({ ...busy, width: 30, queue: ['x'] }))[1]).toMatch(/^ ┌ follow-ups +↑ edit *$/u);
    // Front-door E2: on 2026-10-27 13 lines waited behind one chat turn for 26 min, on no screen. Another sender's line
    // waits in the box under yours, with who sent it; no key of yours takes it back, so alone it is drawn with none.
    const theirs = [{ input: 'finish task #1911', from: 'briefy say', since: 0 }, { input: 'what is the status', since: 0 }];
    const both = text(tailLines({ ...busy, queue: ['also the export route'], waiting: theirs }));
    expect(both[2]?.trimEnd()).toBe(' ○ also the export route');
    expect(both[3]?.trimEnd()).toBe(' ○ the command line › finish task #1911');
    expect(both[4]?.trim()).not.toBe('○ what is the status');
    const alone = text(tailLines({ ...busy, queue: [], waiting: theirs }));
    expect(alone[1]?.trimEnd()).toBe(' ┌ follow-ups');
    expect(alone[2]?.trimEnd()).toBe(' ○ the command line › finish task #1911');
    // A line too long for a narrow box says that it was cut, whoever sent it, and stays on its one row.
    const long = 'why is the build red on main since the last merge';
    const narrow = text(tailLines({ ...busy, width: 42, queue: [long, `!${long}`, 'one line\nand another'], waiting: [{ input: long, from: 'briefy say', since: 0 }] }));
    expect(narrow.slice(2, 6).map((r) => r.trimEnd())).toEqual([' ○ why is the build red on main since…', ' ○ ! why is the build red on main since…', ' ○ one line and another', ' ○ the command line › why is the build…']);
    expect(narrow.slice(1, 6).filter((r) => r.length > 42)).toEqual([]);
    // The chat's own card holds the turn: the box says that is what its lines wait on.
    const carded = reduce(s, { type: 'question.asked', questionId: 'q1', text: 'which model answers?', options: ['codex'], seq: 9, at: 9, repo: '' });
    expect(text(tailLines({ ...busy, screen: carded, queue: ['also the export route'] }))[1]).toMatch(/^ ┌ follow-ups, waiting on your card +↑ edit {3}esc stop *$/u);
    // A worker's card takes Enter too, so the box does not offer it.
    const asked = reduce(s, { type: 'question.asked', questionId: 'q2', taskId: '7', text: 'which port?', options: ['80'], seq: 9, at: 9, repo: '' });
    expect(text(tailLines({ ...busy, screen: asked, queue: ['also the export route'] }))[1]).toMatch(/^ ┌ follow-ups +↑ edit {3}esc stop *$/u);
    expect(text(tailLines({ ...busy, screen: carded, width: 30, queue: ['x'] }))[1]?.trimEnd()).toBe(' ┌ follow-ups, waiting on…');
  });

  it('lights the verb with the shimmer while motion is on, and holds it still when it is off (T19 row 1)', () => {
    const s = reduce(initial('x'), turn('add a health endpoint'));
    // A clock two shimmer steps in, so the band is over the word and not past its right edge.
    const busy = { screen: s, width: 80, now: 250, turnStartedAt: 0, queue: [], welcome: [], look: { depth: 'truecolor', theme: 'clay' } } as const;
    const inks = (o: { readonly alive: boolean }): readonly (string | undefined)[] => (tailLines({ ...busy, alive: o.alive })[1] ?? []).filter((span) => 'Thinking…'.includes(span.text.trim()) && span.text.trim() !== '').map((span) => span.color);
    expect(new Set(inks({ alive: true })).size).toBeGreaterThan(1);
    expect(new Set(inks({ alive: false })).size).toBe(1);
  });
});

describe('motion on the conversation (UITodo C1, C5)', () => {
  it('reveals the newest word dim, then body, then bright, then in its own ink — and holds a word still being written', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'say hello ', seq: 2, at: 0, repo: '' });
    // The newest word's ink (task row 81: words arrive whole): on its own span while it differs from the run's,
    // merged back once it does not.
    const inkOfLast = (reveal: number): string | undefined => {
      const lines = transcriptLines(s, 80, [], { look: { depth: 'truecolor', theme: 'clay' }, reveal });
      return lines.flat().find((span) => span.text.replace('▍', '').endsWith('hello'))?.color;
    };
    // A word the stream has not finished is not drawn while the reply is written — never half of it at a row's end;
    // the reply's end draws it.
    const partial = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'wor', seq: 3, at: 0, repo: '' });
    expect(text(transcriptLines(partial, 80, [], { look: { depth: 'truecolor', theme: 'clay' }, reveal: 3 })).some((r) => r.includes('wor'))).toBe(false);
    const ended = reduce(partial, { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 4, at: 0, repo: '' });
    expect(text(transcriptLines(ended, 80, [], { look: { depth: 'truecolor', theme: 'clay' } })).some((r) => r.includes('say hello wor'))).toBe(true);
    expect(inkOfLast(0)).toBe('#848c88');
    expect(inkOfLast(1)).toBe('#b7c2bd');
    expect(inkOfLast(2)).toBe('#ebf9f2');
    // Settled: the last word is not split out at all.
    const settled = transcriptLines(s, 80, [], { look: { depth: 'truecolor', theme: 'clay' } }).find((l) => l.some((span) => span.text.includes('hello')));
    expect(settled?.some((span) => span.text === 'say hello')).toBe(true);
  });

  it('breathes the working star with the clock when alive, and holds it still otherwise', () => {
    const s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'task', input: 'go', seq: 1, at: 0, repo: '' });
    const glyph = (o: { readonly alive: boolean; readonly now: number }): string => text(tailLines({ screen: s, width: 80, now: o.now, turnStartedAt: 0, queue: [], welcome: [], look: { depth: 'truecolor', theme: 'clay' }, alive: o.alive }))[1]?.trim().charAt(0) ?? '';
    expect(glyph({ alive: false, now: 125 })).toBe('✳');
    expect(glyph({ alive: true, now: 0 })).toBe('·');
    expect(glyph({ alive: true, now: 1000 })).toBe('✻');
  });
});

describe('the next move under the latest reply (T19 row 2)', () => {
  const look = { depth: 'truecolor', theme: 'clay' } as const;
  const chips = [{ key: 'y', label: '2 findings. Fix them?', line: 'fix the 2 findings of #23' }, { key: 'd', label: 'Diff', line: '/diff 23' }];
  const answered = (n: number, s = initial('x')): ReturnType<typeof reduce> => {
    let next = reduce(s, { type: 'turn.started', turnId: `t${String(n)}`, kind: 'chat', input: `ask ${String(n)}`, seq: n * 3, at: 0, repo: '' });
    next = reduce(next, { type: 'turn.delta', turnId: `t${String(n)}`, text: `answer ${String(n)}`, seq: n * 3 + 1, at: 0, repo: '' });
    return reduce(next, { type: 'turn.done', turnId: `t${String(n)}`, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: n * 3 + 2, at: 0, repo: '' });
  };
  // An offer that asks is a decision card under the answer — the question bold over a lavender rule, the options
  // numbered with their keys in a column, `Not now` last — and one that asks nothing is a row of chips, its words and
  // its keys, with no `↳` and no brackets.
  it('draws an offer that asks as a decision under the latest reply only, and one that asks nothing as its chips', () => {
    const s = answered(2, answered(1));
    const rows = text(transcriptLines(s, 80, [], { look, offer: chips }));
    const at = rows.indexOf('⏺ answer 2');
    // The line you type on is yours, so an offer wears no `→` until `↓` steps onto it, and says so.
    expect(rows.slice(at, at + 9)).toEqual(['⏺ answer 2', '', `  ${'─'.repeat(78)}`, '  2 findings. Fix them?', '', '    1. Fix them', '    2. Diff', '    3. Not now    esc', '    press a number to choose, twice for 1']);
    const stood = text(transcriptLines(s, 80, [], { look, offer: chips, offerOn: 0 }));
    expect(stood.slice(at + 5, at + 9)).toEqual(['  → 1. Fix them   y', '    2. Diff       d', '    3. Not now    esc', '    press 1 or ↵ to choose · ↑↓ to move']);
    expect(rows.filter((r) => r.includes('Not now'))).toHaveLength(1);
    const merge = [{ key: 'm', label: 'Merge into main?', line: '/merge 23' }, { key: 'd', label: 'Diff', line: '/diff 23' }];
    expect(text(transcriptLines(s, 80, [], { look, offer: merge }))).toContain('  Merge #23 into main?');
    // A merge the project's checks held back says so on the card itself, until it is checked again or lands.
    const red = reduce(s, { type: 'merge.red', taskId: '23', into: 'main', checks: ['test', 'lint'], seq: 90, at: 0, repo: '' });
    const facts = (screen: typeof s): readonly string[] => text(transcriptLines(screen, 80, [], { look, offer: merge })).filter((r) => r.includes('checks '));
    expect(facts(red)).toEqual(['  checks ✕ test, lint red on the merge into main']);
    const again = [{ type: 'task.verified' as const, taskId: '23', passed: true, checks: [] }, { type: 'task.merged' as const, taskId: '23', branch: 'feat/x', files: [], auto: false }];
    for (const over of again) expect(facts(reduce(red, { ...over, seq: 91, at: 0, repo: '' }))).toEqual([]);
    expect(facts(reduce(red, { type: 'task.resumed', taskId: '24', seq: 91, at: 0, repo: '' }))).toHaveLength(1);
    const plain = text(transcriptLines(s, 80, [], { look, offer: [{ key: 'd', label: 'Report', line: '/report 23' }] }));
    expect(plain.at(-1)).toBe('  Report   ↓ to choose');
    expect(text(transcriptLines(s, 80, [], { look, offer: [{ key: 'd', label: 'Report', line: '/report 23' }], offerOn: 0 })).at(-1)).toBe('→ Report d');
    // The dry run's letters run before you step on (`offer.ts offerLettersOf`), so its card draws them, with no `→`.
    expect(text(transcriptLines(s, 80, [], { look, offer: chips, offerLetters: true })).slice(at + 5, at + 9)).toEqual(['    1. Fix them   y', '    2. Diff       d', '    3. Not now    esc', '    press a number to choose, twice for 1']);
  });
  // The design's facts row (2026-10-22: `42 files · +1029 −274 · review ✓ no blockers`): only what was read and said.
  it('says what a decision is about: the change as the diff pane counts it, then the review’s own verdict', () => {
    const merge = [{ key: 'm', label: 'Merge into main?', line: '/merge 23' }];
    const peeks = { '23': { file: 'a.ts', files: 3, lines: ['+x'], totals: { files: 3, added: 40, removed: 2 } } };
    const reviewed = reduce(answered(1), { type: 'task.reviewed', taskId: '23', reviewTaskId: '', adapter: 'one call', blockers: 0, blocking: 0, fixTaskId: '', findings: [], seq: 9, at: 0, repo: '' });
    const facts = (s: ReturnType<typeof reduce>, width: number, p: Readonly<Record<string, Peek>> = peeks): string => {
      const rows = text(transcriptLines(s, width, [], { look, offer: merge, peeks: p }));
      const rest = rows.slice(rows.indexOf('  Merge #23 into main?') + 1);
      return rest.slice(0, rest.indexOf('')).map((s) => s.trim()).join(' ');
    };
    expect(facts(reviewed, 80)).toBe('3 files · +40 −2 · review ✓ no blockers');
    expect(facts(reviewed, 30)).toBe('3 files · +40 −2 · review ✓ no blockers');
    expect(facts(answered(1), 80)).toBe('3 files · +40 −2');
    expect(facts(reviewed, 80, {})).toBe('review ✓ no blockers');
    // The sign is the verdict's, never read off its words: a change nobody asked for leads them and fails nothing.
    const verdict = (o: object): ReturnType<typeof reduce> => reduce(answered(1), { type: 'task.reviewed', taskId: '23', reviewTaskId: '', adapter: 'one call', blockers: 0, blocking: 0, fixTaskId: '', findings: [], seq: 9, at: 0, repo: '', ...o });
    expect(facts(verdict({ findings: [{ path: 'm.py', line: 8, severity: 'nit', claim: 'rounds', unasked: 'changes-behaviour', effect: 'f(2.675) was 2.67, is 2.68' }] }), 120, {})).toBe('review ✓ changes behaviour nobody asked for: m.py:8 — f(2.675) was 2.67, is 2.68 · no blockers');
    expect(facts(verdict({ blockers: 1, blocking: 1 }), 80, {})).toBe('review ✕ 1 must-fix → yours to fix · the round is spent');
    // What /merge would meet, in the daemon's words, after the change and before the review.
    const clash = 'it conflicts with main in a b.ts · /merge 23 files a task that brings main into it and keeps both sides';
    expect(facts(reviewed, 240, { '23': { ...peeks['23'], conflicts: clash } })).toBe(`3 files · +40 −2 · ${clash} · review ✓ no blockers`);
    expect(facts(reviewed, 240, { '23': { ...peeks['23'], conflicts: '' } })).toBe('3 files · +40 −2 · review ✓ no blockers');
    expect(facts(answered(1), 80, {})).toBe('');
    // Its lock file is said with the counts, so the merge's own count does not read as a disagreement (walk 2).
    const locked = { '23': { ...peeks['23'], locks: 'and package-lock.json — a lock file, not shown' } };
    expect(facts(reviewed, 120, locked)).toBe('3 files · +40 −2 · and package-lock.json — a lock file, not shown · review ✓ no blockers');
  });
  // The canvas links a goal as it links a task (`g125`, `#12`): inked in the accent, the row's press — never a word's
  // tail (`img12`) or a path's (`v2/g1`).
  it('links a goal id as written, and no `g` that is part of a word or a path', () => {
    const said = (words: string): ReturnType<typeof transcriptRows>[number] | undefined => {
      let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'ask', seq: 1, at: 0, repo: '' });
      s = reduce(s, { type: 'turn.delta', turnId: 't1', text: words, seq: 2, at: 0, repo: '' });
      s = reduce(s, { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 3, at: 0, repo: '' });
      return transcriptRows(s, 80, [], { look }).find((r) => r.cells.some((cell) => cell.text.includes(words.split(' ')[0] ?? '')));
    };
    const merged = said('Merged g125 into main');
    expect(merged?.hit).toEqual({ kind: 'task', id: 'g125', span: { from: 9, to: 13 } });
    expect(merged?.cells.map((cell) => cell.text).join('')).toBe('⏺ Merged g125 into main');
    expect(said('img12 and v2/g1 stay words')?.hit).toBeUndefined();
    // Walk 6, 2026-11-29: a kept line is `m17`, never task 17's link.
    expect(said('m17 holds: never change package.json')?.hit).toBeUndefined();
  });
  it('keeps command arguments executable, names work in Briefy’s own result line, and draws a reply’s words and links as written', () => {
    const screen: Screen = { ...initial('front'), lines: [
      { kind: 'pair', key: 'ready:g7', verb: 'g7', subject: 'ready', fact: '', result: 'Run /merge g7; goal g7 is ready.', right: '', ink: 'accent', seq: 1 },
      { kind: 'reply', turnId: 't1', text: 'Use `/merge g7` or /merge g7. See [goal g7](https://example.test/g7).', done: true, seq: 2 },
    ] };
    const rows = transcriptRows(screen, 160, [], { look, titled: (id) => id === 'g7' ? 'Tighten retry handling' : '' });
    const drawn = rows.map((r) => r.cells.map((cell) => cell.text).join('')).join('\n');
    expect(drawn).toContain('Run /merge g7; Tighten retry handling is ready.');
    expect(drawn).toContain('Use /merge g7 or /merge g7. See goal g7 (https://example.test/g7).');
    expect(rows.find((r) => r.cells.map((cell) => cell.text).join('').includes('See goal g7'))?.hit).toMatchObject({ kind: 'task', id: 'g7' });
  });
  // The first-run walk, 2026-11-28: `never change package.json` was answered `kept #8 for linkbox: …`, and the chat drew
  // it `kept Resolve merge for linkbox: …` — task 8's title where rule 8 stood. A kept line is `m8` now (walk 6); an answer
  // saved before that says `#8`, and the log read again draws it as written too.
  it.each(['m8', '#8'])('draws the answer to a memory line as written: kept %s is no task', (ref) => {
    let s = reduce(initial('front'), { type: 'turn.started', turnId: 't1', kind: 'memory', input: 'never change package.json', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: `kept ${ref} for linkbox: never change package.json — the judge refuses it`, seq: 2, at: 1, repo: '' });
    s = reduce(s, { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'what is #8 doing', seq: 3, at: 2, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't2', text: 'Task #8 is done.', seq: 4, at: 3, repo: '' });
    const drawn = text(transcriptLines(s, 120, [], { look, titled: (id) => (id === '8' ? 'Resolve merge' : '') })).join('\n');
    expect(drawn).toContain(`kept ${ref} for linkbox: never change package.json`);
    // A chat's answer says the task as it wrote it, too (its last word waits while it streams).
    expect(drawn).toContain('⏺ Task #8 is');
    expect(drawn).not.toContain('Resolve merge');
  });
  it('says at the top of a room that holds only the tail of its conversation that earlier lines are not shown', () => {
    const top = (s: ReturnType<typeof reduce>): string | undefined => text(transcriptLines(s, 80, [], { look }))[0];
    expect(top({ ...answered(1), older: true })).toBe('  earlier conversation not shown');
    expect(top(answered(1))).toBe('❯ ask 1');
  });
  it('draws the `→` on the option ↑/↓ walked to, `Not now` included', () => {
    const rows = (offerOn: number): readonly string[] => text(transcriptLines(answered(1), 80, [], { look, offer: chips, offerOn })).filter((r) => /^ {2}[→ ] \d\./u.test(r));
    expect(rows(1)).toEqual(['    1. Fix them   y', '  → 2. Diff       d', '    3. Not now    esc']);
    expect(rows(2)).toEqual(['    1. Fix them   y', '    2. Diff       d', '  → 3. Not now    esc']);
  });
  it('draws none while the reply still streams, and none when there is nothing to offer', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'ask', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'answer', seq: 2, at: 0, repo: '' });
    expect(text(transcriptLines(s, 80, [], { look, offer: chips })).some((r) => r.includes('Not now'))).toBe(false);
    expect(text(transcriptLines(answered(1), 80, [], { look, offer: [] })).some((r) => r.includes('Not now'))).toBe(false);
  });
});

describe('the answer shape (T19 row 6, D12) and what a reply’s rows stand for (row 7)', () => {
  const look = { depth: 'truecolor', theme: 'clay' } as const;
  /** A turn's end as the daemon says it, for the cases below that close one. */
  const done = (turnId: string, seq: number): Parameters<typeof reduce>[1] => ({ type: 'turn.done', turnId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq, at: 0, repo: '' });
  const REPLY = 'Because retry() calls handle() directly.\n\n## What happens\n\n- upload() wraps the first attempt\n- on a 5xx it calls retry(handle, req) — #12 filed it\n\n```ts\nconst r = await fn(req)\n```';
  const settledReply = (text: string): ReturnType<typeof reduce> => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text, seq: 2, at: 0, repo: '' });
    return reduce(s, { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 3, at: 0, repo: '' });
  };
  // Twenty-four lines of an answer are shown whole (`screens/streamed.ts foldAt`): `LONG` says twenty-three more before
  // `REPLY`'s heading, so the heading and what follows are its long tail.
  const STEPS = Array.from({ length: 23 }, (_, i) => `step ${String(i + 1)}`);
  const LONG = REPLY.replace('\n\n## ', `\n\n${STEPS.join('\n')}\n\n## `);
  it('shows an answer whole — its heading, its list, its code — with no `why ▸`', () => {
    const rows = text(transcriptRows(settledReply(REPLY), 80, [], { look }).map((r) => paintRow(r, look)));
    expect(rows.slice(0, 8)).toEqual(['❯ why', '', '⏺ Because retry() calls handle() directly.', '', '  ▍What happens', '', '  • upload() wraps the first attempt', expect.stringMatching(/^ {2}• on a 5xx it calls retry\(handle, req\) — .* filed it$/u)]);
    expect(rows.some((r) => r.includes('const r = await fn(req)'))).toBe(true);
    expect(rows.some((r) => r.includes('why ▸'))).toBe(false);
  });
  it('folds a long answer’s tail behind `why ▸`, and opens it under that row when the fold says so', () => {
    const rows = transcriptRows(settledReply(LONG), 80, [], { look });
    // The turn was quick: it ends on its answer, with no `✳ … · done` line under it (the glass chat, 2026-10-14).
    // Under the fold, how long the answer is (T62 row 3): it is more rows than the dock shows at rest.
    // What it ends on, its code, stands after the fold (`screens/streamed.ts writtenFold`).
    const drawn = text(rows.map((r) => paintRow(r, look)));
    expect(drawn.slice(0, 28)).toEqual(['❯ why', '', '⏺ Because retry() calls handle() directly.', '', ...STEPS.map((step) => `  ${step}`), '  why ▸']);
    expect([drawn.slice(28).some((r) => r.includes('const r = await fn(req)')), drawn.slice(28).some((r) => r.includes('What happens')), drawn.at(-1)]).toEqual([true, false, expect.stringMatching(/^ {2}\d+ lines — scroll up for the start$/u)]);
    expect(rows[27]?.hit).toEqual({ kind: 'call', id: 'why:t1', open: false });
    const open = text(transcriptRows(settledReply(LONG), 80, [], { look, folds: { 'front:why:t1': true } }).map((r) => paintRow(r, look)));
    expect(open.slice(27, 30)).toEqual(['  why ▾', '', '  ▍What happens']);
    expect(open.some((r) => r.includes('const r = await fn(req)'))).toBe(true);
  });
  // A long report that ends on what it needs from the person, under a bold line.
  it('never folds away the questions a reply ends on, at any width', () => {
    const asks = `The answer.\n\n${STEPS.join('\n')}\n\n**What I need from you**\n1. What was the opening balance?\n2. What are the right dates?\n3. Can you check a statement?`;
    for (const width of [80, 44]) {
      const rows = text(transcriptRows(settledReply(asks), width, [], { look }).map((r) => paintRow(r, look)));
      expect([rows.some((r) => r.includes('why ▸')), rows.some((r) => r.includes('What I need from you')), rows.some((r) => r.includes('Can you check a statement?'))]).toEqual([false, true, true]);
    }
  });
  it('folds as the reply streams, so its end takes nothing back — and never a reply that opens with a heading, a list or several lines', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: LONG, seq: 2, at: 0, repo: '' });
    expect(text(transcriptLines(s, 80, [], { look }))).toEqual(['❯ why', '', '⏺ Because retry() calls handle() directly.', '', ...STEPS.map((step) => `  ${step}`), '  why ▸']);
    expect(text(transcriptLines(settledReply('## Heading\n\ntext'), 80, [], { look })).some((r) => r.includes('why ▸'))).toBe(false);
    expect(text(transcriptLines(settledReply('one\ntwo\n\nthree'), 80, [], { look })).some((r) => r.includes('why ▸'))).toBe(false);
    expect(text(transcriptLines(settledReply('just one line'), 80, [], { look })).some((r) => r.includes('why ▸'))).toBe(false);
    // A lead-in is not an answer (2026-09-24 drive): the list it introduces stays in view.
    expect(text(transcriptLines(settledReply('Yes, two bugs:\n\n1. `add()` reuses ids\n2. `hm()` prints 32.5m\n\nFix both?'), 80, [], { look })).some((r) => r.includes('why ▸'))).toBe(false);
    // A closing offer is not a reason (play-test, 2026-09-30): the one paragraph naming the bug stays in view.
    const asked = settledReply('`shop` is a tiny cart library.\n\nBug found: SAVE20 is applied twice, so 100 gives 64.\n\nWant me to delegate a fix?');
    expect(text(transcriptLines(asked, 80, [], { look })).some((r) => r.includes('SAVE20 is applied twice'))).toBe(true);
  });
  // The live room, 2026-11-26: turn ids start again at every daemon's boot, and the first answer of a new boot numbered
  // like an old boot's news was drawn as that news's answer — a `⏺` a line, its bullets and code as their raw marks.
  it('draws an answer as an answer when an earlier boot’s news had its turn id', () => {
    const news = 'no login here may carry Briefy’s own calls';
    const done = (turnId: string, seq: number, totalMs: number): Parameters<typeof reduce>[1] => ({ type: 'turn.done', turnId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs, seq, at: 0, repo: '' });
    const boots: readonly Parameters<typeof reduce>[1][] = [
      { type: 'turn.started', turnId: 't1', kind: 'event', input: `event: ${news}`, seq: 1, at: 0, repo: '' },
      { type: 'turn.delta', turnId: 't1', text: news, seq: 2, at: 0, repo: '' },
      done('t1', 3, 1),
      // The daemon starts again: its first turn is `t1` once more, and this one is a line you typed.
      { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'what is in here?', seq: 4, at: 0, repo: '' },
      { type: 'turn.delta', turnId: 't1', text: 'Two files.\n\n- `cart.js` holds the code\n- `cart.test.js` tests it', seq: 5, at: 0, repo: '' },
      done('t1', 6, 12_000),
    ];
    const rows = text(transcriptLines(boots.reduce(reduce, initial('x')), 80, [], { look }));
    expect(rows.slice(0, 7)).toEqual([`⏺ ${news}`, '', '❯ what is in here?', '', '⏺ Two files.', '', '  • cart.js holds the code']);
    expect(rows[7]).toBe('  • cart.test.js tests it');
    // Its own end is drawn too: the old news's end is the only one the news hides.
    expect(rows.at(-1)).toMatch(/^✻ Worked for 12s · done \d\d:\d\d$/u);
  });
  // The win plan's proof section (2026-12-03): what Briefy checked stands under the turn's end, one line, clipped.
  it('draws the turn’s receipt under its end, quick turn or not, clipped to the pane', () => {
    const receipt = 'checked: tests 6 passed · made reel.mp4 (10.0 s, 1080×1920, 30 fps, sound: yes)';
    const turn = (totalMs: number): readonly Parameters<typeof reduce>[1][] => [
      { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'make the reel', seq: 1, at: 0, repo: '' },
      { type: 'turn.delta', turnId: 't1', text: 'Made it.', seq: 2, at: 0, repo: '' },
      { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs, receipt, seq: 3, at: 0, repo: '' },
    ];
    const long = text(transcriptLines(turn(12_000).reduce(reduce, initial('x')), 100, [], { look }));
    expect(long.slice(-2)[0]).toMatch(/^✻ Worked for 12s · done \d\d:\d\d$/u);
    expect(long.at(-1)).toBe(`  ⎿ ${receipt}`);
    expect(text(transcriptLines(turn(2_000).reduce(reduce, initial('x')), 40, [], { look })).at(-1)).toBe('  ⎿ checked: tests 6 passed · made…');
  });
  // A new folder's chat answered five turns on a local model, then on a paid one, and no reply said which.
  it('names the model that served each reply once under it: on the end row where it fits, else on a quiet row of its own', () => {
    const turn = (totalMs: number, model?: string, asked?: string): readonly Parameters<typeof reduce>[1][] => [
      { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', seq: 1, at: 0, repo: '' },
      { type: 'turn.delta', turnId: 't1', text: 'Hello.', seq: 2, at: 0, repo: '' },
      { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs, ...(model === undefined ? {} : { model }), ...(asked === undefined ? {} : { asked }), seq: 3, at: 0, repo: '' },
    ];
    const drawn = (totalMs: number, width: number, model?: string, asked?: string): readonly string[] => text(transcriptLines(turn(totalMs, model, asked).reduce(reduce, initial('x')), width, [], { look }));
    expect(drawn(2_000, 80, 'qwen3:8b').slice(-3)).toEqual(['⏺ Hello.', '', '  answered by qwen3:8b']);
    expect(drawn(12_000, 80, 'qwen3:8b').slice(-3)).toEqual(['⏺ Hello.', '', expect.stringMatching(/^✻ Worked for 12s · done \d\d:\d\d · answered by qwen3:8b$/u)]);
    expect(drawn(12_000, 40, 'hosted-large').slice(-2)).toEqual([expect.stringMatching(/^✻ Worked for 12s · done \d\d:\d\d$/u), '  answered by hosted-large']);
    // A vendor that named none is not said to have served what it was asked for.
    expect(drawn(2_000, 80, undefined, 'hosted-large').at(-1)).toBe('  answered by hosted-large (asked for)');
    // Briefy's own answer, which no model served, names none.
    expect(drawn(2_000, 80).at(-1)).toBe('⏺ Hello.');
  });
  /** The line that files task #1: what both hand-over tests below open with. */
  const FILED_ONE: readonly Parameters<typeof reduce>[1][] = [
    { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'add itemCount with a test', seq: 1, at: 0, repo: '' },
    { type: 'task.created', taskId: '1', brief: 'Add itemCount with a test', compiled: { task: 'Add itemCount with a test', constraints: [], doneWhen: [], mode: 'implement' }, seq: 2, at: 0, repo: '' },
  ];
  // A task that waits for its start says so in news of its own, a turn inside the turn that filed it. The model's words
  // after the hand-over are its answer, drawn as it wrote them (Briefy adds facts beside the agent's words and never
  // hides or rewrites them). Briefy's own notice of the wait is said once, and goes once the task's card holds the
  // wait.
  it.each([
    ['in pieces', ['→ implement #1 ·', ' waits for your start on its card']],
    ['once after each call, after a blank line', ['\n\n→ implement #1 · waits for your start on its card', '\n\n→ implement #1 · waits for your start on its card']],
  ])('draws the model’s words after a hand-over as written, and Briefy’s notice of the wait once (%s)', (_, echo) => {
    const waits = 'task #1 is not started — waits for your start';
    /** Briefy's notice of it, as drawn: its mark, then the work it is about. */
    const notice = '◉ #1 is not started — waits for your start';
    const filed: readonly Parameters<typeof reduce>[1][] = [
      ...FILED_ONE,
      { type: 'turn.started', turnId: 't3', kind: 'event', input: `event: ${waits}`, seq: 3, at: 0, repo: '' },
      { type: 'turn.delta', turnId: 't3', text: waits, seq: 4, at: 0, repo: '' },
      done('t3', 5),
      ...echo.map((piece, i): Parameters<typeof reduce>[1] => ({ type: 'turn.delta', turnId: 't2', text: piece, seq: 6 + i / 2, at: 0, repo: '' })),
      done('t2', 8),
    ];
    const rows = text(transcriptLines(filed.reduce(reduce, initial('x')), 80, [], { look }));
    expect(rows.join('\n')).toContain('→ implement #1 · waits for your start on its card');
    expect(rows.filter((r) => r.includes(notice))).toHaveLength(1);
    // Once the task's card holds the wait itself — its edge says "needs your ok" — the notice of it goes too.
    const parked: Parameters<typeof reduce>[1] = { type: 'task.alert', taskId: '1', kind: 'no-start', detail: 'waits for your start', why: 'waits for your start', seq: 2.5, at: 0, repo: '' };
    const carded = text(transcriptLines([...filed.slice(0, 2), parked, ...filed.slice(2)].reduce(reduce, initial('x')), 80, [], { look }));
    expect(carded.filter((r) => r.includes(notice))).toHaveLength(0);
    expect(carded.some((r) => r.includes('needs your ok'))).toBe(true);
    // Started, nothing Briefy draws says it waits.
    const started: Parameters<typeof reduce>[1] = { type: 'task.started', taskId: '1', workerId: 'w1', adapter: 'codex', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, seq: 9, at: 0, repo: '' };
    const ran = text(transcriptLines([...filed.slice(0, 2), parked, ...filed.slice(2), started].reduce(reduce, initial('x')), 80, [], { look }));
    expect(ran.filter((r) => r.includes(notice) || r.includes('needs your ok'))).toEqual([]);
  });
  // The same echo with no news between: it arrives in two pieces, and only the piece that opens with the mark went —
  // the second stood alone as the answer, `⏺ started in its own copy`.
  it('drops a hand-over’s echo whole when it arrives in pieces, and keeps the answer written after it', () => {
    const filing = (pieces: readonly string[]): readonly string[] => {
      const events: readonly Parameters<typeof reduce>[1][] = [
        ...FILED_ONE,
        ...pieces.map((piece, i): Parameters<typeof reduce>[1] => ({ type: 'turn.delta', turnId: 't2', text: piece, seq: 3 + i, at: 0, repo: '' })),
        done('t2', 9),
        // The next boot's first turn has the same id: nothing of its answer is taken for the old line's rest.
        { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'and now?', seq: 10, at: 0, repo: '' },
        { type: 'turn.delta', turnId: 't2', text: 'It runs.', seq: 11, at: 0, repo: '' },
        done('t2', 12),
      ];
      return text(transcriptLines(events.reduce(reduce, initial('x')), 80, [], { look }));
    };
    const echoed = filing(['→ implement #1 ·', ' started in its own copy']);
    expect(echoed.some((r) => r.includes('started in its own copy') || r.includes('→ implement'))).toBe(false);
    expect(echoed).toContain('⏺ It runs.');
    const answered = filing(['→ implement #1 ·', ' started\nIt will take a minute.']);
    expect(answered.some((r) => r.includes('→ implement'))).toBe(false);
    expect(answered).toContain('⏺ It will take a minute.');
  });
  // The live room, 2026-11-26: after the merge the foot still said `done — /merge 4819 lands it` and the review's
  // verdict, under the merge and a card that says all three. A merge makes a task's earlier good news old.
  /** A landing's news as the front says it for free (`harness/front.ts wake`): its note, the line said back, its end. */
  const newsTurn = (turnId: string, input: string, seq: number): readonly Parameters<typeof reduce>[1][] => [
    { type: 'turn.started', turnId, kind: 'event', input: `event: ${input}`, seq, at: 0, repo: '' },
    { type: 'turn.delta', turnId, text: shownNews(input), seq: seq + 1, at: 0, repo: '' },
    done(turnId, seq + 2),
  ];
  it('drops a task’s done and no-must-fix notices once its merge is news, and keeps them until then', () => {
    const news = newsTurn;
    const drawn = (events: readonly Parameters<typeof reduce>[1][]): readonly string[] => text(transcriptLines(events.reduce(reduce, initial('x')), 80, [], { look }));
    const ready: readonly Parameters<typeof reduce>[1][] = [
      ...FILED_ONE,
      { type: 'turn.delta', turnId: 't2', text: 'On it.', seq: 3, at: 0, repo: '' },
      done('t2', 4),
      ...news('t3', 'task #1 done — itemCount added · on branch feat/item-count: /merge 1 lands it, /drop 1 discards it · /report 1 has the details', 5),
      ...news('t4', 'review of #1: no must-fix — /report 1 has the details', 8),
    ];
    expect(drawn(ready).filter((r) => r.includes('done —'))).toHaveLength(1);
    expect(drawn(ready).filter((r) => r.includes('no must-fix'))).toHaveLength(1);
    const merged = drawn([...ready, ...news('t5', 'task #1 merged — 2 files landed in the checkout · /report 1 has the details', 11)]);
    expect(merged.some((r) => r.includes('done —') || r.includes('no must-fix'))).toBe(false);
    expect(merged.filter((r) => r.includes('merged —'))).toHaveLength(1);
    // Walk 3, 2026-11-28: the one-time ready tip stayed in the chat after the merge. It is that task's good news too.
    const tip = { type: 'tour.step', n: 0, of: 0, text: 'ready to take: ↓ onto its offer', fail: false, taskId: '1', seq: 11, at: 0, repo: '' } as const;
    expect(drawn([...ready, tip]).filter((r) => r.includes('ready to take'))).toHaveLength(1);
    expect(drawn([...ready, tip, ...news('t5', 'task #1 merged — 2 files landed in the checkout · /report 1 has the details', 12)]).some((r) => r.includes('ready to take'))).toBe(false);
    // A review that found something is no good news: the merge after it leaves it standing.
    const flagged = drawn([...ready.slice(0, -3), ...news('t4', 'review of #1: 1 must-fix — /report 1 has the details', 8), ...news('t5', 'task #1 merged — 2 files landed in the checkout · /report 1 has the details', 11)]);
    expect(flagged.filter((r) => r.includes('1 must-fix'))).toHaveLength(1);
    // Goal g306, 2026-12-04: a merged goal's done notice still offered `/merge g306` above `merged into main`.
    const goalDone = news('t6', 'goal g1 done · 2 done · 0 failed — /merge g1 lands it, /diff g1 reads it', 14);
    expect(drawn([...ready, ...goalDone]).filter((r) => r.includes('/merge g1'))).toHaveLength(1);
    const goalMerged = drawn([...ready, ...goalDone, ...news('t7', 'goal g1 merged into main — it landed in the checkout', 17)]);
    expect(goalMerged.some((r) => r.includes('/merge g1'))).toBe(false);
    expect(goalMerged.filter((r) => r.includes('merged into main'))).toHaveLength(1);
  });
  // Walk 7: "merge it" drew the chat's merge call and its result, then the same merge as news. The call says it once.
  it('says a merge the chat made once, on its call, and the news of it goes with the task’s older good news', () => {
    const drawn = (events: readonly Parameters<typeof reduce>[1][]): readonly string[] => text(transcriptLines(events.reduce(reduce, initial('x')), 80, [], { look }));
    const merging: readonly Parameters<typeof reduce>[1][] = [
      ...newsTurn('t3', 'task #1 done — itemCount added · on branch feat/item-count: /merge 1 lands it, /drop 1 discards it · /report 1 has the details', 1),
      { type: 'turn.started', turnId: 't4', kind: 'chat', input: 'merge it', seq: 4, at: 0, repo: '' },
      { type: 'tool.called', turnId: 't4', callId: 'c1', name: 'act', input: { verb: 'merge', id: '1' }, seq: 5, at: 0, repo: '' },
      { type: 'tool.result', turnId: 't4', callId: 'c1', name: 'act', output: 'merged task #1 (feat/item-count) into main — 2 files landed', ms: 5, seq: 6, at: 0, repo: '' },
      ...newsTurn('t5', 'task #1 merged — 2 files landed in the checkout · /report 1 has the details', 7),
    ];
    const rows = drawn(merging);
    expect(rows.filter((r) => r.includes('2 files landed'))).toHaveLength(1);
    expect(rows.some((r) => r.includes('done —'))).toBe(false);
  });
  // The repeat walk, 2026-11-28: a hold's news lost the sentence that says how to switch full-auto on — any `/word` after
  // ` — ` was taken for a command's own sentence and cut to the end. Only a command naming its work goes into the chip.
  it('cuts a notice’s command sentences into its chip, and keeps a sentence that only mentions a command', () => {
    const said = (words: string): string => text(transcriptLines({ ...initial('x'), lines: [{ kind: 'note', text: `event: ${words}`, news: 't1', seq: 1 }, { kind: 'reply', turnId: 't1', text: words, done: true, seq: 2 }] }, 80, [], { look })).join(' ').replace(/\s+/gu, ' ');
    const hold = said('#4: not taken — full-auto not switched on: finished work waits for your /merge 4 · /mode, then ↵ switches it on');
    expect(hold).toContain('finished work waits for your /merge 4 · /mode, then ↵ switches it on /merge 4');
    const finished = said('task #1 done — itemCount added · on branch feat/item-count: /merge 1 lands it, /drop 1 discards it · /report 1 has the details');
    expect(finished).toMatch(/ done — itemCount added · on branch feat\/item-count \/merge 1$/u);
    // g305's docs task, 2026-12-04: a `/word` inside the summary is no command; the chip is the real one.
    const docs = said('task #12 done — Document compare and future/duplicate row skipping in README · /report 12 has the details');
    expect(docs).toMatch(/ done — Document compare and future\/duplicate row skipping in README \/report 12$/u);
    // Walk 3, 2026-11-28: the branch is the chat's to know, on its own line; the news is the title, the result, the command.
    expect(said(shownNews(`task #1 done — itemCount added · /merge 1 lands it, /drop 1 discards it · /report 1 has the details\n${FRONT_ONLY}its branch is feat/item-count`))).toMatch(/ done — itemCount added \/merge 1$/u);
  });
  // Walk 3, 2026-11-28: a rule typed in the chat was acknowledged twice, the memory's line and the chat's answer.
  // The memory line is drawn again from its event, `m14`; an answer saved before walk 6 says `#14`, and is the same receipt.
  it.each(['m14', '#14'])('says a rule’s receipt once: the answer that names its enforcer (kept %s), not the memory line beside it', (ref) => {
    const memo = { kind: 'memo', text: 'kept m14: never change package.json', seq: 2 } as const;
    const ack = { kind: 'reply', turnId: 't1', text: `kept ${ref} for linkbox3: never change package.json — the judge refuses it; /why explains it`, done: true, seq: 3 } as const;
    const rows = (lines: readonly Keyed[]): string => text(transcriptLines({ ...initial('x'), lines: [{ kind: 'you', text: 'never change package.json', at: 0, seq: 1 }, ...lines] }, 120, [], { look })).join('\n');
    expect([rows([memo, ack]).includes('# kept m14'), rows([memo, ack]).includes('the judge refuses it')]).toEqual([false, true]);
    expect(rows([memo])).toContain('# kept m14: never change package.json');
  });
  // The first-time walk, 2026-11-28: a goal's wait was said under a task's card and again as news, its news pasted the
  // user's own words in; its done news was printed twice, every task's summary glued into one paragraph.
  it('says a goal’s wait and its end once each, in the news, without the front’s own line', () => {
    const news = newsTurn;
    const waiting = { type: 'goal.waiting', goalId: 'g1', taskId: '5', reason: 'waiting on #5, #6: paused on an untested CLI — /resume 5 · /resume 6', words: 'add search and export', seq: 2, at: 0, repo: '' } as const;
    const goalDone = { type: 'goal.done', goalId: 'g1', state: 'done', summary: '#5 done: a · #6 done: b', done: 2, failed: 0, notes: 0, seq: 20, at: 0, repo: '' } as const;
    // The repeat walk, 2026-11-28: the clean end wore a red ✕ (its tally's `0 failed —` read as a failure), and the hold
    // under it was said twice — its row and its news — and named the goal `#g1`.
    const held = 'not taken — its tasks went out as their own PRs (#3 #4) — the goal is merged as they are';
    const hold = { type: 'task.alert', taskId: 'g1', kind: 'no-take', detail: held, seq: 30, at: 0, repo: '' } as const;
    const rows = text(transcriptLines([waiting, ...news('t3', `goal g1 waits on #5, #6 — /resume 5 · /resume 6\n${FRONT_ONLY}the user's own words for it: “add search and export”`, 3), goalDone, ...news('t4', 'goal g1 done · 2 done · 0 failed — /merge g1 lands it, /diff g1 reads it', 21), hold, ...news('t5', `goal g1 ${held}`, 31)].reduce(reduce, initial('x')), 80, [], { look }));
    const all = rows.join('\n');
    expect(all).not.toContain('own words');
    expect(all).not.toContain('#5 done: a');
    expect(rows.filter((r) => r.includes('waits on'))).toHaveLength(1);
    expect(rows.filter((r) => r.includes(' done'))).toEqual([expect.stringMatching(/^✓ /u)]);
    expect([rows.filter((r) => r.includes('not taken')).length, all.includes('#g1')]).toEqual([1, false]);
  });
  // **One voice** (the sixth walk, 2026-11-29; `harness/front-wake.ts` head comment): ten chat lines said one thing twice,
  // or two things that disagreed. Each decision of the walk, replayed from what its producers send — the disposition in
  // shadow, a `/merge` taken as the front takes one (`front-actions.ts createLater`, its later word off `endedNews`) —
  // through the rows they draw (`forms.ts`), the news the daemon says of them (`wakeLine`) and what the news hides
  // (`news-said.ts newsPlan`): every row it adds is counted, it names at most its one command, and no chip under it
  // offers a merge or a resume it does not name.
  type Turns = readonly Parameters<typeof reduce>[1][];
  /** A command's own turn: the line you typed and its answer. */
  const commandTurn = (turnId: string, input: string, answer: string, seq: number): Turns => [
    { type: 'turn.started', turnId, kind: 'command', input, seq, at: 0, repo: '' },
    { type: 'turn.delta', turnId, text: answer, seq: seq + 1, at: 0, repo: '' },
    done(turnId, seq + 2),
  ];
  /** Each event, and the news the daemon says of it as it says it for free. */
  const withNews = (events: readonly Stamped[]): Turns => events.flatMap((e) => {
    const line = wakeLine(e);
    return [e, ...(line === null ? [] : newsTurn(`n${String(e.seq)}`, line, e.seq + 1))];
  });
  const at = (e: Record<string, unknown>, seq: number): Stamped => stampedSchema.parse({ ...e, seq, at: 0, repo: '' });
  /** A `/merge` taken as the front takes it: its answer now, and what its end says later, each as the turns a client
   *  draws. `quick`: the merge ends with no timer at all, so its own answer comes before `soonOrNews`' clock whatever the
   *  load; else it ends only once it was answered as taken, and its end is news. `ended` writes what the merge itself
   *  wrote to the store before it returned. No clock is read. */
  const merging = async (o: { readonly store: Store; readonly repo: string; readonly input: string; readonly result: Result<string, string>; readonly quick: boolean; readonly ended?: () => void }): Promise<{ readonly answer: Turns; readonly later: Turns }> => {
    const { bus } = recording(o.store);
    const said: string[] = [];
    let answered = (): void => undefined;
    const taken = new Promise<void>((resolve) => { answered = resolve; });
    const later = createLater(createActions(bus), {
      store: o.store, repo: o.repo,
      run: async () => { if (!o.quick) await taken; o.ended?.(); return o.result; },
      ending: (input) => ({ news: (r) => endedNews(input, r, o.store), say: async (line, id) => { said.push(line); await local({ bus: bus.forRepo(o.repo) }, id ?? 'later', { kind: 'event', input: `event: ${line}`, answer: () => line }); } }),
    });
    const answer = await later.take(o.input, 'here', (now) => now().then((r) => (r.ok ? ok({ text: r.value }) : r)));
    answered();
    await vi.waitFor(() => { expect(laterRunning(o.repo)).toEqual([]); });
    return { answer: commandTurn('c1', o.input, answer.ok ? answer.value.text : answer.error, 1), later: said.flatMap((line, i) => newsTurn(`l${String(i)}`, line, 1_000 + 10 * i)) };
  };
  /** What the goal disposition sends for a finished goal while shadow holds full-auto (`dispose-goal.ts`). */
  const shadowGoalDone = async (): Promise<readonly Stamped[]> => {
    const store = freshStore();
    const { bus, seen } = recording(store);
    const goal = store.addGoal('add a search command');
    if (!goal.ok) throw goal.error;
    store.updateGoal(goal.value, { branch: 'goal/search', summary: '#1 done', state: 'running' });
    approvedGoalDone({ store, bus }, goal.value, '#1 done');
    const disposed = createDisposition({ store, bus, cwd: await tempDir(), profile: () => 'auto-edits', shadowed: () => true, merge: () => Promise.resolve(ok('')) });
    const from = seen.length;
    bus.emit({ type: 'goal.done', goalId: goal.value, summary: '#1 done', done: 1, failed: 0, notes: 0 });
    await vi.waitFor(() => { expect(goalIn(store, goal.value)?.summary).toContain('not taken'); });
    disposed.stop();
    return seen.slice(from).filter((e) => e.type === 'goal.done' || e.type === 'task.alert').map((e, i) => at(e, 10 * (i + 1)));
  };
  /** A store with one task, and with goal g1. */
  const work = (): { readonly store: Store; readonly task: string } => {
    const store = freshStore();
    const [task, goal] = [store.addTask('Add search', 'implement'), store.addGoal('add a search command')];
    if (!task.ok || !goal.ok) throw new Error('no rows');
    return { store, task: task.value };
  };
  const MERGED_GOAL = { type: 'goal.merged', goalId: 'g1', branch: 'goal/search', into: 'main', sha: 'abc1234' };
  /** A merge's answer, the news of it, then what came later. */
  const mergedTurns = (m: { readonly answer: Turns; readonly later: Turns }, events: readonly Stamped[]): { readonly turns: Turns; readonly events: readonly Stamped[] } => ({ turns: [...m.answer, ...withNews(events), ...m.later], events });
  /** Goal g1 merged by `/merge g1`, taken `quick` or for later. */
  const goalMerged = async ({ repo, quick }: { readonly repo: string; readonly quick: boolean }): Promise<ReturnType<typeof mergedTurns>> => {
    const { store } = work();
    const m = await merging({ store, repo, input: '/merge g1', result: ok('merged goal g1 into main · 6 files landed'), quick, ended: () => { store.updateGoal('g1', { state: 'merged' }); } });
    return mergedTurns(m, [at(MERGED_GOAL, 100)]);
  };
  const cases: readonly { readonly what: string; readonly turns: () => Promise<{ readonly turns: Turns; readonly events: readonly Stamped[] }>; readonly rows: number; readonly commands: readonly string[] }[] = [
    { what: 'a goal done while shadow holds it: the hold stays on its row', rows: 1, commands: ['/merge g1'], turns: async () => { const events = await shadowGoalDone(); return { turns: withNews(events), events }; } },
    { what: 'a goal merged after its /merge was taken: that it was accepted, then one line', rows: 2, commands: ['/merge g1'], turns: () => goalMerged({ repo: 'walk-goal', quick: false }) },
    { what: 'a goal merged at once: the answer under your line, then its news', rows: 2, commands: [], turns: () => goalMerged({ repo: 'walk-quick', quick: true }) },
    { what: 'a refused merge: accepted, then its own words, naming the fix’s merge', rows: 2, commands: ['/merge 1', '/merge 9'], turns: async () => {
      const { store, task } = work();
      const refused = `task #${task} did not merge — it conflicts with main in a.js · task #9 brings main into it and keeps both sides — /merge 9 lands both once it is checked and reviewed`;
      const { answer, later } = await merging({ store, repo: 'walk-refused', input: `/merge ${task}`, result: err(refused), quick: false });
      return { turns: [...answer, ...later], events: [] };
    } },
    { what: 'a task merged after its /merge was taken: accepted, then its card, no bare command under it', rows: 3, commands: ['/merge 1'], turns: async () => {
      const { store, task } = work();
      const m = await merging({ store, repo: 'walk-task', input: `/merge ${task}`, result: ok(`merged task #${task} · 2 files landed`), quick: false, ended: () => { store.updateTask(task, { state: 'merged' }); } });
      return mergedTurns(m, [at({ type: 'task.merged', taskId: task, branch: 'feat/search', files: ['a.ts', 'b.ts'], auto: false }, 100)]);
    } },
    { what: 'a stop you made: its card, and no resume under it', rows: 2, commands: [], turns: () => {
      const events = [at({ type: 'task.created', taskId: '23', brief: 'Add search', compiled: null }, 10), at({ type: 'task.failed', taskId: '23', message: 'killed by you: stopped with /kill' }, 20)];
      return Promise.resolve({ turns: withNews(events), events });
    } },
    // Three facts, each said once: the review that ran (the card's head), what it found (`1 must-fix`) and where the must-fix
    // went (the session's own line, `fix-line.ts fixInSession`); the verdict said the last too, until that line was the one
    // voice. Its events are written here: the verdict's route is driven through the review loop in `review.test.ts`.
    { what: 'a must-fix its own session takes: the review, what it found, where it went', rows: 3, commands: [], turns: () => {
      const events = [at({ type: 'task.reviewed', taskId: '19', reviewTaskId: '', adapter: 'a', blockers: 1, blocking: 1, fixTaskId: '', inSession: true, findings: [{ path: 'a.ts', line: 1, severity: 'must-fix', claim: 'drops the last item' }] }, 10), at({ type: 'task.alert', taskId: '19', kind: 'declared', detail: 'review feedback pending for task #19 — continuing in its saved session' }, 20)];
      return Promise.resolve({ turns: withNews(events), events });
    } },
  ];
  it.each(cases)('says each decision once, with one command: $what', async ({ turns, rows: count, commands }) => {
    const { turns: replayed, events } = await turns();
    const screen = replayed.reduce(reduce, initial('x'));
    // The line you typed is yours, and a card's frame repeats the row inside it: neither is a line the decision adds.
    const rows = text(transcriptLines(screen, 160, [], { look })).filter((r) => r.trim() !== '' && !/^[╭╰❯]/u.test(r));
    const chips = latestOffer({ lines: screen.lines, tree: events.reduce(reduceTree, emptyTree()), selected: null }).map((chip) => chip.line);
    expect(rows, rows.join('\n')).toHaveLength(count);
    expect(rows.flatMap((r) => r.match(/\/[a-z]+ #?[\w-]+/gu) ?? []), rows.join('\n')).toEqual(commands);
    expect(rows.filter((r) => /yours to fix|standing, no fix task|not taken/u.test(r))).toEqual([]);
    expect(chips.filter((line) => /^\/(?:resume|merge) /u.test(line) && !commands.includes(line))).toEqual([]);
  });
  it('says the result of a second merge that ends in the same words as the first', () => {
    const red = 'task #13 did not merge — test red on the merge into main';
    const merged = (n: number): Turns => [...commandTurn(`c${String(n)}`, '/merge 13', `/merge 13 ${TAKEN}`, 100 * n), ...newsTurn(`n${String(n)}`, red, 100 * n + 10)];
    const shown = (...turns: readonly Turns[]): readonly string[] => text(transcriptLines(turns.flat().reduce(reduce, initial('x')), 120, [], { look })).filter((r) => r.includes('did not merge') || r.startsWith('❯'));
    expect(shown(merged(1))).toHaveLength(2);
    expect(shown(merged(1), merged(2)).map((r) => r.startsWith('❯'))).toEqual([true, false, true, false]);
  });
  it('keeps a table as the head, and gives a code block’s caption a copy hit and a task id a task hit', () => {
    const rows = transcriptRows(settledReply('| a | b |\n|---|---|\n| 1 | 2 |\n\nmore'), 80, [], { look, folds: { 'front:why:t1': true } });
    expect(text(rows.map((r) => paintRow(r, look)))[2]).toMatch(/^⏺ a\s+b$/u);
    const open = transcriptRows(settledReply(LONG), 80, [], { look, folds: { 'front:why:t1': true } });
    expect(open.find((r) => r.hit?.kind === 'copy')?.hit).toEqual({ kind: 'copy', text: 'const r = await fn(req)' });
    const task = open.find((r) => r.hit?.kind === 'task');
    expect(task?.hit).toMatchObject({ kind: 'task', id: '12' });
    const line = task === undefined ? '' : paintRow(task, look).map((sp) => sp.text).join('');
    expect(line.slice(task?.hit?.span?.from, task?.hit?.span?.to)).toBe('#12');
  });
});

// Offline, the chat must not say `thinking` for minutes: one line of error, and the tries counted as the reference CLI
// counts them under its spinner.
describe('the vendor trying again, under the working row', () => {
  const look = { depth: 'truecolor', theme: 'clay' } as const;
  const at = 10_000;
  const trying = (o: { readonly attempt: number | null; readonly of: number | null; readonly inMs: number | null; readonly reason?: string }): ReturnType<typeof initial> => {
    const started = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hello', seq: 1, at: 0, repo: '' });
    return reduce(started, { type: 'turn.retry', turnId: 't1', reason: 'can’t connect to the API', ...o, seq: 2, at, repo: '' });
  };
  const retryLine = (screen: ReturnType<typeof initial>, now: number, width = 80): string | undefined => text(tailLines({ screen, width, now, turnStartedAt: 0, queue: [], welcome: [], look }))[2];

  it('says why, when the next try is and which try it is — the wait counting down', () => {
    const s = trying({ attempt: 3, of: 10, inMs: 2_300 });
    expect(retryLine(s, at)).toBe('  ⎿  can’t connect to the API · retrying in 3s · attempt 3/10');
    expect(retryLine(s, at + 2_000)).toBe('  ⎿  can’t connect to the API · retrying in 1s · attempt 3/10');
    expect(retryLine(s, at + 2_300)).toBe('  ⎿  can’t connect to the API · retrying now · attempt 3/10');
  });

  it('says a vendor waiting on the network is waiting, with no count it never gave', () => {
    expect(retryLine(trying({ attempt: null, of: null, inMs: null }), at)).toBe('  ⎿  can’t connect to the API · waiting for the network');
    expect(retryLine(trying({ attempt: 2, of: 5, inMs: null }), at)).toBe('  ⎿  can’t connect to the API · retrying · attempt 2/5');
  });

  it.each([80, 120, 200])('wraps the whole retry reason and count at %i columns', (width) => {
    const reason = 'unexpected status 503 Service Unavailable from the gateway '.repeat(4).trim();
    const screen = trying({ attempt: 10, of: 10, inMs: 38_000, reason });
    const lines = text(tailLines({ screen, width, now: at, turnStartedAt: 0, queue: [], welcome: [], look }));
    expect(lines.slice(2).join(' ').replace(/\s+/gu, ' ').trim()).toBe(`⎿ ${reason} · retrying in 38s · attempt 10/10`);
    expect(lines.every((line) => widthOf(line) <= width)).toBe(true);
  });

  it('goes the moment the vendor gets through, with the turn’s end, and is never drawn for a turn already over', () => {
    const s = trying({ attempt: 1, of: 10, inMs: 500 });
    expect(reduce(s, { type: 'turn.delta', turnId: 't1', text: 'pong', seq: 3, at, repo: '' }).retry).toBeNull();
    const failed = reduce(s, { type: 'turn.error', turnId: 't1', message: 'API Error: Can’t reach the API server — check your internet or DNS (ENOTFOUND)', seq: 3, at, repo: '' });
    expect(failed.retry).toBeNull();
    // The end is one line: the vendor's last word, and nothing left hanging under it.
    expect(text(tailLines({ screen: failed, width: 80, now: at, turnStartedAt: null, queue: [], welcome: [], look })).join('')).toBe('');
    expect(reduce(failed, { type: 'turn.retry', turnId: 't1', attempt: 2, of: 10, inMs: 1_000, reason: 'late', seq: 4, at, repo: '' }).retry).toBeNull();
  });
});

// After "goal g139: planning … the plan card follows" the chat must not sit blank until the plan is made, ~50 s.
describe('a goal while its planner works', () => {
  const at = (seq: number, ms: number) => ({ seq, at: ms, repo: '' });
  const look = { depth: 'truecolor', theme: 'clay' } as const;
  const events: readonly Stamped[] = [
    { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'build a url shortener', ...at(1, 0) },
    { type: 'goal.planning', goalId: 'g1', line: 'build a url shortener', step: '', ...at(2, 1_000) },
    { type: 'turn.delta', turnId: 't1', text: '→ goal g1: planning the url shortener. The plan card follows.', ...at(3, 2_000) },
    { type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2_000, ...at(4, 2_000) },
    { type: 'goal.planning', goalId: 'g1', line: 'build a url shortener', step: 'writing the plan', ...at(5, 3_000) },
  ];
  // Titled as the client titles them (`engine/session.ts`): each goal by the ask its planning said.
  const drawn = (all: readonly Stamped[], now: number): string[] => {
    const s = all.reduce(reduce, initial('x'));
    return text(transcriptLines(s, 80, [], { look, titled: (id) => titleOf(id, { tasks: {}, goals: s.names }), live: liveRowsOf({ tree: emptyTree(), watched: all.reduce(reduceWatched, emptyWatched), now }) }));
  };

  it('ticks a line under the answer with the planner’s step and its clock, and settles it in place once planned', () => {
    const planning = drawn(events, 25_000);
    // Called by its own words, never `goal g1`.
    const line = planning.findIndex((r) => /build a url shortener:\s+planning/u.test(r));
    expect(line).toBeGreaterThan(planning.findIndex((r) => r.includes('The plan card follows')));
    expect(planning[line + 1]).toMatch(/writing the plan.*0m24s/u);
    const planned = drawn([...events, { type: 'goal.planned', goalId: 'g1', line: 'build a url shortener', tasks: [{ line: 'a', mode: 'implement', dependsOn: [] }, { line: 'b', mode: 'implement', dependsOn: [0] }], estimate: null, note: '', file: '', ...at(6, 30_000) }], 31_000);
    expect(planned.some((r) => /build a url shortener:\s+planned\s+2 tasks/u.test(r))).toBe(true);
    expect(planned.join('\n')).not.toMatch(/writing the plan/u);
  });

  it('stops ticking when the planner could not answer and the goal waits', () => {
    const waited = drawn([...events, { type: 'goal.waiting', goalId: 'g1', taskId: '', reason: 'the planner could not answer', words: '', ...at(6, 30_000) }], 31_000);
    expect(waited.join('\n')).not.toMatch(/writing the plan/u);
  });

  it('names a goal by the words Briefy heard for it, by its id where it heard none, and draws the reply as written', () => {
    const merged = drawn([...events, { type: 'goal.merged', goalId: 'g1', branch: 'feat/url-shortener', ...at(6, 30_000) }, { type: 'goal.merged', goalId: 'g2', branch: 'fix/login', ...at(7, 31_000) }], 32_000);
    expect([merged.some((r) => /build a url shortener:\s+merged\s+feat\/url-shortener/u.test(r)), merged.some((r) => /\bg2\s+merged\s+fix\/login/u.test(r))]).toEqual([true, true]);
    // The reply says `goal g1`, and is drawn as it was written.
    expect(merged.some((r) => r.includes('→ goal g1: planning the url shortener'))).toBe(true);
  });
});
