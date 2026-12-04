export function dose(weightKg: number, ratePerKg: number): number {
  if (!(weightKg > 0) || !(ratePerKg > 0)) throw new RangeError("dose");
  return Math.round(weightKg * ratePerKg * 10) / 10;
}
