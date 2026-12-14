import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  decodeGclidInput,
  MAX_BATCH_SIZE,
  MAX_GCLID_BYTES,
  MAX_GCLID_CHARS,
  MAX_INPUT_CHARS,
} from "./decoder.js";
import {
  formatDecodedResult,
  renderBatchSummary,
  renderSingleSummary,
} from "./format.js";
import { createStderrLogger, redactText, type Logger } from "./redact.js";
import {
  defaultYield,
  FifoConcurrencyLimiter,
  RuntimeError,
  throwIfAborted,
  type LimiterOptions,
} from "./runtime.js";
import {
  decodeBatchOutputSchema,
  decoderOutputSchema,
  decodeSuccessOutputSchema,
  serverInfoOutputSchema,
  decodeGclidBatchInputSchema,
  decodeGclidInputSchema,
  formatValidationError,
  serverInfoInputSchema,
  type DecodeBatchOutput,
  type ServerInfoOutput,
} from "./schemas.js";

export const SERVER_NAME = "gclid-decoder-mcp";
export const SERVER_VERSION = "0.1.0";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export type CreateServerOptions = {
  logger?: Logger;
  limiter?: FifoConcurrencyLimiter;
  limiterOptions?: LimiterOptions;
  batchYieldEvery?: number;
  yieldFn?: () => Promise<void>;
};

