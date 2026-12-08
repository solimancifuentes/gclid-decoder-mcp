import {
  LONG_UNVERIFIED_PRECISION_NOTE,
  PACIFIC_MIDNIGHT_NOTE,
  type DecodeSuccess,
} from "./decoder.js";
import { maskGclid, stripControlChars } from "./redact.js";
import type { DecodeBatchOutput, DecodeSuccessOutput } from "./schemas.js";

export function formatLocalTimestamp(utcIso: string, timezone: string): string {
  const parsed = new Date(utcIso);
  if (Number.isNaN(parsed.getTime())) {
    return `${utcIso} (${timezone})`;
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "shortOffset",
  });
  return stripControlChars(formatter.format(parsed));
}

export function formatDecodedResult(
  decoded: DecodeSuccess,
  options: {
    timezone: string;
    extractedFromUrl: boolean;
    includeRawFields: boolean;
    redactInput: boolean;
  },
): DecodeSuccessOutput {
  const gclid = options.redactInput ? maskGclid(decoded.gclid) : decoded.gclid;
  const local = formatLocalTimestamp(decoded.time.utc, options.timezone);

  if (decoded.layout === "long") {
    const precisionNote = decoded.time.pacific_midnight
      ? PACIFIC_MIDNIGHT_NOTE
      : LONG_UNVERIFIED_PRECISION_NOTE;

    const out: DecodeSuccessOutput = {
      gclid,
      extracted_from_url: options.extractedFromUrl,
      redacted: options.redactInput,
      layout: "long",
      time: {
        kind: "click_date",
        unit: "seconds",
        timestamp: decoded.time.timestamp,
        utc: decoded.time.utc,
        timezone: options.timezone,
        local,
        pacific_date: decoded.time.pacific_date,
        pacific_midnight: decoded.time.pacific_midnight,
        precision_note: precisionNote,
      },
    };
    if (options.includeRawFields) {
      out.blob = decoded.blob;
      out.fields = decoded.fields;
    }
    return out;
  }

  const out: DecodeSuccessOutput = {
    gclid,
    extracted_from_url: options.extractedFromUrl,
    redacted: options.redactInput,
    layout: decoded.layout,
    time: {
      kind: "click_instant",
      unit: "microseconds",
      timestamp: decoded.time.timestamp,
      utc: decoded.time.utc,
      timezone: options.timezone,
      local,
    },
  };
  if (options.includeRawFields) {
    out.fields = decoded.fields;
  }
  return out;
}

export function renderSingleSummary(result: DecodeSuccessOutput): string {
  const lines: string[] = [
    `Layout: ${result.layout}`,
    `GCLID: ${result.gclid}`,
  ];
  if (result.time.kind === "click_date") {
    lines.push(`Encoded time (${result.time.timezone}): ${result.time.local}`);
    lines.push(`Encoded UTC: ${result.time.utc}`);
    lines.push(`Pacific date: ${result.time.pacific_date} (midnight Pacific: ${result.time.pacific_midnight})`);
    lines.push(`Note: ${result.time.precision_note}`);
  } else {
    lines.push(`Click time (${result.time.timezone}): ${result.time.local}`);
    lines.push(`Click UTC: ${result.time.utc}`);
  }
  if (result.fields) {
    lines.push(`Raw fields: ${result.fields.length}`);
  }
  return stripControlChars(lines.join("\n"));
}

export function renderBatchSummary(batch: DecodeBatchOutput): string {
  const header = `Decoded ${batch.succeeded}/${batch.total} GCLIDs (${batch.failed} failed${
    batch.truncated ? `, ${batch.omitted_count} omitted over batch limit` : ""
  }).`;
  const rows = batch.items.map((item) => {
    if (item.ok) {
      return `#${item.index}: [${item.result.layout}] ${item.result.time.local} (${item.result.time.utc})`;
    }
    return `#${item.index}: ERROR [${item.error.code}] ${item.error.message}`;
  });
  return stripControlChars([header, ...rows].join("\n"));
}
