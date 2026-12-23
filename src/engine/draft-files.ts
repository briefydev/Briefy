// The files that come into the draft: one dropped on the terminal (`ui/drop.ts`), and the clipboard's picture on `^V`,
// which is kept as a file and mentioned the same way. A terminal pastes words alone: a picture has to be asked for.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { paths } from '../core/paths.js';
import { startsProject } from '../core/refuse-init.js';
import { attempt } from '../core/result.js';
import { rowOf, type Aside } from './card-line.js';
import { secretTakes } from '../ui/card-model.js';
import type { There } from '../ui/client.js';
import { dropElsewhere, dropFrom, dropInserter, keepDropped, keepLarge, keepPasted } from '../ui/drop.js';
import { FAILED, type Tell } from '../ui/live.js';
import type { Session } from './session.js';

/** `changed`: a frame is due, as the picture lands between two keys. */
type Deps = { readonly say: Tell; readonly changed: () => void; readonly there?: There };
type Held = Pick<Session, 'state' | 'derived' | 'props' | 'updateEditor'>;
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

/** The key's act. One read at a time: a second press while it runs is the same picture. */
const picturePaste = (s: Held, d: Deps & { readonly insertDrop: Insert }): (() => void) => {
  let reading = false;
  const land = (png: Buffer, before: { readonly folder: string; readonly history: readonly string[]; readonly text: string; readonly row: string | null }): void => {
    const { attached, editor, aside } = s.state();
    const sent = editor.history !== before.history || (before.text !== '' && editor.text === '');
    if (sent || attached.folder !== before.folder || moved(aside, before.row) || secretTakes(s.state().ui, s.derived().question)) { d.say('the line that picture was for has gone, so it was not added — press ctrl+v to add it here'); return; }
    const kept = attempt(() => keepPasted(paths.home, png));
    if (!kept.ok) d.say(`could not keep the picture: ${kept.error.message}`, '', FAILED);
    else if (!d.insertDrop(kept.value)) d.say('could not add the picture to your line', '', FAILED);
  };
  return () => {
    const { clipboard } = s.props;
    if (reading) return;
    if (d.there !== undefined) { d.say(`that picture is on this machine, and the daemon runs on ${d.there.target} — save it to a file, copy it there (scp) and mention the path there`); return; }
    if (clipboard === undefined) { d.say('this client cannot read the clipboard'); return; }
    const { attached, editor, aside } = s.state();
    const before = { row: rowOf(aside), folder: attached.folder, history: editor.history, text: editor.text };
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
