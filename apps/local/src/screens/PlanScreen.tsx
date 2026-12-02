import { useCallback, useEffect, useMemo, useState } from "react";
import {
  STATUTS, STATUT_LIST, STATUTS_OUVERTS, TICKET_TYPES, calibrationAt, measure, formatMeasure, formatLength, calibrateTwoPoints, distRel,
  ratioFromMpp, isEnRetard, type Pt, type Ticket, type Rect, type Statut, type SnapIndex, type MeasureType,
} from "@chantier/core";
import { Icon, PlanViewer, Progress, StatusBadge, useUi, type Tool, type ViewerMeasure, type ViewerPin, type ViewerZone, type ViewerLine } from "@chantier/ui";
import {
  createTicket, saveCalibration, getPlan, getPlanVersion, listAssignments, listCalibrations, listLots, listMeasurements, listPlans,
  listTickets, saveMeasurement, updateTicket, getProject, reorderMeasurements, deleteMeasurement, type Calibration, type MeasurementP,
} from "../data/repo";
import { exportAnnotatedPlan } from "../exporting/planPdf";
import { useData } from "../data/useData";
import { useApp } from "../nav";
import { platform } from "../platform";
import { ensureTiles, hdRenderer, snapIndexFor, type TileMeta } from "../pdf/pdf";
import { Topbar } from "../components/Topbar";
import { TicketPanel } from "./TicketPanel";
import { CalibrationPanel, type CalFlow } from "./CalibrationPanel";
import { MeasurePanel } from "./MeasurePanel";
import { MigrationPanel } from "./MigrationPanel";

type Panel = { kind: "ticket"; id: string } | { kind: "measure"; id: string } | { kind: "calib" } | { kind: "migrate" } | null;

