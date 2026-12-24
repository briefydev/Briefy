// `briefy doctor`'s row for the environment variables the chat model called settings, whose values are no longer hidden:
// a wrong answer is seen here, beside the line that overrules it.
import { existsSync } from 'node:fs';
import { readConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { openStore } from '../memory/store.js';
import { wordFor } from './kept-out.js';

type Row = { readonly name: string; readonly ok: boolean; readonly detail: string; readonly more?: readonly string[] };
const row = (detail: string): Row => ({ name: 'variables', ok: true, detail });

/** No row where there are none, or no store to read (its own row says why); one your own word decides is not listed. */
export const variablesCheck = async (where: Pick<typeof paths, 'db' | 'config'> = paths): Promise<readonly Row[]> => {
  const store = existsSync(where.db) ? openStore(where.db, undefined, { reading: true }) : null;
  if (store?.ok !== true) return [];
  const judged = store.value.envNamesJudged();
  store.value.close();
  if (!judged.ok) return [row(`what the chat model called settings could not be read: ${judged.error.message}`)];
  const { envSecrets } = await readConfig(where.config);
  const names = [...judged.value].filter(([name, secret]) => !secret && envSecrets[name] === undefined).map(([name]) => name).sort();
  return names.length === 0 ? [] : [{ ...row(`the chat model called these settings, not secrets: ${names.join(', ')}`), more: ['their values are no longer hidden, except a key Briefy holds or a credential in its vendor’s format', `to make one a secret, put ${wordFor(names.slice(0, 1), where.config)}`] }];
};
