export function fee(amount: number): number {
  if (!(amount >= 0)) throw new RangeError("amount");
  return amount >= 1000 ? 0 : 2.5;
}
