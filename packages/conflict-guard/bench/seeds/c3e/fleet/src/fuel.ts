export function fuelUsed(distanceKm: number, litres: number): number {
  if (!(distanceKm > 0) || !(litres >= 0)) throw new RangeError("fuel");
  return Math.round((litres / distanceKm) * 100 * 10) / 10;
}
