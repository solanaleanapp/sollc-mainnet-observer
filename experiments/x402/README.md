# When does a receipt justify one service request?

An offline design exercise for [Observer issue #3](https://github.com/solanaleanapp/sollc-mainnet-observer/issues/3). Three submissions of one receipt should create one work item. A complete transfer to the right account can still belong to a different invoice.

Run from the repository root with Node.js 22 or newer.

```sh
node experiments/x402/demo.mjs
node --test test/receipt.test.mjs
```

All evidence is synthetic. The example opens no connections, handles no wallets and never moves funds. It has no public API. The Mainnet Observer executable does not import it.

## What the example assumes

* **Quote.** A service issues an immutable, unique invoice. It pins the network by genesis, the asset by type and denomination, the payer, recipient, amount in atomic units, operation and time window. This example accepts only `fixture:lean` and `native:SOLLC`. Neither a ticker nor an RPC URL establishes the network.
* **Operation.** A trusted record maps an operation ID to the authenticated principal, service origin, HTTP method, canonical path and query, request body identity and requested resource version. A change to any of these requires another operation. The example represents this entire record with one opaque ID. An actual service must resolve and compare the record itself before returning data.
* **Binding.** An authenticated settlement record must link the invoice and operation to the transaction. A payer's assertion or a public transaction ID alone cannot supply this link. This exercise assumes the link is available and trusted. Designing and verifying that link remains open.
* **Observation.** The example takes a complete normalized trace for one transaction. The caller must independently obtain it and check the network and transaction identity. The model only compares already normalized fields.
* **Time.** The first successful observation must reach the service within `[issuedAt, expiresAt)` in UTC seconds. This conservative policy can leave late confirmations for manual reconciliation. Expiry never reverses a transfer. Do not use the estimated block timestamp as a service clock.

The [x402 v2 specification](https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md) describes the payment flow. The [exact SVM scheme](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_svm.md) uses SPL token instructions. This native-asset experiment deliberately requires one transfer of the exact quoted amount, including rejection of excess amounts. It does not implement a registered scheme, facilitator or HTTP endpoint.

## Evidence an adapter would need

| Source | What to check | What it cannot tell us |
| --- | --- | --- |
| [getGenesisHash](https://solana.com/docs/rpc/http/getgenesishash) | Compare with the pinned chain identity | Whether the endpoint itself is trustworthy |
| [getSignatureStatuses](https://solana.com/docs/rpc/http/getsignaturestatuses) | Observed commitment, requested signature position, slot and execution result | An absent status cannot distinguish an unknown transaction from unavailable history |
| [getTransaction](https://solana.com/docs/rpc/http/gettransaction) at finalized commitment | Match transaction ID, slot and result across responses, require metadata, check that the payer authorized the transfer and decode all relevant instructions and inner calls | The resource, customer, service deadline or delivery outcome |
| Service or facilitator | Authenticated invoice binding, expected operation, permitted payer and recipient, acceptance time and work record | Independent confirmation of chain consensus |

These are reference RPC interfaces. A future adapter must establish equivalent evidence on Solana Lean Classic. Missing metadata, unsupported transaction versions, unobserved inner effects or contradictory responses must stop the check. A balance change by itself cannot identify a payment. This model does not parse transactions or verify authorization, and an RPC observation by itself is a trust assumption.

## Reading a first attempt

The inspector checks quote and time first, then references, finality, execution and transfer data. Each result includes a reason.

| Result | Meaning |
| --- | --- |
| `unavailable` | An input is missing, malformed or incomplete. Obtain better evidence. |
| `expired` | The service deadline has passed. Reconcile any funds separately. |
| `mismatched` | A known network, binding or transfer field disagrees, or the trace contains zero or multiple transfers. |
| `pending` | The transaction is visible at processed or confirmed commitment. Wait for finality. |
| `failed` | A finalized transaction reports an execution error. |
| `settled` | All assumed records and transfer fields agree. Delivery still needs a separate check. |

Amounts are canonical positive decimal strings up to the unsigned 64-bit maximum. Fixture tests cover quantities beyond JavaScript's exact integer range.

## What happens when a client retries?

The service must first authenticate the caller and resolve the immutable operation. The model then checks the previous work record before checking a new deadline. A retry can retrieve the original decision after expiry. It cannot start new work.

| Attempt | Work record | Decision |
| --- | --- | --- |
| First eligible observation | No matching invoice or transaction | Reserve once |
| Same invoice, transfer and operation during delivery | Reserved | Report in progress |
| Same combination after completion | Completed | Return the saved result if still retained |
| Same invoice with changed terms, or same transaction on another invoice | Reserved or completed | Refuse the conflict |

The [payment identifier extension](https://docs.x402.org/extensions/payment-identifier) describes binding an idempotency key to a request fingerprint. A client-chosen ID is optional here and cannot replace an invoice or transaction index.

`reserve` models sequential decisions using an immutable list. It has no concurrency controls or durable storage. A production service would need one atomic transaction enforcing unique invoice and network/transaction identities, plus a durable queue entry. A worker must deliver idempotently by invoice and store the response before reporting completion. If the worker crashes after a side effect with an unknown outcome, reconcile it before retrying. Retain spent transaction identities beyond the response cache lifetime. An expired cache entry must never make a transaction spendable again.

The test vectors live in [fixtures.mjs](fixtures.mjs), the two decisions in [model.mjs](model.mjs) and the retry scenarios in [receipt.test.mjs](../../test/receipt.test.mjs).

## Checking the reservation rule in Lean 4

[Reservation.lean](Reservation.lean) models a sequence of attempts. Each carries an invoice ID, a transaction ID and a Boolean eligibility result. A fresh eligible attempt adds one record. An ineligible attempt or reuse of either key leaves the log unchanged. From an empty log, induction shows that neither key appears twice in any finite sequence. Completed work keeps its keys.

Optional check with Lean 4.36.0 installed, from the repository root.

```sh
lean -DwarningAsError=true experiments/x402/Reservation.lean
```

The last test runs every sequence of five attempts drawn from two invoices, two transactions and two execution outcomes. That gives 8⁵ = 32,768 traces. It compares the JavaScript reservation decision to a separate two-set rule at each step. The Lean proof covers the abstract sequential rule for arbitrary finite lists. It does not certify the JavaScript, the evidence checker, a database or concurrent delivery.