export function PlanScreen({ projectId, planId, versionId, ticketId }: { projectId: string; planId: string; versionId: string; ticketId?: string }) {
  const { go, visitFor } = useApp();
  const ui = useUi();
  const visitId = visitFor(projectId);
  const project = useData(() => getProject(projectId), [projectId]);
  const plan = useData(() => getPlan(planId), [planId]);
  const version = useData(() => getPlanVersion(versionId), [versionId]);
  const allPlans = useData(() => listPlans(projectId), [projectId]);
  const versions = allPlans?.find((p) => p.plan.id === planId)?.versions ?? [];
  const lots = useData(() => listLots(projectId), [projectId]);
  const assignments = useData(() => listAssignments(projectId), [projectId]);
  const cals = useData(() => listCalibrations(versionId), [versionId]);
  const measures = useData(() => listMeasurements(versionId), [versionId]);

  const [meta, setMeta] = useState<TileMeta | null>(null);
  const [prep, setPrep] = useState<number | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [panel, setPanel] = useState<Panel>(ticketId ? { kind: "ticket", id: ticketId } : null);
  const [focus, setFocus] = useState<{ x: number; y: number; key: number } | null>(null);
  const [snapOn, setSnapOn] = useState(true);
  const [snapIdx, setSnapIdx] = useState<SnapIndex | null>(null);
  const [showZones, setShowZones] = useState(true);
  const [showMeasures, setShowMeasures] = useState(true);
  const [colorBy, setColorBy] = useState<"statut" | "lot">("statut");
  const [listTab, setListTab] = useState<"points" | "mesures">("points");
  const [filter, setFilter] = useState<{ statuts: Statut[]; lot: string; texte: string }>({ statuts: [], lot: "", texte: "" });
  const [calFlow, setCalFlow] = useState<CalFlow | null>(null);
  const [pickHandler, setPickHandler] = useState<((pts: Pt[]) => void) | null>(null);
  const [viewOverride, setViewOverride] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  /** Zone d'étalonnage sélectionnée sur le plan (cadre modifiable) */
  const [selZone, setSelZone] = useState<string | null>(null);
  const [extendReq, setExtendReq] = useState<{ id: string; atStart: boolean; key: number } | null>(null);
  const [dnd, setDnd] = useState<{ id: string; over?: string; after?: boolean } | null>(null);
  const [overrideMeta, setOverrideMeta] = useState<{ meta: TileMeta; w: number; h: number; snap: SnapIndex | null; sha: string; page: number } | null>(null);

  const tickets = useData(() => listTickets({ projectId, planVersionId: versionId }), [projectId, versionId]);

  // tuiles (régénérées si absentes, ex. après restauration)
  useEffect(() => {
    if (!version) return;
    let alive = true;
    ensureTiles(version.id, version.file_sha256, version.page_index, (d, t) => alive && setPrep(d / t))
      .then((m) => alive && (setMeta(m), setPrep(null)))
      .catch((e) => ui.toast(`Affichage du plan impossible : ${e}`, "error"));
    return () => {
      alive = false;
    };
  }, [version?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // vue temporaire d'un autre indice (recalage)
  useEffect(() => {
    if (!viewOverride) return setOverrideMeta(null);
    getPlanVersion(viewOverride).then(async (v) => {
      if (!v) return;
      const m = await ensureTiles(v.id, v.file_sha256, v.page_index);
      const si = await snapIndexFor(v.file_sha256, v.page_index).catch(() => null);
      setOverrideMeta({ meta: m, w: v.largeur_pt, h: v.hauteur_pt, snap: si, sha: v.file_sha256, page: v.page_index });
    });
  }, [viewOverride]);

  // accrochage
  useEffect(() => {
    if (!version || !snapOn) return;
    let alive = true;
    snapIndexFor(version.file_sha256, version.page_index).then((i) => alive && setSnapIdx(i)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [version?.id, snapOn]); // eslint-disable-line react-hooks/exhaustive-deps

  // ouverture d'un point depuis la liste
  useEffect(() => {
    if (!ticketId || !tickets) return;
    const t = tickets.find((x) => x.id === ticketId);
    if (t?.x != null && t.y != null) setFocus({ x: t.x, y: t.y, key: Date.now() });
  }, [ticketId, !!tickets]); // eslint-disable-line react-hooks/exhaustive-deps

  const dims = version ? { w: version.largeur_pt, h: version.hauteur_pt } : { w: 1, h: 1 };
  const calsList = useMemo(() => cals ?? [], [cals]);
  const lotById = useMemo(() => Object.fromEntries((lots ?? []).map((l) => [l.id, l])), [lots]);

  const filtered = useMemo(() => (tickets ?? []).filter((t) =>
    (!filter.statuts.length || filter.statuts.includes(t.statut as Statut)) &&
    (!filter.lot || t.lot_id === filter.lot) &&
    (!filter.texte || `${t.numero} ${t.titre} ${t.localisation ?? ""}`.toLowerCase().includes(filter.texte.toLowerCase()))), [tickets, filter]);

  const selTicket = panel?.kind === "ticket" ? panel.id : null;
  const selMeasure = panel?.kind === "measure" ? panel.id : null;

  const pins: ViewerPin[] = useMemo(() => filtered.filter((t) => t.x != null && t.y != null).map((t) => ({
    id: t.id, x: t.x!, y: t.y!, label: String(t.numero),
    color: colorBy === "lot" ? lotById[t.lot_id ?? ""]?.couleur ?? "#6b7480" : STATUTS[t.statut as Statut]?.couleur ?? "#666",
    selected: t.id === selTicket, title: `#${t.numero} ${t.titre}`,
  })), [filtered, colorBy, lotById, selTicket]);

  const mLabel = useCallback((m: MeasurementP) => {
    const r = measure(m.type as MeasureType, m.pts, dims, calsList);
    return `${m.libelle ? m.libelle + " : " : ""}${formatMeasure(m.type as MeasureType, r)}${r.zonesMelangees ? " ⚠" : ""}`;
  }, [dims.w, dims.h, calsList]); // eslint-disable-line react-hooks/exhaustive-deps

  const viewerMeasures: ViewerMeasure[] = useMemo(() => !showMeasures ? [] : (measures ?? []).map((m) => ({
    id: m.id, type: m.type as MeasureType, pts: m.pts, label: mLabel(m), name: m.libelle, color: m.couleur ?? undefined, selected: m.id === selMeasure,
  })), [measures, showMeasures, mLabel, selMeasure]);

  /** Liste des mesures dans l'ordre des calques, la plus haute en premier. */
  const layerList = useMemo(() => [...(measures ?? [])].reverse(), [measures]);

  const dropMeasure = async (targetId: string, after: boolean) => {
    const id = dnd?.id;
    setDnd(null);
    if (!id || id === targetId || !measures) return;
    const order = layerList.map((m) => m.id).filter((x) => x !== id);
    const at = order.indexOf(targetId) + (after ? 1 : 0);
    order.splice(at, 0, id);
    await reorderMeasurements([...order].reverse(), measures);
  };

  const onMeasureEdit = async (id: string, pts: Pt[]) => {
    const m = measures?.find((x) => x.id === id);
    if (!m) return;
    try {
      await saveMeasurement({ id, plan_version_id: m.plan_version_id, type: m.type, pts });
    } catch (e) {
      ui.toast(`Modification non enregistrée : ${e}`, "error");
      return;
    }
    setPanel({ kind: "measure", id });
    setListTab("mesures");
  };

  /** Nouveau cadre d'une zone d'étalonnage (coins ou bord glissés sur le plan). */
  const onZoneEdit = async (id: string, rect: Rect) => {
    const c = calsList.find((x) => x.id === id);
    if (!c) return;
    try {
      await saveCalibration({ id, plan_version_id: c.plan_version_id, methode: c.methode, metres_par_point: c.metres_par_point, zone: rect });
    } catch (e) {
      ui.toast(`Modification non enregistrée : ${e}`, "error");
    }
  };

  /** Prolonger une longueur cumulée depuis l'une de ses extrémités (bouton de la fiche). */
  const startExtend = (id: string, atStart: boolean) => {
    setTool("polyligne");
    setExtendReq({ id, atStart, key: Date.now() });
  };

  // Suppr : supprime la mesure sélectionnée (outil Sélection), après confirmation
  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== "Delete" || tool !== "select" || !selMeasure) return;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const m = measures?.find((x) => x.id === selMeasure);
      if (!m) return;
      e.preventDefault();
      if (await ui.confirm(<>Supprimer la mesure <b>{m.libelle || "sans libellé"}</b> ?</>, { danger: true, ok: "Supprimer" })) {
        await deleteMeasurement(m.id);
        setPanel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tool, selMeasure, measures]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportPdf = async () => {
    if (!version || !plan) return;
    setExporting(true);
    try {
      const path = await exportAnnotatedPlan({
        project: project?.nom ?? "", plan, version, cals: calsList,
        withMeasures: showMeasures,
        withZones: showZones,
        tickets: filtered.filter((t) => t.x != null && t.y != null),
        pinColor: (t: Ticket) => colorBy === "lot" ? lotById[t.lot_id ?? ""]?.couleur ?? "#6b7480" : STATUTS[t.statut as Statut]?.couleur ?? "#666",
      });
      ui.toast("Plan exporté en PDF", "ok");
      await platform.openPath(path).catch(() => {});
    } catch (e) {
      ui.toast(`Export impossible : ${e}`, "error");
    } finally {
      setExporting(false);
    }
  };

  const zones: ViewerZone[] = useMemo(() => !showZones ? [] : calsList.filter((c) => c.zone).map((c) => ({
    id: c.id, rect: c.zone as Rect, label: `${c.nom ?? "Zone"} · 1/${Math.round(ratioFromMpp(c.metres_par_point))}`,
    selected: (calFlow?.kind === "control" && calFlow.calId === c.id) || (panel?.kind === "calib" && selZone === c.id),
  })), [calsList, showZones, calFlow, panel?.kind, selZone]);

  const lines: ViewerLine[] = useMemo(() => panel?.kind !== "calib" ? [] : calsList.filter((c) => c.methode === "deux_points" && c.p1x != null).map((c) => ({
    id: c.id, a: { x: c.p1x!, y: c.p1y! }, b: { x: c.p2x!, y: c.p2y! }, label: `réf. ${formatLength(c.longueur_reelle_m)}`,
  })), [calsList, panel]);

  const mppAt = useCallback((p: Pt) => calibrationAt(p, calsList)?.metres_par_point, [calsList]);
  const snap = useMemo(() => (snapOn && snapIdx ? (p: Pt, r: number) => snapIdx.nearest(p.x, p.y, r) : null), [snapOn, snapIdx]);

  const liveLabel = useCallback((t: Tool, pts: Pt[]) => {
    if (t === "distance" || t === "polyligne" || t === "surface") {
      const r = measure(t, pts, dims, calsList);
      if (r.valeur == null) return r.calibration ? null : "Plan non étalonné";
      return formatMeasure(t, r) + (r.zonesMelangees ? " ⚠ zones" : "");
    }
    if (t === "control" && calFlow?.kind === "control" && pts.length >= 2) {
      const c = calsList.find((x) => x.id === calFlow.calId);
      return c ? formatLength(distRel(pts[0], pts[1], dims) * c.metres_par_point) : null;
    }
    if (t === "calib" && pts.length >= 2) return `${distRel(pts[0], pts[1], dims).toFixed(1)} pt`;
    return null;
  }, [dims.w, dims.h, calsList, calFlow]); // eslint-disable-line react-hooks/exhaustive-deps

  const lastDefaults = () => {
    const last = [...(tickets ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    return { lot_id: last?.lot_id ?? null, company_id: last?.company_id ?? null, type: last?.type ?? "reserve" };
  };

  const onPick = async (t: Tool, pts: Pt[]) => {
    if (t === "pin") {
      const id = await createTicket({ project_id: projectId, titre: "Nouveau point", plan_version_id: versionId, x: pts[0].x, y: pts[0].y, ...lastDefaults() }, visitId);
      setTool("select");
      setPanel({ kind: "ticket", id });
    } else if (t === "distance" || t === "polyligne" || t === "surface") {
      const id = await saveMeasurement({ plan_version_id: versionId, type: t, pts });
      setPanel({ kind: "measure", id });
      setListTab("mesures");
    } else if (t === "calib" || t === "zone" || t === "control") {
      setCalFlow((f) => (f ? { ...f, picked: pts } : f));
      setTool("select");
    } else if (t === "pick2") {
      pickHandler?.(pts);
      setTool("select");
    }
  };

  const openTicket = (id: string) => {
    setPanel({ kind: "ticket", id });
    const t = tickets?.find((x) => x.id === id);
    if (t?.x != null && t.y != null) setFocus({ x: t.x, y: t.y, key: Date.now() });
  };

  const hints: Partial<Record<Tool, React.ReactNode>> = {
    pin: <>Cliquez sur le plan pour placer un point · <kbd>Échap</kbd> annuler</>,
    distance: <>Cliquez deux points · <kbd>Échap</kbd> annuler</>,
    polyligne: <>Cliquez les sommets · double-clic ou <kbd>Entrée</kbd> pour valider · <kbd>⌫</kbd> dernier point · <kbd>Échap</kbd> annuler</>,
    surface: <>Cliquez le contour · double-clic ou <kbd>Entrée</kbd> pour fermer · <kbd>⌫</kbd> dernier point</>,
    calib: <>Cliquez les deux extrémités d'une cote connue (la plus longue possible) · loupe et accrochage actifs</>,
    control: <>Cliquez les deux extrémités d'une seconde cote connue</>,
    zone: <>Cliquez deux coins opposés du cadre de la vue à étalonner</>,
    pick2: <>Cliquez deux points de repère bien identifiables (angles de murs, axes)</>,
  };

  const versionsSorted = [...versions].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const prevVersions = versionsSorted.filter((v) => v.id !== versionId && v.created_at < (version?.created_at ?? ""));
  const pendingOnOld = useData(async () => {
    let n = 0;
    for (const v of prevVersions) n += (await listTickets({ projectId, planVersionId: v.id, statuts: STATUTS_OUVERTS })).length;
    return n;
  }, [versionId, versions.length, tickets?.length]);

  const curCal = calibrationAt({ x: 0.5, y: 0.5 }, calsList);
  const shownMeta = overrideMeta?.meta ?? meta;
  const shownDims = overrideMeta ? { w: overrideMeta.w, h: overrideMeta.h } : dims;
  const shownPvid = viewOverride ?? versionId;
  const hdRender = useMemo(() => {
    if (viewOverride) return overrideMeta ? hdRenderer(overrideMeta.sha, overrideMeta.page) : null;
    return version ? hdRenderer(version.file_sha256, version.page_index) : null;
  }, [viewOverride, overrideMeta, version?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toolBtn = (t: Tool, icon: string, label: string, accent = false) => (
    <button className={`tool-btn ${accent ? "accent" : ""} ${tool === t ? "on" : ""}`} title={label}
      onClick={(e) => { e.currentTarget.blur(); setTool(tool === t ? "select" : t); }}>
      <Icon name={icon} />{accent && <span>{label}</span>}
    </button>
  );

  return (
    <>
      <Topbar crumbs={[
        { label: "Chantiers", onClick: () => go({ view: "home" }) },
        { label: project?.nom ?? "…", onClick: () => go({ view: "project", projectId, tab: "plans" }) },
        { label: `${plan?.nom ?? "…"}${plan?.niveau ? ` · ${plan.niveau}` : ""}` },
      ]}>
        <button className={`btn ${panel?.kind === "calib" ? "on" : ""}`} onClick={() => setPanel(panel?.kind === "calib" ? null : { kind: "calib" })}>
          <Icon name="target" />Échelle et zones
        </button>
        <button className="btn" disabled={exporting || !version} onClick={exportPdf}
          title="Plan d'origine (vectoriel) avec les mesures, zones et points affichés, plus une page de légende">
          <Icon name="pdf" />{exporting ? "Export…" : "Exporter en PDF"}
        </button>
      </Topbar>
      <div className="page flush">
        <div className={`viewer ${panel ? "with-panel" : ""}`}>
          {/* ------------------------------------------------ liste */}
          <div className="viewer-list">
            <div className="head">
              <div className="btn-group" style={{ width: "100%" }}>
                <button className={`btn sm grow ${listTab === "points" ? "on" : ""}`} onClick={() => setListTab("points")}>Points ({filtered.length})</button>
                <button className={`btn sm grow ${listTab === "mesures" ? "on" : ""}`} onClick={() => setListTab("mesures")}>Mesures ({measures?.length ?? 0})</button>
              </div>
              {listTab === "points" && (
                <>
                  <input className="input" placeholder="Rechercher n°, titre, local…" value={filter.texte} onChange={(e) => setFilter({ ...filter, texte: e.target.value })} />
                  <div className="row wrap" style={{ gap: 4 }}>
                    {STATUT_LIST.map((s) => {
                      const on = filter.statuts.includes(s);
                      return (
                        <button key={s} className="badge" style={{ border: 0, cursor: "pointer", background: on ? STATUTS[s].couleur : "var(--paper-2)", color: on ? "#fff" : "var(--ink-2)" }}
                          onClick={() => setFilter({ ...filter, statuts: on ? filter.statuts.filter((x) => x !== s) : [...filter.statuts, s] })}>
                          {STATUTS[s].court}
                        </button>
                      );
                    })}
                  </div>
                  <div className="row">
                    <select className="select" value={filter.lot} onChange={(e) => setFilter({ ...filter, lot: e.target.value })}>
                      <option value="">Tous les lots</option>
                      {lots?.map((l) => <option key={l.id} value={l.id}>{l.nom}</option>)}
                    </select>
                    <select className="select" style={{ width: 150, flex: "none" }} value={colorBy} onChange={(e) => setColorBy(e.target.value as "statut" | "lot")} title="Couleur des épingles">
                      <option value="statut">Couleur : statut</option>
                      <option value="lot">Couleur : lot</option>
                    </select>
                  </div>
                </>
              )}
            </div>
            <div className="items">
              {listTab === "points" && filtered.map((t) => (
                <div key={t.id} className={`pin-row ${t.id === selTicket ? "sel" : ""}`} onClick={() => openTicket(t.id)}>
                  <span className="numero" style={{ minWidth: 34 }}>#{t.numero}</span>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="ellipsis" style={{ fontWeight: 500 }}>{t.titre}</div>
                    <div className="row small muted" style={{ gap: 6 }}>
                      <span className="lot-chip"><i style={{ background: lotById[t.lot_id ?? ""]?.couleur ?? "#ccc" }} />{lotById[t.lot_id ?? ""]?.nom ?? "Sans lot"}</span>
                      {isEnRetard(t) && <span className="badge danger">Retard</span>}
                    </div>
                  </div>
                  <span className="dot" style={{ width: 10, height: 10, borderRadius: 5, marginTop: 5, background: STATUTS[t.statut as Statut]?.couleur }} title={STATUTS[t.statut as Statut]?.label} />
                </div>
              ))}
              {listTab === "points" && tickets && !filtered.length && <div className="empty small"><div>Aucun point. Utilisez l'outil <b>Point</b> pour en placer.</div></div>}
              {listTab === "mesures" && layerList.map((m) => (
                <div key={m.id} draggable
                  className={`pin-row layer-row ${m.id === selMeasure ? "sel" : ""} ${dnd?.id === m.id ? "dragging" : ""} ${dnd?.over === m.id && dnd.id !== m.id ? (dnd.after ? "drop-after" : "drop-before") : ""}`}
                  onClick={() => setPanel({ kind: "measure", id: m.id })}
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", m.id); setDnd({ id: m.id }); }}
                  onDragOver={(e) => {
                    if (!dnd) return;
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    const after = e.clientY > r.top + r.height / 2;
                    if (dnd.over !== m.id || dnd.after !== after) setDnd({ ...dnd, over: m.id, after });
                  }}
                  onDrop={(e) => { e.preventDefault(); dropMeasure(m.id, !!dnd?.after); }}
                  onDragEnd={() => setDnd(null)}
                  title="Glisser pour changer l'ordre d'affichage (le haut de la liste est dessiné au-dessus)">
                  <span className="grip"><Icon name="grip" /></span>
                  <Icon name={m.type === "surface" ? "area" : m.type === "polyligne" ? "polyline" : "ruler"} />
                  <div className="grow"><div className="ellipsis">{m.libelle || (m.type === "surface" ? "Surface" : m.type === "polyligne" ? "Longueur" : "Distance")}</div>
                    <div className="mono small">{formatMeasure(m.type as MeasureType, measure(m.type as MeasureType, m.pts, dims, calsList))}</div></div>
                </div>
              ))}
              {listTab === "mesures" && measures && !measures.length && <div className="empty small"><div>Aucune mesure enregistrée.</div></div>}
            </div>
          </div>

          {/* ------------------------------------------------ plan */}
          <div className={`viewer-map ${tool !== "select" ? "tool" : ""}`}>
            {shownMeta && version ? (
              <PlanViewer key={shownPvid}
                dims={shownDims} tiles={shownMeta} tileUrl={(z, x, y) => platform.tileUrl(shownPvid, z, x, y, shownMeta.rev)}
                pins={viewOverride ? [] : pins} measures={viewOverride ? [] : viewerMeasures} zones={viewOverride ? [] : zones} lines={viewOverride ? [] : lines}
                tool={tool} snap={viewOverride ? (snapOn && overrideMeta?.snap ? (p: Pt, r: number) => overrideMeta.snap!.nearest(p.x, p.y, r) : null) : snap} mppAt={mppAt} liveLabel={liveLabel}
                onPick={onPick} onCancelTool={() => { setTool("select"); setCalFlow(null); }}
                onPinClick={(id) => setPanel({ kind: "ticket", id })} draggablePins
                onPinDrag={(id, p) => updateTicket(id, { x: p.x, y: p.y }, visitId)}
                onMeasureClick={(id) => { setPanel({ kind: "measure", id }); setListTab("mesures"); }}
                onMeasureEdit={viewOverride ? undefined : onMeasureEdit}
                extendRequest={extendReq}
                onZoneClick={(id) => { setSelZone(id); setPanel({ kind: "calib" }); }}
                onZoneEdit={viewOverride ? undefined : onZoneEdit}
                focus={focus} hdRender={hdRender}
              />
            ) : (
              <div className="empty" style={{ position: "absolute", inset: 0, justifyContent: "center" }}>
                <b>Préparation du plan…</b>
                <div style={{ width: 260 }}><Progress value={prep ?? 0} /></div>
              </div>
            )}
            {!viewOverride && (
              <div className="toolbar">
                {toolBtn("select", "cursor", "Sélection")}
                <div className="sep" />
                {toolBtn("pin", "pin", "Point", true)}
                <div className="sep" />
                {toolBtn("distance", "ruler", "Distance")}
                {toolBtn("polyligne", "polyline", "Longueur cumulée")}
                {toolBtn("surface", "area", "Surface")}
                <div className="sep" />
                <button className={`tool-btn ${snapOn ? "on" : ""}`} title={`Accrochage aux traits du plan${snapIdx ? ` (${snapIdx.size.toLocaleString("fr-FR")} points)` : ""}`} onClick={() => setSnapOn(!snapOn)}><Icon name="magnet" /></button>
                <button className={`tool-btn ${showZones ? "on" : ""}`} title="Afficher les zones d'étalonnage" onClick={() => setShowZones(!showZones)}><Icon name="zone" /></button>
                <button className={`tool-btn ${showMeasures ? "on" : ""}`} title="Afficher les mesures" onClick={() => setShowMeasures(!showMeasures)}><Icon name="ruler" /></button>
              </div>
            )}
            {tool !== "select" && hints[tool] && <div className="tool-hint">{hints[tool]}</div>}
            {tool === "select" && panel?.kind === "calib" && selZone && !viewOverride && (
              <div className="tool-hint">Faites glisser un coin pour redimensionner la zone · faites glisser son cadre pour la déplacer</div>
            )}
            {tool === "select" && selMeasure && !viewOverride && (
              <div className="tool-hint">Faites glisser un sommet pour l'étirer ou changer sa direction · faites glisser le tracé pour déplacer la mesure · <kbd>Suppr</kbd> supprimer</div>
            )}
            {viewOverride && <div className="tool-hint" style={{ bottom: "auto", top: 14, background: "var(--blue)" }}>Affichage de l'indice précédent pour le recalage</div>}
            <div className="version-switch">
              {versionsSorted.length > 1 && !viewOverride && (
                <select className="select" style={{ width: "auto", boxShadow: "var(--shadow)" }} value={versionId}
                  onChange={(e) => go({ view: "plan", projectId, planId, versionId: e.target.value })}>
                  {versionsSorted.map((v) => <option key={v.id} value={v.id}>Indice {v.indice}{v.courant ? " (en cours)" : ""}</option>)}
                </select>
              )}
              {!!pendingOnOld && !viewOverride && (
                <button className="btn" style={{ boxShadow: "var(--shadow)", background: "var(--accent-soft)", borderColor: "var(--accent)" }} onClick={() => setPanel({ kind: "migrate" })}>
                  <Icon name="migrate" />{pendingOnOld} point(s) ouvert(s) sur l'indice précédent
                </button>
              )}
            </div>
            {!viewOverride && (
              <div className="scale-badge">
                <button className="btn" style={{ boxShadow: "var(--shadow)" }} onClick={() => setPanel({ kind: "calib" })}>
                  {curCal ? <><span className="badge ok">1/{Math.round(ratioFromMpp(curCal.metres_par_point))}</span>{calsList.some((c) => c.zone) && <span className="small muted">+{calsList.filter((c) => c.zone).length} zone(s)</span>}</>
                    : calsList.length ? <span className="badge blue">{calsList.length} zone(s) étalonnée(s)</span> : <span className="badge warn">Non étalonné</span>}
                </button>
              </div>
            )}
          </div>

          {/* ------------------------------------------------ panneau */}
          {panel && (
            <div className="viewer-panel">
              {panel.kind === "ticket" && (
                <TicketPanel key={panel.id} ticketId={panel.id} projectId={projectId} onClose={() => setPanel(null)} dims={dims} cals={calsList}
                  onRelocate={() => ui.toast("Faites glisser l'épingle sélectionnée sur le plan pour la déplacer")} />
              )}
              {panel.kind === "measure" && (
                <MeasurePanel key={panel.id} id={panel.id} measures={measures ?? []} dims={dims} cals={calsList} tickets={tickets ?? []} onClose={() => setPanel(null)}
                  onExtend={(atStart) => startExtend(panel.id, atStart)} />
              )}
              {panel.kind === "calib" && version && (
                <CalibrationPanel version={version} cals={calsList} flow={calFlow} setFlow={setCalFlow} setTool={setTool} onClose={() => { setPanel(null); setCalFlow(null); setTool("select"); }} />
              )}
              {panel.kind === "migrate" && version && (
                <MigrationPanel projectId={projectId} target={version} previous={prevVersions}
                  startPick={(handler) => { setPickHandler(() => handler); setTool("pick2"); }}
                  showVersion={setViewOverride} onClose={() => { setPanel(null); setViewOverride(null); setTool("select"); }} />
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
