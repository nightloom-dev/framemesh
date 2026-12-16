# coordinator: L1 (ccc)

Probe of `@ckb-ccc/ccc` 1.3.x on CKB Pudge, 14.12.2026, framemesh-f9q.9; signer — the treasury key. Measurements; hashes, Type IDs and addresses are not recorded.
The probe code is outside the repo. Stake Cell: [coordinator-l1-stake.md](coordinator-l1-stake.md). Implementation: [coordinator-l1-impl.md](coordinator-l1-impl.md).

## 0. Client and pitfalls

- Client: `new ccc.ClientPublicTestnet()`; the network is pinned only by genesis: `(await client.getHeaderByNumber(0n)).hash === "0x10639e08…9606"`
  (`addressPrefix` is the constant `"ckt"`, the check is useless); otherwise abort. Signer: `new ccc.SignerCkbPrivateKey(client, "0x" + hex)`.
- The default client is WebSocket (`wss://testnet.ckb.dev/ws`) and keeps the process alive. These exit cleanly:
  `const o = ccc.ClientPublicTestnet.open(); const client = o.value; … await o.dispose()` or `new ClientPublicTestnet({ url: "https://testnet.ckb.dev/" })`;
  for scripts `process.exit(0)` is enough.
- Amounts are `bigint` in shannon (1 CKB = 1e8): `ccc.fixedPointFrom("200")`, `fixedPointToString`. Cell data is hex: `ccc.hexFrom(ccc.bytesFrom(json, "utf8"))`;
  to read: `Buffer.from(ccc.bytesFrom(cell.outputData)).toString()`.
- Fee: `tx.completeFeeBy(signer, 1000)` — shannon per 1000 bytes; network minimum 1000. Without an explicit rate `client.getFeeRate()` is used (currently 20000).
  Shortfall: `PoolRejectedTransactionByMinFeeRate: The min fee rate is 1000 shannons/KW, requiring a transaction fee of at least 793 shannons, but the fee provided is only 80`.
  Inferred from the RBF rule (not a test): a second anchor after a restart at rate 20000 will silently replace the pending first one, and the `tx_hash` given out by the API will not commit.
  For hez.10: fix the rate at 1000 everywhere.
- Errors: `ccc.ErrorClientRBFRejected` (`currentFee`, `leastFee`; in the build `vn`) for RBF and `ccc.ErrorClientBase` (`R`; `code`, `data`) for other pool
  rejections, message `Client request error <Type>: …`; `instanceof` works (from the sources; in the probe `instanceof` was checked only on non-RBF).
  Prefixes: `PoolRejectedRBF`, `PoolRejectedMalformedTransaction`, `PoolRejectedTransactionByMinFeeRate`.
- Client cache: the client remembers its own sent transactions; while pending, the same instance sees its new cells and counts the spent ones as unavailable,
  a new instance — only the indexer. "Found the cell" ≠ "committed".

## 1. Cell with data and Type ID

```js
const { tx, id, index } = await ccc.typeId.createTypeId({ signer, data: ccc.bytesFrom(JSON.stringify(obj), "utf8") });
await tx.completeFeeBy(signer, 1000); // only adds inputs and change
const hash = await signer.sendTransaction(tx);
```

- `createTypeId` itself takes the first input (`completeInputsAtLeastOne`) and computes `id = ccc.hashTypeId(inputs[0], outputIndex)`; script
  `{codeHash, hashType: "type", args: id}` from `client.getKnownScript(ccc.KnownScript.TypeId)`; no cell dep needed. Lock — the signer's address (`receiver` changes it).
  `id` is known before sending.
- Capacity — the minimum itself: 126 + len(data) CKB (8 + lock 53 + type 65): 200 B → 326, 1000 B → 1126 CKB.
- Fee (1 input, 2 outputs): 749 shannon (200 B), 1549 (1000 B). From send to block 7.6–27.6 s, median ≈ 20 s (by chain timestamps).

## 2. Lookup by Type ID

```js
const ts = ccc.Script.from({ ...(await client.getKnownScript(ccc.KnownScript.TypeId)), args: id }); // codeHash, hashType
const cell = await client.findSingletonCellByType(ts); // Cell | undefined: outPoint, cellOutput.capacity, outputData
```

- After a restart the Type ID is enough. The indexer returns the cell after commit (within a second); a new client does not see a pending cell,
  `getCellLive` → `undefined`, the same client (cache) finds it.
- A cell spent by a pending transaction is still found by a new client, not by the same one.

## 3. Re-creation (anchor)

```js
const { tx } = await ccc.typeId.transferTypeId({ client, id, receiver: cell.cellOutput.lock, data: () => newBytes });
await tx.completeFeeBy(signer, 1000); // inputs for fee and capacity growth — from the signer's other cells
```

- Same Type ID, input — the old cell, output — the new one. Same size: capacity unchanged, fee 793 (2 inputs), 8–28 s.
- Data longer than paid for: ccc itself raises capacity to the minimum (200 → 1000 B: 326 → 1126 CKB), `completeFeeBy` collects the shortfall; fee 1593. No error.
- Shorter data: capacity stays (1126 at 200 B), nothing is returned by itself. Capacity below the minimum before `completeFeeBy` is raised by ccc to the minimum, the remainder
  goes to change (probe: 200 → 326; a real transaction 1126 → 326, ~800 CKB as change, committed). Below the minimum after `completeFeeBy`:
  `PoolRejectedMalformedTransaction: Malformed Overflow transaction` (outputs larger than inputs).
- SPEC 7.2 "capacity does not grow" does not hold while per-worker counters grow: longer data — capacity grows, the treasury tops up.

## 4. Anchor queue

- The same client, a second anchor right after the first: ccc takes the pending output from the cache, the mempool accepts the chain, both commit. Only in a live process.
- A new client (restart), a second anchor before the first commits: `Client request error PoolRejectedRBF: RBF rejected: Tx's current fee is 793, expect it to >= 1982 to replace old txs`.
- Statuses `unknown` and `rejected` do not come through ccc: the node returns them without the transaction body, ccc's transformer returns `undefined` (sources; raw
  `get_transaction` on an unknown hash — `transaction: null, status: "unknown"` per review; ccc on a random hash — `undefined`, checked). `getTransaction` then answers from the sender
  client's cache: forever `sent`/the last `pending`, the output of a dropped transaction stays "live". `reason` does not come in practice.
  `waitTransaction` on such a hash spins until timeout and throws `ErrorClientWaitTransactionTimeout`.
- Queue rule (hez.10): store the hash of the last send; build the next anchor only after `committed`; poll `client.getTransactionNoCache(hash)`
  with a limit (5 min); `undefined` longer than the limit = the transaction dropped: `client.cache.clear()` (or a new client), `findSingletonCellByType`, anchor again.
  After a restart, first wait the same way for the hash of the last send (store it on disk).
- Two Reputation Cells: `id` is known before sending — save it and the hash to disk BEFORE `sendTransaction`; at start without an id look for a Type ID cell under the coordinator lock.
- Statuses actually seen: `pending` → `committed` (`proposed` was not caught in ~15 transactions, polling 0.25–1 s). `sent` is set by the client cache.
