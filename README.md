# gclid-decoder-mcp

Local, read-only TypeScript Model Context Protocol (MCP) server for decoding Google Ads click IDs (GCLIDs) and extracting `gclid` parameters from landing-page URLs.

Built as a self-contained public reference MCP server matching the decoding rules and precision notes in [gclid-decoder](https://github.com/solimancifuentes/gclid-decoder) ([live web tool](https://solimancifuentes.com/resources/gclid-decoder)).

- **Zero network calls:** decoding runs 100% locally in Node.js 22+.
- **Zero persistence or input logging:** submitted GCLIDs, URL query strings, emails, and tokens are never stored and are stripped from `stderr` logs and error messages.
- **Hardened tool runtime:** strict Zod input schemas, `AbortSignal` cooperative cancellation, per-call timeouts, bounded FIFO concurrency, optional input masking (`redact_input`), and Vitest protocol tests over `InMemoryTransport`.

## Quickstart

Requires Node.js 22 or newer.

```bash
git clone https://github.com/solimancifuentes/gclid-decoder-mcp.git
cd gclid-decoder-mcp
npm ci
npm run build
```

Run the stdio server directly:

```bash
node dist/index.js
```

Or run straight from GitHub with `npx`:

```bash
npx -y github:solimancifuentes/gclid-decoder-mcp
```

## Client configuration

### Claude Desktop / Cursor (`mcpServers`)

```json
{
  "mcpServers": {
    "gclid-decoder": {
      "command": "node",
      "args": ["/absolute/path/to/gclid-decoder-mcp/dist/index.js"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add gclid-decoder -- node /absolute/path/to/gclid-decoder-mcp/dist/index.js
```

### OpenAI Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.gclid-decoder]
command = "node"
args = ["/absolute/path/to/gclid-decoder-mcp/dist/index.js"]
```

Optional structured operational logging to `stderr` (never `stdout`, always redacted): set `GCLID_MCP_LOG_LEVEL=info` or `error` (default: `silent`).

## Tools

All three tools are annotated `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `openWorldHint: false`.

| Tool | Purpose | Key inputs |
| --- | --- | --- |
| `decode_gclid` | Decode a single GCLID or extract `gclid=` from a landing-page URL | `input`, `timezone` (default `"UTC"`), `include_raw_fields`, `redact_input`, `timeout_ms` |
| `decode_gclid_batch` | Decode 1 to 50 GCLIDs or URLs with per-item error isolation and cooperative cancellation | `inputs`, `timezone`, `include_raw_fields`, `redact_input`, `truncate_over_limit`, `timeout_ms` |
| `server_info` | Return server version, supported layouts, hard limits, and privacy guarantees | none |

### Timestamp precision rules

- **`short` and `legacy` layouts** return `time.kind: "click_instant"` and `time.unit: "microseconds"`, preserving the full microsecond UTC string alongside the requested timezone.
- **Nested `long` layouts** return `time.kind: "click_date"` and `time.unit: "seconds"`, displaying the full encoded UTC and local clock plus an explicit `precision_note`:
  - Pacific midnight (`00:00:00` in `America/Los_Angeles`): notes that the timestamp may represent a click date rather than the exact click time.
  - Non-midnight values: notes that the ID stores whole seconds and its exact click-time precision is not verified.

## Architecture

- [src/decoder.ts](src/decoder.ts): pure base64url/protobuf decoder and URL `gclid=` extractor (`512` chars / `256` decoded bytes max).
- [src/schemas.ts](src/schemas.ts): strict Zod input/output schemas with IANA timezone validation and no-echo error formatting.
- [src/runtime.ts](src/runtime.ts): `FifoConcurrencyLimiter` (`maxConcurrent = 4`, `maxQueue = 32`) and `AbortSignal` + `timeout_ms` composition.
- [src/redact.ts](src/redact.ts): deterministic redactor (URL query strings, tokens, emails, base64url IDs), control-character stripping, GCLID masking, and `stderr`-only JSON logging.
- [src/format.ts](src/format.ts): timezone formatting, precision explanations, and concise text rendering.
- [src/server.ts](src/server.ts) & [src/index.ts](src/index.ts): `createServer()` factory and stdio CLI entrypoint.

## Verify

Run typechecking, build, and the full Vitest suite (unit tests, redaction leak checks, FIFO/cancellation tests, and MCP `InMemoryTransport` protocol tests):

```bash
npm run typecheck
npm run build
npm test
```

All test fixtures in [test/fixtures.ts](test/fixtures.ts) are generated synthetically from deterministic protobuf bytes.

## License

[MIT](LICENSE). Copyright (c) 2026 Soliman Cifuentes.
