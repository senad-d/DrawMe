import { describe, it, expect } from "vitest";
import { searchShapes } from "../src/shapesearch";

describe("searchShapes (over the bundled shape index)", () => {
  it("returns official styles for a plain keyword (matches upstream ranking)", () => {
    const r = searchShapes("rectangle", 5);
    expect(r).toHaveLength(5);
    // every hit is a real 'rectangle' shape with a non-empty official style
    for (const m of r) {
      expect(m.title.toLowerCase()).toContain("rectangle");
      expect(m.style.length).toBeGreaterThan(0);
    }
    // parity with scripts/shapesearch.py (verified): the alphabetical head of the tied group
    expect(r.map((m) => m.title)).toEqual([
      "Cloud Rectangle",
      "Corner Rounded Rectangle",
      "Diagonal Rounded Rectangle",
      "Diagonal Snip Rectangle",
      "Double Rectangle",
    ]);
  });

  it("ranks the exact alphanumeric EC2 title first", () => {
    expect(searchShapes("ec2", 1)).toMatchObject([
      { title: "EC2", style: expect.stringMatching(/(?:^|;)(?:shape=mxgraph\.aws3\.ec2|resIcon=mxgraph\.aws4\.ec2);/) },
    ]);
  });

  it("prefers a full alphanumeric title over an earlier title containing the same term", () => {
    expect(searchShapes("s3", 1)[0]?.title).toBe("S3");
  });

  it("ranks the same AWS Lambda shapes for camel-case and spaced queries", () => {
    const spaced = searchShapes("aws lambda", 5);
    expect(spaced[0]?.title.toLowerCase()).toContain("lambda");
    expect(searchShapes("awsLambda", 5)).toEqual(spaced);
  });

  it("keeps alphanumeric library tags intact in multi-term queries", () => {
    const spaced = searchShapes("aws4 lambda", 1);
    expect(spaced[0]?.style).toContain("resIcon=mxgraph.aws4.lambda;");
    expect(searchShapes("aws4Lambda", 1)).toEqual(spaced);
  });

  it("finds a UML actor shape", () => {
    const r = searchShapes("uml actor", 5);
    expect(r.some((m) => m.title.toLowerCase().includes("actor") || m.style.toLowerCase().includes("actor"))).toBe(true);
  });

  it.each([-1, 1.5])("rejects an invalid result limit of %s", (limit) => {
    expect(() => searchShapes("aws", limit)).toThrow();
  });

  it("respects zero and positive result limits", () => {
    expect(searchShapes("aws", 0)).toEqual([]);
    expect(searchShapes("aws", 3)).toHaveLength(3);
  });

  it("returns nothing for gibberish", () => {
    expect(searchShapes("zzzqqwx-not-a-shape")).toEqual([]);
  });
});
