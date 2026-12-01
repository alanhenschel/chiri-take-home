import { describe, expect, it } from "vitest";
import { wordDiff } from "@/lib/editor/wordDiff";

describe("wordDiff", () => {
  it("marks removed and added words", () => {
    const parts = wordDiff("a very long text", "a short text");
    expect(parts.filter((p) => p.type === "removed").map((p) => p.text.trim()).filter(Boolean)).toEqual(["very", "long"]);
    expect(parts.filter((p) => p.type === "added").map((p) => p.text.trim())).toEqual(["short"]);
  });

  it("reconstructs both versions", () => {
    const oldT = "Our team works **hard**.";
    const newT = "Our team works *very* hard.";
    const parts = wordDiff(oldT, newT);
    expect(parts.filter((p) => p.type !== "added").map((p) => p.text).join("")).toBe(oldT);
    expect(parts.filter((p) => p.type !== "removed").map((p) => p.text).join("")).toBe(newT);
  });

  it("returns a single same part for identical text", () => {
    expect(wordDiff("same", "same")).toEqual([{ type: "same", text: "same" }]);
  });
});
