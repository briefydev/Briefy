// **What a JVM is told, as it reads it.** Java reads neither HTTPS_PROXY nor a PEM bundle: its proxy is system
// properties, and the certificates it trusts are a key store. `JAVA_TOOL_OPTIONS` gives both to every JVM a command starts.
import { createHash } from 'node:crypto';

const MAGIC = 0xfe_ed_fe_ed;
const VERSION = 2;
const TRUSTED = 2;
/** What JKS mixes into its digest beside the password (OpenJDK `JavaKeyStore.java`). */
const WHITENER = 'Mighty Aphrodite';
/** Java's own default password. The store holds public certificates: it guards nothing. */
const PASSWORD = 'changeit';

const int = (n: number): Buffer => { const b = Buffer.alloc(Uint32Array.BYTES_PER_ELEMENT); b.writeUInt32BE(n); return b; };
const utf = (s: string): Buffer => { const b = Buffer.alloc(Uint16Array.BYTES_PER_ELEMENT); b.writeUInt16BE(Buffer.byteLength(s)); return Buffer.concat([b, Buffer.from(s)]); };

/** These PEM certificates as a JKS key store of trusted ones, the store every Java reads. */
export const javaTrust = (pems: readonly string[]): Buffer => {
  const entries = pems.flatMap((pem, i) => {
    const der = Buffer.from(pem.replaceAll(/-----[^-]+-----|\s/gu, ''), 'base64');
    // Its date, which Java does not judge a trusted certificate by.
    return [int(TRUSTED), utf(`briefy-${String(i)}`), Buffer.alloc(BigInt64Array.BYTES_PER_ELEMENT), utf('X.509'), int(der.length), der];
  });
  const body = Buffer.concat([int(MAGIC), int(VERSION), int(pems.length), ...entries]);
  const password = Buffer.from(PASSWORD, 'utf16le').swap16();
  return Buffer.concat([body, createHash('sha1').update(password).update(WHITENER).update(body).digest()]);
};

/** The proxy, for the JDK's own client, Gradle and Maven. Java refuses a password to an https proxy until that list of
 *  refused schemes is empty; Maven's client reads these properties only when told to, by a name its
 *  resolver changed in version 2. */
export const javaProxy = (o: { readonly host: string; readonly port: number; readonly user: string; readonly password: string }): string =>
  [...['http', 'https'].flatMap((p) => [`-D${p}.proxyHost=${o.host}`, `-D${p}.proxyPort=${String(o.port)}`, `-D${p}.proxyUser=${o.user}`, `-D${p}.proxyPassword=${o.password}`]),
    '-Djdk.http.auth.tunneling.disabledSchemes=', '-Daether.connector.http.useSystemProperties=true', '-Daether.transport.apache.useSystemProperties=true'].join(' ');

/** `more` beside the options an environment already gives every JVM; the last of two that differ holds. */
export const javaTold = (env: Readonly<Record<string, string>>, more: string): { readonly JAVA_TOOL_OPTIONS: string } =>
  ({ JAVA_TOOL_OPTIONS: [env['JAVA_TOOL_OPTIONS'] ?? '', more].filter((part) => part !== '').join(' ') });

/** The key store at `file`, as the one a JVM trusts. */
export const javaTrusts = (file: string): string => `-Djavax.net.ssl.trustStore=${file} -Djavax.net.ssl.trustStoreType=JKS`;
