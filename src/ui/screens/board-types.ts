import type { BoardTab, BoardTabState } from '../board-tab-state.js';
import type { DiffFolds } from './diff.js';
import type { DiffView } from '../live.js';
import type { Verification } from '../verification.js';
import { litRow, type BoardRow } from './board-model.js';
import type { BoardSlice } from './board-view.js';
import type { Diff } from './cockpit.js';

export type BoardSection = 'needs you' | 'running' | 'landing' | 'pull requests' | 'done today';
/** The order the sections stand in, always. An empty one is not drawn, but for the two that say how the project stands
 *  now (`board-lanes.ts`). */
export const BOARD_SECTIONS: readonly BoardSection[] = ['needs you', 'running', 'landing', 'pull requests', 'done today'];
export type RowView = { readonly width: number; readonly id: number; readonly word: number; readonly selected: boolean };

/** The existing board model, with the right shell's current subject, held reading and local window. */
export type Board = BoardSlice & {
  readonly tab?: BoardTab;
  readonly local?: NonNullable<BoardTabState['boardLocal']>[BoardTab];
  readonly folds?: DiffFolds;
  readonly left?: number;
  /** Null is an inapplicable row, distinct from the ordinary board's implicit first row. */
  readonly subject?: BoardRow | null;
  /** A command's explicit task remains addressable before its board row arrives. */
  readonly task?: string;
  readonly reading?: DiffView | null | undefined;
  /** Whether each read has a non-empty key, independent of whether its request has started. */
  readonly diffDue?: boolean;
  readonly checksDue?: boolean;
  /** The selected task's original empty-diff states, using this retained tab's held reading. */
  readonly empty?: Pick<Diff, 'planned' | 'ended' | 'unread' | 'merged'> | undefined;
  readonly verification?: Verification | undefined;
  readonly seen?: number | undefined;
  readonly hasTasks?: boolean;
  readonly until?: number | undefined;
  /** Absent from the rows, the first row is lit. */
  readonly at: string | null;
  readonly focused: boolean;
  /** Where the wheel left the list, the pane's own place: absent, the list follows its lit row. */
  readonly top?: number;
};

export const paneSubject = (b: Board): BoardRow | undefined => b.subject === undefined ? litRow(b) : b.subject ?? undefined;
