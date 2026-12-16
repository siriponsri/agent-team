// Synthetic stdio MCP service for protocol tests only.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
const server = new McpServer({
  name: "synthetic-catalog-peer",
  version: "1.0.0",
});
server.registerTool(
  "echo",
  { inputSchema: { value: z.string() } },
  async ({ value }) => ({ content: [{ type: "text", text: value }] }),
);
await server.connect(new StdioServerTransport());
