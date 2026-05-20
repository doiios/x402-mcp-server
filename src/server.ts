/**
 * x402-mcp-server — MCP Server
 *
 * Registers all paid tools with the MCP SDK and starts the server
 * in either stdio or HTTP transport mode.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ALL_TOOLS } from "./tools/index.js";
import { logger } from "./utils/logger.js";
import type { PaidTool } from "./definePaidTool.js";

// ─────────────────────────────────────────────
//  Server Setup
// ─────────────────────────────────────────────

export function createServer(): McpServer {
  const server = new McpServer({
    name: "x402-mcp-server",
    version: "0.1.0",
  });

  registerTools(server, ALL_TOOLS);

  return server;
}

// ─────────────────────────────────────────────
//  Tool Registration
// ─────────────────────────────────────────────

/**
 * Registers every PaidTool with the MCP server.
 *
 * The MCP SDK's tool() method takes:
 *   - name
 *   - description
 *   - a Zod schema (we build one dynamically from the tool's inputSchema)
 *   - a handler function
 *
 * We intercept the handler to inject the X-PAYMENT header from
 * request metadata (if the agent passed one).
 */
function registerTools(server: McpServer, tools: PaidTool[]): void {
  const registerTool = server.registerTool.bind(server) as (
    name: string,
    config: { description: string; inputSchema: Record<string, z.ZodTypeAny> },
    cb: (
      input: Record<string, unknown>,
      extra: Record<string, unknown> | undefined
    ) => Promise<CallToolResult>
  ) => unknown;

  for (const tool of tools) {
    const zodSchema = buildZodSchema(tool.inputSchema.properties);

    registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: zodSchema,
      },
      async (input, extra) => {
        // Extract X-PAYMENT header from MCP request metadata
        const meta = extra as Record<string, unknown> | undefined;
        const paymentHeader =
          typeof meta?._meta === "object" && meta._meta !== null
            ? (meta._meta as Record<string, unknown>)["X-PAYMENT"] as
                | string
                | undefined
            : undefined;

        logger.info("Tool called", { tool: tool.name, hasPayment: !!paymentHeader });

        return tool.call(input as Record<string, unknown>, paymentHeader) as Promise<CallToolResult>;
      }
    );

    logger.info("Registered paid tool", {
      name: tool.name,
      price: `${tool.priceUSDC} USDC`,
    });
  }
}

/**
 * Converts a simple JSON Schema properties object to a Zod schema.
 * Supports: string, number, boolean, array of strings.
 */
function buildZodSchema(
  properties: Record<string, unknown>
): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, value] of Object.entries(properties)) {
    const prop = value as { type?: string; description?: string };

    switch (prop.type) {
      case "number":
        shape[key] = z.number().describe(prop.description ?? key);
        break;
      case "boolean":
        shape[key] = z.boolean().describe(prop.description ?? key);
        break;
      case "array":
        shape[key] = z
          .array(z.string())
          .describe(prop.description ?? key);
        break;
      case "string":
      default:
        shape[key] = z.string().describe(prop.description ?? key);
        break;
    }
  }

  return shape;
}

// ─────────────────────────────────────────────
//  Transport
// ─────────────────────────────────────────────

export async function startStdioServer(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("x402-mcp-server started (stdio transport)");
}
