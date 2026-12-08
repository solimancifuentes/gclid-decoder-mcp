// Pure Google Ads click ID (GCLID) base64url/protobuf decoder.
// Contract and layout rules mirror https://github.com/solimancifuentes/gclid-decoder.

export const MAX_GCLID_CHARS = 512;
export const MAX_GCLID_BYTES = 256;
export const MAX_INPUT_CHARS = 2048;
export const MAX_BATCH_SIZE = 50;
export const MAX_TRUNCATED_BATCH_INPUT = 500;

export const PACIFIC_MIDNIGHT_NOTE =
  "This timestamp falls at midnight Pacific and may represent a click date rather than the exact click time.";
export const LONG_UNVERIFIED_PRECISION_NOTE =
  "This ID stores the timestamp in whole seconds; its exact click-time precision is not verified.";

export type ErrorCode =
  | "empty"
  | "too_large"
  | "invalid_encoding"
  | "unknown_layout"
  | "missing_gclid_param";

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  empty: "A GCLID is required.",
  too_large: "The GCLID is longer than the allowed limit.",
  invalid_encoding: "The GCLID is not valid Base64url.",
  unknown_layout: "This value is not a recognized GCLID layout.",
  missing_gclid_param: "The URL does not contain a gclid query parameter.",
};

export type DecodeFailure = {
  error: {
    code: ErrorCode;
    message: string;
  };
};

export type ScalarField = {
  path: number[];
  wire: "varint" | "fixed32";
  value: string;
};

export type BytesField = {
  path: number[];
  wire: "bytes";
  hex: string;
};

export type Field = ScalarField | BytesField;

export type ClickInstant = {
  kind: "click_instant";
  unit: "microseconds";
  timestamp: string;
  utc: string;
};

export type ClickDate = {
  kind: "click_date";
  unit: "seconds";
  timestamp: string;
  utc: string;
  pacific_date: string;
  pacific_midnight: boolean;
};

export type ShortSuccess = {
  gclid: string;
  layout: "short";
  time: ClickInstant;
  fields: Field[];
};

export type LegacySuccess = {
  gclid: string;
  layout: "legacy";
  time: ClickInstant;
  fields: Field[];
};

export type LongSuccess = {
  gclid: string;
  layout: "long";
  time: ClickDate;
  blob: {
    prefix: string;
    next4: string;
    rest: string;
  };
  fields: Field[];
};

export type DecodeSuccess = ShortSuccess | LegacySuccess | LongSuccess;

export type DecodeResult = DecodeSuccess | DecodeFailure;

type Wire = "varint" | "fixed64" | "bytes" | "fixed32";

type ParsedField = {
  path: number[];
  wire: Wire;
  value?: bigint;
  bytes?: Uint8Array;
};

type VarintRule = {
  path: number[];
  wire: "varint";
  exact?: bigint;
  min?: bigint;
};

type Fixed32Rule = {
  path: number[];
  wire: "fixed32";
};

type BytesRule = {
  path: number[];
  wire: "bytes";
  length?: number;
};

type Rule = VarintRule | Fixed32Rule | BytesRule;

const MIN_MICROS = 1_000_000_000_000_000n;
const RAW_BYTE_PATHS = new Set(["1,2", "1,3", "3,2"]);

const LEGACY: Rule[] = [
  { path: [1], wire: "varint", min: MIN_MICROS },
  { path: [2], wire: "fixed32" },
  { path: [3], wire: "fixed32" },
];

const LONG: Rule[] = [
  { path: [1, 1, 1], wire: "varint" },
  { path: [1, 1, 2], wire: "varint" },
  { path: [1, 2], wire: "bytes", length: 44 },
  { path: [1, 3], wire: "bytes", length: 2 },
  { path: [2], wire: "varint", exact: 2n },
  { path: [16382], wire: "varint", exact: 1n },
];

