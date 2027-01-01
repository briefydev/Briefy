import { afterEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type StreamEvent } from '../providers/types.js';
import * as git from './daemon-git.js';
import { rawSpawn } from './fixture.js';
import type { SendOptions, WorkerEvent } from './adapter.js';
import { rawAdapter } from './raw.js';
import { EVIDENCE_RULE } from '../core/worker-instructions.js';
import { CHECKPOINT_PROMPT, confidenceOf, cutToHeadline, emptyReport, FACTS_PROMPT, HEADLINE_CHARS, headlineFault, headlineOf, NO_HEADLINE, outputShapesFor, parseWorkerOutput, reportingEvents, REPORT_PROMPT, tickOf, workerOutputJsonSchema, workerOutputStrictSchema, type ReportContext } from './report.js';
import { NO_SUMMARY } from './report-salvage.js';

const OUTPUT_SHAPES = outputShapesFor('implement');

afterEach(() => { vi.restoreAllMocks(); });

describe('worker output', () => {
  const mustFix = (check: unknown) => ({ path: 'src/a.ts', line: 1, severity: 'must-fix', claim: 'half(6) is 2', check });
  it('keeps each must-fix and its executable check together on both report transports', () => {
    const check = { file: 'proof/check.cjs', content: 'assert.equal(half(6), 3);', run: 'node proof/check.cjs' };
    const report = { kind: 'report', summary: 'Read the change', findings: [mustFix(check)] };
    for (const source of [report, JSON.stringify(report)]) {
      expect(parseWorkerOutput(source)).toMatchObject({ findings: [{ claim: 'half(6) is 2', check }] });
    }
    expect(JSON.stringify(workerOutputStrictSchema)).toContain('"check"');
    expect(outputShapesFor('review')).toContain('"check":{');
    for (const prompt of [REPORT_PROMPT, ...(['implement', 'investigate', 'browse', 'run'] as const).map(outputShapesFor)]) expect(prompt).not.toContain('"check"');
  });
  // Another CLI's reviewer may answer the mark loosely, or as null where its schema is strict: the finding stays, unmarked.
  it('keeps a finding whose mark of a change nobody asked for is out of its words, unmarked', () => {
    const marked = { path: 'money.py', line: 8, severity: 'nit', claim: 'rounds half up', unasked: 'changes-behaviour', effect: 'round_money(2.675) was 2.67, is 2.68' };
    const read = parseWorkerOutput({ kind: 'report', summary: 'Read the change', findings: [marked, { ...marked, unasked: 'yes', effect: null }, { ...marked, unasked: null }] });
    expect(read?.kind === 'report' ? read.findings.map((f) => [f.unasked, f.effect]) : read).toEqual([['changes-behaviour', 'round_money(2.675) was 2.67, is 2.68'], [undefined, undefined], [undefined, 'round_money(2.675) was 2.67, is 2.68']]);
  });
  const contentOf = (content: string, file = 'proof/check.test.ts'): unknown => {
    const read = parseWorkerOutput({ kind: 'report', summary: 'Read the change', findings: [mustFix({ file, content, run: `npx vitest run ${file}` })] });
    return read?.kind === 'report' ? read.findings[0]?.check?.content ?? read : read;
  };
  // Bench, 2026-11-23: 4 of 15 reviewer reports escaped the check's line breaks twice; the file was one comment line.
  it('reads a check sent with escaped line breaks as the file its reviewer meant, and leaves real files alone', () => {
    const lines = ['// the request sentence under test', "import { it, expect } from 'vitest';", '/* two', 'lines */', "it('keeps each literal', () => {", "  expect('a\\nb'.split(/[^\\n/]\\//u)).toEqual([`a\\nb`, 6 / 2, \"c\\nd\"]);", '});', ''];
    expect(contentOf(lines.join('\\n'))).toBe(lines.join('\n'));
    const real = "const said = 'one\\ntwo';\nconsole.log(said);\n";
    expect(contentOf(real)).toBe(real);
    expect(contentOf("console.log('one\\ntwo')")).toBe("console.log('one\\ntwo')");
  });
  it('reads the slash that closes a tag, and the one after return, as what each is', () => {
    const nested = ["it('draws the bar', () => {", '  const drawn = render(', '    <Box>', '      <Bar model={m} />', '    </Box>,', '  );', "  expect(drawn.lastFrame()).toContain('bar');", '});', ''];
    expect(contentOf(nested.join('\\n'), 'proof/bar.test.tsx')).toBe(nested.join('\n'));
    const alone = ["it('draws the bar', () => {", '  render(<Bar model={m} />);', '  expect(seen).toBe(1);', '});', ''];
    expect(contentOf(alone.join('\\n'), 'proof/bar.test.tsx')).toBe(alone.join('\n'));
    const returned = ['const twoLines = (text) => {', '  return /a\\nb/u.test(text);', '};', "it('sees both', () => { expect(twoLines('a\\nb')).toBe(true); });", ''];
    expect(contentOf(returned.join('\\n'))).toBe(returned.join('\n'));
  });
  it('repairs only a file it can read as JavaScript: another language stays as its reviewer sent it', () => {
    const python = ['def test_empty_cart():', '    print("briefy-test-ran proof/test_cart.py")', "    # The worker's tests never pass an empty list", '    assert total([]) == 0', "    # Briefy's line above shows the case ran", ''].join('\\n');
    expect(contentOf(python, 'proof/test_cart.py')).toBe(python);
    for (const file of ['proof/check.mjs', 'proof/check.cts', 'proof/check.JSX']) expect(contentOf("// one\\nconsole.log('two');", file)).toBe("// one\nconsole.log('two');");
  });
  // A must-fix with no check Briefy can run is a note at once (`round-check.ts NO_CHECK`): a malformed check costs the
  // finding its check, never its place in the verdict, and it reads back the same after storage.
  it('keeps a must-fix whose check is malformed, with no check, after storage too', () => {
    const read = parseWorkerOutput({ kind: 'report', summary: 'Read the changed code', findings: [mustFix({ file: 'proof/check.cjs', content: 'assert.ok(true)' })] });
    expect(read).toMatchObject({ findings: [{ claim: 'half(6) is 2', check: null }] });
    expect(read?.kind === 'report' && read.findingsSourceValid).toBeFalsy();
    expect(parseWorkerOutput(JSON.stringify(read))).toEqual(read);
  });
  it('publishes a top-level object schema (vendors reject bare unions)', () => {
    expect(workerOutputJsonSchema['type']).toBe('object');
    expect(workerOutputJsonSchema['$schema']).toBeUndefined();
  });
  it('parses a report and a checkpoint from text or objects, and rejects the wrong shape', () => {
    const report = { kind: 'report', summary: 's', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 0.5, done_when: [] };
    expect(parseWorkerOutput(JSON.stringify(report))?.kind).toBe('report');
    expect(parseWorkerOutput({ kind: 'checkpoint', goal: 'g', done: [], remaining: ['x'], decisions: [], files_touched: [], open_questions: [] })?.kind).toBe('checkpoint');
    expect(parseWorkerOutput({ kind: 'report', summary: 's' })?.kind).toBe('report');
    expect(parseWorkerOutput(JSON.stringify({ kind: 'report', summary: 'ok', changes: null, decisions: null, confidence: null, goal: null }))).toMatchObject({ kind: 'report', summary: 'ok', changes: [], confidence: null });
    expect(parseWorkerOutput({ kind: 'report' })).toBeNull();
    expect(parseWorkerOutput('not json')).toBeNull();
  });
  it('normalizes final prose under a report context and attaches its identity to structured reports', () => {
    const context = { brief: 'current.signed' };
    expect(parseWorkerOutput('Added retry handling.\n\nChecked the failing upload.', context)).toMatchObject({
      kind: 'report', brief: 'current.signed', summary: 'Added retry handling.', notes: 'Added retry handling.\n\nChecked the failing upload.',
      changes: [], confidence: null, findingsSourceValid: false,
    });
    for (const brief of [undefined, null, '', 'current.signed']) {
      expect(parseWorkerOutput({ kind: 'report', summary: 'Added retry handling', brief }, context)).toMatchObject({ brief: 'current.signed', summary: 'Added retry handling' });
    }
    expect(parseWorkerOutput('```json\n{"summary":"Checked uploads"}\n```', context)).toMatchObject({ kind: 'report', brief: 'current.signed', summary: 'Checked uploads' });
    expect(parseWorkerOutput('Added retry handling.')).toBeNull();
  });
  it('rejects explicit wrong identities and malformed final output under a report context without turning them into prose', () => {
    const context = { brief: 'current.signed' };
    for (const raw of [
      { kind: 'report', summary: 'done', brief: 'another.signed' },
      JSON.stringify({ kind: 'report', summary: 'done', brief: 'another.signed' }),
      '```json\n{"kind":"report","summary":"done","brief":"another.signed"}\n```',
      { kind: 'report', summary: 'done', brief: 42 },
      { kind: 'report', summary: 42, brief: 'current.signed' },
      '{"kind":"report",',
      '[]', 'null', '   ',
      { kind: 'checkpoint' },
    ]) expect(parseWorkerOutput(raw, context)).toBeNull();
  });
  it('preserves checkpoints and SDK structured report evidence under a report context', () => {
    const context = { brief: 'current.signed' };
    const checkpoint = { kind: 'checkpoint', goal: 'finish retries', remaining: ['check uploads'], failed_attempts: ['no response'] };
    expect(parseWorkerOutput(checkpoint, context)).toEqual(parseWorkerOutput(checkpoint));
    for (const summary of ['', 'I checked uploads. All checks passed.']) {
      const structured = { kind: 'report', summary, findings: [], done_when: [{ criterion: 'upload retries', met: true, evidence: 'passed', command: 'check-upload' }] };
      expect(parseWorkerOutput(structured, context)).toEqual({ ...parseWorkerOutput(structured), brief: 'current.signed' });
    }
  });
  // S80: a review that left its confidence out was read as 0.5 and printed as the reviewer's own word.
  it('keeps a confidence left out as unknown, never a number the worker did not say', () => {
    const left = parseWorkerOutput({ kind: 'report', summary: 'reviewed', findings: [] });
    expect(left?.kind === 'report' ? left.confidence : 'not a report').toBeNull();
    expect(confidenceOf(null)).toBe('unknown');
    const said = parseWorkerOutput({ kind: 'report', summary: 'reviewed', confidence: 0.35 });
    expect(said?.kind === 'report' ? confidenceOf(said.confidence) : '').toBe('0.35');
  });
  // Investigate #517: what a leg found travels to the next one. A place the handoff cannot point at is refused item by
  // item, and never costs the checkpoint itself.
  it('reads the places a checkpoint found, and drops the ones that name no file or no line', () => {
    const found = [{ path: 'src/a.ts', line: 42, claim: 'the cap is read here' }, { path: '  ', line: 3, claim: 'blank path' }, { path: 'src/b.ts', line: 0, claim: 'no line' }, { path: 'src/c.ts', line: 7 }, 'src/d.ts:9 sentence'];
    const out = parseWorkerOutput({ kind: 'checkpoint', goal: 'g', remaining: ['x'], found });
    expect(out?.kind === 'checkpoint' ? out.found : null).toEqual([{ path: 'src/a.ts', line: 42, claim: 'the cap is read here' }]);
    const none = parseWorkerOutput({ kind: 'checkpoint', goal: 'g', remaining: ['x'], found: null });
    expect(none?.kind === 'checkpoint' ? none.found : null).toEqual([]);
    expect(JSON.stringify(workerOutputStrictSchema)).toContain('"found"');
    expect(REPORT_PROMPT).toContain('found — {path, line, claim}');
    expect(REPORT_PROMPT).toContain('the next leg continues from what you write there, not from your memory');
  });
  it.each(['implement', 'review'] as const)('the shapes written out for a %s terminal worker are accepted by the parser', (mode) => {
    const examples = [...outputShapesFor(mode).matchAll(/\{.*?\}(?=;| —)/gu)].map((m) => m[0]);
    expect(examples).toHaveLength(2);
    expect(examples.map((e) => parseWorkerOutput(e)?.kind)).toEqual(['report', 'checkpoint']);
  });
  // 2026-11-16: the per-line proof was 53% of a first report on 11 agent legs, and no gate read it. A builder now lists
  // only the lines it did not meet or that do not apply; a checkpoint still ticks what it proved for its successor.
  it('asks a builder for no command or output on the acceptance lines, only the ones it did not meet or that do not apply', () => {
    expect(EVIDENCE_RULE).toMatch(/lists? only the a/iu);
    expect(REPORT_PROMPT).toContain('done_when, the acceptance lines you did not meet or that do not apply, each with why in evidence');
    for (const ask of [EVIDENCE_RULE, REPORT_PROMPT]) expect(ask).not.toMatch(/tail of|the command that proved/u);
    expect(CHECKPOINT_PROMPT).toContain('a tick against each criterion you have actually proved');
  });
  // Row 13: drive2's #1 had two words for "does not apply here" and ticked both lines against its own evidence.
  it('reads a third answer for an acceptance line — does not apply — from either wire, and never as a tick', () => {
    const lines = [
      { criterion: 'say so in one line of the docs', met: false, evidence: 'no per-method docs exist', applies: false },
      { criterion: 'carry a type, never `any`', met: true, evidence: 'plain JS', applies: false },
      { criterion: 'npm test passes', met: true, evidence: 'pass 15', applies: null },
      { criterion: 'the new path is tested', met: false, evidence: '' },
    ];
    const out = parseWorkerOutput({ kind: 'report', summary: 's', done_when: lines });
    expect(out?.kind === 'report' ? out.done_when.map(tickOf) : []).toEqual(['moot', 'moot', 'met', 'unmet']);
    expect(JSON.stringify(workerOutputStrictSchema)).toContain('"applies"');
    expect(OUTPUT_SHAPES).toContain('applies: false');
  });
  it('reads the synonyms a terminal worker reaches for as the change kinds they mean, and keeps the wire schema an enum', () => {
    const out = parseWorkerOutput({ kind: 'report', summary: 's', changes: [{ path: 'a', kind: 'created', note: '' }, { path: 'b', kind: 'removed', note: '' }] });
    expect(out?.kind === 'report' ? out.changes.map((c) => c.kind) : []).toEqual(['added', 'deleted']);
    const unknown = parseWorkerOutput({ kind: 'report', summary: 's', changes: [{ path: 'a', kind: 'exploded', note: '' }, { path: 'b', kind: 'added', note: '' }] });
    expect(unknown?.kind === 'report' ? unknown.changes.map((c) => c.path) : null).toEqual(['b']);
    expect(JSON.stringify(workerOutputJsonSchema)).toContain('"added"');
  });

  it('reads the questions that need an answer apart from what was left open, and an older output as left open', () => {
    const read = (o: object): unknown => { const out = parseWorkerOutput(o); return [out?.needs_answer, out?.open_questions]; };
    const [needs_answer, open_questions] = [['Postgres or SQLite'], ['Assumed a TTL']];
    expect(read({ kind: 'checkpoint', goal: 'g', needs_answer, open_questions })).toEqual([needs_answer, open_questions]);
    expect(read({ kind: 'report', summary: 's', needs_answer, open_questions })).toEqual([needs_answer, open_questions]);
    expect(read({ kind: 'checkpoint', goal: 'g', open_questions })).toEqual([[], open_questions]);
    expect(read({ kind: 'report', summary: 's', open_questions })).toEqual([undefined, open_questions]);
  });

  // One out-of-range field threw the whole report away, and nothing said which.
  it('drops only what the schema refuses, keeps the rest, and says in its notes what was dropped', () => {
    const out = parseWorkerOutput({ kind: 'report', summary: 'retry on 429', confidence: 85, decisions: 'one, two', changes: [{ path: 'a.ts', kind: 'modified' }, { path: 'b.ts', kind: 'added', note: 'new' }], open_questions: ['which limit?'], notes: 'why' });
    expect(out?.kind === 'report' ? [out.summary, out.confidence, out.decisions, out.changes.map((c) => c.path), out.open_questions] : null)
      .toEqual(['retry on 429', null, [], ['b.ts'], ['which limit?']]);
    const notes = out?.kind === 'report' ? out.notes ?? '' : '';
    expect(notes.startsWith('why\n\nBriefy dropped what the report schema refused — ')).toBe(true);
    expect(['decisions:', 'changes.0.note:', 'confidence:'].filter((field) => notes.includes(field))).toHaveLength(3);
    expect(parseWorkerOutput({ kind: 'report' })).toBeNull();
    expect(parseWorkerOutput({ kind: 'report', brief: 'b1', summary: 7 })).toBeNull();
  });

  // A report with no summary was refused whole: its changes, decisions and findings went with it.
  it('keeps everything a report said when its summary is left out, and names the field', () => {
    const said = { changes: [{ path: 'a.ts', kind: 'modified', note: 'retry' }], decisions: ['kept the old limit'], confidence: 0.5 };
    const read = (raw: Record<string, unknown>): readonly unknown[] | null => {
      const out = parseWorkerOutput(raw);
      return out?.kind === 'report' ? [out.summary, out.changes.map((c) => c.path), out.decisions, out.confidence, (out.notes ?? '').split(' — ')[1]] : null;
    };
    expect(read({ kind: 'report', ...said })).toEqual(['no headline: the report had no summary', ['a.ts'], ['kept the old limit'], 0.5, 'summary: left out']);
    expect(read({ kind: 'report', summary: 7, ...said })?.slice(0, 3)).toEqual([NO_SUMMARY, ['a.ts'], ['kept the old limit']]);
    // With a report asked for, the kind left out too is the asked one, and the rest is kept the same way.
    const asked = parseWorkerOutput(JSON.stringify(said), { brief: 'b1' });
    expect(asked?.kind === 'report' ? [asked.summary, asked.decisions, asked.brief] : null).toEqual([NO_SUMMARY, ['kept the old limit'], 'b1']);
    // A checkpoint without its goal keeps what it did say.
    const checkpoint = parseWorkerOutput({ kind: 'checkpoint', done: ['read the store'], remaining: ['write the test'], hypothesis: 'the lock is leaked' });
    expect(checkpoint?.kind === 'checkpoint' ? [checkpoint.goal, checkpoint.done, checkpoint.remaining, checkpoint.hypothesis] : null).toEqual(['', ['read the store'], ['write the test'], 'the lock is leaked']);
  });

  // Row 52, item 3: what the work stood on, by the ids its brief printed. A worker writes `#4` as readily as 4, and a
  // report is never lost to that — nor to one entry with no id at all.
  it('reads the facts a report stood on and the ones it found wrong, by id, in either spelling', () => {
    const out = parseWorkerOutput({ kind: 'report', summary: 's', facts_used: [3, '#4', 'four'], facts_wrong: [{ id: '#5', why: 'gone' }, { why: 'no id' }] });
    expect(out?.kind === 'report' ? [out.facts_used, out.facts_wrong] : null).toEqual([[3, 4], [{ id: 5, why: 'gone' }]]);
    expect(JSON.stringify(workerOutputStrictSchema)).toContain('"facts_used"');
    // Asked only of a brief that prints a fact's #id (`legs.ts contractFor`), never of every worker.
    for (const field of ['facts_used', 'facts_wrong']) {
      expect(FACTS_PROMPT).toContain(field);
      for (const always of [REPORT_PROMPT, OUTPUT_SHAPES]) expect(always).not.toContain(field);
    }
  });
  // A report asks for what something reads and says how the work is taken back; how to work is the project's and the
  // CLI's own.
  it('asks a builder only for the fields something reads, how the work is handed back, and no habit of Briefy’s', () => {
    const asked = ['summary', 'changes', 'commit', 'brief', 'done_when', 'needs_answer', 'open_questions', 'risks', 'decisions', 'notes', 'conflict', 'conflict_sides'];
    for (const field of asked) expect(REPORT_PROMPT).toContain(field);
    const example: unknown = JSON.parse(/\{.*?\}(?=;| —)/u.exec(outputShapesFor('implement'))?.[0] ?? '{}');
    expect(Object.keys(example ?? {})).toEqual(['kind', ...asked]);
    for (const habit of ['lessons', 'confidence', 'headline', 'no story', 'commit hashes', 'Keep your work on disk', 'If the task is large', 'when: <the situation>', 'because <Z>']) {
      for (const said of [REPORT_PROMPT, OUTPUT_SHAPES]) expect(said).not.toContain(habit);
    }
    for (const kept of ['Briefy commits your uncommitted work with that message when you report', 'Do not push or open a pull request yourself', 'do not edit, weaken or special-case a test', 'output kind "checkpoint" instead']) expect(REPORT_PROMPT).toContain(kept);
  });

  it('keeps a report whose findings list is not a review\'s, and keeps a review\'s findings whole', () => {
    // The contract a non-review worker gets never mentions `findings`; workers still filled it with sentences and the
    // strict item shape threw the entire report away. Three finished tasks were announced as having produced nothing
    // (2026-09-04, #39 #41 #42).
    const base = { kind: 'report', summary: 'did the thing', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 0.9, done_when: [] };
    const sentences = parseWorkerOutput(JSON.stringify({ ...base, findings: ['the function is correct', 'tests pass'] }));
    expect(sentences?.kind).toBe('report');
    expect(sentences?.kind === 'report' && sentences.summary).toBe('did the thing');
    expect(sentences?.kind === 'report' && sentences.findings).toEqual([]);
    // A real review loses nothing, and a malformed entry beside a good one does not take the good one with it.
    const real = { path: 'src/a.ts', line: 12, severity: 'must-fix' as const, claim: 'unbounded loop' };
    const mixed = parseWorkerOutput(JSON.stringify({ ...base, findings: [real, { severity: 'info', summary: 'nice' }] }));
    expect(mixed?.kind === 'report' && mixed.findings).toEqual([real]);
  });
  // A report face is a headline, Changed, Proved, Needs you and Risks — the facts are fields.
  it('reads the fields the report face draws: a file\'s +a −d, a line\'s command, risks and notes', () => {
    const out = parseWorkerOutput({ kind: 'report', summary: 's', changes: [{ path: 'a.ts', kind: 'modified', note: 'n', added: 12, removed: 3 }], done_when: [{ criterion: 'c', met: true, command: 'npm test', evidence: 'ok' }], risks: ['r'], notes: 'why' });
    expect(out?.kind === 'report' ? [out.changes[0]?.added, out.changes[0]?.removed, out.done_when[0]?.command, out.risks, out.notes] : null).toEqual([12, 3, 'npm test', ['r'], 'why']);
    expect(parseWorkerOutput({ kind: 'report', summary: 's', risks: null, notes: null })).not.toBeNull();
    for (const field of ['"risks"', '"notes"', '"command"']) expect(JSON.stringify(workerOutputStrictSchema)).toContain(field);
    // A file's +a −d come from its commits: the worker is never asked for them, and a stored report keeps them.
    expect(JSON.stringify(workerOutputStrictSchema)).not.toContain('"removed"');
    for (const said of [REPORT_PROMPT, OUTPUT_SHAPES]) for (const word of ['one line saying what changed', 'notes']) expect(said).toContain(word);
    expect(REPORT_PROMPT).toContain('risks');
  });

  // The final race, 2026-12-03: a commit worded from the headline knew nothing of the repo's rule for a body.
  it('asks every worker for its commit message in one spelling, and reads it back', () => {
    for (const told of [REPORT_PROMPT, OUTPUT_SHAPES, JSON.stringify(workerOutputStrictSchema)]) expect(told).toContain('as this repo’s commit rules and its commit-msg hook ask');
    const read = (commit: string | null): unknown => { const out = parseWorkerOutput({ kind: 'report', summary: 's', commit }); return out?.kind === 'report' ? out.commit : 'no report'; };
    expect([read('Add the total\n\nRefs: SHOP-41'), read(null)]).toEqual(['Add the total\n\nRefs: SHOP-41', undefined]);
  });

  it('finds no fault in a headline, and names the one a story has', () => {
    expect(headlineFault('Retry an upload three times, then give up')).toBe('');
    expect(headlineFault('Store deadbeef as the sentinel')).toBe('');
    expect(headlineFault('x'.repeat(HEADLINE_CHARS + 1))).toContain('characters');
    expect(headlineFault('Added the retry\nand its test')).toContain('more than one line');
    expect(headlineFault('Added the retry. Then the test.')).toContain('more than one line');
    expect(headlineFault('I started by reading the route')).toContain('story');
    expect(headlineFault('Landed the retry as 3f9a2c1d')).toContain('hash');
  });

  // The review of task #331: a hash taken out alone left the words that brought it in — `Added the retry in`.
  it('comes to a headline from any summary: its first sentence, no hash nor the words that named it, under the limit', () => {
    expect(headlineOf('Added the retry in 3f9a2c1d. I started by reading the route.')).toBe('Added the retry.');
    expect(headlineOf('Added the retry (see 3f9a2c1d) to the upload')).toBe('Added the retry to the upload');
    expect(headlineOf('Added the retry, commits 3f9a2c1 and 4e5f6a7')).toBe('Added the retry');
    expect(headlineOf('Added the retry in **3f9a2c1d**.')).toBe('Added the retry.');
    expect(headlineOf('Added the retry in _3f9a2c1d_ and ~~4e5f6a7b~~')).toBe('Added the retry');
    expect(headlineOf('Added the retry in [3f9a2c1d] to the upload')).toBe('Added the retry to the upload');
    expect(headlineOf('Store deadbeef as the sentinel')).toBe('Store deadbeef as the sentinel');
    expect(headlineOf('3f9a2c1d 4e5f6a7b')).toBe(NO_HEADLINE);
    expect(headlineOf('Retry an upload\nthen the rest')).toBe('Retry an upload');
    expect(headlineOf('word '.repeat(200)).length).toBeLessThanOrEqual(HEADLINE_CHARS);
  });

  // The bound's last answer: a summary still not a headline becomes its headline, the whole kept in notes for the
  // trace; a headline passes as it is.
  it('cuts a story to its headline and keeps the whole in notes, and leaves a headline alone', () => {
    const report = { kind: 'report' as const, summary: 'Retry an upload three times', notes: 'read the route first', confidence: 0.5, findings: [], done_when: [], lessons: [], open_questions: [], decisions: [], changes: [] };
    expect(cutToHeadline(report)).toBe(report);
    const story = 'I added the retry in 3f9a2c1d. Then I read the route and wrote its test.';
    expect(cutToHeadline({ ...report, summary: story })).toMatchObject({ summary: 'I added the retry.', notes: `read the route first\n\n${story}` });
  });
});

