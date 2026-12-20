// NaN marks an incomplete request. Never bill a missing component as zero.
export function tokenSum(...values: unknown[]): number {
  let total = 0;
  for (const value of values) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return NaN;
    total += value;
  }
  return Number.isSafeInteger(total) ? total : NaN;
}
