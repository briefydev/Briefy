// The line a secret card has is its own (task row 85): while one takes the words typed, your draft waits beside the
// editor, and the editor is the card's alone — its text, its kills, its undo and what `^S` put by. When the card goes,
// however it goes — answered here or elsewhere, withdrawn, put away, another card in its place, a move or a reconnect
// without it — the editor goes with it whole and your draft is back. Left in the one editor, a half-typed key was drawn
// in the composer, sent as a line, kept for a reload or a repo, and brought back by `^Y`, `^S` or undo.
import { secretTakes } from '../ui/card-model.js';
import { emptyEditor, type Editor } from '../ui/editor.js';
import { cardHere } from '../ui/card-home.js';
import type { Session, State } from './session.js';

/** Your own draft, whoever has the line: what a reload and a project you leave keep. */
export const yourDraft = (st: { readonly editor: Editor } & Partial<Pick<State, 'aside'>>): Editor => st.aside?.draft ?? st.editor;

/** The state with the line where it belongs: every state a session holds is put through this. */
export const keyApart = (st: State): State => {
  if (st.aside === null && !st.screen.questions.some((q) => q.secret === true)) return st;
  const q = cardHere(st.screen.questions, st.ui);
  const id = secretTakes(st.ui, q) ? q.questionId : null;
  if (id === (st.aside?.id ?? null)) return st;
  const draft = yourDraft(st);
  return id === null ? { ...st, editor: draft, aside: null } : { ...st, editor: emptyEditor(), aside: { id, draft } };
};

/** Words put back in your draft — from your editor, a declined line — and never in a secret card's line. */
export const updateDraft = (s: Pick<Session, 'state' | 'set' | 'updateEditor'>, f: (e: Editor) => Editor): void => {
  const { aside } = s.state();
  if (aside === null) s.updateEditor(f);
  else s.set({ aside: { ...aside, draft: f(aside.draft) } });
};
