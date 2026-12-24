// The files that come into the draft: one dropped on the terminal (`ui/drop.ts`), and the clipboard's picture on `^V`,
// which is kept as a file and mentioned the same way. A terminal pastes words alone: a picture has to be asked for.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { paths } from '../core/paths.js';
import { startsProject } from '../core/refuse-init.js';
import { attempt } from '../core/result.js';
import { rowOf, updateDraft, yourDraft, type Aside } from './card-line.js';
import { secretTakes } from '../ui/card-model.js';
import type { There } from '../ui/client.js';
import { dropElsewhere, dropFrom, dropInserter, keepDropped, keepLarge, keepPasted } from '../ui/drop.js';
import { FAILED, type Tell } from '../ui/live.js';
import type { Session } from './session.js';

/** `changed`: a frame is due, as the picture lands between two keys. */
type Deps = { readonly say: Tell; readonly changed: () => void; readonly there?: There };
type Held = Pick<Session, 'state' | 'derived' | 'props' | 'set' | 'updateEditor'>;
type Insert = (text: string) => boolean;

/** Built per drop, so a path is resolved against the repo this session is in now, not the one it opened in. With the
 *  daemon on another machine a dropped file is said, never mentioned: the file is here (`briefy --host`). A folder where
 *  work starts a project spells every drop from home (`dropFrom`), so its files are found to copy in. */
const dropping = (s: Held, { say, there }: Deps): Insert => (text) => {
  if (there !== undefined) return dropElsewhere(text, { exists: existsSync, say, target: there.target });
  const repo = dropFrom(s.state().attached, (folder) => startsProject(folder, homedir()));
  return dropInserter({ update: s.updateEditor, repo, exists: existsSync, keep: keepDropped(paths.home), large: keepLarge(paths.home) })(text);
};

/** The line a picture was for has given way: to a card, or from its row. */
const moved = (aside: Aside | null, row: string | null): boolean => rowOf(aside) !== row || (aside !== null && row === null);

type Before = { readonly folder: string; readonly history: readonly string[]; readonly text: string; readonly row: string | null; /** Pressed at a card with no row for it: the picture is the line's that waits under the card. */ readonly under: boolean };
/** The line itself was sent, or this window is on another folder. */
const sentSince = (st: ReturnType<Session['state']>, before: Before): boolean => {
  const { history, text } = before.under ? yourDraft(st) : st.editor;
  return history !== before.history || (before.text !== '' && text === '') || st.attached.folder !== before.folder;
};

/** The key's act. One read at a time: a second press while it runs is the same picture. */
const picturePaste = (s: Held, d: Deps & { readonly insertDrop: Insert }): (() => void) => {
  let reading = false;
  const underCard = dropping({ ...s, updateEditor: (f) => { updateDraft(s, f); } }, d);
  /** What the picture was for no longer has the keys. */
  const givenWay = (before: Before): boolean => !before.under && (moved(s.state().aside, before.row) || secretTakes(s.state().ui, s.derived().question));
  const land = (png: Buffer, before: Before): void => {
    if (sentSince(s.state(), before) || givenWay(before)) { d.say('the line that picture was for has gone, so it was not added — press ctrl+v to add it here'); return; }
    const kept = attempt(() => keepPasted(paths.home, png));
    if (!kept.ok) d.say(`could not keep the picture: ${kept.error.message}`, '', FAILED);
    else if (!(before.under ? underCard : d.insertDrop)(kept.value)) d.say('could not add the picture to your line', '', FAILED);
  };
  return () => {
    const { clipboard } = s.props;
    if (reading) return;
    if (d.there !== undefined) { d.say(`that picture is on this machine, and the daemon runs on ${d.there.target} — save it to a file, copy it there (scp) and mention the path there`); return; }
    if (clipboard === undefined) { d.say('this client cannot read the clipboard'); return; }
    const st = s.state();
    const under = st.aside !== null && !st.aside.row;
    const { history, text } = under ? yourDraft(st) : st.editor;
    const before = { row: rowOf(st.aside), folder: st.attached.folder, history, text, under };
    reading = true;
    void clipboard().then((got) => {
      reading = false;
      if (got.kind === 'none') d.say(got.why);
      else land(got.png, before);
      d.changed();
    });
  };
};

export const draftFiles = (s: Held, d: Deps): { readonly insertDrop: Insert; readonly pastePicture: () => void } => {
  const insertDrop = dropping(s, d);
  return { insertDrop, pastePicture: picturePaste(s, { ...d, insertDrop }) };
};
