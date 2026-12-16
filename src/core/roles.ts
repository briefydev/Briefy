// The things that talk to a model (M16 16.5), named once for every layer: the daemon decides them
// (harness/roles.ts), the client picks for them, the wire carries them by name.
//
// **In the order the work happens** (P10): you say it, the supervisor frames it, the worker builds it,
// the reviewer reads the diff. `/role` and the wire take every
// one of them; a person picks for the three `SHOWN_ROLES` name — a role added here is a `/role` target at once, and a
// tab and a `/models` row once it is shown.
export const ROLES = ['front', 'supervisor', 'worker', 'reviewer'] as const;
export type Role = (typeof ROLES)[number];

/** **The roles a person sees** (task row 60, the owner: the supervisor is not shown — it is Briefy's own brain): the
 *  picker's tabs, the settings dialog's model rows and `/models`, in the order the work happens. The supervisor
 *  follows Briefy's model; `/role supervisor <id>` still sets it, and `/models` names it once it is not Briefy's. */
export const SHOWN_ROLES: readonly Role[] = ROLES.filter((r) => r !== 'supervisor');

/** What the picker calls each role: the front is "briefy" — the one that talks to you, and plans each task. */
export const ROLE_LABEL: Readonly<Record<Role, string>> = { front: 'briefy', supervisor: 'supervisor', worker: 'worker', reviewer: 'reviewer' };

/** The role a picker position stands for: the first, Briefy's, when the index is off the list. */
export const roleAt = (index: number): Role => SHOWN_ROLES[index] ?? 'front';

/** A role name that arrived as text, or null: the handler and `/role` both narrow it here, never by hand. */
export const asRole = (text: string): Role | null => ROLES.find((r) => r === text) ?? null;
