import { describe, it, expect } from "vitest";
import { boxesOverlap, labelExtension, measureLabelPose, placeLabels, readableAngle } from "../src";

const H = Math.PI / 2;

describe("orientation des étiquettes", () => {
  it("un trait vertical a une étiquette verticale lue de bas en haut, quel que soit son sens de tracé", () => {
    expect(measureLabelPose("distance", [{ x: 10, y: 0 }, { x: 10, y: 100 }]).angle).toBeCloseTo(-H);
    expect(measureLabelPose("distance", [{ x: 10, y: 100 }, { x: 10, y: 0 }]).angle).toBeCloseTo(-H);
  });
  it("un trait horizontal tracé de droite à gauche n'est pas écrit à l'envers", () => {
    expect(measureLabelPose("distance", [{ x: 100, y: 0 }, { x: 0, y: 0 }]).angle).toBeCloseTo(0);
    expect(Math.abs(readableAngle(Math.PI * 0.75))).toBeLessThan(H);
  });
  it("une longueur cumulée porte son étiquette sur son plus long segment", () => {
    const p = measureLabelPose("polyligne", [{ x: 0, y: 0 }, { x: 0, y: 200 }, { x: 20, y: 200 }]);
    expect(p).toMatchObject({ x: 0, y: 100, slide: 100 });
    expect(p.angle).toBeCloseTo(-H);
  });
  it("une surface garde une étiquette horizontale au centre", () => {
    expect(measureLabelPose("surface", [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }])).toMatchObject({ x: 5, y: 5, angle: 0 });
  });
});

describe("placeLabels", () => {
  it("traits courts et très serrés : l'étiquette glisse dans le prolongement de son trait, sans le quitter", () => {
    // deux traits de 87 px, à 19 px l'un de l'autre, étiquettes de 170 × 28 px
    const a = { ...measureLabelPose("distance", [{ x: 1141, y: 560 }, { x: 1141, y: 647 }]), w: 170, h: 28 };
    const b = { ...measureLabelPose("distance", [{ x: 1160, y: 560 }, { x: 1160, y: 647 }]), w: 170, h: 28 };
    const [, pb] = placeLabels([a, b], 3);
    expect(pb.moved).toBe(false);
    expect(pb.x).toBeCloseTo(1160);
    const ext = labelExtension(b, pb, 170);
    expect(ext).not.toBeNull();
    expect(ext![0].x).toBeCloseTo(1160);
    expect(ext![1].x).toBeCloseTo(1160);
  });
  it("deux traits verticaux proches (cas de la capture) : chaque étiquette reste sur son trait, sans chevauchement", () => {
    // deux traits de 95 cm écartés de 25 px ; étiquettes de 120 × 16 px
    const a = { ...measureLabelPose("distance", [{ x: 100, y: 0 }, { x: 100, y: 300 }]), w: 120, h: 16 };
    const b = { ...measureLabelPose("distance", [{ x: 125, y: 0 }, { x: 125, y: 300 }]), w: 120, h: 16 };
    const [pa, pb] = placeLabels([a, b], 2);
    expect(pa).toMatchObject({ x: 100, y: 150, moved: false });
    expect(pb).toMatchObject({ x: 125, y: 150, moved: false });
    expect(boxesOverlap({ ...pa, w: 120, h: 16 }, { ...pb, w: 120, h: 16 })).toBe(false);
  });
  it("traits verticaux encore plus serrés : la seconde étiquette glisse le long de son trait", () => {
    const a = { ...measureLabelPose("distance", [{ x: 100, y: 0 }, { x: 100, y: 400 }]), w: 120, h: 16 };
    const b = { ...measureLabelPose("distance", [{ x: 108, y: 0 }, { x: 108, y: 400 }]), w: 120, h: 16 };
    const [pa, pb] = placeLabels([a, b], 2);
    expect(pb.x).toBeCloseTo(108);
    expect(pb.moved).toBe(false);
    expect(Math.abs(pb.y - pa.y)).toBeGreaterThanOrEqual(120);
    expect(pb.y).toBeGreaterThanOrEqual(60);
    expect(pb.y).toBeLessThanOrEqual(340);
  });
  it("laisse en place les étiquettes qui ne se chevauchent pas", () => {
    const r = placeLabels([{ x: 0, y: 0, w: 50, h: 10, angle: 0, slide: 0 }, { x: 100, y: 0, w: 50, h: 10, angle: 0, slide: 0 }]);
    expect(r.map((p) => p.moved)).toEqual([false, false]);
  });
  it("sans place sur le trait, l'étiquette est écartée et signalée", () => {
    const r = placeLabels(Array.from({ length: 3 }, () => ({ x: 0, y: 0, w: 80, h: 10, angle: 0, slide: 0 })), 2);
    expect(r[1].moved && r[2].moved).toBe(true);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(boxesOverlap({ ...r[i], w: 80, h: 10 }, { ...r[j], w: 80, h: 10 })).toBe(false);
  });
});
