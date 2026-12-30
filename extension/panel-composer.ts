// The composer's own keys on the page: Esc stops the answer under way and the arrows walk the lines typed earlier, as
// `panel-keys.ts` decides. Enter stays with the form.
import { must } from './page.js';
import { composerKey, historyOf, type History } from './panel-keys.js';
import type { Lines } from './panel-lines.js';
import type { Stop } from './panel-stop.js';

type Options = { readonly input: HTMLElement; readonly lines: Pick<Lines, 'typedLines'>; readonly stop: Pick<Stop, 'running' | 'press'>; /** The field's words changed. */ readonly fit: () => void };
/** The keys wired to the field; what comes back is the walk, which a line sent and a new chat end. */
export const installComposer = (o: Options): History => {
  const history = historyOf(() => o.lines.typedLines()), area = o.input instanceof HTMLTextAreaElement ? o.input : null;
  const composer = {
    field: () => (area === null ? null : { text: area.value, caret: area.selectionStart }),
    put: (text: string) => { if (area !== null) area.value = text; o.fit(); },
    esc: () => ({ running: o.stop.running(), listOpen: !must('models').hidden, askOpen: !must('clear-ask').hidden }),
    stop: o.stop.press,
    history,
  };
  o.input.addEventListener('input', history.reset);
  o.input.addEventListener('keydown', (e) => { if (composerKey(composer, e)) e.preventDefault(); });
  return history;
};
