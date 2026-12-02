/**
 * Construction d'un PDF de plan annoté : la page d'origine est reprise telle quelle (vectorielle),
 * les mesures, zones et points sont dessinés par-dessus, puis une page de légende est ajoutée.
 *
 * Module indépendant de l'application (aucun accès aux données) pour pouvoir être testé seul.
 * Les coordonnées reçues sont relatives (0..1) à la page telle qu'affichée (rotation comprise) ;
 * `toUser` les convertit dans le repère PDF de la page d'origine.
 */
import {
  PDFDocument, StandardFonts, degrees, popGraphicsState, pushGraphicsState, rgb,
  type Color, type PDFFont, type PDFPage,
} from "pdf-lib";
import { labelExtension, measureLabelPose, placeLabels, type Pt, type Rect } from "@chantier/core";

export interface AnnMeasure {
  ref: string;
  type: string;
  pts: Pt[];
  color: string;
  /** Étiquette dessinée sur le plan */
  label: string;
}
export interface AnnZone { rect: Rect; label: string }
export interface AnnPin { x: number; y: number; numero: number; color: string }
export interface LegendTable { title: string; columns: { label: string; width: number }[]; rows: string[][] }

export interface AnnotateInput {
  src: Uint8Array;
  pageIndex: number;
  /** Taille de la page affichée (points) */
  view: { w: number; h: number };
  /** Point affiché (en points, origine en haut à gauche) → repère PDF de la page d'origine */
  toUser: (x: number, y: number) => [number, number];
  measures: AnnMeasure[];
  zones: AnnZone[];
  pins: AnnPin[];
  legend: { title: string; subtitle: string[]; tables: LegendTable[] };
}

const hex = (c: string): Color => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  const n = m ? parseInt(m[1], 16) : 0xe8590c;
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};
const INK = rgb(0.09, 0.125, 0.165);
const WHITE = rgb(1, 1, 1);
const ZONE = hex("#1e5aa8");

/** Les polices standard ne couvrent que le jeu WinAnsi : on remplace le reste. */
function ansi(font: PDFFont) {
  const ok = new Map<string, boolean>();
  return (s: string) =>
    [...s.replace(/[   ]/g, " ").replace(/[−]/g, "-")]
      .map((ch) => {
        if (!ok.has(ch)) {
          try {
            font.encodeText(ch);
            ok.set(ch, true);
          } catch {
            ok.set(ch, false);
          }
        }
        return ok.get(ch) ? ch : "?";
      })
      .join("");
}

