import { describe, expect, it } from "vitest";
import { MAX_BATCH_SIZE } from "../src/decoder.js";
import {
  decodeGclidBatchInputSchema,
  decodeGclidInputSchema,
  formatValidationError,
} from "../src/schemas.js";
import { SYNTHETIC_SHORT } from "./fixtures.js";

describe("Zod schemas", () => {
  it("applies defaults and accepts valid IANA timezones", () => {
    const parsed = decodeGclidInputSchema.parse({ input: SYNTHETIC_SHORT });
    expect(parsed).toEqual({
      input: SYNTHETIC_SHORT,
      timezone: "UTC",
      include_raw_fields: false,
      redact_input: false,
      timeout_ms: 2000,
    });

    const withZone = decodeGclidInputSchema.parse({
      input: SYNTHETIC_SHORT,
      timezone: "America/Guatemala",
    });
    expect(withZone.timezone).toBe("America/Guatemala");
  });

  it("rejects unknown properties and invalid timezones without echoing input values", () => {
    const badZone = decodeGclidInputSchema.safeParse({
      input: SYNTHETIC_SHORT,
      timezone: "Mars/Olympus_Mons",
    });
    expect(badZone.success).toBe(false);
    if (!badZone.success) {
      const msg = formatValidationError(badZone.error);
      expect(msg).toContain("timezone");
      expect(msg).not.toContain(SYNTHETIC_SHORT);
      expect(msg).not.toContain("Mars/Olympus_Mons");
    }

    const extraKey = decodeGclidInputSchema.safeParse({
      input: SYNTHETIC_SHORT,
      unexpected_flag: true,
    });
    expect(extraKey.success).toBe(false);
  });

  it("enforces batch cap of 50 unless truncate_over_limit is explicitly true", () => {
    const over = Array.from({ length: MAX_BATCH_SIZE + 1 }, () => SYNTHETIC_SHORT);
    const rejected = decodeGclidBatchInputSchema.safeParse({ inputs: over });
    expect(rejected.success).toBe(false);

    const allowed = decodeGclidBatchInputSchema.safeParse({
      inputs: over,
      truncate_over_limit: true,
    });
    expect(allowed.success).toBe(true);
  });
});
