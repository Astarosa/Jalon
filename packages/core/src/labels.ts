/**
 * Placement d'étiquettes sans chevauchement (rapports, export PDF du plan).
 * Chaque étiquette est un rectangle centré sur son point d'ancrage. Si elle chevauche une étiquette
 * déjà placée, on la décale verticalement (au-dessus, puis en dessous, de plus en plus loin) :
 * les étiquettes de traits proches se retrouvent empilées les unes sous les autres.
 */
/** Point d'ancrage de l'étiquette d'une mesure : milieu du segment central, ou centre de la surface. */
export function measureLabelAnchor(type: string, pts: { x: number; y: number }[]): { x: number; y: number } {
  if (type === "surface" || pts.length < 2) return { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
  const mid = Math.floor((pts.length - 1) / 2);
  return { x: (pts[mid].x + pts[mid + 1].x) / 2, y: (pts[mid].y + pts[mid + 1].y) / 2 };
}

export interface LabelBox {
  /** Point d'ancrage (centre souhaité) */
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface PlacedLabel {
  /** Centre retenu */
  x: number;
  y: number;
  /** Vrai si l'étiquette a été écartée de son ancrage (tracer un trait de rappel) */
  moved: boolean;
}

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, gap: number) =>
  Math.abs(a.x - b.x) * 2 < a.w + b.w + gap * 2 && Math.abs(a.y - b.y) * 2 < a.h + b.h + gap * 2;

export function placeLabels(items: LabelBox[], gap = 2, maxSteps = 12): PlacedLabel[] {
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  return items.map((it) => {
    const step = it.h + gap;
    let best = { x: it.x, y: it.y };
    for (let k = 0; k <= maxSteps * 2; k++) {
      // 0, -1, +1, -2, +2… (en pas d'une hauteur d'étiquette)
      const n = k === 0 ? 0 : k % 2 ? -Math.ceil(k / 2) : k / 2;
      const cand = { x: it.x, y: it.y + n * step, w: it.w, h: it.h };
      if (!placed.some((p) => overlaps(cand, p, gap))) {
        best = cand;
        break;
      }
    }
    placed.push({ ...best, w: it.w, h: it.h });
    return { x: best.x, y: best.y, moved: best.y !== it.y };
  });
}
