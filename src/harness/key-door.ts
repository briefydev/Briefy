// **Your API key, kept and switched** (task row 109, 2026-10-09; the owner: "make api key part even smoother", "is restarting not
// included in B ?", "if i want to switch again from api to normal how are we cleanly differentiating"). What `/key` does to the
// daemon: a pasted key asked for its models first — the vendor's own word on whether it is a key — and kept sealed only then;
// switched off or on in the config; forgotten. Each change is told to every reader of the key ring at once (`providers/keys.ts`)
// — the chat settles on a model it can run (`front-refit.ts`), the next task takes the worker list as it stands — and the
// lists are said on the daemon's bus, so every open picker draws them (R29). No restart.
import type { Config } from '../core/config.js';
import { err, ok, type Result } from '../core/result.js';
import type { SecretStore } from '../memory/store-secrets.js';
import { keyAuth } from '../providers/auth.js';
import { catalog, listed } from '../providers/catalog.js';
import { holdsPlan } from '../providers/chatgpt-plan.js';
import { discoverAll, type Landed } from '../providers/discover.js';
import { keyPaste } from '../providers/key-paste.js';
import { keyNow, keyRows, keySource, keysChanged, useKeyRing, type KeyRow, type KeySpec } from '../providers/keys.js';
import { landOne, type Refresh } from './discovery.js';
import type { Picks } from './model-moves.js';

/** A key's switch, as `/key` says it. */
export type KeySwitch = 'on' | 'off';

export type KeyDoor = {
  /** Each key as every surface says it — never the key. */
  readonly rows: () => readonly KeyRow[];
  /** A pasted key: checked with the vendor, kept, said — or why not, with nothing kept. */
  readonly keep: (spec: KeySpec, key: string) => Promise<Result<string, string>>;
  readonly forget: (spec: KeySpec) => Result<string, string>;
  /** Switched for these vendors: off puts every role on them back on your plan and keeps the key; on brings them back. */
  readonly turn: (specs: readonly KeySpec[], to: KeySwitch) => Promise<string>;
  /** The chat you chose, as the config holds it now: where a refit goes back to once its model is offered again. */
  readonly preferred: () => string | null;
  /** **A model lent to the chat** (task row 125): moved onto by your answer, never written, so its end — or a restart —
   *  finds your own pick. `back` is what the move back says. */
  readonly lend: (to: { readonly id: string; readonly reason: string } | null, back?: string) => void;
  /** The lent model's id, or null. */
  readonly lent: () => string | null;
  /** What the chat's next move says, where a lend made it: once. */
  readonly because: () => string | null;
};

/** The daemon's bus, where the catalog is kept and its log (`discovery.ts Refresh`), the live config and its writer
 *  (`model-moves.ts Picks`), the sealed store, and the chat you chose. */
export type KeyDoorDeps = Omit<Refresh, 'auth' | 'picks' | 'clock'> &
  Picks & {
    readonly store: Pick<SecretStore, 'keepDoor' | 'forgetDoor'>;
    readonly preferred: () => string | null;
  };

/** The daemon's own key ring (task row 109): set where the boot reads its own logins, never for a boot that names them — an
 *  eval, a test, the dry run — nor one on a store in memory. Says whether it was. */
export const ownRing = (o: { readonly auth?: unknown; readonly db: string }, store: Pick<SecretStore, 'doorOf' | 'hasDoor'>, config: () => Config, save?: (patch: Partial<Config>) => Promise<void>): boolean => {
  if (o.auth !== undefined || o.db === ':memory:') return false;
  useKeyRing({ sealed: (door) => store.doorOf(door), off: (vendor) => config().keys[vendor] === 'off', plan: () => holdsPlan(store), limits: { saved: config().keyLimits, keep: (keyLimits) => { void save?.({ keyLimits: { ...keyLimits } }); } } });
  return true;
};

/** How much of a vendor's own words a refusal carries: its first sentence, not its whole body. */
const WHY_CHARS = 160;

const refusedSaid = (spec: KeySpec, { failed, noes }: Pick<Landed, 'failed' | 'noes'>): string => {
  if (noes[spec.family] === 'refused') return `${spec.name} not kept — its vendor refused it; make one at ${spec.make} and paste that`;
  if (noes[spec.family] === 'silent') return `${spec.name} not kept — its vendor could not be reached, so nothing is known about it; try again once you are online`;
  return `${spec.name} not kept — its vendor's model list did not answer: ${failed.join('; ').slice(0, WHY_CHARS)}`;
};

