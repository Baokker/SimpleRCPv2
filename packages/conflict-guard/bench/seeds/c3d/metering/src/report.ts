import { consumption, peakDraw } from "./meter.ts";

export function peakNote(watts: number): string {
  return peakDraw(watts) > 0 ? "over" : "ok";
}

export function usageNote(watts: number): string {
  return `${consumption(watts, 1)} Wh`;
}
