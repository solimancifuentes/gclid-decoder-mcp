import { describe, expect, it } from "vitest";
import {
  decodeGclid,
  decodeGclidInput,
  extractGclidInput,
  MAX_GCLID_CHARS,
} from "../src/decoder.js";
import {
  SYNTHETIC_LEGACY,
  SYNTHETIC_LONG_MIDNIGHT,
  SYNTHETIC_LONG_NON_MIDNIGHT,
  SYNTHETIC_LONG_PST_MIDNIGHT,
  SYNTHETIC_SHORT,
} from "./fixtures.js";

describe("decodeGclid", () => {
  it("decodes synthetic legacy layout with microsecond precision", () => {
    const res = decodeGclid(SYNTHETIC_LEGACY);
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.layout).toBe("legacy");
    expect(res.time).toEqual({
      kind: "click_instant",
      unit: "microseconds",
      timestamp: "1376754617893284",
      utc: "2013-08-17T15:50:17.893284Z",
    });
  });

  it("decodes synthetic short layout with microsecond precision", () => {
    const res = decodeGclid(SYNTHETIC_SHORT);
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.layout).toBe("short");
    expect(res.time).toEqual({
      kind: "click_instant",
      unit: "microseconds",
      timestamp: "1788271733289335",
      utc: "2026-09-01T14:08:53.289335Z",
    });
  });

  it("decodes synthetic nested long layout at Pacific midnight (PDT and PST)", () => {
    const pdt = decodeGclid(SYNTHETIC_LONG_MIDNIGHT);
    expect("error" in pdt).toBe(false);
    if ("error" in pdt || pdt.layout !== "long") return;
    expect(pdt.time).toEqual({
      kind: "click_date",
      unit: "seconds",
      timestamp: "1791615600",
      utc: "2026-10-10T07:00:00.000000Z",
      pacific_date: "2026-10-10",
      pacific_midnight: true,
    });
    expect(pdt.blob.prefix).toBe("00");
    expect(pdt.blob.next4).toBe("a1b2c3d4");

    const pst = decodeGclid(SYNTHETIC_LONG_PST_MIDNIGHT);
    expect("error" in pst).toBe(false);
    if ("error" in pst || pst.layout !== "long") return;
    expect(pst.time.pacific_date).toBe("2026-01-15");
    expect(pst.time.pacific_midnight).toBe(true);
  });

  it("marks non-midnight long timestamps with pacific_midnight=false", () => {
    const res = decodeGclid(SYNTHETIC_LONG_NON_MIDNIGHT);
    expect("error" in res).toBe(false);
    if ("error" in res || res.layout !== "long") return;
    expect(res.time.utc).toBe("2026-10-10T07:00:01.000000Z");
    expect(res.time.pacific_midnight).toBe(false);
  });

  it("validates size, padding, encoding, and unknown layouts", () => {
    expect(decodeGclid("")).toEqual({ error: { code: "empty", message: "A GCLID is required." } });
    expect(decodeGclid("   ")).toEqual({ error: { code: "empty", message: "A GCLID is required." } });
    expect(decodeGclid("A".repeat(MAX_GCLID_CHARS + 1))).toMatchObject({
      error: { code: "too_large" },
    });
    // 350 base64url chars => 262 bytes (> 256 byte decoded cap)
    expect(decodeGclid("A".repeat(350))).toMatchObject({ error: { code: "too_large" } });
    expect(decodeGclid("not valid!!")).toMatchObject({ error: { code: "invalid_encoding" } });
    expect(decodeGclid("CAE")).toMatchObject({ error: { code: "unknown_layout" } });
  });
});

describe("extractGclidInput", () => {
  it("extracts gclid from full landing-page URLs with unrelated params", () => {
    const url = `https://example.com/landing?utm_source=google&gclid=${SYNTHETIC_SHORT}&email=user@example.com#pricing`;
    const { result, extractedFromUrl } = decodeGclidInput(url);
    expect(extractedFromUrl).toBe(true);
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.layout).toBe("short");
    expect(result.gclid).toBe(SYNTHETIC_SHORT);
  });

  it("rejects URLs without a gclid parameter without echoing the URL", () => {
    const res = extractGclidInput("https://example.com/checkout?token=sk-secret1234567890&email=a@b.com");
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.failure.error.code).toBe("missing_gclid_param");
    expect(res.failure.error.message).not.toContain("example.com");
    expect(res.failure.error.message).not.toContain("sk-secret");
  });
});
