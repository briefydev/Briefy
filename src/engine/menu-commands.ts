import { commandChoices, type CommandChoice } from '../core/command-options.js';
import type { Extra } from '../ui/live.js';
import type { Session } from './session.js';

type Asked = { readonly put: (change: (x: Extra) => Extra) => boolean };
/** The chat CLI's own commands, for the `/` menu: asked as a line starts with `/`, for the chat can be on another CLI
 *  since the last one. The rows held stay until the answer, which waits on that CLI's start. */
export const menuCommands = (s: Session, o: { readonly asked: () => Asked; readonly changed: () => void }): (() => void) => {
  let typed = false;
  const landed = (to: Asked, commands: readonly CommandChoice[]): void => { if (to.put((x) => ({ ...x, commands }))) o.changed(); };
  return () => {
    const typing = s.state().editor.text.startsWith('/');
    if (typing === typed) return;
    typed = typing;
    if (!typing) return;
    const to = o.asked();
    void s.props.client.call('command.options', { source: 'command' }).then((r) => {
      const shaped = commandChoices.safeParse(r.ok ? r.value : null);
      if (shaped.success) landed(to, shaped.data);
    });
  };
};
