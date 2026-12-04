export function pace(minutes: number, km: number): number {
  if (!(minutes > 0) || !(km > 0)) throw new RangeError("pace");
  return Math.round((minutes / km) * 10) / 10;
}
