/** Suppress false positives around parity. Compare against a provider quote, never a fixed level. */
export function likelyInverted(rate: number, reference: number): boolean {
  return rate > 0 && reference > 0 && Math.abs(rate / reference - 1) > 0.1 && Math.abs(rate * reference - 1) < 0.03;
}
