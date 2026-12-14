// The only file that imports @ckb-ccc/ccc (ADR-0004). Everything the coordinator and register-workers do on L1 goes through it.
import { readFileSync } from 'node:fs';
import { ccc } from '@ckb-ccc/ccc';
import type { Hex } from '@framemesh/protocol';
import { FEE_RATE, guardNetwork } from './client.ts';
import type { L1Cell, L1Client, TxPlan, TxStatus } from './client.ts';

export interface CccOptions {
  rpcUrl: string;
  /** path of the coordinator's CKB key file (64 hex characters, optional 0x); read at the first call that needs it */
  keyFile: string;
  readFile?: (path: string) => string;
  /** tests: a stand-in for the RPC client */
  client?: ccc.Client;
}

/** The key file holds one 32-byte key in hex. The message never carries the content. */
export function parseKey(text: string): Hex {
  const hex = text.trim().replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('the CKB key file must hold 64 hex characters');
  return `0x${hex.toLowerCase()}`;
}

const utf8 = (cell: ccc.Cell) => Buffer.from(ccc.bytesFrom(cell.outputData)).toString('utf8');
const asCell = (cell: ccc.Cell): L1Cell => ({ data: utf8(cell), capacityShannons: cell.cellOutput.capacity });
const toBytes = (text: string) => ccc.bytesFrom(text, 'utf8');

export function createCccL1(o: CccOptions): L1Client {
  return guardNetwork(createUnguarded(o));
}

function createUnguarded(o: CccOptions): L1Client {
  // a plain HTTP client: no WebSocket that would keep the process alive, and no fallback to another endpoint
  const client = o.client ?? new ccc.ClientPublicTestnet({ url: o.rpcUrl, fallbacks: [o.rpcUrl] });
  let signer: ccc.SignerCkbPrivateKey | undefined;
  const getSigner = () => (signer ??= new ccc.SignerCkbPrivateKey(client, parseKey((o.readFile ?? ((p) => readFileSync(p, 'utf8')))(o.keyFile))));
  const typeIdScript = async (args: string) => ccc.Script.from({ ...(await client.getKnownScript(ccc.KnownScript.TypeId)), args });

  /** completes the fee at the fixed rate, signs (cell deps and witnesses are final then), and reads the hash off the signed transaction */
  async function plan(tx: ccc.Transaction): Promise<TxPlan> {
    const s = getSigner();
    await tx.completeFeeBy(s, FEE_RATE);
    const signed = await s.signTransaction(tx);
    return { hash: signed.hash(), send: () => client.sendTransaction(signed) };
  }

  return {
    async genesisHash() {
      return (await client.getHeaderByNumber(0n))?.hash;
    },
    async txStatus(hash): Promise<TxStatus | undefined> {
      const r = await client.getTransactionNoCache(hash);
      if (!r) return undefined;
      if (r.status === 'committed') return 'committed';
      return r.status === 'pending' || r.status === 'proposed' ? 'pending' : undefined;
    },
    resetCache: () => client.cache.clear(),

    async readReputation(typeId) {
      const cell = await client.findSingletonCellByType(await typeIdScript(typeId));
      return cell && asCell(cell);
    },
    async findReputationUnderLock() {
      const { script: lock } = await getSigner().getRecommendedAddressObj();
      const type = await client.getKnownScript(ccc.KnownScript.TypeId);
      const found: Array<L1Cell & { typeId: Hex }> = [];
      for await (const cell of client.findCells({
        script: lock,
        scriptType: 'lock',
        scriptSearchMode: 'exact',
        withData: true,
        filter: { script: { codeHash: type.codeHash, hashType: type.hashType, args: '0x' } }, // the filter matches by prefix: every Type ID cell
      })) {
        if (cell.cellOutput.type && ccc.bytesFrom(cell.cellOutput.type.args).length === 32) found.push({ ...asCell(cell), typeId: cell.cellOutput.type.args });
        if (found.length > 32) break;
      }
      return found;
    },
    async planCreateReputation(data) {
      const { tx, id } = await ccc.typeId.createTypeId({ signer: getSigner(), data: toBytes(data) });
      return { typeId: id, ...(await plan(tx)) };
    },
    async planUpdateReputation(typeId, data) {
      const cell = await client.findSingletonCellByType(await typeIdScript(typeId));
      if (!cell) throw new Error('the reputation cell was not found');
      const { tx } = await ccc.typeId.transferTypeId({ client, id: typeId, receiver: cell.cellOutput.lock, data: () => toBytes(data) });
      return plan(tx);
    },

    async findStakeCells(address) {
      const { script: lock } = await ccc.Address.fromString(address, client);
      const found: L1Cell[] = [];
      for await (const cell of client.findCells({
        script: lock,
        scriptType: 'lock',
        scriptSearchMode: 'exact',
        withData: true,
        filter: { scriptLenRange: [0, 1], outputDataLenRange: [1, 65536] }, // no type script, data not empty
      })) {
        found.push(asCell(cell));
      }
      return found;
    },
    async planStake(address, data, capacityShannons) {
      const { script: lock } = await ccc.Address.fromString(address, client);
      const tx = ccc.Transaction.from({ outputs: [{ lock }], outputsData: [ccc.hexFrom(toBytes(data))] });
      tx.outputs[0]!.capacity = capacityShannons;
      return plan(tx);
    },
  };
}
