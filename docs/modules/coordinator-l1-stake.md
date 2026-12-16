# coordinator: L1, Stake Cell (ccc)

Continuation of [coordinator-l1.md](coordinator-l1.md): probe on Pudge, 14.12.2026, SPEC 7.1.

```js
const tx = ccc.Transaction.from({ outputs: [{ lock: workerLock }], outputsData: [ccc.hexFrom(data)] });
tx.outputs[0].capacity = ccc.fixedPointFrom(String(STAKE_CKB));
await tx.completeFeeBy(treasury, 1000);
```

- data `{fnn_node_id, hw_profile}` (82 B): minimum capacity 143 CKB (61 + data); we took 200 CKB; fee 546 shannon; visible to a new client after ≈ 17 s.
- Any payer can create it, the owner's signature is not needed. Only the worker's key can spend it. The node's key was not touched: the cell was held by a throwaway key,
  written to a 0600 file in the tools directory (outside the repo) and deleted at the end of the probe. Spending back to the treasury:
  `ccc.Transaction.from({inputs:[{previousOutput: cell.outPoint}], outputs:[{lock: treasuryLock, capacity: cell.cellOutput.capacity}], outputsData:["0x"]})`
  and `tx.completeFeeChangeToOutput(workerSigner, 0, 1000)` (fee 355 taken from the output).
- The "already exists" check (7.1): search by the worker's lock AND by data — the node's address holds empty Fiber cells.
  ```js
  client.findCells({ script: workerLock, scriptType: "lock", scriptSearchMode: "exact", withData: true,
    filter: { scriptLenRange: [0, 1], outputDataLenRange: [1, 65536] } }) // no type, data not empty; JSON.fnn_node_id matches
  ```
  Also require `capacity >= STAKE_CKB`: anyone can create a look-alike cell under the worker's lock.
- A new client does not see a pending cell. A script crash with a pending stake transaction leaves a window: a rerun will create a duplicate. Save
  the send hash to disk and wait for its `committed` before checking (the queue rule from item 4 of the main file); do not run the script in parallel.
