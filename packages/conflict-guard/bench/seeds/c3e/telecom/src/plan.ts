export function costPerGb(price: number, dataGb: number): number {
  if (!(price >= 0) || !(dataGb > 0)) throw new RangeError("plan");
  return Math.round((price / dataGb) * 100) / 100;
}
