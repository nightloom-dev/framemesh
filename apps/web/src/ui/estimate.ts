import type { NetworkInfo, Shannons } from '@framemesh/protocol';

/** Верхняя оценка джоба: frames × price × (1 + feePpm / 1e6), целые shannon, округление вверх (BigInt, без плавающей ошибки). */
export function estimate(frames: number, price: Shannons, feePpm: number): Shannons {
  const num = BigInt(frames) * BigInt(price) * (1_000_000n + BigInt(feePpm));
  return Number((num + 999_999n) / 1_000_000n);
}

/** Наибольший fee_ppm каналов hub→w; сети нет или таких каналов нет — null (оценка без комиссии). */
export function maxFeePpm(network: NetworkInfo | null): number | null {
  const fees = network?.channels.filter((c) => c.from === 'hub').map((c) => c.fee_ppm) ?? [];
  return fees.length ? Math.max(...fees) : null;
}

/** local_balance Artist из канала artist→hub; нет канала — null. */
export const artistBalance = (network: NetworkInfo | null): Shannons | null => network?.channels.find((c) => c.from === 'artist')?.local_balance ?? null;
