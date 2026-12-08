#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createStderrLogger } from "./redact.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

async function main(): Promise<void> {
  const logger = createStderrLogger();
  const server = createServer({ logger });
  const transport = new StdioServerTransport();

  let closing = false;
  const shutdown = async (signalName: string): Promise<void> => {
    if (closing) return;
    closing = true;
    logger.info({ event: "shutdown", detail: signalName });
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  await server.connect(transport);
  logger.info({
    event: "server_started",
    detail: `${SERVER_NAME}@${SERVER_VERSION}`,
  });
}

main().catch((error: unknown) => {
  const logger = createStderrLogger({ level: "error" });
  const detail = error instanceof Error ? error.message : "startup failure";
  logger.error({ event: "startup_error", error_code: "startup_failed", detail });
  process.exit(1);
});
