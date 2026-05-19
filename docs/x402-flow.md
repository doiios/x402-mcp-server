# x402 Payment Flow — Detailed Reference

This document explains the complete x402 payment lifecycle implemented by this MCP server template, from the first unpaid tool call through proof verification and tool execution.

It is written for reviewers and integrators who need to check protocol correctness without trusting the seller's narration.

## Actors and boundaries

| Actor | Responsibility | Trust boundary |
| --- | --- | --- |
| MCP client / agent | Calls a paid tool, reads the 402 payload, obtains payment proof, retries with `X-PAYMENT` metadata. | Must not expose wallet secrets to the MCP server. |
| x402 middleware | Prices the tool, creates a short-lived payment session, returns the payment challenge, verifies submitted proof, and gates handler execution. | Must treat the client-supplied proof as untrusted until verified. |
| x402 facilitator | Builds/submits or verifies the payment proof for the selected network. | Production deployments should use a trusted facilitator or a well-audited local verifier. |
| Stellar network | Settles the USDC transfer on testnet or mainnet. | On-chain settlement does not prove the tool output was useful; it only proves payment conditions were met. |
| Tool handler | Runs the paid MCP tool after verification succeeds. | Should execute only after a successful proof check. |

## End-to-end sequence

```mermaid
sequenceDiagram
    autonumber
    participant Agent as MCP client / agent
    participant Server as x402 MCP server
    participant Session as Payment session store
    participant Facilitator as x402 facilitator
    participant Stellar as Stellar network
    participant Tool as Paid tool handler

    Agent->>Server: Call paid tool without X-PAYMENT
    Server->>Session: Create sessionId + expected amount/payTo/asset
    Server-->>Agent: isError=true + x402 accepts[] payment challenge
    Agent->>Facilitator: Request payment/proof for selected accepts[0]
    Facilitator->>Stellar: Submit USDC payment transaction
    Stellar-->>Facilitator: Settlement result / tx proof
    Facilitator-->>Agent: PaymentProof
    Agent->>Server: Retry tool call with X-PAYMENT proof
    Server->>Facilitator: Verify proof against session expectations
    Facilitator-->>Server: Verified / rejected
    Server->>Session: Delete session on success
    Server->>Tool: Execute handler(input)
    Tool-->>Server: Tool result
    Server-->>Agent: Paid tool response
```

ASCII fallback:

```text
Agent -> MCP server: tool call without payment
MCP server -> Agent: 402 payload with accepts[0]
Agent -> Facilitator: pay / obtain proof
Facilitator -> Stellar: settle USDC transfer
Agent -> MCP server: retry with X-PAYMENT proof
MCP server -> Facilitator/local verifier: verify proof
MCP server -> Tool handler: execute only if verified
MCP server -> Agent: paid result
```

## Five flow steps with payload examples

### 1. Client calls a paid tool without payment

The agent invokes a tool such as `paid_sentiment` without `X-PAYMENT` metadata.

```json
{
  "method": "tools/call",
  "params": {
    "name": "paid_sentiment",
    "arguments": { "text": "x402 lets agents pay per tool call" }
  }
}
```

The middleware sees that payment is missing, creates a single-use session, and returns an x402 payment challenge.

### 2. Server returns an x402 payment challenge

The response is intentionally an MCP error-shaped result so the client can stop, pay, and retry.

```json
{
  "isError": true,
  "content": [
    {
      "type": "text",
      "text": "Payment required"
    }
  ],
  "_meta": {
    "x402": {
      "version": "1",
      "error": "Payment of 0.01 USDC required to call tool 'paid_sentiment'",
      "accepts": [
        {
          "scheme": "exact",
          "network": "stellar-testnet",
          "maxAmountRequired": "0.0100000",
          "resource": "mcp://tool/paid_sentiment?session=SESSION_UUID",
          "payTo": "GABC...XYZ",
          "asset": {
            "code": "USDC",
            "issuer": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
          }
        }
      ]
    }
  }
}
```

The client should persist the selected `accepts[0]` fields for the retry and should not mutate amount, recipient, asset, or session resource.

### 3. Client obtains a payment proof

The client or wallet layer asks the facilitator to construct and submit the payment for the selected option.

```http
POST /pay HTTP/1.1
Host: facilitator.x402.org
Content-Type: application/json

{
  "option": {
    "scheme": "exact",
    "network": "stellar-testnet",
    "maxAmountRequired": "0.0100000",
    "resource": "mcp://tool/paid_sentiment?session=SESSION_UUID",
    "payTo": "GABC...XYZ",
    "asset": {
      "code": "USDC",
      "issuer": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
    }
  },
  "wallet": "client-controlled-wallet-reference"
}
```

