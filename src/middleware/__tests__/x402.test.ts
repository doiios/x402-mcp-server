import axios from "axios";
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  build402Payload,
  processPaymentGate,
} from "../x402.js";
import { verifyPaymentEnvelope } from "../../utils/stellar.js";
import type { PaidToolConfig, PaymentProof } from "../../types.js";

const payTo = Keypair.random().publicKey();

function makeConfig(handler = jest.fn(async () => ({ content: [{ type: "text" as const, text: "paid" }] }))): PaidToolConfig {
  return {
    name: "paid_echo",
    description: "Paid echo tool",
    inputSchema: { type: "object", properties: { message: { type: "string" } } },
    priceUSDC: 0.25,
    payTo,
    handler,
  };
}

function encodeProof(proof: PaymentProof): string {
  return Buffer.from(JSON.stringify(proof), "utf8").toString("base64");
}

function baseProof(resource?: string): PaymentProof {
  return {
    scheme: "exact",
    network: "stellar-testnet",
    resource,
    signature: "test-signature",
    transaction: "test-envelope",
  };
}

function paymentText(result: Awaited<ReturnType<typeof processPaymentGate>>): string {
  return result.content[0]?.text ?? "";
}

beforeEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  delete process.env.X402_FACILITATOR_URL;
  process.env.STELLAR_NETWORK = "testnet";
  process.env.USDC_ISSUER = Keypair.random().publicKey();
});

describe("build402Payload", () => {
  it("returns the expected x402 payment-required structure", () => {
    process.env.USDC_ISSUER = "GA123456789012345678901234567890123456789012345678901234";

    const payload = build402Payload(makeConfig(), "session-123");

    expect(payload.version).toBe("x402");
    expect(payload.error).toContain("0.25 USDC");
    expect(payload.accepts).toEqual([
      expect.objectContaining({
        scheme: "exact",
        network: "stellar-testnet",
        maxAmountRequired: "0.2500000",
        resource: "mcp://tool/paid_echo?session=session-123",
        payTo,
        asset: { code: "USDC", issuer: process.env.USDC_ISSUER },
      }),
    ]);
  });
});

describe("processPaymentGate", () => {
  it("returns a 402 payload when the payment header is missing", async () => {
    const result = await processPaymentGate(undefined, makeConfig(), { message: "hello" });

    expect(result.isError).toBe(true);
    const parsed = JSON.parse(paymentText(result));
    expect(parsed.error).toBe("x402");
    expect(parsed.payload.accepts[0].resource).toMatch(/^mcp:\/\/tool\/paid_echo\?session=/);
  });

  it("returns an error for a malformed payment proof header", async () => {
    const result = await processPaymentGate("not-base64-json", makeConfig(), { message: "hello" });

    expect(result.isError).toBe(true);
    expect(paymentText(result)).toContain("Invalid X-PAYMENT header");
  });

  it("returns an error when the facilitator rejects the proof", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    jest.spyOn(axios, "post").mockResolvedValueOnce({ data: { valid: false, error: "bad proof" } });

    const result = await processPaymentGate(encodeProof(baseProof()), makeConfig(), { message: "hello" });

    expect(result.isError).toBe(true);
    expect(paymentText(result)).toContain("Payment verification failed: bad proof");
  });

  it("returns an error when the facilitator request fails", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    jest.spyOn(axios, "post").mockRejectedValueOnce(new Error("network down"));

    const result = await processPaymentGate(encodeProof(baseProof()), makeConfig(), { message: "hello" });

    expect(result.isError).toBe(true);
    expect(paymentText(result)).toContain("Facilitator unreachable: network down");
  });

  it("falls back to local envelope verification when no facilitator is configured", async () => {
    const result = await processPaymentGate(encodeProof(baseProof()), makeConfig(), { message: "hello" });

    expect(result.isError).toBe(true);
    expect(paymentText(result)).toContain("Envelope parse error");
  });

  it("returns an error when a referenced payment session does not exist", async () => {
    const result = await processPaymentGate(
      encodeProof(baseProof("mcp://tool/paid_echo?session=missing-session")),
      makeConfig(),
      { message: "hello" }
    );

    expect(result.isError).toBe(true);
    expect(paymentText(result)).toContain("Session missing-session not found or expired");
  });

  it("returns an error when the referenced payment session has expired", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-05-21T00:00:00Z"));

    const challenge = await processPaymentGate(undefined, makeConfig(), { message: "hello" });
    const resource = JSON.parse(paymentText(challenge)).payload.accepts[0].resource as string;

    jest.setSystemTime(new Date("2026-05-21T00:06:00Z"));

    const result = await processPaymentGate(encodeProof(baseProof(resource)), makeConfig(), { message: "hello" });

    expect(result.isError).toBe(true);
    expect(paymentText(result)).toContain("Payment session expired");
  });

  it("calls the paid tool handler after a valid facilitator verification", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    const postSpy = jest.spyOn(axios, "post").mockResolvedValueOnce({ data: { valid: true, txHash: "abc123" } });
    const handler = jest.fn(async () => ({ content: [{ type: "text" as const, text: "paid" }] }));

    const result = await processPaymentGate(encodeProof(baseProof()), makeConfig(handler), { message: "hello" });

    expect(result.isError).toBeUndefined();
    expect(paymentText(result)).toBe("paid");
    expect(handler).toHaveBeenCalledWith({ message: "hello" });
    expect(postSpy).toHaveBeenCalledWith(
      "https://facilitator.example/verify",
      expect.objectContaining({ amountRequired: "0.2500000", payTo }),
      { timeout: 10_000 }
    );
  });

  it("returns an error when the paid tool handler throws", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    jest.spyOn(axios, "post").mockResolvedValueOnce({ data: { valid: true, txHash: "abc123" } });
    const handler = jest.fn(async () => {
      throw new Error("handler failed");
    });

    const result = await processPaymentGate(encodeProof(baseProof("not-a-url")), makeConfig(handler), { message: "hello" });

    expect(result.isError).toBe(true);
    expect(paymentText(result)).toContain("Tool execution error: handler failed");
  });
});

describe("verifyPaymentEnvelope", () => {
  it("accepts a valid Stellar USDC payment envelope", () => {
    const source = Keypair.random();
    const usdcIssuer = Keypair.random();
    process.env.USDC_ISSUER = usdcIssuer.publicKey();

    const tx = new TransactionBuilder(new Account(source.publicKey(), "1"), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: payTo,
          asset: new Asset("USDC", usdcIssuer.publicKey()),
          amount: "0.2500000",
        })
      )
      .setTimeout(300)
      .build();
    tx.sign(source);

    expect(verifyPaymentEnvelope(tx.toXDR(), payTo, 0.25)).toEqual({ valid: true });
  });

  it("rejects an invalid Stellar payment envelope", () => {
    const result = verifyPaymentEnvelope("not-xdr", payTo, 0.25);

    expect(result.valid).toBe(false);
    expect(result.error).toContain("Envelope parse error");
  });
});
