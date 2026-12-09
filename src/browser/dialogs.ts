// Native dialogs (T40): `alert`, `confirm`, `prompt` and the "leave this page?" of a `beforeunload` handler
// freeze the tab until they are answered — the runner in the page sits behind the box, and a call would wait
// its whole timeout for nothing. The browser itself hears them (`Page.javascriptDialogOpening` on the own
// Chrome's session, `cdp-tab.ts`; on the debugger the extension attaches, `extension/dialogs.ts`) and answers
// with `Page.handleJavaScriptDialog`: as the plan's own `dialog` step says, or by the defaults here — an alert
// and a leave-page box accepted, a confirm and a prompt dismissed, so nothing is agreed to that nobody asked
// for. Each box is two facts, as it opens and as it is answered, so the validator sees it; and the act that
// opened it ends its batch, a settle point (`execute.ts runFrom`, `drive/driver.ts`). What both backends
// share of it lives here; the extension, which cannot import the daemon's code, spells the same in its own file.
import { dialogKind, type DialogAnswer, type DialogKind, type Fact, type Step } from './protocol.js';

/** How a box is answered with no step saying otherwise (T40 row 2). */
export const DEFAULT_ANSWER: Readonly<Record<DialogKind, DialogAnswer>> = { alert: 'accept', beforeunload: 'accept', confirm: 'dismiss', prompt: 'dismiss' };

/** The kind a CDP event names, or null for one that is none of the four. */
export const kindOf = (type: unknown): DialogKind | null => {
  const k = dialogKind.safeParse(type);
  return k.success ? k.data : null;
};

/** The box as it opened: its kind and its message. */
export const dialogOpened = (kind: DialogKind, text: string): Fact => ({ kind: 'dialog', data: { open: true, text, native: true, kind } });
/** The box as it was answered. */
export const dialogAnswered = (kind: DialogKind, text: string, answer: DialogAnswer): Fact => ({ kind: 'dialog', data: { open: false, text, native: true, kind, answer } });

/** A native box as the validator reads it: `native confirm "Delete it?" opened`, then `… dismissed`. */
export const nativeSaid = (d: Extract<Fact, { kind: 'dialog' }>['data']): string => `native ${d.kind ?? 'dialog'} "${d.text}" ${d.open ? 'opened' : d.answer === 'accept' ? 'accepted' : 'dismissed'}`;
/** **A box answered no** — a confirm or a prompt left to its default, or one a plan dismissed: whatever the page said
 *  after it is the validator's to judge, never a closing check's. "Not saved" holds a check for "Saved", the text facts
 *  being read whole-page and blind to case — a goal whose Save was refused by its box was done on that (task row 116). */
export const refusedByBox = (fact: string): boolean => fact.startsWith('native ') && fact.endsWith('" dismissed');

export type DialogStep = Extract<Step, { step: 'dialog' }>;
/** A program cut at its first `dialog` step: the steps before it — the ones the page's runner is handed, with
 *  that step's answer standing for a box that opens meanwhile — the step itself, and the rest after it. A
 *  program with none is whole, with nothing standing. */
export const splitAtDialog = (steps: readonly Step[]): { readonly before: readonly Step[]; readonly dialog: DialogStep | null; readonly rest: readonly Step[] } => {
  const at = steps.findIndex((s) => s.step === 'dialog');
  if (at === -1) return { before: steps, dialog: null, rest: [] };
  const found = steps[at];
  return { before: steps.slice(0, at), dialog: found?.step === 'dialog' ? found : null, rest: steps.slice(at + 1) };
};

/** What the browser answers the box with (CDP `Page.handleJavaScriptDialog`): the standing step's word, else
 *  the default of its kind; a prompt accepted is given the step's text. */
export const answerFor = (kind: DialogKind, standing: DialogStep | null): { readonly answer: DialogAnswer; readonly params: { readonly accept: boolean; readonly promptText?: string } } => {
  const answer = standing?.answer ?? DEFAULT_ANSWER[kind];
  const text = standing?.text;
  return { answer, params: { accept: answer === 'accept', ...(kind === 'prompt' && answer === 'accept' && text !== undefined ? { promptText: text } : {}) } };
};

/** Whether a run's facts carry a native box: the act that opened it ended the batch (T40 row 4). */
export const openedNative = (facts: readonly Fact[]): boolean => facts.some((f) => f.kind === 'dialog' && f.data.native === true && f.data.open);
