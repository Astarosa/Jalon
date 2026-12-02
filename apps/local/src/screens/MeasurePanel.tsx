import { useEffect, useState } from "react";
import { formatArea, formatLength, measure, ratioFromMpp, type Dims, type MeasureType, type Ticket } from "@chantier/core";
import { ColorPicker, Field, Icon, useUi } from "@chantier/ui";
import { deleteMeasurement, saveMeasurement, type Calibration, type MeasurementP } from "../data/repo";

const COLORS = ["#e8590c", "#1e5aa8", "#2e9a5b", "#9333ea", "#c73a3a", "#17202a"];
const TYPES: Record<string, string> = { distance: "Distance", polyligne: "Longueur cumulée", surface: "Surface" };

export function MeasurePanel({ id, measures, dims, cals, tickets, onClose, onExtend }: {
  id: string; measures: MeasurementP[]; dims: Dims; cals: Calibration[]; tickets: Ticket[]; onClose: () => void;
  /** Prolonger la longueur cumulée depuis sa fin (false) ou son début (true) */
  onExtend?: (atStart: boolean) => void;
}) {
  const m = measures.find((x) => x.id === id);
  const [libelle, setLibelle] = useState(m?.libelle ?? "");
  const [notes, setNotes] = useState(m?.notes ?? "");
  const ui = useUi();
  useEffect(() => {
    setLibelle(m?.libelle ?? "");
    setNotes(m?.notes ?? "");
  }, [m?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!m) return null;
  const r = measure(m.type as MeasureType, m.pts, dims, cals);
  const upd = (patch: Partial<MeasurementP>) => saveMeasurement({ ...m, ...patch, pts: patch.pts ?? m.pts });
  const cal = r.calibration as Calibration | undefined;

  return (
    <>
      <div className="panel-head">
        <Icon name={m.type === "surface" ? "area" : m.type === "polyligne" ? "polyline" : "ruler"} />
        <b className="grow">{TYPES[m.type]}</b>
        <button className="btn ghost icon sm" onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="panel-body">
        <div className="card card-pad" style={{ textAlign: "center" }}>
          <div className="mono" style={{ fontSize: 28 }}>{m.type === "surface" ? formatArea(r.valeur) : formatLength(r.valeur)}</div>
          {m.type === "surface" && <div className="muted mono">périmètre {formatLength(r.perimetre)}</div>}
          <div className="small muted" style={{ marginTop: 6 }}>
            {cal ? <>Échelle : {cal.zone ? `zone « ${cal.nom} »` : "page"} · 1/{Math.round(ratioFromMpp(cal.metres_par_point))}</> : "Aucun étalonnage à cet endroit"}
          </div>
        </div>
        {m.type === "polyligne" && onExtend && (
          <div className="field">
            <span>Prolonger cette longueur</span>
            <div className="row" style={{ gap: 6 }}>
              <button className="btn sm grow" onClick={() => onExtend(false)} title="Ajoute des points après le dernier sommet"><Icon name="polyline" size={14} />Depuis la fin</button>
              <button className="btn sm grow" onClick={() => onExtend(true)} title="Ajoute des points avant le premier sommet"><Icon name="polyline" size={14} />Depuis le début</button>
            </div>
          </div>
        )}
        {r.zonesMelangees && <div className="callout warn">Les points de cette mesure sont dans des zones d'échelles différentes : la valeur utilise l'échelle du premier point.</div>}
        <Field label="Libellé"><input className="input" value={libelle} placeholder="ex. Fissure façade nord" onChange={(e) => setLibelle(e.target.value)} onBlur={() => libelle !== (m.libelle ?? "") && upd({ libelle: libelle || null })} /></Field>
        <div className="field">
          <span>Couleur</span>
          <ColorPicker value={m.couleur ?? "#e8590c"} presets={COLORS} onChange={(c) => upd({ couleur: c })} />
        </div>
        <Field label="Rattacher à un point" hint="reprise dans les rapports">
          <select className="select" value={m.ticket_id ?? ""} onChange={(e) => upd({ ticket_id: e.target.value || null })}>
            <option value="">—</option>
            {tickets.map((t) => <option key={t.id} value={t.id}>#{t.numero} {t.titre}</option>)}
          </select>
        </Field>
        <Field label="Notes" hint="reprises dans les rapports">
          <textarea className="textarea" rows={4} value={notes} placeholder="ex. Carrelage à reprendre, prévoir 10 % de chutes"
            onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (m.notes ?? "") && upd({ notes: notes || null })} />
        </Field>
        <div className="small muted">{m.pts.length} sommet(s). Les valeurs sont recalculées si l'étalonnage change.</div>
        <div className="row end">
          <button className="btn danger" onClick={async () => { if (await ui.confirm("Supprimer cette mesure ?", { danger: true, ok: "Supprimer" })) { await deleteMeasurement(m.id); onClose(); } }}><Icon name="trash" />Supprimer</button>
        </div>
      </div>
    </>
  );
}
