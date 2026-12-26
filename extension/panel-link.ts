// Where the panel stands with the daemon, in words: the header's, and the screen that says what to do while there is no
// connection. `look.css` and `panel.css` show the screen by the body's `data-link`, so it leaves as that changes.
import { must } from './page.js';

type Screen = { readonly title: string; readonly text: string; /** Whether `briefy` in a terminal is what to do. */ readonly run: boolean };
type Said = { readonly word: string; readonly screen?: Screen };

const RUN = 'Open a terminal and run this. The panel connects by itself.';
const SAID = {
  connecting: { word: 'Connecting…' },
  connected: { word: 'Connected' },
  unpaired: { word: 'Not paired', screen: { title: 'Pair this browser with Briefy', text: RUN, run: true } },
  away: { word: 'Reconnecting…', screen: { title: 'Start Briefy on this computer', text: RUN, run: true } },
  refused: { word: 'Refused', screen: { title: 'Briefy did not take this connection', text: 'The panel keeps trying.', run: false } },
} as const satisfies Record<string, Said>;
export type LinkState = keyof typeof SAID;

const copy = must('copy');
const sender = must('send');
const command = must('command');
copy.addEventListener('click', () => {
  navigator.clipboard.writeText(command.textContent).then(
    () => { copy.textContent = 'Copied'; },
    // Selected, so the keyboard's own copy takes it.
    () => { getSelection()?.selectAllChildren(command); },
  );
});

/** The state said; `why` is the daemon's own word, where it gave one. */
export const showLink = (state: LinkState, why = ''): void => {
  const said: Said = SAID[state];
  const link = must('link');
  // Read aloud when it changes, not at every try.
  if (link.textContent !== said.word) link.textContent = said.word;
  document.body.dataset['link'] = state;
  // Nothing is sent without a connection, and nothing waits to be: the words stay in the field for the user to send.
  sender.toggleAttribute('disabled', state !== 'connected');
  sender.ariaLabel = state === 'connected' ? 'Send' : 'Send: Briefy is not connected';
  if (said.screen === undefined) return;
  copy.textContent = 'Copy';
  must('away-title').textContent = said.screen.title;
  must('away-text').textContent = why === '' ? said.screen.text : `Briefy’s background service says: ${why}. ${said.screen.text}`;
  must('run').hidden = !said.screen.run;
};
