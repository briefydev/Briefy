// A room's own certificate authority (keyless rooms, task row 26, P2): the TLS door (`login-mask-tls.ts`) answers a
// room's CLI as its vendor's API, on a certificate this authority signs. The authority is made in the daemon for one
// room, its key never written anywhere and gone with the room; the room is given its certificate alone, to trust. It
// may sign for its vendor's domains and nothing else — name constraints, which the TLS client checks (proven on
// Copilot 1.0.89, E1, 2026-10-01) — so even its key could not stand in for any other site. Made here, in-process: no
// shell, no LibreSSL (whose `x509 -req` signs with SHA-1 unless told, which Node refuses: "ca md too weak"); P-256
// keys, signed with ECDSA over SHA-256.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

/** What the door needs of one room's authority: its certificate for the room to trust, and a certificate of the
 *  vendor's host it signs — for one host, made the first time that host is asked for. `sealed` is the same authority
 *  as a thread is handed it (scale step 2: the doors run on the egress thread, `egress-engine.ts`) — within this one
 *  process, never written anywhere. */
export type Authority = { readonly pem: string; readonly leaf: (host: string) => { readonly cert: string; readonly key: string }; readonly sealed: Sealed };

/** An authority as plain values: its name, its certificate and its key. */
export type Sealed = { readonly name: string; readonly pem: string; readonly key: string };

/** DER's tags (X.690), and the context tags X.509 gives its parts. */
const TAG = { bool: 0x01, int: 0x02, bits: 0x03, octets: 0x04, oid: 0x06, utf8: 0x0c, seq: 0x30, set: 0x31, utc: 0x17, version: 0xa0, permitted: 0xa0, extensions: 0xa3, keyId: 0x80, dns: 0x82 } as const;

/** The object identifiers a certificate here names. */
const OID = { ecdsaSha256: '1.2.840.10045.4.3.2', cn: '2.5.4.3', basic: '2.5.29.19', usage: '2.5.29.15', extUsage: '2.5.29.37', san: '2.5.29.17', names: '2.5.29.30', ski: '2.5.29.14', aki: '2.5.29.35', serverAuth: '1.3.6.1.5.5.7.3.1' } as const;

/** Lengths past this take a byte count first; a byte holds 8 bits; an OID's arcs go 7 bits to a byte. */
const SHORT_LEN = 0x80;
const BYTE = 8;
const ARC_BITS = 7;
const ARC_MORE = 0x80;
const ARC_MASK = 0x7f;
const FIRST_ARCS = 40;
const SERIAL_BYTES = 16;
const POSITIVE = 0x7f;
const NONZERO = 0x01;
const KEY_ID_BYTES = 20;
/** Bytes a certificate is written with: keyUsage's bits — the authority signs certificates (keyCertSign, cRLSign), a
 *  host's certificate its handshake (digitalSignature), the first byte saying how many of the last bits are unused —
 *  DER's true, and X.509's version 3 (written 2). */
const BYTES = { caUnused: 0x01, caBits: 0x06, leafUnused: 0x07, leafBits: 0x80, yes: 0xff, v3: 0x02 } as const;
/** A month — any room's life, and a room opened again gets a new authority — from an hour before now, for a clock
 *  behind; UTCTime's years in two digits. */
const SPAN = { validMs: 2_592_000_000, skewMs: 3_600_000, centuryYears: 100, digits: 2 } as const;

const lengthOf = (n: number): Buffer => {
  if (n < SHORT_LEN) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let left = n; left > 0; left = Math.floor(left / (1 << BYTE))) bytes.unshift(left % (1 << BYTE));
  return Buffer.from([SHORT_LEN | bytes.length, ...bytes]);
};

const tlv = (tag: number, ...parts: readonly Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), lengthOf(body.length), body]);
};

const seq = (...parts: readonly Buffer[]): Buffer => tlv(TAG.seq, ...parts);

const oid = (dotted: string): Buffer => {
  const [a = 0, b = 0, ...rest] = dotted.split('.').map(Number);
  const bytes = [a * FIRST_ARCS + b];
  for (const arc of rest) {
    const chunk = [arc & ARC_MASK];
    for (let left = arc >>> ARC_BITS; left > 0; left >>>= ARC_BITS) chunk.unshift((left & ARC_MASK) | ARC_MORE);
    bytes.push(...chunk);
  }
  return tlv(TAG.oid, Buffer.from(bytes));
};

/** A name of one common name: what an issuer and a subject are here. */
const nameOf = (cn: string): Buffer => seq(tlv(TAG.set, seq(oid(OID.cn), tlv(TAG.utf8, Buffer.from(cn)))));

/** UTCTime, `YYMMDDHHMMSSZ`. */
const utc = (at: Date): Buffer => {
  const two = (n: number): string => String(n).padStart(SPAN.digits, '0');
  const said = `${two(at.getUTCFullYear() % SPAN.centuryYears)}${two(at.getUTCMonth() + 1)}${two(at.getUTCDate())}${two(at.getUTCHours())}${two(at.getUTCMinutes())}${two(at.getUTCSeconds())}Z`;
  return tlv(TAG.utc, Buffer.from(said));
};