export async function buildAnnotatedPdf(i: AnnotateInput): Promise<Uint8Array> {
  const src = await PDFDocument.load(i.src, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(src, [i.pageIndex]);
  out.addPage(page);
  // le contenu d'origine est isolé (q … Q) pour qu'un état graphique laissé ouvert n'affecte pas nos tracés
  page.node.normalize();
  page.node.wrapContentStreams(
    out.context.register(out.context.contentStream([pushGraphicsState()])),
    out.context.register(out.context.contentStream([popGraphicsState()])),
  );
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const txt = ansi(font), txtB = ansi(bold);

  const { w: W, h: H } = i.view;
  const P = (x: number, y: number) => i.toUser(x, y);
  const rel = (p: Pt): [number, number] => [p.x * W, p.y * H];
  // orientation du texte : axe horizontal de la page affichée, dans le repère PDF
  const [ax, ay] = P(0, 0), [bx, by] = P(1, 0);
  const angle = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
  // unité graphique : 1 sur un A2, plus petite sur A3/A4, plus grande sur A0
  const u = Math.min(2, Math.max(0.6, Math.max(W, H) / 1684));

  /** Tracé en coordonnées affichées (points) — via un chemin SVG dans le repère PDF. */
  const path = (pts: [number, number][], closed: boolean) =>
    pts.map(([x, y], k) => {
      const [ux, uy] = P(x, y);
      return `${k ? "L" : "M"}${ux.toFixed(2)} ${(-uy).toFixed(2)}`;
    }).join(" ") + (closed ? " Z" : "");
  const shape = (pts: [number, number][], closed: boolean, o: { stroke?: Color; width?: number; fill?: Color; fillOpacity?: number; dash?: number[] }) =>
    page.drawSvgPath(path(pts, closed), {
      x: 0, y: 0, borderColor: o.stroke, borderWidth: o.stroke ? o.width ?? 1 : 0, color: o.fill, opacity: o.fillOpacity,
      borderDashArray: o.dash, borderLineCap: 1 as never,
    });
  const box = (cx: number, cy: number, w: number, h: number, fill: Color, opacity = 1) =>
    shape([[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]], true, { fill, fillOpacity: opacity });
  /** Texte centré sur (cx, cy) affichés. */
  const text = (s: string, cx: number, cy: number, size: number, color: Color, f: PDFFont = font) => {
    const tw = f.widthOfTextAtSize(s, size);
    const [ux, uy] = P(cx - tw / 2, cy + size * 0.35);
    page.drawText(s, { x: ux, y: uy, size, font: f, color, rotate: degrees(angle) });
  };
  const dot = (x: number, y: number, r: number, fill: Color, stroke: Color, width: number) => {
    const [ux, uy] = P(x, y);
    page.drawCircle({ x: ux, y: uy, size: r, color: fill, borderColor: stroke, borderWidth: width });
  };

  // ------------------------------------------------------------ zones
  for (const z of i.zones) {
    const x0 = Math.min(z.rect.x0, z.rect.x1) * W, x1 = Math.max(z.rect.x0, z.rect.x1) * W;
    const y0 = Math.min(z.rect.y0, z.rect.y1) * H, y1 = Math.max(z.rect.y0, z.rect.y1) * H;
    shape([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], true, { stroke: ZONE, width: 1.2 * u, dash: [6 * u, 4 * u] });
    const s = txtB(z.label), size = 8 * u, tw = bold.widthOfTextAtSize(s, size), pad = 3 * u;
    box(x0 + tw / 2 + pad, y0 + size / 2 + pad, tw + pad * 2, size + pad * 2, ZONE, 0.92);
    text(s, x0 + tw / 2 + pad, y0 + size / 2 + pad, size, WHITE, bold);
  }

  // ---------------------------------------------------------- mesures
  for (const m of i.measures) {
    if (m.pts.length < 2) continue;
    const c = hex(m.color);
    const pts = m.pts.map(rel);
    if (m.type === "surface") shape(pts, true, { fill: c, fillOpacity: 0.16 });
    shape(pts, m.type === "surface", { stroke: c, width: 1.6 * u });
    if (m.type !== "surface") for (const [x, y] of [pts[0], pts[pts.length - 1]]) dot(x, y, 2.2 * u, WHITE, c, 1.2 * u);
  }

  // ----------------------------------------------------------- points
  for (const p of i.pins) {
    const [x, y] = [p.x * W, p.y * H];
    dot(x, y, 7 * u, hex(p.color), WHITE, 1.4 * u);
    text(String(p.numero), x, y, 7 * u, WHITE, bold);
  }

  // ---------------------- étiquettes des mesures : sur leur trait, dans son axe, sans chevauchement
  const size = 8 * u, pad = 3 * u, th = size + pad * 2;
  const labels = i.measures.filter((m) => m.pts.length >= 2).map((m) => {
    const s = txt(m.label);
    return { m, s, ...measureLabelPose(m.type, m.pts.map((p) => ({ x: p.x * W, y: p.y * H }))), w: font.widthOfTextAtSize(s, size) + pad * 2, h: th };
  });
  const placed = placeLabels(labels, 1.5 * u);
  labels.forEach((l, k) => {
    const p = placed[k];
    if (p.moved) shape([[l.x, l.y], [p.x, p.y]], false, { stroke: hex(l.m.color), width: 0.9 * u });
    const ext = labelExtension(l, p, l.w);
    if (ext) shape([[ext[0].x, ext[0].y], [ext[1].x, ext[1].y]], false, { stroke: hex(l.m.color), width: 0.9 * u, dash: [2.5 * u, 2 * u] });
  });
  labels.forEach((l, k) => {
    const p = placed[k];
    const c = Math.cos(p.angle), sn = Math.sin(p.angle);
    /** point du repère de l'étiquette (u le long du texte, v vers le bas du texte) → page affichée */
    const at = (du: number, dv: number): [number, number] => [p.x + du * c - dv * sn, p.y + du * sn + dv * c];
    const rect = (u0: number, v0: number, u1: number, v1: number): [number, number][] => [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
    shape(rect(-l.w / 2, -l.h / 2, l.w / 2, l.h / 2), true, { fill: INK, fillOpacity: 0.9 });
    shape(rect(-l.w / 2 + 1.5 * u, l.h / 2 - 1.5 * u, l.w / 2 - 1.5 * u, l.h / 2), true, { fill: hex(l.m.color) });
    const tw = font.widthOfTextAtSize(l.s, size);
    const [ux, uy] = P(...at(-tw / 2, size * 0.35));
    // angle d'écriture dans le repère PDF (y vers le haut) : orientation de la page moins celle de l'étiquette
    page.drawText(l.s, { x: ux, y: uy, size, font, color: WHITE, rotate: degrees(angle - (p.angle * 180) / Math.PI) });
  });

  // ------------------------------------------------------ légende (A4)
  addLegend(out, font, bold, txt, txtB, i.legend);
  return out.save();
}

function addLegend(
  doc: PDFDocument, font: PDFFont, bold: PDFFont, txt: (s: string) => string, txtB: (s: string) => string,
  lg: AnnotateInput["legend"],
) {
  const PW = 595.28, PH = 841.89, M = 40, LINE = 13;
  let page: PDFPage = doc.addPage([PW, PH]);
  let y = PH - M;
  const fit = (s: string, f: PDFFont, size: number, w: number) => {
    if (f.widthOfTextAtSize(s, size) <= w) return s;
    while (s.length > 1 && f.widthOfTextAtSize(s + "…", size) > w) s = s.slice(0, -1);
    return s + "…";
  };
  const newPage = () => {
    page = doc.addPage([PW, PH]);
    y = PH - M;
  };
  page.drawText(txtB(lg.title), { x: M, y: y - 14, size: 15, font: bold, color: INK });
  y -= 24;
  for (const l of lg.subtitle) {
    page.drawText(fit(txt(l), font, 9.5, PW - 2 * M), { x: M, y: y - 10, size: 9.5, font, color: rgb(0.35, 0.38, 0.42) });
    y -= LINE;
  }
  y -= 8;
  for (const t of lg.tables) {
    if (!t.rows.length) continue;
    const total = t.columns.reduce((a, c) => a + c.width, 0);
    const widths = t.columns.map((c) => (c.width / total) * (PW - 2 * M));
    const header = () => {
      page.drawRectangle({ x: M, y: y - LINE - 3, width: PW - 2 * M, height: LINE + 3, color: rgb(0.93, 0.92, 0.9) });
      let x = M + 4;
      t.columns.forEach((c, k) => {
        page.drawText(fit(txtB(c.label), bold, 8.5, widths[k] - 8), { x, y: y - LINE + 1, size: 8.5, font: bold, color: INK });
        x += widths[k];
      });
      y -= LINE + 5;
    };
    if (y < M + 60) newPage();
    page.drawText(txtB(t.title), { x: M, y: y - 12, size: 11.5, font: bold, color: INK });
    y -= 20;
    header();
    for (const r of t.rows) {
      if (y < M + LINE) {
        newPage();
        header();
      }
      let x = M + 4;
      r.forEach((cell, k) => {
        page.drawText(fit(txt(cell), font, 8.5, widths[k] - 8), { x, y: y - LINE + 3, size: 8.5, font, color: INK });
        x += widths[k];
      });
      page.drawLine({ start: { x: M, y: y - LINE }, end: { x: PW - M, y: y - LINE }, thickness: 0.4, color: rgb(0.85, 0.84, 0.82) });
      y -= LINE;
    }
    y -= 14;
  }
}
