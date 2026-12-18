import type { NetworkInfo, Shannons } from '@framemesh/protocol';

/** Upper job estimate: frames × price × (1 + feePpm / 1e6) in whole shannons, rounded up (BigInt, no floating-point error). */
export function estimate(frames: number, price: Shannons, feePpm: number): Shannons {
  const num = BigInt(frames) * BigInt(price) * (1_000_000n + BigInt(feePpm));
  return Number((num + 999_999n) / 1_000_000n);
}

/** Largest fee_ppm over hub→w channels; null when there is no network or no such channel (estimate without fee). */
export function maxFeePpm(network: Pick<NetworkInfo, 'channels'> | null): number | null {
  const fees = network?.channels.filter((c) => c.from === 'hub').map((c) => c.fee_ppm) ?? [];
  return fees.length ? Math.max(...fees) : null;
}
