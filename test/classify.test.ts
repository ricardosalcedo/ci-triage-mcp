import { describe, expect, it } from "vitest";
import { classifyFailure, failureSignature, similarity } from "../src/core/index.js";

describe("classifyFailure", () => {
  it.each([
    ["FAIL src/cart/total.test.ts\nTests: 1 failed, 57 passed", "test"],
    ["src/app.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.", "type-check"],
    ["/src/index.js\n  4:1  error  'x' is defined but never used  no-unused-vars\n✖ 1 problem (1 error, 0 warnings) eslint", "lint"],
    ["npm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree", "dependency"],
    ["ModuleNotFoundError: No module named 'requests'", "dependency"],
    ["##[error]The job running on runner X has exceeded the maximum execution time of 360 minutes.", "timeout"],
    ["System.IO.IOException: No space left on device", "infra"],
    ["error[E0308]: mismatched types", "build"],
    ["something odd happened", "unknown"],
  ])("%s → %s", (text, category) => {
    expect(classifyFailure(text).category).toBe(category);
  });

  it("returns what matched so a human can check it", () => {
    expect(classifyFailure("npm ERR! code E404").matched).toContain("E404");
  });
});

describe("failureSignature", () => {
  it("is stable across runs of the same failure", () => {
    const a = failureSignature("FAIL src/cart/total.test.ts:42:27 Expected: 90 Received: 81 (18.4 s) sha 3f9c2ab1");
    const b = failureSignature("FAIL /home/runner/work/x/src/cart/total.test.ts:57:3 Expected: 90 Received: 72 (3 s) sha 77aa0019");
    expect(similarity(a, b)).toBeGreaterThan(0.8);
  });

  it("tells different failures apart", () => {
    const a = failureSignature("FAIL src/cart/total.test.ts expected discount");
    const b = failureSignature("npm ERR! code ERESOLVE unable to resolve dependency tree react");
    expect(similarity(a, b)).toBeLessThan(0.1);
  });

  it("handles empty input", () => {
    expect(similarity("", failureSignature("x"))).toBe(0);
  });
});