const runFinal = async (text: string, report: ReportContext | undefined, before?: StreamEvent) => {
  const requests: ChatRequest[] = [];
  const provider: Provider = {
    id: 'openai', toolMode: 'dispatch', keepsHistory: false, close: vi.fn(() => Promise.resolve()),
    // eslint-disable-next-line @typescript-eslint/require-await
    async *stream(request): AsyncIterable<StreamEvent> {
      requests.push({ ...request, messages: [...request.messages] });
      if (requests.length === 1 && before !== undefined) yield before;
      else if (requests.length === (before === undefined ? 1 : 2)) yield { type: 'delta', text };
      else yield { type: 'tool_call', call: { id: 'report-1', name: 'report', input: emptyReport({ summary: 'Tool report' }) } };
      yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: null };
    },
  };
  const worker = rawAdapter({ id: 'raw-openai', model: 'stand-in', window: 1000, quota: 'api', open: () => provider }).spawn(rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }));
  const events: WorkerEvent[] = [];
  const stream = worker.send('fix retries', undefined, report);
  try { for await (const event of stream) events.push(event); }
  finally { await worker.close(); }
  return { events, requests };
};

/** git as a branch whose commits hold these files answers it: the tip, then the numstat and name-status listings. */
const commits = (numstat: string, names: string) => vi.spyOn(git, 'daemonGit').mockImplementation((_cwd, args) => Promise.resolve(ok(args[0] === 'rev-parse' ? 'task-tip' : args.includes('--numstat') ? numstat : names)));

