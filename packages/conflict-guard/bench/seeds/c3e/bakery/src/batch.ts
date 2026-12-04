export function scale(flourGrams: number, loaves: number): number {
  if (!(flourGrams > 0) || !(loaves > 0)) throw new RangeError("batch");
  return Math.round((flourGrams / loaves) * 10) / 10;
}
