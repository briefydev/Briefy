import type { Ui } from '../ui/keymap.js';
import { z } from 'zod';
import { focusPane, newTab, panesIn, tabOf } from '../ui/cockpit-tree.js';
import type { Session } from './session.js';

const answer = z.object({ text: z.string() });
export const answerText = (value: unknown): string => typeof value === 'string' ? value : answer.safeParse(value).data?.text ?? 'The command finished without a text result.';

/** A reading tab remains beside the work, with the normal pane scrolling and selection. */
export const openReading = (s: Session, line: string): ((text: string, options?: { readonly pending: boolean }) => void) => {
  const cockpit = newTab(s.state().ui.cockpit, { label: line });
  const tab = tabOf(cockpit);
  const pane = panesIn(tab.tree)[0];
  if (pane === undefined) return () => undefined;
  const anchored = { ...cockpit, tabs: cockpit.tabs.map((t) => t.id === tab.id ? { ...t, panes: { ...t.panes, [pane]: { subject: null, back: 0, reading: true as const } } } : t) };
  const seq = s.state().attached_seq;
  const ui = s.state().ui;
  const form = ui.commandForm ?? null;
  const back = { backTab: tabOf(ui.cockpit).id, ...(ui.settings === null ? {} : { backSettings: ui.settings }), ...(form === null ? {} : { backForm: form }), ...(ui.screen === null ? {} : { backView: { screen: ui.screen, surface: ui.surface } }), ...(line.startsWith('/help ') ? { backDraft: line.slice('/help '.length) } : {}) };
  let latest = { title: line, text: 'Reading…', pending: true, ...back };
  const update = (text: string, options?: { readonly pending: boolean }): void => {
    if (s.state().attached_seq !== seq || s.state().ui.commandReads?.[pane] !== latest || !s.state().ui.cockpit.tabs.some((t) => t.id === tab.id)) return;
    latest = { ...latest, text, pending: options?.pending === true };
    s.patch({ commandReads: { ...s.state().ui.commandReads, [pane]: latest } });
  };
  s.patch({ commandReads: { ...s.state().ui.commandReads, [pane]: latest }, cockpit: focusPane(anchored, pane), focus: 'input', attached: null, picking: false, commandForm: null, screen: null, surface: null, settings: null });
  return update;
};

export const readText = (s: Session, title: string, text: string): void => { openReading(s, title)(text); };
export const readCommand = (s: Session, line: string, changed: () => void = () => undefined): void => {
  const update = openReading(s, line);
  update(/^\/(?:audit|replay|review)/u.test(line) ? 'Running… Results will appear here. Other tabs remain available.' : 'Reading…', { pending: true });
  void s.props.client.call('turn.run', { input: line }).then((r) => { update(r.ok ? answerText(r.value) : `Could not complete ${line}\n\n${r.error}`); }).catch((error: unknown) => { update(String(error)); }).finally(changed);
};

/** Reads belong to their repository; a lost response must not leave a permanent loading tab. */
export const keptCommandReads = (reads: Ui['commandReads']): NonNullable<Ui['commandReads']> => Object.fromEntries(Object.entries(reads ?? {}).map(([id, read]) => [id, read.pending === true ? { ...read, pending: false, text: 'The view changed before this result arrived. Check the command’s state before running it again.' } : read]));