The exact facilitator API shape may vary. The security invariant is stable: wallet authority stays client-side or facilitator-side, never inside this MCP server.

### 4. Client retries with `X-PAYMENT`

After payment is submitted, the client retries the same tool call with the proof encoded in MCP metadata.

```json
{
  "method": "tools/call",
  "params": {
    "name": "paid_sentiment",
    "arguments": { "text": "x402 lets agents pay per tool call" },
    "_meta": {
      "X-PAYMENT": "base64url(payment-proof-json-or-envelope)"
    }
  }
}
```

The middleware should match this proof to the stored session before executing the handler.

### 5. Server verifies proof, consumes session, and executes

Verification should check at least:

| Check | Why it matters |
| --- | --- |
| Session exists and has not expired | Prevents replay against stale quotes. |
| Tool name/resource matches | Prevents paying for one tool and executing another. |
| Amount matches `maxAmountRequired` | Prevents underpayment. |
| Destination matches `payTo` | Prevents proof reuse for another recipient. |
| Asset issuer/code match expected USDC | Prevents paying with the wrong token. |
| Network matches expected Stellar network | Prevents testnet/mainnet confusion. |
| Proof/transaction is final enough for the deployment policy | Avoids executing on unconfirmed or rejected payment. |
| Nonce/session is consumed once | Prevents repeat execution from one payment. |

On success, delete the session and call the underlying tool handler. On failure, return a clear error and do not execute the handler.

## Facilitator verification vs local verification

### Facilitator verification

Use facilitator verification in production when possible.

Pros:

- Keeps protocol-specific payment checks in one audited service.
- Can encapsulate Stellar transaction parsing, finality rules, issuer checks, and future x402 changes.
- Reduces the chance that application code accepts a malformed proof.

Risks to manage:

- Facilitator availability becomes part of paid-tool availability.
- The server must configure the expected facilitator URL and reject unexpected networks/assets.
- Operators should log verification request IDs and transaction hashes for dispute review.

### Local verification fallback

`verifyPaymentEnvelope()` in `src/utils/stellar.ts` can verify Stellar payment evidence locally for development or isolated deployments.

Use this only when the deployment owner accepts the maintenance burden:

- Keep Stellar SDK and USDC issuer configuration current.
- Check both payment envelope structure and resulting settlement evidence where available.
- Add tests for wrong recipient, wrong amount, wrong issuer, expired session, duplicate proof, and testnet/mainnet mismatch.

A safe production posture is: facilitator first, local verification only as an explicitly configured fallback with loud logs.

## Replay attack surface and mitigations

| Attack | Example | Mitigation |
| --- | --- | --- |
| Reusing one proof for repeated calls | Same `X-PAYMENT` sent twice. | Store single-use session IDs and delete on successful verification. |
| Paying for a cheaper tool, calling a costly tool | Proof resource references `paid_echo`, retry calls `paid_sentiment`. | Bind session to tool name, resource, amount, and input policy where relevant. |
| Underpayment | Proof settles `0.001` USDC for a `0.01` USDC challenge. | Compare settled amount to expected atomic/human-readable amount. |
| Wrong recipient | Proof pays attacker-controlled `payTo`. | Compare proof recipient to configured tool recipient. |
| Wrong asset or issuer | Proof uses non-USDC asset with same display symbol. | Compare asset code and issuer, not only symbol. |
| Testnet/mainnet confusion | Testnet proof accepted on mainnet server. | Bind session to `STELLAR_NETWORK`; reject mismatched network. |
| Expired quote replay | Old session reused after price/config change. | Enforce short TTL, currently 5 minutes. |
| Facilitator spoofing | Client submits proof from untrusted verifier. | Server chooses verifier/facilitator; never trust client-declared verifier. |

## Session lifecycle

Current implementation stores sessions in memory with a 5-minute TTL.

```text
created -> awaiting proof -> verified -> consumed/deleted
                  |             |
                  |             -> rejected -> awaiting valid proof until TTL
                  -> expired -> deleted
```

For multi-instance deployments, replace the in-memory `Map` with Redis or another shared store. The store must support atomic consume/delete semantics so two workers cannot execute the same paid call.

## Reviewer checklist

Before presenting this repository for protocol review, confirm:

- [ ] README links to this file.
- [ ] The payment challenge includes amount, network, recipient, asset, and session-bound resource.
- [ ] The verifier rejects wrong amount, wrong recipient, wrong issuer, wrong network, expired session, and replayed proof.
- [ ] The tool handler is unreachable before successful verification.
- [ ] No wallet secret is required by the MCP server.
- [ ] Production configuration documents the chosen facilitator and USDC issuer.
- [ ] Logs include enough non-secret evidence for disputes: session ID, tool name, expected amount, verifier result, and transaction/proof ID where available.