const SHORT: Rule[] = [
  { path: [2], wire: "varint", exact: 2n },
  { path: [3, 1, 1, 1], wire: "varint", min: MIN_MICROS },
  { path: [3, 1, 1, 2], wire: "fixed32" },
  { path: [3, 1, 1, 3], wire: "fixed32" },
  { path: [3, 1, 2], wire: "varint" },
  { path: [3, 1, 3], wire: "varint" },
  { path: [3, 1, 4], wire: "varint" },
  { path: [3, 2], wire: "bytes" },
  { path: [16382], wire: "varint", exact: 1n },
];

const LAYOUTS = [
  { name: "legacy", rules: LEGACY },
  { name: "long", rules: LONG },
  { name: "short", rules: SHORT },
] as const;

const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const PACIFIC = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const DATE_MS_LIMIT = 8_640_000_000_000_000n;

export function failure(code: ErrorCode): DecodeFailure {
  return { error: { code, message: ERROR_MESSAGES[code] } };
}

export type ExtractedInput =
  | { ok: true; gclid: string; extractedFromUrl: boolean }
  | { ok: false; failure: DecodeFailure };

export function extractGclidInput(raw?: string | null): ExtractedInput {
  if (raw == null) return { ok: false, failure: failure("empty") };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, failure: failure("empty") };
  if (trimmed.length > MAX_INPUT_CHARS) {
    return { ok: false, failure: failure("too_large") };
  }

  const looksLikeUrl =
    /^https?:\/\//i.test(trimmed) ||
    trimmed.startsWith("?") ||
    /(?:^|[?&])gclid=/i.test(trimmed);

  if (!looksLikeUrl) {
    return { ok: true, gclid: trimmed, extractedFromUrl: false };
  }

  let params: URLSearchParams | null = null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      params = new URL(trimmed).searchParams;
    } catch {
      return { ok: false, failure: failure("missing_gclid_param") };
    }
  } else {
    const queryIndex = trimmed.indexOf("?");
    const queryString = queryIndex >= 0 ? trimmed.slice(queryIndex + 1) : trimmed;
    const hashIndex = queryString.indexOf("#");
    const cleanQuery = hashIndex >= 0 ? queryString.slice(0, hashIndex) : queryString;
    params = new URLSearchParams(cleanQuery);
  }

  let extracted: string | null = null;
  for (const [key, value] of params.entries()) {
    if (key.toLowerCase() === "gclid") {
      extracted = value;
      break;
    }
  }

  if (extracted == null || extracted.trim().length === 0) {
    return { ok: false, failure: failure("missing_gclid_param") };
  }

  return { ok: true, gclid: extracted.trim(), extractedFromUrl: true };
}

export function decodeGclidInput(raw?: string | null): {
  result: DecodeResult;
  extractedFromUrl: boolean;
} {
  const extracted = extractGclidInput(raw);
  if (!extracted.ok) {
    return { result: extracted.failure, extractedFromUrl: false };
  }
  return {
    result: decodeGclid(extracted.gclid),
    extractedFromUrl: extracted.extractedFromUrl,
  };
}

export function decodeGclid(input?: string | null): DecodeResult {
  if (input == null) return failure("empty");

  const gclid = input.trim();
  if (gclid.length === 0) return failure("empty");
  if (gclid.length > MAX_GCLID_CHARS) return failure("too_large");
  if (/\s/.test(gclid)) return failure("invalid_encoding");

  const bytes = decodeBase64Url(gclid);
  if (bytes == null) return failure("invalid_encoding");
  if (bytes.length > MAX_GCLID_BYTES) return failure("too_large");

  let fields: ParsedField[];
  try {
    fields = parseMessage(bytes, []);
  } catch {
    return failure("unknown_layout");
  }

  const matched = LAYOUTS.filter((layout) => matches(fields, layout.rules));
  if (matched.length !== 1 || matched[0] === undefined) {
    return failure("unknown_layout");
  }

  const layout = matched[0].name;
  const jsonFields = fields.map(toJsonField);

  if (layout === "long") {
    const timestamp = findValue(fields, [1, 1, 1]);
    const blobBytes = findBytes(fields, [1, 2]);
    if (timestamp == null || blobBytes == null) return failure("unknown_layout");
    const pacific = pacificFromUnixSeconds(timestamp);
    return {
      gclid,
      layout,
      time: {
        kind: "click_date",
        unit: "seconds",
        timestamp: timestamp.toString(10),
        utc: formatUtc(timestamp, 0),
        pacific_date: pacific.pacific_date,
        pacific_midnight: pacific.pacific_midnight,
      },
      blob: splitBlob(blobBytes),
      fields: jsonFields,
    };
  }

  const timestamp =
    layout === "short" ? findValue(fields, [3, 1, 1, 1]) : findValue(fields, [1]);
  if (timestamp == null) return failure("unknown_layout");
  const seconds = timestamp / 1_000_000n;
  const micros = timestamp % 1_000_000n;

  return {
    gclid,
    layout,
    time: {
      kind: "click_instant",
      unit: "microseconds",
      timestamp: timestamp.toString(10),
      utc: formatUtc(seconds, Number(micros)),
    },
    fields: jsonFields,
  };
}

