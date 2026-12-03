export const maximumScore = 100;

export function percentage(score: number): number {
  if (score < 0 || score > maximumScore) throw new RangeError("score");
  return score / maximumScore;
}

export function passed(score: number, threshold: number = 60): boolean {
  return score >= threshold;
}
