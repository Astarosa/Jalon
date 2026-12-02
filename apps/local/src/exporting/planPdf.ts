/** Export PDF d'un plan annoté (bouton « Exporter en PDF » de l'écran du plan). */
import {
  STATUTS, formatLength, formatDateFr, ratioFromMpp, safeFileName, todayIso, calibrationAt,
  type Plan, type PlanVersion, type Statut, type Ticket,
} from "@chantier/core";
import type { Calibration } from "../data/repo";
import { fetchBytes, platform, writeReport } from "../platform";
import { openPdfBySha } from "../pdf/pdf";
import { loadVersionMeasures, measureLabel, measureValue } from "../reports/measures";
import { buildAnnotatedPdf } from "./annotatePdf";

const TYPE_LABEL: Record<string, string> = { distance: "Distance", polyligne: "Longueur", surface: "Surface" };

export interface PlanExportInput {
  project: string;
  plan: Plan;
  version: PlanVersion;
  cals: Calibration[];
  /** Mesures affichées (false si masquées à l'écran) */
  withMeasures: boolean;
  /** Zones d'étalonnage affichées */
  withZones: boolean;
  /** Points affichés (filtres de l'écran appliqués) */
  tickets: Ticket[];
  pinColor: (t: Ticket) => string;
}

/** Construit le PDF, l'enregistre dans le dossier des rapports du chantier et renvoie son chemin. */
export async function exportAnnotatedPlan(i: PlanExportInput): Promise<string> {
  const { version: v, plan } = i;
  const src = await fetchBytes(platform.fileUrl(v.file_sha256));
  const page = await (await openPdfBySha(v.file_sha256)).getPage(v.page_index + 1);
  const vp = page.getViewport({ scale: 1 });
  const vm = await loadVersionMeasures(v, plan);
  // dessin dans l'ordre des calques, numérotation M1, M2… comme dans les rapports
  const list = i.withMeasures ? [...vm.list].sort((a, b) => a.ordre - b.ordre) : [];
  const tickets = [...i.tickets].sort((a, b) => a.numero - b.numero);
  const ticketNo = new Map(tickets.map((t) => [t.id, t.numero]));
  const pageCal = calibrationAt({ x: 0.5, y: 0.5 }, i.cals.filter((c) => !c.zone));
  const bytes = await buildAnnotatedPdf({
    src,
    pageIndex: v.page_index,
    view: { w: vp.width, h: vp.height },
    toUser: (x, y) => vp.convertToPdfPoint(x, y) as [number, number],
    measures: list.map((m) => ({ ref: m.ref, type: m.type, pts: m.pts, color: m.couleur ?? "#e8590c", label: measureLabel(m) })),
    zones: i.withZones ? i.cals.filter((c) => c.zone).map((c) => ({ rect: c.zone!, label: `${c.nom ?? "Zone"} · 1/${Math.round(ratioFromMpp(c.metres_par_point))}` })) : [],
    pins: tickets.map((t) => ({ x: t.x!, y: t.y!, numero: t.numero, color: i.pinColor(t) })),
    legend: {
      title: `${plan.nom}${plan.niveau ? ` · ${plan.niveau}` : ""} — indice ${v.indice}`,
      subtitle: [
        i.project,
        `Exporté le ${formatDateFr(new Date().toISOString(), true)}${pageCal ? ` · échelle du plan 1/${Math.round(ratioFromMpp(pageCal.metres_par_point))}` : ""}`,
        "Les valeurs sont calculées d'après l'étalonnage du plan dans Jalon.",
      ],
      tables: [
        {
          title: "Mesures",
          columns: [{ label: "Réf.", width: 7 }, { label: "Libellé", width: 30 }, { label: "Type", width: 12 }, { label: "Valeur", width: 15 }, { label: "Échelle", width: 10 }, { label: "Point", width: 7 }, { label: "Notes", width: 30 }],
          rows: [...list].sort((a, b) => Number(a.ref.slice(1)) - Number(b.ref.slice(1))).map((m) => {
            const cal = m.result.calibration;
            return [
              m.ref, m.libelle ?? "", TYPE_LABEL[m.type] ?? m.type,
              measureValue(m) + (m.type === "surface" && m.result.perimetre != null ? ` (pér. ${formatLength(m.result.perimetre)})` : ""),
              cal ? `1/${Math.round(ratioFromMpp(cal.metres_par_point))}` : "—",
              m.ticket_id && ticketNo.has(m.ticket_id) ? `#${ticketNo.get(m.ticket_id)}` : "",
              m.notes ?? "",
            ];
          }),
        },
        {
          title: "Points",
          columns: [{ label: "N°", width: 7 }, { label: "Titre", width: 45 }, { label: "Localisation", width: 25 }, { label: "Statut", width: 18 }],
          rows: tickets.map((t) => [`#${t.numero}`, t.titre, t.localisation ?? "", STATUTS[t.statut as Statut]?.label ?? t.statut]),
        },
      ],
    },
  });
  const name = `${safeFileName(`Plan_${plan.nom}${plan.niveau ? `_${plan.niveau}` : ""}_ind${v.indice}_${todayIso()}`)}.pdf`;
  return writeReport(safeFileName(i.project || "chantier"), name, bytes);
}
