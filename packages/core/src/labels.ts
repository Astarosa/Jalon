/**
 * Étiquettes des mesures sur les plans (rapports, export PDF).
 *
 * Comme une cote de dessin, l'étiquette d'un trait est posée sur son trait et orientée dans son axe :
 * un trait vertical a une étiquette verticale (lue de bas en haut). Deux traits parallèles proches gardent
 * ainsi chacun leur étiquette, sur leur propre trait. Si deux étiquettes se chevauchent encore
 * (traits très proches ou alignés), la seconde glisse le long de son trait (ou dans son prolongement s'il
 * est plus court que l'étiquette) ; en dernier recours seulement,
 * elle est écartée de son trait (et reliée à lui par un trait de rappel).
 * L'étiquette d'une surface reste horizontale, au centre de la surface.
 *
 * Toutes les coordonnées sont en pixels (ou points) de l'image, axe y vers le bas, angles en radians.
 */

type P = { x: number; y: number };

export interface LabelPose {
  /** Centre souhaité */
  x: number;
  y: number;
  /** Orientation du texte (0 = horizontal ; -π/2 = vertical, lu de bas en haut) */
  angle: number;
  /** Demi-longueur du segment porteur : l'étiquette peut glisser de ± cette valeur dans son axe */
  slide: number;
}

/** Ramène un angle de trait dans [-π/2, π/2[ pour que le texte ne soit jamais à l'envers. */
export function readableAngle(a: number): number {
  let r = Math.atan2(Math.sin(a), Math.cos(a));
  if (r >= Math.PI / 2 - 1e-9) r -= Math.PI;
  if (r < -Math.PI / 2 - 1e-9) r += Math.PI;
  return r;
}

/**
 * Position et orientation de l'étiquette d'une mesure, à partir de ses sommets en pixels :
 * milieu du segment central (le plus long des deux segments centraux pour une longueur cumulée), dans son axe.
 */
export function measureLabelPose(type: string, px: P[]): LabelPose {
  if (type === "surface" || px.length < 2) {
    return { x: px.reduce((a, p) => a + p.x, 0) / px.length, y: px.reduce((a, p) => a + p.y, 0) / px.length, angle: 0, slide: 0 };
  }
  // segment porteur : le plus long, pour que l'étiquette ait la place de glisser
  let k = 0, best = -1;
  for (let i = 0; i < px.length - 1; i++) {
    const l = Math.hypot(px[i + 1].x - px[i].x, px[i + 1].y - px[i].y);
    if (l > best) (best = l), (k = i);
  }
  const a = px[k], b = px[k + 1];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, angle: readableAngle(Math.atan2(b.y - a.y, b.x - a.x)), slide: best / 2 };
}

export interface LabelBox extends LabelPose {
  /** Longueur (dans l'axe du texte) et épaisseur de l'étiquette */
  w: number;
  h: number;
}
export interface PlacedLabel {
  x: number;
  y: number;
  angle: number;
  /** Vrai si l'étiquette a dû quitter son trait (tracer un trait de rappel) */
  moved: boolean;
  /** Décalage le long du trait par rapport à l'ancrage */
  along: number;
}

/**
 * Ligne d'attache pointillée (comme une ligne d'attache de cote) quand l'étiquette, glissée dans le
 * prolongement de son trait, ne le touche plus : de l'extrémité du trait au bord de l'étiquette. Sinon null.
 */
export function labelExtension(pose: LabelPose, placed: PlacedLabel, w: number): [{ x: number; y: number }, { x: number; y: number }] | null {
  const d = Math.abs(placed.along);
  if (placed.moved || d - w / 2 <= pose.slide) return null;
  const sg = Math.sign(placed.along), c = Math.cos(pose.angle), s = Math.sin(pose.angle);
  return [
    { x: pose.x + sg * pose.slide * c, y: pose.y + sg * pose.slide * s },
    { x: pose.x + sg * (d - w / 2) * c, y: pose.y + sg * (d - w / 2) * s },
  ];
}

/** Coins d'un rectangle orienté. */
function corners(b: { x: number; y: number; w: number; h: number; angle: number }): P[] {
  const c = Math.cos(b.angle), s = Math.sin(b.angle), hw = b.w / 2, hh = b.h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([u, v]) => ({ x: b.x + u * c - v * s, y: b.y + u * s + v * c }));
}

/** Chevauchement de deux rectangles orientés (axes séparateurs), marge `gap` comprise. */
export function boxesOverlap(
  a: { x: number; y: number; w: number; h: number; angle: number },
  b: { x: number; y: number; w: number; h: number; angle: number },
  gap = 0,
): boolean {
  const A = corners({ ...a, w: a.w + gap, h: a.h + gap }), B = corners({ ...b, w: b.w + gap, h: b.h + gap });
  for (const ang of [a.angle, a.angle + Math.PI / 2, b.angle, b.angle + Math.PI / 2]) {
    const ax = Math.cos(ang), ay = Math.sin(ang);
    const pa = A.map((p) => p.x * ax + p.y * ay), pb = B.map((p) => p.x * ax + p.y * ay);
    if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
  }
  return true;
}

/**
 * Place les étiquettes dans l'ordre donné, chacune sans chevaucher les précédentes :
 * 1. à son ancrage ; 2. en glissant le long de son trait (dans les limites du segment) ;
 * 3. en dernier recours, écartée perpendiculairement à son axe.
 */
export function placeLabels(items: LabelBox[], gap = 2, maxSteps = 12): PlacedLabel[] {
  const placed: { x: number; y: number; w: number; h: number; angle: number }[] = [];
  return items.map((it) => {
    const c = Math.cos(it.angle), s = Math.sin(it.angle);
    const free = (x: number, y: number) => !placed.some((p) => boxesOverlap({ x, y, w: it.w, h: it.h, angle: it.angle }, p, gap));
    const order = (n: number) => Array.from({ length: n * 2 + 1 }, (_, k) => (k === 0 ? 0 : k % 2 ? Math.ceil(k / 2) : -k / 2));
    let res: PlacedLabel | null = null;
    // 1-2. le long du trait
    const step = Math.max(it.h, Math.min(it.w, 4 * it.h)) / 2 + gap;
    // dans les limites du segment ; pour un trait plus court que son étiquette, jusqu'à une longueur
    // d'étiquette dans son prolongement (l'étiquette reste alignée sur son trait)
    const room = it.slide > 0 ? Math.max(it.slide - it.w / 2, (it.w + gap) * 1.25) : 0;
    for (const n of order(Math.max(0, Math.floor(room / step)))) {
      const x = it.x + n * step * c, y = it.y + n * step * s;
      if (free(x, y)) {
        res = { x, y, angle: it.angle, moved: false, along: n * step };
        break;
      }
    }
    // 3. perpendiculairement
    if (!res) {
      const pstep = it.h + gap;
      for (const n of order(maxSteps).slice(1)) {
        const x = it.x - n * pstep * s, y = it.y + n * pstep * c;
        if (free(x, y)) {
          res = { x, y, angle: it.angle, moved: true, along: 0 };
          break;
        }
      }
    }
    res ??= { x: it.x, y: it.y, angle: it.angle, moved: false, along: 0 };
    placed.push({ x: res.x, y: res.y, w: it.w, h: it.h, angle: it.angle });
    return res;
  });
}
