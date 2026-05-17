# x402-mcp-server

> **Monetized MCP Tool Server for AI Agents on Stellar**
> Drop-in TypeScript template — wrap any MCP tool with a USDC price tag in one line.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Stellar](https://img.shields.io/badge/Stellar-x402-blue)](https://stellar.org/blog/foundation-news/x402-on-stellar)
[![MCP](https://img.shields.io/badge/MCP-1.0-green)](https://modelcontextprotocol.io)

---

## What is this?

**x402-mcp-server** is an open-source MCP server template that lets any developer monetize their AI tools via the [x402 payment protocol](https://stellar.org/blog/foundation-news/x402-on-stellar) on Stellar.

Instead of managing API keys, subscriptions, or billing infrastructure, you:

1. Define a tool with `definePaidTool()`
2. Set a price in USDC
3. Ship — agents pay per call, settled on Stellar

Think of it as **Express middleware for paid AI tools, settled in USDC on Stellar**.

```
Agent calls tool
    → 402 returned with Stellar payment details
    → Agent routes USDC through x402 facilitator
    → Payment verified on-chain
    → Tool executes and returns result
```

---

## Quick Start

### 1. Clone and install

```bash
git clone https://github.com/YOUR_ORG/x402-mcp-server.git
cd x402-mcp-server
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
# Edit .env — add your Stellar secret key and USDC issuer
```

### 3. Define your first paid tool

```typescript
// src/tools/index.ts
import { definePaidTool } from "../definePaidTool.js";

export const myTool = definePaidTool({
  name: "my_analysis",
  description: "Runs my custom analysis pipeline",
  inputSchema: {
    data: { type: "string", description: "Input data to analyze" },
  },
  priceUSDC: 0.05,          // $0.05 per call
  payTo: "GABC...XYZ",      // Your Stellar address
  handler: async ({ data }) => ({
    content: [{ type: "text", text: analyze(data) }],
  }),
});
```

### 4. Run

```bash
npm run dev          # Development (stdio transport)
npm run build        # Compile TypeScript
npm start            # Production
```

### 5. Connect to Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "x402-paid-tools": {
      "command": "node",
      "args": ["/path/to/x402-mcp-server/dist/index.js"]
    }
  }
}
```

---

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    AI Agent / MCP Client                 │
└────────────────────────┬────────────────────────────────┘
                         │ MCP tool call
                         ▼
┌─────────────────────────────────────────────────────────┐
│                  x402-mcp-server                         │
│  ┌──────────────┐    ┌──────────────────────────────┐   │
│  │ MCP Server   │───▶│ x402 Payment Middleware       │   │
│  │ (SDK)        │    │  • Issues 402 with pay terms  │   │
│  └──────────────┘    │  • Verifies proof via         │   │
│                      │    Stellar facilitator        │   │
│                      │  • Calls handler on success   │   │
│                      └──────────────────────────────┘   │
│  ┌────────────────────────────────────────────────────┐  │
│  │ Your Tools (definePaidTool)                        │  │
│  │   paid_echo • paid_word_count • paid_sentiment     │  │
│  └────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
                         │ verify payment
                         ▼
┌─────────────────────────────────────────────────────────┐
│               x402 Facilitator (Stellar)                 │
│         https://facilitator.x402.org                     │
└─────────────────────────────────────────────────────────┘
                         │ USDC settlement
                         ▼
┌─────────────────────────────────────────────────────────┐
│                  Stellar Network                         │
│              (testnet / mainnet)                         │
└─────────────────────────────────────────────────────────┘
```

---

## `definePaidTool()` API

```typescript
definePaidTool<TInput>({
  name: string;           // Unique tool identifier
  description: string;    // Shown to agents — be precise
  inputSchema: object;    // JSON Schema properties object
  priceUSDC: number;      // Price per call (e.g. 0.01 = 1 cent)
  payTo: string;          // Your Stellar G... address
  handler: (input: TInput) => Promise<ToolResult>;
})
```

That's the entire API surface. One function, one price, one Stellar address.

---

## x402 Payment Flow (detailed)

| Step | Actor | Action |
|------|-------|--------|
| 1 | Agent | Calls tool via MCP without payment |
| 2 | Server | Returns `isError: true` with x402 JSON payload |
| 3 | Agent | Reads `accepts[0]` — gets amount, payTo, asset |
| 4 | Agent | Calls facilitator `/pay` with option + wallet |
| 5 | Facilitator | Builds + submits Stellar USDC payment tx |
| 6 | Facilitator | Returns signed `PaymentProof` (XDR + signature) |
| 7 | Agent | Re-calls tool with `X-PAYMENT: base64(proof)` |
| 8 | Server | Calls facilitator `/verify` with proof |
| 9 | Server | Executes handler, returns result |

---

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `STELLAR_NETWORK` | No | `testnet` (default) or `mainnet` |
| `STELLAR_SECRET_KEY` | Yes | Your server's Stellar secret key |
| `X402_FACILITATOR_URL` | No | Facilitator endpoint (defaults to Stellar's hosted one) |
| `USDC_ISSUER` | Yes | USDC issuer public key for your network |
| `MCP_TRANSPORT` | No | `stdio` (default) |

---

## Adding Your Own Tools

1. Create a file in `src/tools/`
2. `export const myTool = definePaidTool({ ... })`
3. Add it to `ALL_TOOLS` in `src/tools/index.ts`
4. Done.

See `src/tools/index.ts` for three working examples.

## Included Example Tools

`src/tools/index.ts` exports three paid tools through `ALL_TOOLS`. All three read their payment destination from `process.env.STELLAR_PUBLIC_KEY`, falling back to a placeholder while you are setting up the template.

| Tool | Price | Input | Output |
|------|-------|-------|--------|
| `paid_echo` | `0.001` USDC | `message` string | Echoes the supplied message. |
| `paid_word_count` | `0.005` USDC | `text` string | Returns word, character, and sentence counts as JSON. |
| `paid_sentiment` | `0.01` USDC | `text` string | Returns a simple stub sentiment score and label as JSON. |

`paid_sentiment` is intentionally a stub: replace the handler body with your preferred NLP model or API call when you are ready to ship a production scorer.

---

## Stellar Testnet Setup

1. Generate a Stellar keypair: [Stellar Laboratory](https://laboratory.stellar.org/#account-creator?network=test)
2. Fund with Friendbot: `https://friendbot.stellar.org/?addr=YOUR_PUBLIC_KEY`
3. Add a USDC trustline (testnet issuer: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`)
4. Set `STELLAR_SECRET_KEY` and `USDC_ISSUER` in `.env`

---

## Contributing

Issues and PRs welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## License

MIT — see [LICENSE](LICENSE).

---

## Related

- [x402 Protocol — Stellar Blog](https://stellar.org/blog/foundation-news/x402-on-stellar)
- [Model Context Protocol](https://modelcontextprotocol.io)
- [Stellar Developers](https://developers.stellar.org)
