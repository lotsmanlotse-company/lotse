#!/usr/bin/env node
// Entry point: Lotse Core as a local MCP server over stdio (Claude Desktop extension).
// stdout belongs to the MCP protocol — log only to stderr.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, VERSION } from "./config.js";
import { createServer } from "./tools.js";

async function main(): Promise<void> {
  const cfg = loadConfig();
  const server = createServer(cfg);
  await server.connect(new StdioServerTransport());
  console.error(`Lotse Core ${VERSION} ready (DB keys: ${cfg.dbClientId && cfg.dbApiKey ? "set" : "not set"})`);
}

main().catch((err) => {
  console.error("Lotse Core failed to start:", err);
  process.exit(1);
});
