// Deterministic redaction, text sanitization, and stderr-only structured logging.
// Submitted GCLIDs, URL query strings, emails, and tokens must never appear in logs.

const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const URL_WITH_QUERY = /(https?:\/\/[^\s?#]+)\?[^\s#"']+/gi;
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PREFIX = /\b(?:ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9_-]{12,})\b/g;
const KV_SECRET =
  /\b(api[_-]?key|token|secret|password|authorization|gclid)\s*([:=])\s*[^\s&;,"']+/gi;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const BASE64URL_ID = /\b[A-Za-z0-9_-]{24,}\b/g;
const ISO_UTC_PREFIX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

export function stripControlChars(value: string): string {
  return value.replace(CONTROL_CHARS, "");
}

export function maskGclid(gclid: string): string {
  const clean = stripControlChars(gclid);
  if (clean.length < 10) {
    return `*** (${clean.length} chars)`;
  }
  return `${clean.slice(0, 4)}...${clean.slice(-4)} (${clean.length} chars)`;
}

export function redactText(value: string): string {
  let out = stripControlChars(value);
  out = out.replace(URL_WITH_QUERY, "$1?[REDACTED]");
  out = out.replace(BEARER_TOKEN, "Bearer [REDACTED]");
  out = out.replace(SECRET_PREFIX, "[REDACTED_TOKEN]");
  out = out.replace(KV_SECRET, "$1$2[REDACTED]");
  out = out.replace(EMAIL_PATTERN, "[REDACTED_EMAIL]");
  out = out.replace(BASE64URL_ID, (match) => {
    if (ISO_UTC_PREFIX.test(match)) return match;
    if (/^[a-z]+(?:_[a-z]+)+$/i.test(match)) return match;
    return "[REDACTED_ID]";
  });
  return out;
}

export type LogLevel = "silent" | "error" | "info";

export type LogEntry = {
  event: string;
  request_id?: string;
  tool?: string;
  outcome?: "ok" | "error" | "cancelled" | "timeout" | "overloaded";
  error_code?: string;
  duration_ms?: number;
  batch_size?: number;
  detail?: string;
};

export type Logger = {
  info(entry: LogEntry): void;
  error(entry: LogEntry): void;
};

export function createStderrLogger(options?: {
  level?: LogLevel;
  sink?: (line: string) => void;
}): Logger {
  const level = options?.level ?? parseLogLevel(process.env.GCLID_MCP_LOG_LEVEL);
  const sink = options?.sink ?? ((line: string) => process.stderr.write(`${line}\n`));

  function emit(msgLevel: "info" | "error", entry: LogEntry): void {
    if (level === "silent") return;
    if (level === "error" && msgLevel === "info") return;

    const record: Record<string, string | number> = {
      ts: new Date().toISOString(),
      level: msgLevel,
      event: redactText(entry.event),
    };
    if (entry.request_id !== undefined) record.request_id = redactText(entry.request_id);
    if (entry.tool !== undefined) record.tool = redactText(entry.tool);
    if (entry.outcome !== undefined) record.outcome = entry.outcome;
    if (entry.error_code !== undefined) record.error_code = redactText(entry.error_code);
    if (entry.duration_ms !== undefined) record.duration_ms = entry.duration_ms;
    if (entry.batch_size !== undefined) record.batch_size = entry.batch_size;
    if (entry.detail !== undefined) record.detail = redactText(entry.detail);

    sink(JSON.stringify(record));
  }

  return {
    info(entry) {
      emit("info", entry);
    },
    error(entry) {
      emit("error", entry);
    },
  };
}

function parseLogLevel(raw: string | undefined): LogLevel {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "info") return "info";
  if (normalized === "error") return "error";
  return "silent";
}
