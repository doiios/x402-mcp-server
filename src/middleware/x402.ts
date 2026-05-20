/**
 * x402 Payment Middleware
 *
 * This is the heart of x402-mcp-server.
 *
 * Flow:
 *   1. Agent calls a paid tool → middleware checks for X-PAYMENT header
 *   2. If missing → returns 402 payload describing what to pay
 *   3. Agent routes payment through Stellar facilitator
 *   4. Agent retries with X-PAYMENT header containing proof
 *   5. Middleware verifies proof → calls real tool handler
 */

import axios from "axios";
import { randomUUID } from "crypto";
import {
  FacilitatorVerifyResponse,
  PaymentOption,
  PaymentProof,
  PaymentSession,
  PaidToolConfig,
  ToolResult,
  X402PaymentRequired,
} from "../types.js";
import { logger } from "../utils/logger.js";

/** In-memory session store (replace with Redis for multi-instance deployments) */
const sessions = new Map<string, PaymentSession>();

const SESSION_TTL_MS = 5 * 60 * 1000; // 5 minutes

/** Prune expired sessions every minute */
const sessionPruneTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAt < now) sessions.delete(id);
  }
}, 60_000);
sessionPruneTimer.unref?.();

// ─────────────────────────────────────────────
//  402 Response Builder
// ─────────────────────────────────────────────

/**
 * Builds the X402PaymentRequired payload that the agent needs
 * to initiate payment through the facilitator.
 */
export function build402Payload(
  config: PaidToolConfig,
  sessionId: string
): X402PaymentRequired {
  const network = process.env.STELLAR_NETWORK ?? "testnet";
  const usdcIssuer = process.env.USDC_ISSUER ?? "";

  const option: PaymentOption = {
    scheme: "exact",
    network: network === "mainnet" ? "stellar-mainnet" : "stellar-testnet",
    maxAmountRequired: config.priceUSDC.toFixed(7),
    resource: `mcp://tool/${config.name}?session=${sessionId}`,
    description: `Payment for MCP tool: ${config.name}`,
    mimeType: "application/json",
    payTo: config.payTo,
    maxTimeoutSeconds: 300,
    asset: {
      code: "USDC",
      issuer: usdcIssuer,
    },
  };

  return {
    version: "x402",
    error: `Payment of ${config.priceUSDC} USDC required to call tool '${config.name}'`,
    accepts: [option],
  };
}

// ─────────────────────────────────────────────
//  Facilitator Verification
// ─────────────────────────────────────────────

/**
 * Verifies payment proof against the x402 facilitator.
 * Falls back to local Stellar SDK verification if facilitator is unavailable.
 */
export async function verifyWithFacilitator(
  proof: PaymentProof,
  config: PaidToolConfig,
  sessionId: string
): Promise<FacilitatorVerifyResponse> {
  const facilitatorUrl = process.env.X402_FACILITATOR_URL;

  if (!facilitatorUrl) {
    // Local fallback — import lazily to avoid circular deps
    const { verifyPaymentEnvelope } = await import("../utils/stellar.js");
    const result = verifyPaymentEnvelope(
      proof.transaction,
      config.payTo,
      config.priceUSDC
    );
    return { valid: result.valid, error: result.error };
  }

  try {
    const response = await axios.post<FacilitatorVerifyResponse>(
      `${facilitatorUrl}/verify`,
      {
        proof,
        resource: `mcp://tool/${config.name}?session=${sessionId}`,
        payTo: config.payTo,
        amountRequired: config.priceUSDC.toFixed(7),
        asset: {
          code: "USDC",
          issuer: process.env.USDC_ISSUER,
        },
      },
      { timeout: 10_000 }
    );
    return response.data;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("Facilitator verification failed", { error: message, sessionId });
    return { valid: false, error: `Facilitator unreachable: ${message}` };
  }
}

// ─────────────────────────────────────────────
//  Core Middleware
// ─────────────────────────────────────────────

/**
 * Processes an incoming tool call through the x402 payment gate.
 *
 * @param paymentHeader - The raw X-PAYMENT header value (base64 JSON PaymentProof)
 * @param config        - The paid tool configuration
 * @returns             - Either an error result (402 payload) or calls the handler
 */
export async function processPaymentGate(
  paymentHeader: string | undefined,
  config: PaidToolConfig,
  input: Record<string, unknown>
): Promise<ToolResult> {
  // ── Step 1: No payment header → issue 402 ──────────────────────────────────
  if (!paymentHeader) {
    const sessionId = randomUUID();
    const session: PaymentSession = {
      sessionId,
      toolName: config.name,
      amountUSDC: config.priceUSDC,
      payTo: config.payTo,
      createdAt: Date.now(),
      expiresAt: Date.now() + SESSION_TTL_MS,
      status: "pending",
    };
    sessions.set(sessionId, session);

    const payload = build402Payload(config, sessionId);

    logger.info("Issued 402 payment required", {
      tool: config.name,
      price: config.priceUSDC,
      sessionId,
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ error: "x402", payload }, null, 2),
        },
      ],
      isError: true,
    };
  }

  // ── Step 2: Parse payment proof ────────────────────────────────────────────
  let proof: PaymentProof;
  try {
    const decoded = Buffer.from(paymentHeader, "base64").toString("utf-8");
    proof = JSON.parse(decoded) as PaymentProof;
  } catch {
    return errorResult("Invalid X-PAYMENT header: must be base64-encoded JSON PaymentProof");
  }

  // ── Step 3: Extract sessionId from proof / header ──────────────────────────
  // The agent encodes the sessionId inside the resource field they got from step 1.
  // We trust the facilitator to verify amount + destination; we only need to check
  // that this session is still valid.
  const sessionId = extractSessionId(proof);

  if (sessionId) {
    const session = sessions.get(sessionId);
    if (!session) {
      return errorResult(`Session ${sessionId} not found or expired. Call the tool again without X-PAYMENT to get a fresh 402.`);
    }
    if (session.expiresAt < Date.now()) {
      sessions.delete(sessionId);
      return errorResult("Payment session expired. Please initiate a new payment.");
    }
  }

  // ── Step 4: Verify with facilitator ───────────────────────────────────────
  const verification = await verifyWithFacilitator(
    proof,
    config,
    sessionId ?? "unknown"
  );

  if (!verification.valid) {
    logger.warn("Payment verification failed", {
      tool: config.name,
      error: verification.error,
    });
    return errorResult(`Payment verification failed: ${verification.error}`);
  }

  // ── Step 5: Mark session as verified & clean up ────────────────────────────
  if (sessionId) {
    sessions.delete(sessionId); // single-use session
  }

  logger.info("Payment verified — executing tool", {
    tool: config.name,
    txHash: verification.txHash,
  });

  // ── Step 6: Execute the real handler ──────────────────────────────────────
  try {
    return await config.handler(input);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("Tool handler threw", { tool: config.name, error: message });
    return errorResult(`Tool execution error: ${message}`);
  }
}

// ─────────────────────────────────────────────
//  Helpers
// ─────────────────────────────────────────────

function errorResult(message: string): ToolResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

/** Extracts sessionId from the resource URL inside a PaymentProof */
function extractSessionId(proof: PaymentProof): string | undefined {
  // Agents embed the resource URL from the 402 payload into the proof
  // resource field: mcp://tool/<name>?session=<uuid>
  if (!proof.resource) return undefined;

  try {
    const resourceUrl = new URL(proof.resource);
    return resourceUrl.searchParams.get("session") ?? undefined;
  } catch {
    return undefined;
  }
}