export function pacificFromUnixSeconds(seconds: bigint): {
  pacific_date: string;
  pacific_midnight: boolean;
} {
  const ms = seconds * 1000n;
  if (ms > DATE_MS_LIMIT || ms < -DATE_MS_LIMIT) {
    return {
      pacific_date: formatUtc(seconds, 0).slice(0, 10),
      pacific_midnight: false,
    };
  }

  const parts = PACIFIC.formatToParts(new Date(Number(ms)));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  const hour = part("hour");
  const minute = part("minute");
  const second = part("second");
  return {
    pacific_date: `${part("year")}-${part("month")}-${part("day")}`,
    pacific_midnight: hour === "00" && minute === "00" && second === "00",
  };
}

function decodeBase64Url(input: string): Uint8Array | null {
  const padAt = input.indexOf("=");
  let data: string;
  if (padAt === -1) {
    if (input.length % 4 === 1) return null;
    data = input;
  } else {
    if (input.length % 4 !== 0) return null;
    const padding = input.slice(padAt);
    if (padding !== "=" && padding !== "==") return null;
    data = input.slice(0, padAt);
    const mod = data.length % 4;
    const expected = mod === 0 ? 0 : 4 - mod;
    if (padding.length !== expected) return null;
  }

  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (ch === undefined || BASE64URL.indexOf(ch) === -1) return null;
  }

  const out = new Uint8Array(Math.floor((data.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (ch === undefined) return null;
    buffer = (buffer << 6) | BASE64URL.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[offset++] = (buffer >> bits) & 0xff;
    }
  }
  return out;
}

class ParseError extends Error {}

function parseMessage(data: Uint8Array, basePath: number[]): ParsedField[] {
  const fields: ParsedField[] = [];
  let offset = 0;
  while (offset < data.length) {
    const tag = readVarint(data, offset);
    offset = tag.next;
    if (tag.value < 8n || tag.value >> 3n > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ParseError("bad tag");
    }
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    const path = basePath.concat(fieldNumber);

    if (wireType === 0) {
      const value = readVarint(data, offset);
      offset = value.next;
      fields.push({ path, wire: "varint", value: value.value });
    } else if (wireType === 1) {
      fields.push({ path, wire: "fixed64", value: readFixed(data, offset, 8) });
      offset += 8;
    } else if (wireType === 2) {
      const length = readVarint(data, offset);
      offset = length.next;
      if (length.value > BigInt(data.length - offset)) {
        throw new ParseError("truncated");
      }
      const size = Number(length.value);
      const chunk = data.slice(offset, offset + size);
      offset += size;
      if (RAW_BYTE_PATHS.has(path.join(","))) {
        fields.push({ path, wire: "bytes", bytes: chunk });
      } else {
        fields.push(...parseMessage(chunk, path));
      }
    } else if (wireType === 5) {
      fields.push({ path, wire: "fixed32", value: readFixed(data, offset, 4) });
      offset += 4;
    } else {
      throw new ParseError("bad wire");
    }
  }
  return fields;
}

function readVarint(data: Uint8Array, offset: number): { value: bigint; next: number } {
  let value = 0n;
  let shift = 0n;
  let index = offset;
  while (index < data.length && shift <= 128n * 7n) {
    const byte = data[index];
    if (byte === undefined) break;
    index += 1;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value, next: index };
    shift += 7n;
  }
  throw new ParseError("truncated varint");
}

