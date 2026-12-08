// Deterministic, 100% synthetic protobuf GCLID builders for tests.
// No real customer or ad-click GCLIDs are used anywhere in this repository.

function encodeVarint(value: bigint): Uint8Array {
  const bytes: number[] = [];
  let n = value;
  while (true) {
    const low = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) {
      bytes.push(low | 0x80);
    } else {
      bytes.push(low);
      break;
    }
  }
  return Uint8Array.from(bytes);
}

function encodeFixed32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = value & 0xff;
  out[1] = (value >>> 8) & 0xff;
  out[2] = (value >>> 16) & 0xff;
  out[3] = (value >>> 24) & 0xff;
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function fieldVarint(fieldNum: number, value: bigint): Uint8Array {
  return concatBytes(encodeVarint(BigInt(fieldNum) << 3n), encodeVarint(value));
}

function fieldFixed32(fieldNum: number, value: number): Uint8Array {
  return concatBytes(encodeVarint((BigInt(fieldNum) << 3n) | 5n), encodeFixed32(value));
}

function fieldBytes(fieldNum: number, data: Uint8Array): Uint8Array {
  return concatBytes(
    encodeVarint((BigInt(fieldNum) << 3n) | 2n),
    encodeVarint(BigInt(data.length)),
    data,
  );
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function buildSyntheticLegacy(micros = 1_376_754_617_893_284n): string {
  const msg = concatBytes(
    fieldVarint(1, micros),
    fieldFixed32(2, 0x11223344),
    fieldFixed32(3, 0x55667788),
  );
  return toBase64Url(msg);
}

export function buildSyntheticShort(micros = 1_788_271_733_289_335n): string {
  const f311 = concatBytes(
    fieldVarint(1, micros),
    fieldFixed32(2, 0x01020304),
    fieldFixed32(3, 0x05060708),
  );
  const f31 = concatBytes(
    fieldBytes(1, f311),
    fieldVarint(2, 4n),
    fieldVarint(3, 1n),
    fieldVarint(4, 1n),
  );
  const f3 = concatBytes(fieldBytes(1, f31), fieldBytes(2, Uint8Array.from([0x12, 0x34])));
  const msg = concatBytes(fieldVarint(2, 2n), fieldBytes(3, f3), fieldVarint(16382, 1n));
  return toBase64Url(msg);
}

export function buildSyntheticLong(unixSeconds: bigint): string {
  const blob = new Uint8Array(44);
  blob[0] = 0x00;
  blob[1] = 0xa1;
  blob[2] = 0xb2;
  blob[3] = 0xc3;
  blob[4] = 0xd4;
  for (let i = 5; i < 44; i++) {
    blob[i] = (0x20 + i - 5) & 0xff;
  }
  const f11 = concatBytes(fieldVarint(1, unixSeconds), fieldVarint(2, 228n));
  const f1 = concatBytes(
    fieldBytes(1, f11),
    fieldBytes(2, blob),
    fieldBytes(3, Uint8Array.from([0x56, 0x78])),
  );
  const msg = concatBytes(fieldBytes(1, f1), fieldVarint(2, 2n), fieldVarint(16382, 1n));
  return toBase64Url(msg);
}

export const SYNTHETIC_LEGACY = buildSyntheticLegacy();
export const SYNTHETIC_SHORT = buildSyntheticShort();
// 2026-10-10T07:00:00Z = midnight PDT (America/Los_Angeles)
export const SYNTHETIC_LONG_MIDNIGHT = buildSyntheticLong(1_791_615_600n);
// 2026-10-10T07:00:01Z = 1 second past midnight PDT
export const SYNTHETIC_LONG_NON_MIDNIGHT = buildSyntheticLong(1_791_615_601n);
// 2026-01-15T08:00:00Z = midnight PST (winter standard time)
export const SYNTHETIC_LONG_PST_MIDNIGHT = buildSyntheticLong(1_768_464_000n);
