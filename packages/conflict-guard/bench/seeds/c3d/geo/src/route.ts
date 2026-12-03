import { distance } from "./geo.ts";

export function routeNote(from: [number, number], to: [number, number]): string {
  return distance(from, to) > 0 ? "moved" : "same";
}
