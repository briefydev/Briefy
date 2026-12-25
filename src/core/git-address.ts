// **A remote's address as it is shown and logged**: without what may hold a sign-in. It says where a push goes and never
// tells two addresses apart: that takes the address as git has it.

/** Between a transport helper's name and the address it takes (`gitremote-helpers(7)`), and after a scheme. */
const HELPER = '::', SCHEME = '://';
/** The schemes whose user is the account the address goes to, as in `user@host:path`, and no part of a secret. */
const KEEPS_USER: ReadonlySet<string> = new Set(['ssh:', 'git+ssh:', 'ssh+git:']);
/** The schemes whose address may end in a query and a fragment, either of which can hold a key; elsewhere `?` and `#` are part of the path. */
const WEB: ReadonlySet<string> = new Set(['http:', 'https:']);

/** Null where the address cannot be read, so whether it holds a password cannot be told. A path, and `host:path` with its
 *  user, are no URL and hold none. */
export const shownAddress = (address: string): string | null => {
  const at = address.indexOf(HELPER), helper = address.slice(0, Math.max(at, 0));
  if (helper !== '' && !helper.includes('/')) {
    const inner = shownAddress(address.slice(at + HELPER.length));
    return inner === null ? null : `${helper}${HELPER}${inner}`;
  }
  if (!URL.canParse(address)) return address.includes(SCHEME) ? null : address;
  const url = new URL(address), said = url.href;
  if (!KEEPS_USER.has(url.protocol)) url.username = '';
  url.password = '';
  if (WEB.has(url.protocol)) [url.search, url.hash] = ['', ''];
  return url.href === said ? address : url.href;
};
