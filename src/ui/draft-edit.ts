// `^E`: the draft in your editor (T19 row 3). The composer is six rows at most and a line to type into; a brief
// with a list in it, a paragraph you want to reread, a paste to trim — those are what `$EDITOR` is for. The
// draft goes to a file of its own, the terminal is handed to the editor the way the plan's is (`plan-open.ts`,
// `handover.ts`), and what you saved is the draft when it comes back — trailing newline off, since Enter is
// what sends it. Nothing saved, or the editor could not run: the draft stays what it was.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { editorFor, type Handed } from './handover.js';
import { FAILED, type Tell } from './live.js';
import { ownTemp } from '../workers/own-temp.js';

export type DraftEdit = { readonly io: Handed; readonly env: Readonly<Record<string, string | undefined>>; readonly say: Tell };

/** The file the editor opens: markdown, because a brief reads as one and every editor knows the extension. */
const NAME = 'draft.md';

/** The draft after your editor: the text saved, or null when nothing changed or the editor could not run. */
export const editDraft = async (d: DraftEdit, draft: string): Promise<string | null> => {
  // An editor in a window of its own may still have it open once this process has ended.
  const dir = await ownTemp('draft', { outlives: true });
  const file = join(dir, NAME);
  try {
    await writeFile(file, draft, 'utf8');
    const editor = editorFor(d.env);
    const ran = await d.io.handOver({ ...editor, args: [...editor.args, file] });
    if (!ran.ok) {
      d.say(`could not open your editor: ${ran.error}`, '', FAILED);
      return null;
    }
    const saved = (await readFile(file, 'utf8')).replace(/\n$/u, '');
    return saved === draft ? null : saved;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
