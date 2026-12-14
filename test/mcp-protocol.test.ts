import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import {
  LONG_UNVERIFIED_PRECISION_NOTE,
  PACIFIC_MIDNIGHT_NOTE,
} from "../src/decoder.js";
import { createStderrLogger } from "../src/redact.js";
import { createServer } from "../src/server.js";
import {
  decodeBatchOutputSchema,
  decodeSuccessOutputSchema,
  serverInfoOutputSchema,
  toolErrorOutputSchema,
} from "../src/schemas.js";
import {
  SYNTHETIC_LEGACY,
  SYNTHETIC_LONG_MIDNIGHT,
  SYNTHETIC_LONG_NON_MIDNIGHT,
  SYNTHETIC_SHORT,
} from "./fixtures.js";

const openCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (openCleanups.length > 0) {
    const cleanup = openCleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function connectPair(options?: Parameters<typeof createServer>[0]) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer(options);
  const client = new Client({ name: "vitest-client", version: "0.0.1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  openCleanups.push(async () => {
    await client.close();
    await server.close();
  });
  return { client, server };
}

describe("MCP protocol end-to-end", () => {
  it("lists all three read-only tools with schemas and annotations", async () => {
    const { client } = await connectPair();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(["decode_gclid", "decode_gclid_batch", "server_info"]);
    const requiredFields = new Map([
      ["decode_gclid", z.toJSONSchema(decodeSuccessOutputSchema).required],
      ["decode_gclid_batch", z.toJSONSchema(decodeBatchOutputSchema).required],
      ["server_info", z.toJSONSchema(serverInfoOutputSchema).required],
    ]);
    for (const tool of tools) {
      for (const property of Object.values(tool.inputSchema.properties ?? {})) {
        expect(property).toMatchObject({ description: expect.stringMatching(/\S/) });
      }
      const required = requiredFields.get(tool.name);
      if (tool.name === "server_info") {
        expect(tool.outputSchema).toMatchObject({ required });
      } else {
        expect(tool.outputSchema).toMatchObject({
          anyOf: [{ required }, { required: z.toJSONSchema(toolErrorOutputSchema).required }],
        });
      }
      if (tool.name === "decode_gclid_batch") {
        expect(tool.inputSchema.properties?.inputs).toMatchObject({
          items: { description: expect.stringMatching(/\S/) },
        });
        expect(tool.description).toMatch(/\bdecode_gclid\b/);
      } else if (tool.name === "decode_gclid") {
        expect(tool.description).toContain("decode_gclid_batch");
      }
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
    expect(tools).toMatchSnapshot();
  });

  it("preserves structured errors after the client caches output schemas", async () => {
    const { client } = await connectPair();
    await client.listTools();
    const result = await client.callTool({ name: "decode_gclid", arguments: { input: "bad" } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: "unknown_layout" } });
  });

  it("advertises a server_info schema that accepts a disabled queue", async () => {
    const { client } = await connectPair({ limiterOptions: { maxQueue: 0 } });
    const { tools } = await client.listTools();
    expect(tools.find((tool) => tool.name === "server_info")?.outputSchema).toBeDefined();
    const result = await client.callTool({ name: "server_info", arguments: {} });
    const parsed = serverInfoOutputSchema.parse(result.structuredContent);
    expect(parsed.limits.max_queue).toBe(0);
  });

  it("returns verified server_info metadata", async () => {
    const { client } = await connectPair();
    const res = await client.callTool({ name: "server_info", arguments: {} });
    expect(res.isError).toBeFalsy();
    const parsed = serverInfoOutputSchema.parse(res.structuredContent);
    expect(parsed.privacy).toEqual({
      network_calls: false,
      stores_inputs: false,
      logs_inputs: false,
    });
    expect(parsed.limits.max_batch_size).toBe(50);
  });

  it("decodes short, legacy, Pacific-midnight long, and non-midnight long GCLIDs with exact precision notes", async () => {
    const logs: string[] = [];
    const logger = createStderrLogger({ level: "info", sink: (l) => logs.push(l) });
    const { client } = await connectPair({ logger });

    const shortRes = await client.callTool({
      name: "decode_gclid",
      arguments: {
        input: `https://example.com/?gclid=${SYNTHETIC_SHORT}&email=secret@example.com&token=sk-secret999999999999`,
        timezone: "America/Guatemala",
        include_raw_fields: true,
        redact_input: true,
      },
    });
    expect(shortRes.isError).toBeFalsy();
    const shortParsed = decodeSuccessOutputSchema.parse(shortRes.structuredContent);
    expect(shortParsed.extracted_from_url).toBe(true);
    expect(shortParsed.redacted).toBe(true);
    expect(shortParsed.gclid).not.toBe(SYNTHETIC_SHORT);
    expect(shortParsed.fields?.length).toBeGreaterThan(0);

    const midnightRes = await client.callTool({
      name: "decode_gclid",
      arguments: { input: SYNTHETIC_LONG_MIDNIGHT, timezone: "America/Los_Angeles" },
    });
    const midnightParsed = decodeSuccessOutputSchema.parse(midnightRes.structuredContent);
    expect(midnightParsed.time.kind).toBe("click_date");
    if (midnightParsed.time.kind === "click_date") {
      expect(midnightParsed.time.pacific_midnight).toBe(true);
      expect(midnightParsed.time.precision_note).toBe(PACIFIC_MIDNIGHT_NOTE);
    }

    const nonMidnightRes = await client.callTool({
      name: "decode_gclid",
      arguments: { input: SYNTHETIC_LONG_NON_MIDNIGHT, timezone: "UTC" },
    });
    const nonMidnightParsed = decodeSuccessOutputSchema.parse(nonMidnightRes.structuredContent);
    expect(nonMidnightParsed.time.kind).toBe("click_date");
    if (nonMidnightParsed.time.kind === "click_date") {
      expect(nonMidnightParsed.time.pacific_midnight).toBe(false);
      expect(nonMidnightParsed.time.precision_note).toBe(LONG_UNVERIFIED_PRECISION_NOTE);
    }

    // Zero raw inputs or query secrets may ever appear in stderr logs.
    const combinedLogs = logs.join("\n");
    expect(combinedLogs).not.toContain(SYNTHETIC_SHORT);
    expect(combinedLogs).not.toContain(SYNTHETIC_LONG_MIDNIGHT);
    expect(combinedLogs).not.toContain("secret@example.com");
    expect(combinedLogs).not.toContain("sk-secret999999999999");
  });

  it("isolates per-item failures and supports explicit batch truncation", async () => {
    const { client } = await connectPair();
    const inputs = [
      SYNTHETIC_LEGACY,
      "https://example.com/no-param?token=sk-abc123456789012345",
      "not-valid!!!",
      ...Array.from({ length: 50 }, () => SYNTHETIC_SHORT),
    ];

    const res = await client.callTool({
      name: "decode_gclid_batch",
      arguments: { inputs, truncate_over_limit: true, redact_input: true },
    });
    expect(res.isError).toBeFalsy();
    const parsed = decodeBatchOutputSchema.parse(res.structuredContent);
    expect(parsed.total).toBe(50);
    expect(parsed.truncated).toBe(true);
    expect(parsed.omitted_count).toBe(3);
    expect(parsed.succeeded).toBe(48);
    expect(parsed.failed).toBe(2);
    expect(JSON.stringify(parsed)).not.toContain("sk-abc123456789012345");
  });

  it("cancels an in-flight batch cleanly via MCP AbortSignal", async () => {
    let yields = 0;
    const ac = new AbortController();
    const { client } = await connectPair({
      batchYieldEvery: 1,
      yieldFn: async () => {
        yields += 1;
        if (yields === 2) {
          ac.abort();
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      },
    });

    const inputs = Array.from({ length: 10 }, () => SYNTHETIC_SHORT);
    await expect(
      client.callTool(
        { name: "decode_gclid_batch", arguments: { inputs } },
        undefined,
        { signal: ac.signal },
      ),
    ).rejects.toThrow();
    expect(yields).toBeLessThan(10);
  });
});
