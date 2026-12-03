export const metreUnit = 1;

export function distance(from: [number, number], to: [number, number]): number {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  return Math.round((Math.sqrt(dx * dx + dy * dy) / metreUnit) * 10) / 10;
}

export function midpoint(from: [number, number], to: [number, number]): [number, number] {
  return [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
}
