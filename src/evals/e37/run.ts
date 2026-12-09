// E37 — conversation parity (pain 1): the front has to be a place you would actually talk, not a command line
// that answers in paragraphs. Twenty questions through the real front, four things checked by code —
//
//   · no card: a question is a question, never a permission or a clarification round trip
//   · a fenced code block when the question asks for one ("give me the exact command", "show me a test")
//   · an answer inside the length budget: a repo question does not deserve an essay (R14)
//   · markdown actually used, so the terminal has something to render
//
// The fifth thing — whether it reads as well as a vendor CLI — is the owner's, and cannot be a number. Every
// answer is written out next to its question so it can be read in one sitting.
import { keepForReading, OK_COLUMN, ratio, runEval, sampleOf, write, type EvalCase, type Sample } from '../kit.js';
import { askingFront } from '../front-fixture.js';

type Metrics = { readonly chars: number; readonly fenced: number; readonly asked: number; readonly markdown: number };

const BUDGET_CHARS = 1200;
const WANTS_CODE: ReadonlySet<string> = new Set(['e37-02', 'e37-04', 'e37-06', 'e37-09', 'e37-12', 'e37-17']);
/** Code, not necessarily a fenced block: `npm test` inline is the right shape for a one-word command, and
 *  demanding a fence for it would be demanding worse writing. What is checked is that code came back as code. */
const CODE = /```|`[^`\n]+`/u;
const HALF = 2;
const MARKDOWN = /`[^`]+`|\*\*[^*]+\*\*|^[-*] |^\|/mu;
const READ_AT = 'evals/results/e37-answers.md';

/** What went wrong with this answer, in the words a reader would use. Empty means nothing did. */
const faults = (id: string, text: string, asked: number): readonly string[] =>
  [asked > 0 ? 'opened a card' : '', WANTS_CODE.has(id) && !CODE.test(text) ? 'asked for a command, got prose' : '', text.length > BUDGET_CHARS ? `${String(text.length)} chars, over the ${String(BUDGET_CHARS)} budget` : '', text.trim() === '' ? 'said nothing' : ''].filter((f) => f !== '');

await runEval<Metrics>({
  id: 'e37',
  casesPath: 'src/evals/sets/e37.jsonl',
  defaultLimit: 20,
  columns: [OK_COLUMN, { key: 'code', label: 'code when asked', align: 'right' }, { key: 'chars', label: 'median chars', align: 'right' }, { key: 'md', label: 'markdown', align: 'right' }],
  footer: `gate: no cards · code back whenever code was asked for · every answer under ${String(BUDGET_CHARS)} chars · the owner reads ${READ_AT} for the rest`,
  run: async (cases: readonly EvalCase[]) => {
    const { b } = await askingFront();
    let asked = 0;
    b.bus.subscribe((e) => {
      if (e.type === 'question.asked') asked += 1;
    });
    const samples: Sample<Metrics>[] = [];
    const transcript: string[] = [`# E37 — twenty questions through the front\n\nModel: \`${b.front.candidate}\`. Read these as a conversation: would you rather have asked a vendor CLI?\n`];
    for (const c of cases) {
      const before = asked;
      const r = await b.front.run(c.input);
      const text = r.ok ? r.value.text : `(failed: ${r.error})`;
      const wrong = faults(c.id, text, asked - before);
      write(`  ${c.id} ${String(text.length)} chars${wrong.length === 0 ? '' : ` — ${wrong.join(' · ')}`}`);
      transcript.push(`## ${c.input}\n\n${text}\n`);
      samples.push(sampleOf({ evalId: 'e37', candidate: b.front.candidate, caseId: c.id, ok: wrong.length === 0, note: wrong.join(' · '), metrics: { chars: text.length, fenced: CODE.test(text) ? 1 : 0, asked: asked - before, markdown: MARKDOWN.test(text) ? 1 : 0 } }));
    }
    await b.stop();
    await keepForReading(READ_AT, transcript);
    const clean = samples.filter((s) => s.ok).length;
    const wanted = samples.filter((s) => WANTS_CODE.has(s.caseId));
    const median = [...samples.map((s) => s.metrics.chars)].sort((a, b2) => a - b2)[Math.floor(samples.length / HALF)] ?? 0;
    return [
      {
        candidate: b.front.candidate,
        samples,
        pass: clean === samples.length,
        row: { n: ratio(clean, samples.length), code: ratio(wanted.filter((s) => s.metrics.fenced === 1).length, wanted.length), chars: String(median), md: ratio(samples.filter((s) => s.metrics.markdown === 1).length, samples.length) },
      },
    ];
  },
});
