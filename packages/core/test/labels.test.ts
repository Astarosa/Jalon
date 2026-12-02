import { describe, it, expect } from "vitest";
import { placeLabels } from "../src";

describe("placeLabels", () => {
  it("laisse en place les étiquettes qui ne se chevauchent pas", () => {
    const r = placeLabels([{ x: 0, y: 0, w: 50, h: 10 }, { x: 100, y: 0, w: 50, h: 10 }]);
    expect(r).toEqual([{ x: 0, y: 0, moved: false }, { x: 100, y: 0, moved: false }]);
  });
  it("empile verticalement deux étiquettes de traits proches", () => {
    const r = placeLabels([{ x: 0, y: 0, w: 120, h: 14 }, { x: 20, y: 2, w: 120, h: 14 }], 2);
    expect(r[0]).toEqual({ x: 0, y: 0, moved: false });
    expect(r[1].moved).toBe(true);
    expect(r[1].x).toBe(20);
    expect(Math.abs(r[1].y - r[0].y)).toBeGreaterThanOrEqual(14 + 2);
  });
  it("aucun chevauchement pour une pile de cinq étiquettes au même endroit", () => {
    const r = placeLabels(Array.from({ length: 5 }, () => ({ x: 0, y: 0, w: 80, h: 10 })), 2);
    const ys = r.map((p) => p.y).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(12);
  });
});
