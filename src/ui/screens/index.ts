// Every screen the spec defines, by its id (§4a). One registry, so the eval that proves them and the viewer that
// draws them are looking at the same functions — a screen nobody can run is a picture, not a screen.
import { chatScreen, toolsScreen, workingScreen, CHAT_DEMO, TOOLS_DEMO, WORKING_DEMO } from './chat.js';
import { cardScreen, tasksScreen, CARD_DEMO, TASKS_DEMO } from './tasks.js';
import { turnScreen, TURN_DEMO } from './turn.js';
import { gateScreen, whyScreen, GATE_DEMO, WHY_DEMO } from './gate.js';
import { attachedScreen, streamScreen, ATTACHED_DEMO, STREAM_DEMO } from './worker.js';
import { planScreen, PLAN_DEMO } from './plan.js';
import { reviewScreen, REVIEW_DEMO } from './review.js';
import { tiersScreen, TIERS_DEMO } from './tiers.js';
import { popupScreen, ARGUMENT_DEMO, COMMANDS_DEMO, FILES_DEMO, MODE_DEMO } from './popup.js';
import { deckScreen, DECK_DEMO } from './deck.js';
import { cockpitScreen } from './cockpit.js';
import { COCKPIT_BROWSE_DEMO, COCKPIT_COMPOSER_DEMO, COCKPIT_DEMO, COCKPIT_MOBILE_DEMO, COCKPIT_MODAL_DEMO, COCKPIT_NARROW_DEMO, COCKPIT_PANES_DEMO, COCKPIT_PICKER_DEMO, COCKPIT_REPORT_DEMO, COCKPIT_SCROLLED_DEMO } from './cockpit-demo.js';
import type { Screen } from '../paint/model.js';

export type Drawn = () => Screen;

const SCREENS: Readonly<Record<string, Drawn>> = {
  C1: () => chatScreen(CHAT_DEMO),
  C2: () => toolsScreen(TOOLS_DEMO),
  C3: () => workingScreen(WORKING_DEMO),
  P1: () => popupScreen(COMMANDS_DEMO),
  P2: () => popupScreen(FILES_DEMO),
  P3: () => popupScreen(ARGUMENT_DEMO),
  P4: () => popupScreen(MODE_DEMO),
  S1: () => turnScreen(TURN_DEMO),
  S2: () => gateScreen(GATE_DEMO),
  S3: () => whyScreen(WHY_DEMO),
  S4: () => tasksScreen(TASKS_DEMO),
  S5: () => cardScreen(CARD_DEMO),
  S6: () => planScreen(PLAN_DEMO),
  S7: () => streamScreen(STREAM_DEMO),
  S8: () => attachedScreen(ATTACHED_DEMO),
  S9: () => reviewScreen(REVIEW_DEMO),
  S10: () => deckScreen(DECK_DEMO),
  D1: () => tiersScreen(TIERS_DEMO),
  // The cockpit (the herdr brief): herdr's geometry on our engine, in our palette, plus the diff pane.
  K1: () => cockpitScreen(COCKPIT_DEMO),
  K2: () => cockpitScreen(COCKPIT_PANES_DEMO),
  K3: () => cockpitScreen(COCKPIT_MODAL_DEMO),
  K4: () => cockpitScreen(COCKPIT_MOBILE_DEMO),
  K5: () => cockpitScreen(COCKPIT_NARROW_DEMO),
  K6: () => cockpitScreen(COCKPIT_COMPOSER_DEMO),
  K7: () => cockpitScreen(COCKPIT_PICKER_DEMO),
  K8: () => cockpitScreen(COCKPIT_BROWSE_DEMO),
  K9: () => cockpitScreen(COCKPIT_SCROLLED_DEMO),
  K10: () => cockpitScreen(COCKPIT_REPORT_DEMO),
};

export const screenIds = (): readonly string[] => Object.keys(SCREENS);

export const screenOf = (id: string): Screen | null => SCREENS[id]?.() ?? null;
