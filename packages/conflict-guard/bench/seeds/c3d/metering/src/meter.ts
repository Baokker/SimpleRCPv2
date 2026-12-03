export const wattUnit = 1;

export function consumption(watts: number, hours: number): number {
  if (watts < 0 || hours < 0) throw new RangeError("usage");
  return Math.round(((watts * hours) / wattUnit) * 10) / 10;
}

export function peakDraw(watts: number): number {
  return Math.max(0, watts - 800) / wattUnit;
}
