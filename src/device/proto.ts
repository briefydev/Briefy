// Protocol buffers by hand (T22, R3): the companion speaks gRPC, and the six messages the phone's door sends —
// a point, a press, a swipe, a key, a format, a bundle id — are varints, doubles and byte strings and nothing
// else. Writing them is forty lines; reading the answers back is the same forty the other way. A library for
// this would be a dependency for one socket.
type Field = { readonly wire: number; readonly value: bigint | Buffer };

const SEVEN = 7n;
const LOW = 0x7fn;
const ZERO = 0n;
const MORE = 0x80;
const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_BYTES = 2;
const WIRE_FIXED32 = 5;
const FIELD_SHIFT = 3;
const DOUBLE_BYTES = 8;
const FLOAT_BYTES = 4;

export const varint = (n: number | bigint): Buffer => {
  const out: number[] = [];
  let v = BigInt(n);
  do {
    let byte = Number(v & LOW);
    v >>= SEVEN;
    if (v !== ZERO) byte |= MORE;
    out.push(byte);
  } while (v !== ZERO);
  return Buffer.from(out);
};

const tag = (field: number, wire: number): Buffer => varint((field << FIELD_SHIFT) | wire);

/** A varint field: an integer, an enum, a bool. */
export const uint = (field: number, n: number | bigint): Buffer => Buffer.concat([tag(field, WIRE_VARINT), varint(n)]);
/** A double field. */
export const dbl = (field: number, x: number): Buffer => {
  const b = Buffer.alloc(DOUBLE_BYTES);
  b.writeDoubleLE(x);
  return Buffer.concat([tag(field, WIRE_FIXED64), b]);
};
/** A length-delimited field: bytes, a string, an embedded message. */
export const bytes = (field: number, b: Buffer): Buffer => Buffer.concat([tag(field, WIRE_BYTES), varint(b.length), b]);
/** A message: its fields, one after the other. */
export const message = (...parts: readonly Buffer[]): Buffer => Buffer.concat(parts);

const readVarint = (b: Buffer, at: number): readonly [bigint, number] => {
  let v = ZERO;
  let shift = ZERO;
  let i = at;
  for (;;) {
    const byte = b[i];
    if (byte === undefined) throw new Error('proto: a varint ran past the end');
    i += 1;
    v |= BigInt(byte & Number(LOW)) << shift;
    if ((byte & MORE) === 0) return [v, i];
    shift += SEVEN;
  }
};

const readOne = (b: Buffer, wire: number, at: number): readonly [bigint | Buffer, number] => {
  if (wire === WIRE_VARINT) return readVarint(b, at);
  if (wire === WIRE_FIXED64) return [b.subarray(at, at + DOUBLE_BYTES), at + DOUBLE_BYTES];
  if (wire === WIRE_FIXED32) return [b.subarray(at, at + FLOAT_BYTES), at + FLOAT_BYTES];
  if (wire === WIRE_BYTES) {
    const [len, from] = readVarint(b, at);
    return [b.subarray(from, from + Number(len)), from + Number(len)];
  }
  throw new Error(`proto: wire type ${String(wire)}`);
};

/** A message's fields by number, in order: varints as bigints, everything else as its bytes. */
export const fields = (b: Buffer): ReadonlyMap<number, readonly Field[]> => {
  const out = new Map<number, Field[]>();
  let i = 0;
  while (i < b.length) {
    const [t, at] = readVarint(b, i);
    const field = Number(t >> BigInt(FIELD_SHIFT));
    const wire = Number(t & BigInt((1 << FIELD_SHIFT) - 1));
    const [value, next] = readOne(b, wire, at);
    i = next;
    const list = out.get(field) ?? [];
    list.push({ wire, value });
    out.set(field, list);
  }
  return out;
};

/** The first value of a field as bytes, or an empty buffer. */
export const bytesAt = (m: ReadonlyMap<number, readonly Field[]>, field: number): Buffer => {
  const v = m.get(field)?.[0]?.value;
  return v instanceof Buffer ? v : Buffer.alloc(0);
};
/** The first value of a field as a number, or 0. */
export const numberAt = (m: ReadonlyMap<number, readonly Field[]>, field: number): number => {
  const v = m.get(field)?.[0]?.value;
  return typeof v === 'bigint' ? Number(v) : 0;
};
/** Every value of a repeated message field, as bytes. */
export const eachAt = (m: ReadonlyMap<number, readonly Field[]>, field: number): readonly Buffer[] => (m.get(field) ?? []).flatMap((f) => (f.value instanceof Buffer ? [f.value] : []));