function readFixed(data: Uint8Array, offset: number, size: number): bigint {
  if (offset + size > data.length) throw new ParseError("truncated fixed");
  let value = 0n;
  for (let i = 0; i < size; i++) {
    const byte = data[offset + i];
    if (byte === undefined) throw new ParseError("truncated fixed");
    value |= BigInt(byte) << BigInt(8 * i);
  }
  return value;
}

function matches(fields: ParsedField[], rules: Rule[]): boolean {
  if (fields.length !== rules.length) return false;
  const used = new Array<boolean>(fields.length).fill(false);
  for (const rule of rules) {
    const index = fields.findIndex((field, i) => !used[i] && ruleMatches(field, rule));
    if (index === -1) return false;
    used[index] = true;
  }
  return true;
}

function ruleMatches(field: ParsedField, rule: Rule): boolean {
  if (field.wire !== rule.wire || !samePath(field.path, rule.path)) return false;
  if (rule.wire === "varint") {
    if (field.value == null) return false;
    if (rule.exact !== undefined && field.value !== rule.exact) return false;
    if (rule.min !== undefined && field.value < rule.min) return false;
  }
  if (rule.wire === "bytes") {
    if (field.bytes == null) return false;
    if (rule.length !== undefined && field.bytes.length !== rule.length) return false;
  }
  return true;
}

function samePath(left: number[], right: number[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function findValue(fields: ParsedField[], path: number[]): bigint | undefined {
  return fields.find((item) => samePath(item.path, path))?.value;
}

function findBytes(fields: ParsedField[], path: number[]): Uint8Array | undefined {
  const field = fields.find((item) => samePath(item.path, path));
  if (field?.bytes == null || field.bytes.length !== 44) return undefined;
  return field.bytes;
}

function toJsonField(field: ParsedField): Field {
  if (field.wire === "bytes") {
    return {
      path: field.path.slice(),
      wire: "bytes",
      hex: toHex(field.bytes ?? new Uint8Array()),
    };
  }
  const wire = field.wire === "fixed32" ? "fixed32" : "varint";
  return {
    path: field.path.slice(),
    wire,
    value: (field.value ?? 0n).toString(10),
  };
}

function splitBlob(bytes: Uint8Array): LongSuccess["blob"] {
  return {
    prefix: toHex(bytes.subarray(0, 1)),
    next4: toHex(bytes.subarray(1, 5)),
    rest: toHex(bytes.subarray(5)),
  };
}

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function formatUtc(seconds: bigint, micros: number): string {
  let day = seconds / 86_400n;
  let secondOfDay = seconds % 86_400n;
  if (secondOfDay < 0n) {
    secondOfDay += 86_400n;
    day -= 1n;
  }
  const hour = secondOfDay / 3600n;
  const minute = (secondOfDay % 3600n) / 60n;
  const second = secondOfDay % 60n;
  const date = civilFromDays(day);
  const y = String(date.year).padStart(4, "0");
  const m = String(date.month).padStart(2, "0");
  const d = String(date.day).padStart(2, "0");
  return `${y}-${m}-${d}T${pad(hour)}:${pad(minute)}:${pad(second)}.${String(micros).padStart(6, "0")}Z`;
}

function pad(value: bigint): string {
  return value.toString(10).padStart(2, "0");
}

// Howard Hinnant, civil_from_days. Days are since 1970-01-01.
function civilFromDays(days: bigint): { year: bigint; month: bigint; day: bigint } {
  const z = days + 719_468n;
  const era = (z >= 0n ? z : z - 146_096n) / 146_097n;
  const doe = z - era * 146_097n;
  const yoe = (doe - doe / 1_460n + doe / 36_524n - doe / 146_096n) / 365n;
  let year = yoe + era * 400n;
  const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n);
  const mp = (5n * doy + 2n) / 153n;
  const day = doy - (153n * mp + 2n) / 5n + 1n;
  const month = mp + (mp < 10n ? 3n : -9n);
  if (month <= 2n) year += 1n;
  return { year, month, day };
}
