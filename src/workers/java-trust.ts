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

/** **Maven's settings in a Linux sandbox**, as the script that writes them to `file` there. Maven 3.9 takes a proxy's
 *  password from its settings alone, and uses one proxy for each protocol, the first there is: these come before those of
 *  its installation. Coursier reads the same file and takes a login as it is written, so it is the login itself, read
 *  inside from the proxy's address and in no argument; none where no address names one at `port`. It runs in the
 *  forwarder, every program's way out, so a file that cannot be written is left out and never ends it. */
export const mavenSettings = (port: number, file: string): string => {
  const proxy = (protocol: string): string => `<proxy><id>briefy-${protocol}</id><active>true</active><protocol>${protocol}</protocol><host>127.0.0.1</host><port>${String(port)}</port>`;
  const end = '<nonProxyHosts>localhost|127.0.0.1|::1</nonProxyHosts></proxy>';
  return [
    `try{const at=process.env.HTTPS_PROXY||'',to=URL.canParse(at)?new URL(at):null,mine=to!==null&&to.port===${JSON.stringify(String(port))}&&to.password!=='';`,
    `const said=(s)=>decodeURIComponent(s).replace(/[&<>]/g,(c)=>'&#'+c.charCodeAt(0)+';'),login=mine?'<username>'+said(to.username)+'</username><password>'+said(to.password)+'</password>':'';`,
    `require('node:fs').writeFileSync(${JSON.stringify(file)},'<settings><proxies>'+${JSON.stringify(proxy('https'))}+login+${JSON.stringify(`${end}${proxy('http')}`)}+login+${JSON.stringify(`${end}</proxies></settings>\n`)},{mode:0o600});`,
    `}catch{require('node:fs').rmSync(${JSON.stringify(file)},{force:true,recursive:true});}`,
  ].join('');
};

/** `more` beside the options an environment already gives every JVM; the last of two that differ holds. */
export const javaTold = (env: Readonly<Record<string, string>>, more: string): { readonly JAVA_TOOL_OPTIONS: string } =>
  ({ JAVA_TOOL_OPTIONS: [env['JAVA_TOOL_OPTIONS'] ?? '', more].filter((part) => part !== '').join(' ') });

/** The key store at `file`, as the one a JVM trusts. */
export const javaTrusts = (file: string): string => `-Djavax.net.ssl.trustStore=${file} -Djavax.net.ssl.trustStoreType=JKS`;