/** Your shell's own variable wins over a key kept here: said wherever that is the case, or the answer would mislead. */
const shellWins = (spec: KeySpec): string => (keySource(spec.vendor) === 'env' ? ` · your shell's ${spec.env} is the one used while it is set` : '');

export const keyDoor = (d: KeyDoorDeps): KeyDoor => {
  /** Every open picker reads the lists again (R29): the same event a discovery lands with. */
  const told = (): void => {
    const now = catalog();
    d.bus.emit({ type: 'models.discovered', models: listed(now).reduce((n, [, list]) => n + list.length, 0), asked: now.at });
  };
  /** The other half: every open settings dialog, and the work held for a sign-in, read the keys again. */
  const moved = (): void => { d.bus.emit({ type: 'settings.changed', what: '/key' }); };
  const switched = async (specs: readonly KeySpec[], to: KeySwitch): Promise<void> => {
    const rest = Object.fromEntries(Object.entries(d.config().keys).filter(([vendor]) => !specs.some((s) => s.vendor === vendor)));
    await d.save({ keys: to === 'on' ? rest : { ...rest, ...Object.fromEntries(specs.map((s) => [s.vendor, 'off'])) } });
    keysChanged();
  };
  /** A key's list asked again and landed, where it is on and has a key: what `on` and a paste leave the picker showing. */
  const relisted = async (spec: KeySpec): Promise<number> => {
    const key = keyNow(spec.vendor);
    if (key === null) return 0;
    const landed = await discoverAll(keyAuth(spec.vendor, key), d.probes, catalog());
    await landOne({ bus: d.bus, file: d.file, log: d.log }, landed);
    return landed.catalog.families[spec.family]?.length ?? 0;
  };
  let lent: { readonly id: string; readonly reason: string } | null = null;
  let said: string | null = null;
  return {
    rows: keyRows,
    preferred: () => lent?.id ?? d.preferred(),
    lend: (to, back) => {
      lent = to;
      said = to?.reason ?? back ?? null;
      keysChanged();
    },
    lent: () => lent?.id ?? null,
    because: () => {
      const once = said;
      said = null;
      return once;
    },
    keep: async (spec, key) => {
      const parsed = keyPaste(spec, key);
      if (!parsed.ok) return parsed;
      const pasted = parsed.value;
      const landed = await discoverAll(keyAuth(spec.vendor, pasted), d.probes, catalog());
      if (!landed.answered.includes(spec.family)) return err(refusedSaid(spec, landed));
      const kept = d.store.keepDoor(spec.door, pasted, Date.now());
      if (!kept.ok) return err(`${spec.name}: ${kept.error.message}`);
      await switched([spec], 'on');
      await landOne({ bus: d.bus, file: d.file, log: d.log }, landed);
      moved();
      const models = landed.catalog.families[spec.family]?.length ?? 0;
      return ok(`${spec.name} kept sealed on this machine — ${String(models)} models in /model${shellWins(spec)}`);
    },
    forget: (spec) => {
      const gone = d.store.forgetDoor(spec.door);
      if (!gone.ok) return err(`${spec.name}: ${gone.error.message}`);
      keysChanged();
      told();
      if (gone.value) moved();
      return ok(gone.value ? `${spec.name} forgotten — deleted from this machine; anything that ran on it is back on your plan${shellWins(spec)}` : `${spec.name}: none was kept here${shellWins(spec)}`);
    },
    turn: async (specs, to) => {
      const was = JSON.stringify(keyRows());
      await switched(specs, to);
      const lists = to === 'on' ? await Promise.all(specs.map(relisted)) : [];
      if (to === 'off' || lists.every((n) => n === 0)) told();
      if (JSON.stringify(keyRows()) !== was) moved();
      const names = specs.map((s) => s.name).join(' and ');
      return to === 'on' ? `${names} on — the api key rows are back in /model, and every role you set to one runs on it again` : `${names} off — every role on ${specs.length === 1 ? 'it' : 'them'} is back on your plan, and the key stays · /key on brings them back`;
    },
  };
};
