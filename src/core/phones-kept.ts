// The phones registered to answer the cards of work that runs as the user, kept in the sealed store as one value.
import { z } from 'zod';
import { attempt, err, ok, valueOr, type Result } from './result.js';
import type { SecretStore } from '../memory/store-secrets.js';

const KEPT = 'phone.keys';
/** How many are kept: Settings has a row for each. */
export const PHONES_MOST = 8;
const phones = z.array(z.object({ keyId: z.string(), key: z.string(), name: z.string(), /** When it was registered. */ at: z.number() }));
export type KeptPhone = z.infer<typeof phones>[number];

export const phonesKept = (store: Pick<SecretStore, 'doorOf'>): readonly KeptPhone[] => {
  const read = phones.safeParse(valueOr(attempt((): unknown => JSON.parse(store.doorOf(KEPT) ?? '[]')), []));
  return read.success ? read.data : [];
};
type Keeps = Pick<SecretStore, 'doorOf' | 'keepDoor'>;
const written = (store: Keeps, list: readonly KeptPhone[]): Result<void, string> => {
  const kept = store.keepDoor(KEPT, JSON.stringify(list), Date.now());
  return kept.ok ? ok(undefined) : err(kept.error.message);
};
const others = (store: Keeps, keyId: string): readonly KeptPhone[] => phonesKept(store).filter((p) => p.keyId !== keyId);
export const keepPhone = (store: Keeps, phone: KeptPhone): Result<void, string> => written(store, [...others(store, phone.keyId), phone]);
export const removePhone = (store: Keeps, keyId: string): Result<void, string> => written(store, others(store, keyId));
export const removePhones = (store: Pick<SecretStore, 'forgetDoor'>): Result<boolean, Error> => store.forgetDoor(KEPT);