describe('the shared task boundary', () => {
  const tree = { path: '/task', base: 'task-base' };
  // 2026-11-16: an SDK report's own file list and counts were kept as the worker wrote them, and 5 of 11 agent legs spent
  // a turn reading their own commit back to count them. Its words stay its own; which files changed is the commits'.
  it.each([false, true])('reads SDK output\'s files from its commits, with no report context (salvage=%s)', async (salvage) => {
    const read = commits('2\t1\tupload.ts\0', 'M\0upload.ts\0');
    const said = { findings: [], done_when: [{ criterion: 'upload checks', met: true, evidence: 'passed' }] };
    const outputs = ['', 'I checked uploads. All checks passed.'].map((summary) => emptyReport({ summary, ...said, changes: [{ path: 'uncommitted.ts', kind: 'modified', note: 'pending upload fix' }, { path: 'upload.ts', kind: 'added', note: 'retry on 503' }] }));
    const filled = outputs.map((output) => ({ ...output, changes: [{ path: 'upload.ts', kind: 'modified', added: 2, removed: 1, note: 'retry on 503' }], unheld: ['uncommitted.ts'] }));
    let attached: ReportContext | undefined;
    let handling: SendOptions | undefined;
    const worker = {
      // eslint-disable-next-line @typescript-eslint/require-await
      async *send(_input: string, _signal?: AbortSignal, report?: ReportContext, options?: SendOptions): AsyncIterable<WorkerEvent> {
        attached = report;
        handling = options;
        for (const output of outputs) yield { type: 'output', output };
      },
    };
    const events: WorkerEvent[] = [];
    for await (const event of reportingEvents(worker, 'check uploads', { signal: new AbortController().signal, tree, salvage })) events.push(event);
    expect(handling).toEqual(salvage ? { noReport: 'defer' } : undefined);
    expect(attached).toBeUndefined();
    expect(events).toEqual(filled.map((output) => ({ type: 'output', output })));
    expect(read.mock.calls.filter(([, args]) => args[0] === 'diff')).toHaveLength(4);
  });
  const structured = async (output: ReturnType<typeof emptyReport>, base = tree.base): Promise<WorkerEvent[]> => {
    const seen: WorkerEvent[] = [];
    // eslint-disable-next-line @typescript-eslint/require-await
    const worker = { async *send(): AsyncIterable<WorkerEvent> { yield { type: 'output', output }; } };
    for await (const event of reportingEvents(worker, 'check uploads', { signal: new AbortController().signal, tree: { ...tree, base } })) seen.push(event);
    return seen;
  };
  it('puts the files the worker wrote about first, in its order, matching a path named from a folder down but never a mere suffix', async () => {
    commits('1\t0\tsrc/a.ts\0' + '3\t3\tsrc/b.ts\0' + '5\t0\tsrc/data.ts\0', 'M\0src/a.ts\0M\0src/b.ts\0A\0src/data.ts\0');
    const [event] = await structured(emptyReport({ summary: 'Retries', changes: [{ path: 'Briefy/src/b.ts', kind: 'modified', note: 'the retry' }, { path: 'a.ts', kind: 'modified', note: 'the guard' }, { path: 'ata.ts', kind: 'added', note: 'invented' }] }));
    expect(event).toMatchObject({ type: 'output', output: { unheld: ['ata.ts'], changes: [{ path: 'src/b.ts', note: 'the retry', added: 3 }, { path: 'src/a.ts', note: 'the guard' }, { path: 'src/data.ts', kind: 'added', note: '' }] } });
  });
  it('holds a folder the worker named where its commits hold a file in it, and no folder they do not touch', async () => {
    commits('1\t0\tshared/src/rest.ts\0' + '1\t0\tserver/src/routes/auth.ts\0', 'A\0shared/src/rest.ts\0A\0server/src/routes/auth.ts\0');
    const named = ['shared/', 'shared', 'server/src/routes/', 'src/routes', 'kanban/shared/', 'share', 'client/', 'shared/src/rest'];
    const [event] = await structured(emptyReport({ summary: 'Foundation', changes: named.map((path) => ({ path, kind: 'added' as const, note: 'its words' })) }));
    expect(event).toMatchObject({ type: 'output', output: { unheld: ['share', 'client/', 'shared/src/rest'] } });
    // A folder's words are about all of it, so no one file in it is given them.
    expect(event).toMatchObject({ output: { changes: [{ path: 'shared/src/rest.ts', note: '' }, { path: 'server/src/routes/auth.ts', note: '' }] } });
  });
  it('keeps a structured report\'s own list where git cannot be read or there is no base, as before', async () => {
    const own = emptyReport({ summary: 'Retries', changes: [{ path: 'src/a.ts', kind: 'modified', note: 'the retry', added: 2, removed: 0 }] });
    const read = vi.spyOn(git, 'daemonGit').mockResolvedValue(err(new Error('git read refused')));
    expect([await structured(own), await structured(own, '')]).toEqual([[{ type: 'output', output: own }], [{ type: 'output', output: own }]]);
    expect(read.mock.calls.filter(([, args]) => args[0] === 'rev-parse')).toHaveLength(1);
  });
  it('keeps what a stored report named that its commits do not hold through a second reading', () => {
    expect(parseWorkerOutput(JSON.stringify(emptyReport({ summary: 'Docs', unheld: ['README.md'] })))).toMatchObject({ unheld: ['README.md'] });
    expect(parseWorkerOutput(JSON.stringify(emptyReport({ summary: 'Docs' })))).not.toHaveProperty('unheld');
  });
});

