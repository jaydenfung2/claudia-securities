import { describe, expect, it } from "vitest";
import {
  correlationMatrix,
  gramSchmidtOrthogonalise,
  jacobiEigen,
  ols,
  pearsonCorr,
  solveLinear,
} from "./linalg";

describe("shared/math/linalg", () => {
  it("solves linear systems accurately", () => {
    const x = solveLinear(
      [
        [2, 1],
        [1, 3],
      ],
      [5, 5],
    );
    expect(x).not.toBeNull();
    expect(x![0]).toBeCloseTo(2, 10);
    expect(x![1]).toBeCloseTo(1, 10);
    expect(
      solveLinear(
        [
          [1, 2],
          [2, 4],
        ],
        [3, 6],
      ),
    ).toBeNull();
  });

  it("recovers exact multivariate OLS betas, alpha, and R2", () => {
    const x1 = Array.from({ length: 120 }, (_, i) => Math.sin(i * 0.17));
    const x2 = Array.from({ length: 120 }, (_, i) => Math.cos(i * 0.29));
    const y = x1.map((v, i) => 0.002 + 1.3 * v - 0.6 * x2[i]!);
    const res = ols(y, [x1, x2]);
    expect(res).not.toBeNull();
    expect(res!.alpha).toBeCloseTo(0.002, 10);
    expect(res!.betas[0]).toBeCloseTo(1.3, 10);
    expect(res!.betas[1]).toBeCloseTo(-0.6, 10);
    expect(res!.r2).toBeCloseTo(1, 10);
  });

  it("orthogonalises correlated factors via Gram-Schmidt", () => {
    const f1 = Array.from({ length: 200 }, (_, i) => Math.sin(i * 0.11));
    const f2 = f1.map((v, i) => 0.8 * v + Math.cos(i * 0.23));
    const f3 = f1.map((v, i) => -0.5 * v + 0.4 * f2[i]! + Math.sin(i * 0.47));
    const out = gramSchmidtOrthogonalise([f1, f2, f3]);
    expect(out.orthogonal).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(out.correlations[i]![i]).toBeCloseTo(1, 10);
      for (let j = i + 1; j < 3; j++) {
        expect(Math.abs(out.correlations[i]![j]!)).toBeLessThan(1e-10);
        expect(Math.abs(pearsonCorr(out.orthogonal[i]!, out.orthogonal[j]!))).toBeLessThan(1e-10);
      }
    }
  });

  it("computes symmetric eigendecomposition with Jacobi", () => {
    const corr = correlationMatrix([
      [1, 2, 3, 4, 5],
      [1.1, 1.9, 3.2, 3.8, 5.1],
      [5, 3, 4, 1, 2],
    ]);
    const eig = jacobiEigen(corr);
    expect(eig.values).toHaveLength(3);
    expect(eig.values[0]).toBeGreaterThanOrEqual(eig.values[1]!);
    expect(eig.values[1]).toBeGreaterThanOrEqual(eig.values[2]!);
    const trace = eig.values.reduce((a, b) => a + b, 0);
    expect(trace).toBeCloseTo(3, 8);
  });
});
