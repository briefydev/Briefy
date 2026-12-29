import type { Guard } from './content-guards.js';
/** Type-only contracts between the runner and the other injected scripts. */
export type Mirror = { readonly nameOf: (el: Element) => string; readonly currentGuard: (el: Element) => Guard | null; readonly elementOf: (ref: string) => Element | null; readonly heirOf: (n: Named) => Element | null; /** Another control stands under the ref than the one the user's word was for. */ readonly replaced: (n: Named) => boolean; readonly find: (role: string, name: string) => Element | Candidates; readonly coverOf: (el: Element) => string | null; readonly changed: (ref: string, el: Element, observation?: string) => string | null};
/** What a name could mean when it is no one element's exact name, as lines with refs: the several called exactly
 *  that, counted (`same`), else the ones near it — '' for none. */
type Candidates = { readonly same: boolean; readonly said: string };
export type Settle = { readonly acting: (step: string) => void; readonly acted: (step: string) => void; readonly placed: (el: Element) => void; readonly scrolled: (dir: 'up' | 'down' | undefined) => string | null; readonly settled: (ms: number) => Promise<string | null>; readonly quiet: (ms: number) => Promise<string | null> };
export type Typing = { readonly text: (el: HTMLElement, value: string) => Promise<void>; readonly key: (line: string) => string | null; readonly inDialog: (not: Element) => Element | null; readonly keysGo: (named: Element, o: { readonly covered: boolean }) => Element };
export type Named = { readonly ref?: string | undefined; readonly name?: string | undefined; readonly role?: string | undefined; readonly observation?: string | undefined; readonly does?: string | undefined };
export type Found = { readonly el: Element; readonly m: Mirror; readonly error: null } | { readonly el: null; readonly error: string };
export type Call = (key: string, args: readonly unknown[]) => unknown;

export type Selection = { readonly mirror: Mirror; readonly original: () => string | null; readonly same: () => boolean; readonly press: (el: Element) => void; readonly ms: number };
