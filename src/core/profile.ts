/** The developer's dial for new tasks; plan starts nothing. */
export type Profile = 'manual' | 'auto-edits' | 'full-auto' | 'plan';
/** The same marks on the action bar and the worker's own status line. */
export const DIAL_MARK: Readonly<Record<Profile, string>> = { manual: '⏸', 'auto-edits': '▸', 'full-auto': '▸▸', plan: '◇' };