const TRUE = (): Buffer => tlv(TAG.bool, Buffer.from([BYTES.yes]));

/** An extension, critical where a client must refuse what it does not know of it. */
const extension = (id: string, value: Buffer, o: { readonly critical: boolean }): Buffer => seq(oid(id), ...(o.critical ? [TRUE()] : []), tlv(TAG.octets, value));
const CRITICAL = { critical: true } as const;
const NOTED = { critical: false } as const;

const dnsNames = (names: readonly string[]): readonly Buffer[] => names.map((n) => tlv(TAG.dns, Buffer.from(n)));

const spkiOf = (key: KeyObject): Buffer => key.export({ type: 'spki', format: 'der' });

/** A key's identifier: a digest of its public key, cut to the length SHA-1's would have. */
const keyIdOf = (key: KeyObject): Buffer => createHash('sha256').update(spkiOf(key)).digest().subarray(0, KEY_ID_BYTES);

/** A certificate: its body made, signed by the issuer's key, as PEM. */
const certify = (o: { readonly issuer: string; readonly subject: string; readonly key: KeyObject; readonly signer: KeyObject; readonly extensions: readonly Buffer[] }): string => {
  const now = Date.now();
  const serial = randomBytes(SERIAL_BYTES);
  // Positive, and never a zero first byte: DER writes an integer in its fewest bytes, and OpenSSL refuses one that
  // opens with a zero byte not needed for its sign — one serial in about 128 did (seen 2026-10-01: a door's handshake
  // failed, ERR_OSSL_ASN1_INVALID_INTEGER).
  serial[0] = ((serial[0] ?? 0) & POSITIVE) | NONZERO;
  const algorithm = seq(oid(OID.ecdsaSha256));
  const body = seq(
    tlv(TAG.version, tlv(TAG.int, Buffer.from([BYTES.v3]))),
    tlv(TAG.int, serial),
    algorithm,
    nameOf(o.issuer),
    seq(utc(new Date(now - SPAN.skewMs)), utc(new Date(now + SPAN.validMs))),
    nameOf(o.subject),
    spkiOf(o.key),
    tlv(TAG.extensions, seq(...o.extensions)),
  );
  const signature = sign('sha256', body, { key: o.signer, dsaEncoding: 'der' });
  const der = seq(body, algorithm, tlv(TAG.bits, Buffer.from([0]), signature));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/.{64}/gu, '$&\n').trimEnd()}\n-----END CERTIFICATE-----\n`;
};

const p256 = (): { readonly publicKey: KeyObject; readonly privateKey: KeyObject } => generateKeyPairSync('ec', { namedCurve: 'P-256' });

/** A room's authority, constrained to `permitted` (each with every name under it), named for the room (`room-12`). */
export const roomAuthority = (permitted: readonly string[], room: string): Authority => {
  const ca = p256();
  const name = `Briefy ${room}`;
  const pem = certify({
    issuer: name,
    subject: name,
    key: ca.publicKey,
    signer: ca.privateKey,
    extensions: [
      extension(OID.basic, seq(TRUE(), tlv(TAG.int, Buffer.from([0]))), CRITICAL),
      extension(OID.usage, tlv(TAG.bits, Buffer.from([BYTES.caUnused, BYTES.caBits])), CRITICAL),
      extension(OID.names, seq(tlv(TAG.permitted, ...dnsNames(permitted).map((n) => seq(n)))), CRITICAL),
      extension(OID.ski, tlv(TAG.octets, keyIdOf(ca.publicKey)), NOTED),
    ],
  });
  return signing({ name, pem, key: ca.privateKey.export({ type: 'pkcs8', format: 'pem' }) }, ca.privateKey);
};

/** An authority handed over as plain values (`Sealed`), signing again. */
export const authorityFrom = (sealed: Sealed): Authority => signing(sealed, createPrivateKey(sealed.key));

/** The authority `sealed` names, signing its hosts' certificates with `signer`. */
const signing = (sealed: Sealed, signer: KeyObject): Authority => {
  const { name, pem } = sealed;
  const signerId = keyIdOf(createPublicKey(signer));
  const leaves = new Map<string, { readonly cert: string; readonly key: string }>();
  return {
    pem,
    sealed,
    leaf: (host) => {
      const had = leaves.get(host);
      if (had !== undefined) return had;
      const own = p256();
      const cert = certify({
        issuer: name,
        subject: host,
        key: own.publicKey,
        signer,
        extensions: [
          extension(OID.basic, seq(), CRITICAL),
          extension(OID.usage, tlv(TAG.bits, Buffer.from([BYTES.leafUnused, BYTES.leafBits])), CRITICAL),
          extension(OID.extUsage, seq(oid(OID.serverAuth)), NOTED),
          extension(OID.san, seq(...dnsNames([host])), NOTED),
          extension(OID.aki, seq(tlv(TAG.keyId, signerId)), NOTED),
        ],
      });
      const made = { cert, key: own.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
      leaves.set(host, made);
      return made;
    },
  };
};
