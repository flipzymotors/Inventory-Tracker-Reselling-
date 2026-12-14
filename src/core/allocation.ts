import { assertCents, sum, type Cents } from "./money.ts";

// Splits a lot total by weight. Leftover cents go one each to the largest remainders.
export function allocateWeighted(total: Cents, weights: number[]): Cents[] {
  assertCents(total, "total");
  if (weights.length === 0) throw new Error("A lot needs at least one item");
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) {
    throw new Error("Weights must be whole numbers, zero or more");
  }
  const totalWeight = BigInt(sum(weights));
  if (totalWeight === 0n) throw new Error("At least one weight must be above zero");

  const parts = weights.map((w, index) => {
    const product = BigInt(total) * BigInt(w);
    return { index, share: Number(product / totalWeight), remainder: product % totalWeight };
  });
  let left = total - sum(parts.map((p) => p.share));
  const order = [...parts].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const part of order) {
    if (left === 0) break;
    part.share += 1;
    left -= 1;
  }
  return parts.map((p) => p.share);
}

export function allocateEqual(total: Cents, count: number): Cents[] {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("A lot needs at least one item");
  return allocateWeighted(total, new Array<number>(count).fill(1));
}

export function checkManual(total: Cents, amounts: Cents[]): Cents[] {
  assertCents(total, "total");
  if (amounts.length === 0) throw new Error("A lot needs at least one item");
  amounts.forEach((a) => assertCents(a, "allocation"));
  const difference = total - sum(amounts);
  if (difference !== 0) throw new Error(`Allocations are off by ${difference} cents`);
  return amounts;
}