export function createServer(options?: CreateServerOptions): McpServer {
  const logger = options?.logger ?? createStderrLogger();
  const limiter = options?.limiter ?? new FifoConcurrencyLimiter(options?.limiterOptions);
  const batchYieldEvery = Math.max(1, options?.batchYieldEvery ?? 5);
  const yieldFn = options?.yieldFn ?? defaultYield;

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.registerTool(
    "decode_gclid",
    {
      title: "Decode GCLID",
      description:
        "Decode one Google Ads click ID (GCLID) locally, extracting gclid from a landing-page URL if supplied. Long IDs include a precision note because the exact click time may be unknown. Use decode_gclid_batch for multiple IDs.",
      inputSchema: decodeGclidInputSchema,
      outputSchema: decoderOutputSchema(decodeSuccessOutputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (rawArgs, extra): Promise<CallToolResult> => {
      const started = Date.now();
      const requestId = String(extra.requestId);

      const parsed = decodeGclidInputSchema.safeParse(rawArgs);
      if (!parsed.success) {
        const message = formatValidationError(parsed.error);
        logger.error({
          event: "tool_call",
          request_id: requestId,
          tool: "decode_gclid",
          outcome: "error",
          error_code: "invalid_arguments",
          duration_ms: Date.now() - started,
        });
        return errorResult("invalid_arguments", message);
      }

      const args = parsed.data;
      try {
        return await limiter.run(
          { signal: extra.signal, timeoutMs: args.timeout_ms },
          async (signal, isTimedOut) => {
            throwIfAborted(signal, isTimedOut);
            const { result, extractedFromUrl } = decodeGclidInput(args.input);
            throwIfAborted(signal, isTimedOut);

            if ("error" in result) {
              logger.info({
                event: "tool_call",
                request_id: requestId,
                tool: "decode_gclid",
                outcome: "error",
                error_code: result.error.code,
                duration_ms: Date.now() - started,
              });
              return errorResult(result.error.code, result.error.message);
            }

            const formatted = formatDecodedResult(result, {
              timezone: args.timezone,
              extractedFromUrl,
              includeRawFields: args.include_raw_fields,
              redactInput: args.redact_input,
            });
            logger.info({
              event: "tool_call",
              request_id: requestId,
              tool: "decode_gclid",
              outcome: "ok",
              duration_ms: Date.now() - started,
            });
            return {
              content: [{ type: "text", text: renderSingleSummary(formatted) }],
              structuredContent: formatted,
            };
          },
        );
      } catch (error) {
        return handleRuntimeException(error, "decode_gclid", requestId, started, logger);
      }
    },
  );

  server.registerTool(
    "decode_gclid_batch",
    {
      title: "Decode GCLID Batch",
      description:
        "Decode 2–50 Google Ads click IDs (GCLIDs) or landing-page URLs locally in one call. For one ID, use decode_gclid. Each failed decode has its own error code and leaves other results intact. For 51–500 inputs, set truncate_over_limit to decode only the first 50. Then truncated is true and omitted_count reports how many were skipped.",
      inputSchema: decodeGclidBatchInputSchema,
      outputSchema: decoderOutputSchema(decodeBatchOutputSchema),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (rawArgs, extra): Promise<CallToolResult> => {
      const started = Date.now();
      const requestId = String(extra.requestId);

      const parsed = decodeGclidBatchInputSchema.safeParse(rawArgs);
      if (!parsed.success) {
        const message = formatValidationError(parsed.error);
        logger.error({
          event: "tool_call",
          request_id: requestId,
          tool: "decode_gclid_batch",
          outcome: "error",
          error_code: "invalid_arguments",
          duration_ms: Date.now() - started,
        });
        return errorResult("invalid_arguments", message);
      }

      const args = parsed.data;
      const truncated = args.inputs.length > MAX_BATCH_SIZE;
      const omittedCount = truncated ? args.inputs.length - MAX_BATCH_SIZE : 0;
      const slice = truncated ? args.inputs.slice(0, MAX_BATCH_SIZE) : args.inputs;

      try {
        return await limiter.run(
          { signal: extra.signal, timeoutMs: args.timeout_ms },
          async (signal, isTimedOut) => {
            const items: DecodeBatchOutput["items"] = [];
            let succeeded = 0;
            let failed = 0;

            for (let i = 0; i < slice.length; i++) {
              throwIfAborted(signal, isTimedOut);
              if (i > 0 && i % batchYieldEvery === 0) {
                await yieldFn();
                throwIfAborted(signal, isTimedOut);
              }

              const { result, extractedFromUrl } = decodeGclidInput(slice[i]);
              if ("error" in result) {
                failed += 1;
                items.push({
                  index: i,
                  ok: false,
                  error: {
                    code: result.error.code,
                    message: result.error.message,
                  },
                });
              } else {
                succeeded += 1;
                items.push({
                  index: i,
                  ok: true,
                  result: formatDecodedResult(result, {
                    timezone: args.timezone,
                    extractedFromUrl,
                    includeRawFields: args.include_raw_fields,
                    redactInput: args.redact_input,
                  }),
                });
              }
            }

            const batchOutput: DecodeBatchOutput = {
              total: slice.length,
              succeeded,
              failed,
              truncated,
              omitted_count: omittedCount,
              items,
            };

            logger.info({
              event: "tool_call",
              request_id: requestId,
              tool: "decode_gclid_batch",
              outcome: "ok",
              batch_size: slice.length,
              duration_ms: Date.now() - started,
            });

            return {
              content: [{ type: "text", text: renderBatchSummary(batchOutput) }],
              structuredContent: batchOutput,
            };
          },
        );
      } catch (error) {
        return handleRuntimeException(
          error,
          "decode_gclid_batch",
          requestId,
          started,
          logger,
          slice.length,
        );
      }
    },
  );

  const limits = () => ({
    max_gclid_chars: MAX_GCLID_CHARS,
    max_gclid_bytes: MAX_GCLID_BYTES,
    max_input_chars: MAX_INPUT_CHARS,
    max_batch_size: MAX_BATCH_SIZE,
    max_concurrent: limiter.maxConcurrent,
    max_queue: limiter.maxQueue,
  });
  server.registerTool(
    "server_info",
    {
      title: "Server Info",
      description:
        "Check the server version, supported GCLID layouts, limits and privacy guarantees before decoding.",
      inputSchema: serverInfoInputSchema,
      // A disabled queue (maxQueue: 0) is valid at runtime but outside this schema.
      outputSchema: serverInfoOutputSchema.shape.limits.safeParse(limits()).success
        ? serverInfoOutputSchema
        : undefined,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (_args, extra): Promise<CallToolResult> => {
      const started = Date.now();
      const requestId = String(extra.requestId);
      const info: ServerInfoOutput = {
        name: SERVER_NAME,
        version: SERVER_VERSION,
        supported_layouts: ["short", "legacy", "long"],
        limits: limits(),
        privacy: {
          network_calls: false,
          stores_inputs: false,
          logs_inputs: false,
        },
      };
      logger.info({
        event: "tool_call",
        request_id: requestId,
        tool: "server_info",
        outcome: "ok",
        duration_ms: Date.now() - started,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
        structuredContent: info,
      };
    },
  );

  return server;
}

function errorResult(code: string, message: string): CallToolResult {
  const safeMessage = redactText(message);
  return {
    isError: true,
    content: [{ type: "text", text: `Error [${code}]: ${safeMessage}` }],
    structuredContent: {
      error: {
        code,
        message: safeMessage,
      },
    },
  };
}

function handleRuntimeException(
  error: unknown,
  tool: string,
  requestId: string,
  started: number,
  logger: Logger,
  batchSize?: number,
): CallToolResult {
  const durationMs = Date.now() - started;
  if (error instanceof RuntimeError) {
    logger.error({
      event: "tool_call",
      request_id: requestId,
      tool,
      outcome: error.code,
      error_code: error.code,
      duration_ms: durationMs,
      batch_size: batchSize,
    });
    return errorResult(error.code, error.message);
  }

  const rawDetail = error instanceof Error ? error.message : "unexpected error";
  logger.error({
    event: "tool_call",
    request_id: requestId,
    tool,
    outcome: "error",
    error_code: "internal_error",
    duration_ms: durationMs,
    batch_size: batchSize,
    detail: rawDetail,
  });
  return errorResult("internal_error", "An internal error occurred while decoding.");
}