describe('raw final message reporting', () => {
  it.each([
    { text: 'Stopped with upload checks remaining.', expected: { type: 'error', message: 'report did not match the schema' } },
    { text: 'Here is the handoff:\n```json\n{"kind":"checkpoint","goal":"finish retries","remaining":["check uploads"]}\n```', expected: { type: 'output', output: { kind: 'checkpoint', goal: 'finish retries', remaining: ['check uploads'] } } },
  ])('handles a checkpoint ask without completing the task: $text', async ({ text, expected }) => {
    const { events, requests } = await runFinal(text, { brief: 'current.signed', checkpoint: true });
    expect(requests).toHaveLength(1);
    expect(events.at(-1)).toMatchObject(expected);
  });
  it('finishes a report-context turn with its last message without requiring a report tool call', async () => {
    const { events, requests } = await runFinal('Added upload retries.\n\nUpload checks pass.', { brief: 'current.signed' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.prefix).toContain('give your final message');
    expect(requests[0]?.prefix).not.toContain('Never answer in prose');
    expect(requests[0]?.tools.map((tool) => tool.name)).not.toContain('report');
    expect(requests[0]?.tools.map((tool) => tool.name)).toContain('read_file');
    expect(events.filter((event) => event.type === 'tool')).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'output', source: 'final-message', output: { brief: 'current.signed', summary: 'Added upload retries.', notes: 'Added upload retries.\n\nUpload checks pass.' } });
  });
  it('keeps the report tool instructions and continues to the report tool with no report context', async () => {
    const { events, requests } = await runFinal('I will check the upload.', undefined);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.prefix).toContain('Never answer in prose instead of calling `report`');
    expect(requests[0]?.tools.map((tool) => tool.name)).toContain('report');
    expect(requests[1]?.messages.at(-1)).toEqual({ role: 'user', content: 'Continue with the tools, and call `report` when done.' });
    expect(events.at(-1)).toMatchObject({ type: 'output', output: { summary: 'Tool report' } });
  });
  // A local model wrote its report as JSON after a sentence, and it was read as no report, then as prose.
  it.each([
    `Here is my report: ${JSON.stringify(emptyReport({ summary: 'Added retries' }))}`,
    `I used {braces} in "a.ts". Report:\n\`\`\`json\n${JSON.stringify(emptyReport({ summary: 'Added retries', notes: 'kept "}" as is' }))}\n\`\`\`\nThat is all {.`,
    `Example {"kind":"none"} first, then ${JSON.stringify(emptyReport({ summary: 'Added retries' }))} and {"kind":"report","summary":"a later one"}`,
  ])('reads the first JSON report that fits wherever it starts in the final message: %s', async (text) => {
    const { events, requests } = await runFinal(text, undefined);
    expect(requests).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: 'output', source: 'final-message', output: { kind: 'report', summary: 'Added retries' } });
  });
  // An object an answer quoted had no kind, yet the context made it the report: a confidence of 1 from a config line, or
  // no report at all, and the words that answered were lost.
  it.each([
    'The config now reads {"confidence": 1, "decisions": ["retry thrice"]} and the retries pass.',
    'Set it to {"summary": "y"} in package.json, and the retries pass.',
    'package.json now has {"name":"a","version":"2"}; the retries pass.',
  ])('takes the words of an answer quoting an object with no kind as its report, and the object as nothing: %s', async (text) => {
    const context = { brief: 'current.signed' };
    const { events } = await runFinal(text, context);
    expect(events.at(-1)).toMatchObject({ type: 'output', source: 'final-message', output: { kind: 'report', brief: 'current.signed', notes: text, confidence: null, decisions: [] } });
    expect(parseWorkerOutput(text)).toBeNull();
  });
  // Where no context is given, an object that names no kind is no output, however much of a report it holds.
  it.each([{ summary: 'Added retries' }, { confidence: 0.5, notes: 'kept' }, { summary: 'Added retries', changes: [] }])('reads an object with no kind as no output where no report context is given: %j', (said) => {
    const text = JSON.stringify(said);
    expect([said, text, `\`\`\`json\n${text}\n\`\`\``].map((raw) => parseWorkerOutput(raw))).toEqual([null, null, null]);
  });
  it.each(['', '{"summary":', JSON.stringify(emptyReport({ summary: 'Added retries', brief: 'wrong.signed' }))])('reports unusable final input under a report context to the caller: %s', async (text) => {
    const { events, requests } = await runFinal(text, { brief: 'current.signed' });
    expect(requests).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: 'error', message: 'report did not match the schema' });
  });
  it('continues acting before completing from the next final message under a report context', async () => {
    const { events, requests } = await runFinal('Listed files.', { brief: 'current.signed' }, { type: 'tool_call', call: { id: 'list-1', name: 'list_files', input: { path: '.' } } });
    expect(requests).toHaveLength(2);
    expect(requests[1]?.tools.map((tool) => tool.name)).not.toContain('report');
    expect(requests[1]?.messages.at(-1)).toMatchObject({ role: 'tool', name: 'list_files' });
    expect(events.filter((event) => event.type === 'tool').map((event) => event.name)).toEqual(['list_files']);
    expect(events.at(-1)).toMatchObject({ type: 'output', output: { brief: 'current.signed', summary: 'Listed files.' } });
  });
});
