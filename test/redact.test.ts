import { describe, expect, it } from "vitest";
import { createStderrLogger, maskGclid, redactText, stripControlChars } from "../src/redact.js";
import { SYNTHETIC_LONG_MIDNIGHT } from "./fixtures.js";

describe("redaction and logging", () => {
  it("strips URL query strings, tokens, emails, and long GCLIDs from text", () => {
    const raw =
      `Failed on https://example.com/offer?gclid=${SYNTHETIC_LONG_MIDNIGHT}&email=alice@example.com&token=sk-1234567890abcdef123456 ` +
      `with Bearer superSecretJwtToken1234567890 and ghp_abcdefghijklmnopqrstuv`;
    const redacted = redactText(raw);

    expect(redacted).not.toContain(SYNTHETIC_LONG_MIDNIGHT);
    expect(redacted).not.toContain("alice@example.com");
    expect(redacted).not.toContain("sk-1234567890abcdef123456");
    expect(redacted).not.toContain("superSecretJwtToken1234567890");
    expect(redacted).not.toContain("ghp_abcdefghijklmnopqrstuv");
    expect(redacted).toContain("https://example.com/offer?[REDACTED]");
  });

  it("masks GCLIDs cleanly and strips ASCII control characters", () => {
    const masked = maskGclid(SYNTHETIC_LONG_MIDNIGHT);
    expect(masked).toBe(
      `${SYNTHETIC_LONG_MIDNIGHT.slice(0, 4)}...${SYNTHETIC_LONG_MIDNIGHT.slice(-4)} (${SYNTHETIC_LONG_MIDNIGHT.length} chars)`,
    );
    expect(stripControlChars("ok\u0000\u001b[31mred")).toBe("ok[31mred");
  });

  it("emits redacted JSON to the stderr sink and stays silent when level=silent", () => {
    const lines: string[] = [];
    const silent = createStderrLogger({ level: "silent", sink: (l) => lines.push(l) });
    silent.info({ event: "tool_call", tool: "decode_gclid" });
    silent.error({ event: "tool_call", detail: "oops" });
    expect(lines).toHaveLength(0);

    const logger = createStderrLogger({ level: "info", sink: (l) => lines.push(l) });
    logger.error({
      event: "tool_call",
      tool: "decode_gclid",
      outcome: "error",
      error_code: "internal_error",
      detail: `crash for gclid=${SYNTHETIC_LONG_MIDNIGHT} email=user@example.com`,
    });
    expect(lines).toHaveLength(1);
    const serialized = lines[0] ?? "";
    expect(serialized).not.toContain(SYNTHETIC_LONG_MIDNIGHT);
    expect(serialized).not.toContain("user@example.com");
    expect(() => JSON.parse(serialized)).not.toThrow();
  });
});
