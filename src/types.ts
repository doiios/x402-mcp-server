/**
 * x402-mcp-server — Shared Types
 */

/** Price denominated in USDC (e.g. 0.01 = 1 cent) */
export type USDCAmount = number;

/** Stellar public key (G…) */
export type StellarPublicKey = string;

/** Raw x402 Payment-Required payload returned by a resource server */
export interface X402PaymentRequired {
  /** Always "x402" */
  version: "x402";
  /** Human-readable error message */
  error: string;
  /** Payment options — we only use the first Stellar one */
  accepts: PaymentOption[];
}

export interface PaymentOption {
  scheme: "exact";
  network: "stellar-testnet" | "stellar-mainnet";
  maxAmountRequired: string; // in stroops or USDC units per facilitator spec
  resource: string;          // the resource URL being purchased
  description: string;
  mimeType: string;
  payTo: StellarPublicKey;
  maxTimeoutSeconds: number;
  asset: AssetDescriptor;
  extra?: Record<string, unknown>;
}

export interface AssetDescriptor {
  /** "USDC" */
  code: string;
  /** Issuer public key */
  issuer: string;
}

/** Signed payment proof returned after routing through the facilitator */
export interface PaymentProof {
  scheme: "exact";
  network: "stellar-testnet" | "stellar-mainnet";
  /** Optional paid resource URL copied from the 402 payload, including ?session=... */
  resource?: string;
  /** base64-encoded signed transaction envelope */
  signature: string;
  /** XDR transaction envelope */
  transaction: string;
}

/** Config object passed to definePaidTool() */
export interface PaidToolConfig<TInput = Record<string, unknown>> {
  /** Tool name (must be unique in your MCP server) */
  name: string;
  /** Human-readable description shown to agents */
  description: string;
  /** Zod schema defining the tool input — also generates JSON Schema for MCP */
  inputSchema: Record<string, unknown>;
  /** Price per call in USDC */
  priceUSDC: USDCAmount;
  /** Your Stellar receiving address */
  payTo: StellarPublicKey;
  /** The actual tool handler — only called after payment verified */
  handler: (input: TInput) => Promise<ToolResult>;
}

export interface ToolResult {
  content: Array<{
    type: "text" | "image" | "resource";
    text?: string;
    data?: string;
    mimeType?: string;
  }>;
  isError?: boolean;
}

/** Internal payment session tracked per tool call */
export interface PaymentSession {
  sessionId: string;
  toolName: string;
  amountUSDC: USDCAmount;
  payTo: StellarPublicKey;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "verified" | "failed";
  proof?: PaymentProof;
}

export interface FacilitatorVerifyResponse {
  valid: boolean;
  error?: string;
  txHash?: string;
}
