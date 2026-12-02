/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Visionneuse de plan : tuiles + épingles + mesures + zones d'étalonnage + outils de saisie.
 * Repère Leaflet `CRS.Simple` où 1 unité = 1 point PDF (lat = -y, lng = x).
 * Toutes les coordonnées échangées avec l'extérieur sont relatives (0..1).
 */
import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import { niceScaleBar, type Dims, type Pt, type Rect } from "@chantier/core";

export type Tool = "select" | "pin" | "distance" | "polyligne" | "surface" | "calib" | "control" | "zone" | "pick2";

export interface ViewerPin { id: string; x: number; y: number; label: string; color: string; selected?: boolean; dim?: boolean; title?: string }
/** Mesure affichée. L'ordre du tableau est l'ordre des calques : la dernière est dessinée au-dessus. */
export interface ViewerMeasure {
  id: string; type: "distance" | "polyligne" | "surface"; pts: Pt[]; label: string; color?: string; selected?: boolean;
  /** Libellé seul, pour l'étiquette recalculée pendant une modification */
  name?: string | null;
}
export interface ViewerZone { id: string; rect: Rect; label: string; selected?: boolean }
export interface ViewerLine { id: string; a: Pt; b: Pt; label: string; color?: string }

export interface PlanViewerProps {
  dims: Dims;
  tiles: { zMin: number; zMax: number; tile: number };
  tileUrl: (z: number, x: number, y: number) => string;
  pins?: ViewerPin[];
  measures?: ViewerMeasure[];
  zones?: ViewerZone[];
  lines?: ViewerLine[];
  marks?: Pt[];
  tool: Tool;
  /** Accrochage : point (en points PDF) le plus proche dans le rayon donné, ou null */
  snap?: ((p: Pt, radius: number) => Pt | null) | null;
  /** Mètres par point au point relatif donné (barre d'échelle) */
  mppAt?: (p: Pt) => number | undefined;
  /** Libellé affiché pendant le tracé */
  liveLabel?: (tool: Tool, pts: Pt[]) => string | null;
  onPick?: (tool: Tool, pts: Pt[]) => void;
  onCancelTool?: () => void;
  onPinClick?: (id: string) => void;
  onPinDrag?: (id: string, p: Pt) => void;
  draggablePins?: boolean;
  onMeasureClick?: (id: string) => void;
  /**
   * Modification de la géométrie d'une mesure existante :
   * - outil Sélection : déplacement d'un sommet, ou de toute la mesure sélectionnée en la saisissant par son tracé ;
   * - outil Longueur cumulée : prolongement d'une longueur en repartant de l'une de ses extrémités.
   * Sans ce rappel, les mesures ne sont pas modifiables sur le plan.
   */
  onMeasureEdit?: (id: string, pts: Pt[]) => void;
  /**
   * Demande de prolongement d'une longueur cumulée (bouton « Prolonger » de sa fiche), avec l'outil
   * Longueur cumulée actif : le tracé repart de l'extrémité choisie et les points ajoutés modifient
   * la même mesure. Changer `key` pour relancer une demande.
   */
  extendRequest?: { id: string; atStart: boolean; key: number } | null;
  onZoneClick?: (id: string) => void;
  /** Modification du cadre de la zone sélectionnée (outil Sélection) : coins pour la redimensionner, bord pour la déplacer. */
  onZoneEdit?: (id: string, rect: Rect) => void;
  onBackgroundClick?: () => void;
  focus?: { x: number; y: number; key: number } | null;
  /**
   * Rendu vectoriel net (pdf.js) d'une portion de page dans un canevas.
   * `scale` = pixels réels par point PDF ; (ox, oy) = décalage en pixels du coin haut-gauche.
   */
  hdRender?: HdRender | null;
}

export type HdRender = (canvas: HTMLCanvasElement, scale: number, ox: number, oy: number) => { promise: Promise<void>; cancel: () => void };

/**
 * Calque canevas géoréférencé (comme L.ImageOverlay, mais avec un <canvas>) : suit les zooms animés
 * pour rester calé pendant que le rendu net suivant se prépare.
 */
const CanvasOverlay = L.Layer.extend({
  initialize(this: any, canvas: HTMLCanvasElement, bounds: L.LatLngBounds, pane: string) {
    this._el = canvas;
    this._bounds = bounds;
    this.options.pane = pane;
  },
  onAdd(this: any) {
    this._el.classList.add("leaflet-zoom-animated");
    this._el.style.position = "absolute";
    this._el.style.pointerEvents = "none";
    this.getPane().appendChild(this._el);
    this._reset();
  },
  onRemove(this: any) {
    this._el.remove();
  },
  getEvents(this: any) {
    return { zoom: this._reset, viewreset: this._reset, zoomanim: this._animateZoom };
  },
  _animateZoom(this: any, e: L.ZoomAnimEvent) {
    const scale = this._map.getZoomScale(e.zoom);
    const offset = this._map._latLngBoundsToNewLayerBounds(this._bounds, e.zoom, e.center).min;
    L.DomUtil.setTransform(this._el, offset, scale);
  },
  _reset(this: any) {
    const b = L.bounds(this._map.latLngToLayerPoint(this._bounds.getNorthWest()), this._map.latLngToLayerPoint(this._bounds.getSouthEast()));
    const size = b.getSize();
    L.DomUtil.setPosition(this._el, b.min!);
    this._el.style.width = size.x + "px";
    this._el.style.height = size.y + "px";
  },
}) as unknown as new (canvas: HTMLCanvasElement, bounds: L.LatLngBounds, pane: string) => L.Layer;

/** Nombre maximal de pixels d'un rendu net (mémoire et temps de rendu). */
const HD_MAX_PIXELS = 20_000_000;

const NEEDED: Partial<Record<Tool, number>> = { pin: 1, distance: 2, calib: 2, control: 2, zone: 2, pick2: 2 };

/** Rayons de saisie, en pixels écran */
const HIT_VERTEX = 9;
const HIT_LINE = 6;

function distToSegment(p: L.Point, a: L.Point, b: L.Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
function insidePolygon(p: L.Point, poly: L.Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function pinHtml(p: ViewerPin) {
  const small = p.label.length > 3 ? "small" : "";
  return `<div class="pin ${p.selected ? "sel" : ""} ${p.dim ? "dim" : ""} ${small}" title="${(p.title ?? "").replace(/"/g, "&quot;")}">
    <svg viewBox="0 0 30 38"><path d="M15 37C15 37 28 24 28 14A13 13 0 0 0 2 14C2 24 15 37 15 37Z" fill="${p.color}" stroke="#fff" stroke-width="2"/></svg>
    <span>${p.label}</span></div>`;
}

export function PlanViewer(props: PlanViewerProps) {
  const host = useRef<HTMLDivElement>(null);
  const loupeHost = useRef<HTMLDivElement>(null);
  const scaleHost = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const pr = useRef(props);
  pr.current = props;
  const st = useRef<{
    map: L.Map; loupe: L.Map; pins: L.LayerGroup; meas: L.LayerGroup; zones: L.LayerGroup; lines: L.LayerGroup;
    draw: L.LayerGroup; snapMark: L.Marker; drawing: L.LatLng[]; cursor: L.LatLng | null; live: L.Tooltip;
    /** Géométries en cours de modification (affichées à la place de celles reçues, jusqu'à leur mise à jour) */
    override: Map<string, { pts: Pt[]; base: string }>;
    /** Idem pour les cadres de zones */
    zoneOverride: Map<string, { rect: Rect; base: string }>;
    drawZones: () => void;
    /** Prolongement d'une longueur existante avec l'outil Longueur cumulée */
    extend: { id: string; atStart: boolean; base: number } | null;
    drawMeasures: () => void;
    resetDraft: () => void;
    finish: () => void;
    undoPoint: () => void;
    startExtend: (id: string, atStart: boolean) => void;
    measureAt: (cp: L.Point) => ViewerMeasure | null;
  } | null>(null);
  /** État du tracé en cours, pour la barre Valider / Retirer / Annuler */
  const [draft, setDraft] = useState<{ n: number; can: boolean; undo: boolean; ext: string | null; validate: boolean } | null>(null);
  const draftKey = useRef("");

  const { w, h } = props.dims;
  const s0 = useRef<{ renderHd?: () => void }>({}).current;
  const toLL = (p: Pt) => L.latLng(-p.y * h, p.x * w);
  const toRel = (ll: L.LatLng): Pt => ({ x: ll.lng / w, y: -ll.lat / h });

  // ------------------------------------------------------------- création
  useEffect(() => {
    const { tiles, tileUrl } = pr.current;
    const bounds = L.latLngBounds([-h, 0], [0, w]);
    const TL = L.TileLayer.extend({
      getTileUrl(c: L.Coords) {
        return pr.current.tileUrl(c.z, c.x, c.y);
      },
    }) as unknown as new (url: string, o: L.TileLayerOptions) => L.TileLayer;
    const tileOpts: L.TileLayerOptions = {
      tileSize: tiles.tile, minNativeZoom: tiles.zMin, maxNativeZoom: tiles.zMax,
      minZoom: tiles.zMin - 2, maxZoom: tiles.zMax + 5, bounds, noWrap: true, keepBuffer: 3,
    };
    void tileUrl;
    const map = L.map(host.current!, {
      crs: L.CRS.Simple, minZoom: tiles.zMin - 1, maxZoom: tiles.zMax + 4, zoomSnap: 0.25, zoomDelta: 0.5,
      wheelPxPerZoomLevel: 90, attributionControl: false, zoomControl: false, doubleClickZoom: false, boxZoom: false,
      maxBounds: bounds.pad(0.4), maxBoundsViscosity: 0.6, inertia: true,
    });
    new TL("", tileOpts).addTo(map);
    L.rectangle(bounds, { color: "#8c959e", weight: 1, fill: false, interactive: false }).addTo(map);
    map.fitBounds(bounds, { padding: [20, 20] });
    L.control.zoom({ position: "bottomright", zoomInTitle: "Zoom avant", zoomOutTitle: "Zoom arrière" }).addTo(map);

    const loupe = L.map(loupeHost.current!, {
      crs: L.CRS.Simple, minZoom: tiles.zMin - 2, maxZoom: tiles.zMax + 7, zoomControl: false, attributionControl: false,
      dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false,
      fadeAnimation: false, zoomAnimation: false,
    });
    new TL("", { ...tileOpts, maxZoom: tiles.zMax + 7, keepBuffer: 1 }).addTo(loupe);
    loupe.setView([-h / 2, w / 2], tiles.zMin);

    // ---------------------------------------------------- rendu net de la vue
    map.createPane("hd").style.zIndex = "250";
    let hdLayer: L.Layer | null = null;
    let hdTask: { cancel: () => void } | null = null;
    let hdTimer: ReturnType<typeof setTimeout> | undefined;
    const renderHd = () => {
      const fn = pr.current.hdRender;
      hdTask?.cancel();
      if (!fn) return;
      const dpr = window.devicePixelRatio || 1;
      const z = map.getZoom();
      const vb = map.getBounds().pad(0.25);
      // portion visible de la page, en points PDF
      const x0 = Math.max(0, vb.getWest()), x1 = Math.min(w, vb.getEast());
      const y0 = Math.max(0, -vb.getNorth()), y1 = Math.min(h, -vb.getSouth());
      if (x1 <= x0 || y1 <= y0) return;
      let k = 2 ** z * dpr; // pixels réels par point
      const area = (x1 - x0) * (y1 - y0) * k * k;
      if (area > HD_MAX_PIXELS) k *= Math.sqrt(HD_MAX_PIXELS / area);
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil((x1 - x0) * k);
      canvas.height = Math.ceil((y1 - y0) * k);
      const task = fn(canvas, k, x0 * k, y0 * k);
      hdTask = task;
      task.promise
        .then(() => {
          if (hdTask !== task || !st.current) return;
          const layer = new CanvasOverlay(canvas, L.latLngBounds([-y1, x0], [-y0, x1]), "hd");
          layer.addTo(map);
          hdLayer?.remove();
          hdLayer = layer;
        })
        .catch(() => { /* rendu annulé */ });
    };
    const scheduleHd = () => {
      clearTimeout(hdTimer);
      hdTimer = setTimeout(renderHd, 120);
    };
    map.on("moveend zoomend resize", scheduleHd);
    map.on("movestart zoomstart", () => {
      clearTimeout(hdTimer);
      hdTask?.cancel();
    });
    (s0 as { renderHd?: () => void }).renderHd = scheduleHd;

    const snapMark = L.marker([0, 0], { icon: L.divIcon({ className: "snap-mark", iconSize: [12, 12] }), interactive: false, keyboard: false });
    const live = L.tooltip({ permanent: true, direction: "right", offset: [14, 0], className: "measure-label" });
    const s = {
      map, loupe, snapMark, live, drawing: [] as L.LatLng[], cursor: null as L.LatLng | null,
      zones: L.layerGroup().addTo(map), meas: L.layerGroup().addTo(map), lines: L.layerGroup().addTo(map),
      pins: L.layerGroup().addTo(map), draw: L.layerGroup().addTo(map),
      override: new Map<string, { pts: Pt[]; base: string }>(),
      zoneOverride: new Map<string, { rect: Rect; base: string }>(), drawZones: () => {}, extend: null as { id: string; atStart: boolean; base: number } | null,
      drawMeasures: () => {}, resetDraft: () => {}, finish: () => {}, undoPoint: () => {}, startExtend: (() => {}) as (id: string, atStart: boolean) => void,
      measureAt: (() => null) as (cp: L.Point) => ViewerMeasure | null,
    };
    st.current = s;

    // ------------------------------------------------------------ mesures
    const cpOf = (p: Pt) => map.latLngToContainerPoint(toLL(p));
    const measures = () => pr.current.measures ?? [];
    const ptsOf = (m: ViewerMeasure) => s.override.get(m.id)?.pts ?? m.pts;
    const setOverride = (id: string, pts: Pt[]) => {
      const m = measures().find((x) => x.id === id);
      s.override.set(id, { pts, base: s.override.get(id)?.base ?? JSON.stringify(m?.pts ?? []) });
    };
    /** Sommets saisissables : tous pour la mesure sélectionnée, les extrémités pour les autres traits. */
    const handleIdx = (m: ViewerMeasure): number[] => {
      const n = ptsOf(m).length;
      if (m.selected) return [...Array(n).keys()];
      return m.type === "surface" || n < 2 ? [] : [0, n - 1];
    };
    /** Mesures de la plus haute à la plus basse, la sélectionnée en premier. */
    const topDown = () => {
      const list = [...measures()].reverse();
      return [...list.filter((m) => m.selected), ...list.filter((m) => !m.selected)];
    };
    const hitVertex = (cp: L.Point): { m: ViewerMeasure; i: number } | null => {
      for (const m of topDown()) {
        const pts = ptsOf(m);
        for (const i of handleIdx(m)) if (cpOf(pts[i]).distanceTo(cp) <= HIT_VERTEX) return { m, i };
      }
      return null;
    };
    const hitStroke = (cp: L.Point, m: ViewerMeasure): boolean => {
      const ps = ptsOf(m).map(cpOf);
      const closed = m.type === "surface";
      for (let i = 0; i < ps.length - (closed ? 0 : 1); i++) if (distToSegment(cp, ps[i], ps[(i + 1) % ps.length]) <= HIT_LINE) return true;
      return false;
    };
    const hitInside = (cp: L.Point, m: ViewerMeasure) => m.type === "surface" && m.pts.length >= 3 && insidePolygon(cp, ptsOf(m).map(cpOf));
    const hitBody = (cp: L.Point, m: ViewerMeasure) => hitStroke(cp, m) || hitInside(cp, m);
    /** Mesure sous le curseur : un tracé l'emporte sur l'intérieur d'une surface (sinon on ne pourrait pas saisir un trait posé dans une pièce). */
    const measureAt = (cp: L.Point) => {
      const list = topDown();
      return list.find((m) => hitStroke(cp, m)) ?? list.find((m) => hitInside(cp, m)) ?? null;
    };
    s.measureAt = measureAt;

    s.drawMeasures = () => {
      s.meas.clearLayers();
      for (const m of measures()) {
        if (s.extend?.id === m.id) continue;
        const pts = ptsOf(m);
        const lls = pts.map(toLL);
        const color = m.color ?? "#e8590c";
        const style = { color, weight: m.selected ? 4 : 2.5, interactive: false, fillOpacity: 0.14 };
        const layer = m.type === "surface" ? L.polygon(lls, style) : L.polyline(lls, style);
        let label = m.label;
        if (s.override.has(m.id)) {
          const live = pr.current.liveLabel?.(m.type, pts);
          if (live) label = (m.name ? `${m.name} : ` : "") + live;
        }
        layer.bindTooltip(label, { permanent: true, direction: "center", className: "measure-label", interactive: false });
        layer.addTo(s.meas);
        const editable = pr.current.tool === "select" && !!pr.current.onMeasureEdit;
        if (m.selected && editable) {
          for (const ll of lls)
            L.circleMarker(ll, { radius: 5, color, fillColor: "#fff", fillOpacity: 1, weight: 2.5, interactive: false, className: "measure-handle" }).addTo(s.meas);
        } else if (m.type !== "surface" && lls.length >= 2) {
          for (const ll of [lls[0], lls[lls.length - 1]])
            L.circleMarker(ll, { radius: 3, color, fillColor: "#fff", fillOpacity: 1, weight: 2, interactive: false }).addTo(s.meas);
        }
      }
    };

    // ------------------------------------------------------------- zones
    const zones = () => pr.current.zones ?? [];
    const rectOf = (z: ViewerZone): Rect => s.zoneOverride.get(z.id)?.rect ?? z.rect;
    const norm = (r: Rect): Rect => ({ x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1), x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1) });
    /** Coins dans l'ordre : haut-gauche, haut-droit, bas-droit, bas-gauche */
    const cornersOf = (r: Rect): Pt[] => {
      const n = norm(r);
      return [{ x: n.x0, y: n.y0 }, { x: n.x1, y: n.y0 }, { x: n.x1, y: n.y1 }, { x: n.x0, y: n.y1 }];
    };
    const zoneEditable = () => pr.current.tool === "select" && !!pr.current.onZoneEdit;
    const selZone = () => (zoneEditable() ? zones().find((z) => z.selected) ?? null : null);
    const hitZoneCorner = (cp: L.Point): { z: ViewerZone; i: number } | null => {
      const z = selZone();
      if (!z) return null;
      const i = cornersOf(rectOf(z)).findIndex((c) => cpOf(c).distanceTo(cp) <= HIT_VERTEX);
      return i < 0 ? null : { z, i };
    };
    const hitZoneEdge = (cp: L.Point): ViewerZone | null => {
      const z = selZone();
      if (!z) return null;
      const ps = cornersOf(rectOf(z)).map(cpOf);
      return ps.some((p, i) => distToSegment(cp, p, ps[(i + 1) % 4]) <= HIT_LINE) ? z : null;
    };
    const setZoneOverride = (id: string, rect: Rect) => {
      const z = zones().find((x) => x.id === id);
      s.zoneOverride.set(id, { rect, base: s.zoneOverride.get(id)?.base ?? JSON.stringify(z?.rect ?? null) });
    };

    s.drawZones = () => {
      s.zones.clearLayers();
      const interactive = pr.current.tool === "select";
      for (const z of zones()) {
        const rect = rectOf(z);
        const r = L.rectangle(L.latLngBounds(toLL({ x: rect.x0, y: rect.y0 }), toLL({ x: rect.x1, y: rect.y1 })), {
          color: "#1e5aa8", weight: z.selected ? 3 : 1.5, dashArray: "7 5", fillOpacity: z.selected ? 0.08 : 0.03, interactive,
        });
        r.on("click", (e: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(e);
          // une mesure tracée dans la zone reste prioritaire
          const m = s.measureAt(e.containerPoint);
          if (m) pr.current.onMeasureClick?.(m.id);
          else pr.current.onZoneClick?.(z.id);
        });
        r.addTo(s.zones);
        L.tooltip({ permanent: true, direction: "right", className: "zone-label", offset: [0, 10], interactive: false })
          .setLatLng(toLL({ x: Math.min(rect.x0, rect.x1), y: Math.min(rect.y0, rect.y1) }))
          .setContent(z.label)
          .addTo(s.zones);
        if (z.selected && zoneEditable())
          for (const c of cornersOf(rect))
            L.circleMarker(toLL(c), { radius: 5, color: "#1e5aa8", fillColor: "#fff", fillOpacity: 1, weight: 2.5, interactive: false }).addTo(s.zones);
      }
    };

    // ----------------------------------------- modification à la souris (outil Sélection)
    let drag: {
      kind: "measure" | "zone"; id: string; mode: "vertex" | "body"; i: number; start: L.Point; startLL: L.LatLng; startPts: Pt[]; moved: boolean;
    } | null = null;
    let swallowClick = false;
    const setHover = (v: string) => {
      if (host.current && host.current.dataset.hover !== v) host.current.dataset.hover = v;
    };
    /** Élément saisissable sous le curseur : sommets, puis tracé de la mesure sélectionnée, puis cadre de la zone sélectionnée. */
    const grabAt = (cp: L.Point): { kind: "measure" | "zone"; id: string; mode: "vertex" | "body"; i: number; pts: Pt[] } | null => {
      if (pr.current.tool !== "select") return null;
      if (pr.current.onMeasureEdit) {
        const v = hitVertex(cp);
        if (v) return { kind: "measure", id: v.m.id, mode: "vertex", i: v.i, pts: ptsOf(v.m) };
      }
      const zc = hitZoneCorner(cp);
      if (zc) return { kind: "zone", id: zc.z.id, mode: "vertex", i: zc.i, pts: cornersOf(rectOf(zc.z)) };
      const sel = pr.current.onMeasureEdit ? measures().find((m) => m.selected) : undefined;
      // le tracé de la mesure sélectionnée, ou son intérieur si aucun autre trait n'est sous le curseur
      if (sel && (hitStroke(cp, sel) || (hitInside(cp, sel) && measureAt(cp)?.id === sel.id)))
        return { kind: "measure", id: sel.id, mode: "body", i: -1, pts: ptsOf(sel) };
      if (!measureAt(cp)) {
        const ze = hitZoneEdge(cp);
        if (ze) return { kind: "zone", id: ze.id, mode: "body", i: -1, pts: cornersOf(rectOf(ze)) };
      }
      return null;
    };
    const onPointerDown = (e: PointerEvent) => {
      if (pr.current.tool !== "select" || e.button !== 0) return;
      if ((e.target as Element).closest?.(".leaflet-marker-icon, .leaflet-control")) return;
      const cp = map.mouseEventToContainerPoint(e as unknown as MouseEvent);
      const target = grabAt(cp);
      if (!target) return;
      e.stopPropagation();
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur?.(); // enregistre un libellé en cours de saisie
      drag = { kind: target.kind, id: target.id, mode: target.mode, i: target.i, start: cp, startLL: map.containerPointToLatLng(cp), startPts: target.pts, moved: false };
      setHover("grabbing");
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!drag) return;
      const cp = map.mouseEventToContainerPoint(e as unknown as MouseEvent);
      if (!drag.moved && cp.distanceTo(drag.start) < 3) return;
      drag.moved = true;
      let ll = map.containerPointToLatLng(cp);
      let pts: Pt[];
      if (drag.kind === "zone") {
        let rect: Rect;
        if (drag.mode === "vertex") {
          // coin déplacé ; le coin opposé reste fixe
          const o = drag.startPts[(drag.i + 2) % 4], q = toRel(ll);
          rect = norm({ x0: o.x, y0: o.y, x1: q.x, y1: q.y });
        } else {
          const dx = (ll.lng - drag.startLL.lng) / w, dy = -(ll.lat - drag.startLL.lat) / h;
          const a = drag.startPts[0], b = drag.startPts[2];
          rect = { x0: a.x + dx, y0: a.y + dy, x1: b.x + dx, y1: b.y + dy };
        }
        const c = (v: number) => Math.min(1, Math.max(0, v));
        setZoneOverride(drag.id, { x0: c(rect.x0), y0: c(rect.y0), x1: c(rect.x1), y1: c(rect.y1) });
        s.drawZones();
        return;
      }
      if (drag.mode === "vertex") {
        const r = snapTo(ll, { id: drag.id, i: drag.i }, true);
        ll = r.ll;
        if (r.snapped) s.snapMark.setLatLng(ll).addTo(map);
        else s.snapMark.remove();
        pts = drag.startPts.map((p, i) => (i === drag!.i ? toRel(ll) : p));
      } else {
        const dLat = ll.lat - drag.startLL.lat, dLng = ll.lng - drag.startLL.lng;
        pts = drag.startPts.map((p) => {
          const q = toLL(p);
          return toRel(L.latLng(q.lat + dLat, q.lng + dLng));
        });
      }
      setOverride(drag.id, pts);
      s.drawMeasures();
    };
    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      s.snapMark.remove();
      setHover("");
      const d = drag;
      drag = null;
      if (!d) return;
      swallowClick = true;
      setTimeout(() => (swallowClick = false), 60);
      if (d.kind === "zone") {
        const rect = s.zoneOverride.get(d.id)?.rect;
        // un cadre réduit à presque rien est refusé (clic involontaire sur un coin)
        if (d.moved && rect && rect.x1 - rect.x0 > 0.002 && rect.y1 - rect.y0 > 0.002) pr.current.onZoneEdit?.(d.id, rect);
        else {
          s.zoneOverride.delete(d.id);
          s.drawZones();
          if (!d.moved) pr.current.onZoneClick?.(d.id);
        }
        return;
      }
      const pts = s.override.get(d.id)?.pts;
      if (d.moved && pts) pr.current.onMeasureEdit?.(d.id, pts);
      else {
        s.override.delete(d.id);
        pr.current.onMeasureClick?.(d.id);
      }
    };
    const stopIfDragging = (e: Event) => {
      if (drag) e.stopPropagation();
    };
    const onClickCapture = (e: Event) => {
      if (swallowClick) {
        swallowClick = false;
        e.stopPropagation();
      }
    };
    const hostEl = host.current!;
    hostEl.addEventListener("pointerdown", onPointerDown, true);
    hostEl.addEventListener("mousedown", stopIfDragging, true);
    hostEl.addEventListener("touchstart", stopIfDragging, true);
    hostEl.addEventListener("click", onClickCapture, true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((import.meta as any).env?.DEV) (window as any).__planMap = map;

    /**
     * Accrochage (aimant actif) : d'abord aux sommets des mesures existantes, puis aux traits du plan.
     * `skip` exclut le sommet en cours de déplacement.
     */
    const snapTo = (ll: L.LatLng, skip: { id: string; i: number } | null, force = false): { ll: L.LatLng; snapped: boolean } => {
      const fn = pr.current.snap;
      if (!fn || (!force && pr.current.tool === "select")) return { ll, snapped: false };
      const cp = map.latLngToContainerPoint(ll);
      let best: { d: number; ll: L.LatLng } | null = null;
      if (pr.current.tool === "select" || pr.current.tool === "distance" || pr.current.tool === "polyligne" || pr.current.tool === "surface")
        for (const m of measures())
          ptsOf(m).forEach((p, i) => {
            if (skip && skip.id === m.id && skip.i === i) return;
            const q = toLL(p);
            const d = map.latLngToContainerPoint(q).distanceTo(cp);
            if (d <= 10 && (!best || d < best.d)) best = { d, ll: q };
          });
      if (best) return { ll: (best as { ll: L.LatLng }).ll, snapped: true };
      const r = 10 / 2 ** map.getZoom();
      const q = fn({ x: ll.lng, y: -ll.lat }, r);
      return q ? { ll: L.latLng(-q.y, q.x), snapped: true } : { ll, snapped: false };
    };
    const snapped = (ll: L.LatLng) => snapTo(ll, null);

    /** Le tracé en cours peut-il être validé ? */
    const canFinish = () => {
      const tool = pr.current.tool, n = s.drawing.length;
      if (s.extend) return n > s.extend.base;
      return (tool === "polyligne" && n >= 2) || (tool === "surface" && n >= 3);
    };
    const publishDraft = () => {
      const tool = pr.current.tool;
      const measuring = tool === "distance" || tool === "polyligne" || tool === "surface";
      const n = s.drawing.length;
      const ext = s.extend ? (measures().find((m) => m.id === s.extend!.id)?.name || "la longueur") : null;
      // la distance se termine d'elle-même au second point : pas de bouton Valider
      const next = measuring && n ? { n, can: canFinish(), undo: s.extend ? n > s.extend.base : n > 0, ext, validate: tool !== "distance" } : null;
      const key = JSON.stringify(next);
      if (key !== draftKey.current) {
        draftKey.current = key;
        setDraft(next);
      }
    };
    const redrawDraft = () => {
      publishDraft();
      s.draw.clearLayers();
      const tool = pr.current.tool;
      const pts = s.cursor ? [...s.drawing, s.cursor] : [...s.drawing];
      if (!pts.length || tool === "select" || tool === "pin") return;
      const color = tool === "calib" || tool === "control" ? "#e8590c" : tool === "zone" ? "#1e5aa8" : "#e8590c";
      if (tool === "zone" && pts.length >= 2) {
        L.rectangle(L.latLngBounds(pts[0], pts[1]), { color, weight: 2, dashArray: "6 4", fillOpacity: 0.08, interactive: false }).addTo(s.draw);
      } else if (tool === "surface" && pts.length >= 2) {
        L.polygon(pts, { color, weight: 2, fillOpacity: 0.15, interactive: false }).addTo(s.draw);
      } else if (pts.length >= 2) {
        L.polyline(pts, { color, weight: 2, dashArray: tool === "calib" ? "8 5" : undefined, interactive: false }).addTo(s.draw);
      }
      s.drawing.forEach((p) => L.marker(p, { icon: L.divIcon({ className: "draw-vertex", iconSize: [8, 8] }), interactive: false }).addTo(s.draw));
      const lbl = pr.current.liveLabel?.(tool, pts.map(toRel));
      if (lbl && s.cursor) s.live.setLatLng(s.cursor).setContent(lbl).addTo(s.draw);
    };

    const finish = () => {
      const tool = pr.current.tool;
      let pts = s.drawing.map(toRel);
      const ext = s.extend;
      s.drawing = [];
      s.extend = null;
      redrawDraft();
      if (ext) {
        if (ext.atStart) pts = pts.reverse();
        if (pts.length > ext.base) {
          setOverride(ext.id, pts);
          pr.current.onMeasureEdit?.(ext.id, pts);
        }
        s.drawMeasures();
        return;
      }
      if (pts.length) pr.current.onPick?.(tool, pts);
    };
    s.resetDraft = () => {
      const hadExt = !!s.extend;
      s.drawing = [];
      s.extend = null;
      redrawDraft();
      if (hadExt) s.drawMeasures();
    };
    s.finish = () => {
      if (canFinish()) finish();
    };
    s.undoPoint = () => {
      // en prolongement, on ne retire que les points ajoutés
      if (s.extend ? s.drawing.length <= s.extend.base : !s.drawing.length) return;
      s.drawing.pop();
      redrawDraft();
    };
    s.startExtend = (id, atStart) => {
      const m = measures().find((x) => x.id === id);
      if (!m || m.type !== "polyligne" || m.pts.length < 2) return;
      const pts = ptsOf(m);
      s.extend = { id, atStart, base: pts.length };
      s.drawing = (atStart ? [...pts].reverse() : pts).map(toLL);
      s.drawMeasures();
      redrawDraft();
    };

    map.on("click", (e: L.LeafletMouseEvent) => {
      const tool = pr.current.tool;
      if (tool === "select") {
        const m = measureAt(e.containerPoint);
        if (m) pr.current.onMeasureClick?.(m.id);
        else pr.current.onBackgroundClick?.();
        return;
      }
      const { ll } = snapped(e.latlng);
      const last = s.drawing[s.drawing.length - 1];
      if (last && map.latLngToContainerPoint(last).distanceTo(map.latLngToContainerPoint(ll)) < 3) return;
      s.drawing.push(ll);
      const need = NEEDED[tool];
      if (need && s.drawing.length >= need) finish();
      else redrawDraft();
    });
    map.on("dblclick", () => {
      if (canFinish()) finish();
    });

    const LOUPE = 170;
    const loupeCanvas = document.createElement("canvas");
    loupeCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:900;pointer-events:none;display:none";
    loupeHost.current!.appendChild(loupeCanvas);
    let loupeTask: { cancel: () => void } | null = null;
    let loupeTimer: ReturnType<typeof setTimeout> | undefined;
    let loupeSized = false;
    const loupeZoom = () => Math.min(map.getZoom() + 2, pr.current.tiles.zMax + 6);
    const renderLoupeHd = (ll: L.LatLng) => {
      const fn = pr.current.hdRender;
      if (!fn) return;
      const dpr = window.devicePixelRatio || 1;
      const k = 2 ** loupeZoom() * dpr;
      const c = document.createElement("canvas");
      c.width = c.height = Math.round(LOUPE * dpr);
      const task = fn(c, k, ll.lng * k - c.width / 2, -ll.lat * k - c.height / 2);
      loupeTask = task;
      task.promise
        .then(() => {
          if (loupeTask !== task) return;
          loupeCanvas.width = c.width;
          loupeCanvas.height = c.height;
          loupeCanvas.getContext("2d")!.drawImage(c, 0, 0);
          loupeCanvas.style.display = "block";
        })
        .catch(() => { /* annulé */ });
    };

    const updateLoupe = (ll: L.LatLng, cp: L.Point) => {
      const el = loupeHost.current!;
      const show = pr.current.tool !== "select";
      el.style.display = show ? "block" : "none";
      if (!show) return;
      // La loupe est créée masquée : Leaflet doit relire sa taille, sinon elle se centre sur son coin haut-gauche.
      if (!loupeSized) {
        loupe.invalidateSize({ pan: false });
        loupeSized = true;
      }
      // Placée à côté du curseur (pour ne pas cacher ce qu'on vise), elle montre la zone située sous le curseur.
      const size = map.getSize();
      const x = cp.x + LOUPE + 30 > size.x ? cp.x - LOUPE - 20 : cp.x + 24;
      const y = cp.y + LOUPE + 30 > size.y ? cp.y - LOUPE - 20 : cp.y + 24;
      el.style.transform = `translate(${x}px, ${y}px)`;
      loupe.setView(ll, loupeZoom(), { animate: false });
      loupeCanvas.style.display = "none";
      loupeTask?.cancel();
      clearTimeout(loupeTimer);
      loupeTimer = setTimeout(() => renderLoupeHd(ll), 90);
    };

    map.on("mousemove", (e: L.LeafletMouseEvent) => {
      const tool = pr.current.tool;
      if (tool === "select") {
        if (drag) return;
        const cp = e.containerPoint;
        // main ouverte : élément saisissable (sommet, coin, élément sélectionné) ; main : élément cliquable
        if (grabAt(cp)) setHover("grab");
        else setHover(measureAt(cp) ? "pointer" : "");
        return;
      }
      const r = snapped(e.latlng);
      s.cursor = r.ll;
      if (r.snapped) s.snapMark.setLatLng(r.ll).addTo(map);
      else s.snapMark.remove();
      updateLoupe(r.ll, map.latLngToContainerPoint(r.ll));
      redrawDraft();
    });
    map.on("mouseout", () => {
      if (!drag) setHover("");
      loupeHost.current!.style.display = "none";
      loupeTask?.cancel();
      clearTimeout(loupeTimer);
      s.cursor = null;
      s.snapMark.remove();
      redrawDraft();
    });

    const updateScale = () => {
      const el = scaleHost.current!;
      const c = map.getCenter();
      const mpp = pr.current.mppAt?.(toRel(c));
      if (!mpp) {
        el.className = "scalebar none";
        el.innerHTML = "Échelle non définie";
        return;
      }
      const mPerPx = mpp / 2 ** map.getZoom();
      const b = niceScaleBar(mPerPx, 140);
      const label = b.metres >= 1 ? `${b.metres} m` : `${Math.round(b.metres * 100)} cm`;
      el.className = "scalebar";
      el.innerHTML = `${label}<div class="bar" style="width:${b.px.toFixed(1)}px"></div>`;
    };
    map.on("zoomend moveend", updateScale);
    (s as unknown as { updateScale: () => void }).updateScale = updateScale;
    updateScale();

    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      if (pr.current.tool === "select") return;
      // preventDefault : un bouton qui a le focus (ex. l'outil qu'on vient de choisir) ne doit pas
      // recevoir la touche — Entrée « cliquerait » le bouton et désactiverait l'outil en perdant le tracé.
      if (e.key === "Escape") {
        e.preventDefault();
        if (s.drawing.length) s.resetDraft();
        else pr.current.onCancelTool?.();
      } else if (e.key === "Enter") {
        e.preventDefault();
        s.finish();
      } else if (e.key === "Backspace") {
        e.preventDefault();
        s.undoPoint();
      }
    };
    window.addEventListener("keydown", onKey);
    // Recadrage sur la page tant que l'utilisateur n'a pas encore navigué (taille du conteneur connue tardivement)
    let touched = false;
    const markTouched = () => (touched = true);
    host.current!.addEventListener("mousedown", markTouched);
    host.current!.addEventListener("wheel", markTouched, { passive: true });
    const ro = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
      if (!touched && !pr.current.focus) map.fitBounds(bounds, { padding: [20, 20], animate: false });
    });
    ro.observe(host.current!);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      hostEl.removeEventListener("pointerdown", onPointerDown, true);
      hostEl.removeEventListener("mousedown", stopIfDragging, true);
      hostEl.removeEventListener("touchstart", stopIfDragging, true);
      hostEl.removeEventListener("click", onClickCapture, true);
      ro.disconnect();
      clearTimeout(hdTimer);
      clearTimeout(loupeTimer);
      hdTask?.cancel();
      loupeTask?.cancel();
      map.remove();
      loupe.remove();
      st.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w, h, props.tiles.zMin, props.tiles.zMax]);

  // ---------------------------------------------------------- changement d'outil
  useEffect(() => {
    const s = st.current;
    if (!s) return;
    s.resetDraft();
    s.draw.clearLayers();
    s.snapMark.remove();
    if (props.tool === "select") loupeHost.current!.style.display = "none";
    else if (host.current) host.current.dataset.hover = "";
  }, [props.tool]);

  // --------------------------------------------------- demande de prolongement
  useEffect(() => {
    const r = props.extendRequest;
    if (r && props.tool === "polyligne") st.current?.startExtend(r.id, r.atStart);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.extendRequest?.key]);

  // --------------------------------------------------------- rendu net prêt
  useEffect(() => {
    s0.renderHd?.();
  }, [props.hdRender]); // eslint-disable-line react-hooks/exhaustive-deps

  // --------------------------------------------------------------- épingles
  useEffect(() => {
    const s = st.current;
    if (!s) return;
    s.pins.clearLayers();
    const interactive = props.tool === "select";
    for (const p of props.pins ?? []) {
      const m = L.marker(toLL(p), {
        icon: L.divIcon({ className: "", html: pinHtml(p), iconSize: [30, 38], iconAnchor: [15, 37] }),
        interactive, keyboard: false, draggable: interactive && !!props.draggablePins && !!p.selected,
        zIndexOffset: p.selected ? 1000 : 0, riseOnHover: true,
      });
      m.on("click", () => pr.current.onPinClick?.(p.id));
      m.on("dragend", () => pr.current.onPinDrag?.(p.id, toRel(m.getLatLng())));
      m.addTo(s.pins);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pins, props.tool, props.draggablePins, w, h]);

  // ---------------------------------------------------------------- mesures
  useEffect(() => {
    const s = st.current;
    if (!s) return;
    // une modification affichée en attente est abandonnée dès que la géométrie enregistrée a changé
    for (const [id, o] of s.override) {
      const m = (props.measures ?? []).find((x) => x.id === id);
      if (!m || JSON.stringify(m.pts) !== o.base) s.override.delete(id);
    }
    s.drawMeasures();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.measures, props.tool, w, h]);

  // ----------------------------------------------------------------- zones
  useEffect(() => {
    const s = st.current;
    if (!s) return;
    // un cadre modifié affiché en attente est abandonné dès que la zone enregistrée a changé
    for (const [id, o] of s.zoneOverride) {
      const z = (props.zones ?? []).find((x) => x.id === id);
      if (!z || JSON.stringify(z.rect) !== o.base) s.zoneOverride.delete(id);
    }
    s.drawZones();
    (s as unknown as { updateScale: () => void }).updateScale?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.zones, props.tool, w, h]);

  // --------------------------------------------------- lignes de référence
  useEffect(() => {
    const s = st.current;
    if (!s) return;
    s.lines.clearLayers();
    for (const l of props.lines ?? []) {
      const pl = L.polyline([toLL(l.a), toLL(l.b)], { color: l.color ?? "#e8590c", weight: 2.5, dashArray: "8 5", interactive: false });
      pl.bindTooltip(l.label, { permanent: true, direction: "top", className: "measure-label" });
      pl.addTo(s.lines);
      for (const p of [l.a, l.b]) L.circleMarker(toLL(p), { radius: 4, color: l.color ?? "#e8590c", fillColor: "#fff", fillOpacity: 1, weight: 2, interactive: false }).addTo(s.lines);
    }
    for (const p of props.marks ?? [])
      L.circleMarker(toLL(p), { radius: 6, color: "#00a36c", fillColor: "#00a36c", fillOpacity: 0.35, weight: 2, interactive: false }).addTo(s.lines);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.lines, props.marks, w, h]);

  // ------------------------------------------------------------ échelle
  useEffect(() => {
    (st.current as unknown as { updateScale?: () => void })?.updateScale?.();
  }, [props.mppAt]);

  // ----------------------------------------------------------------- focus
  useEffect(() => {
    const s = st.current;
    if (!s || !props.focus) return;
    s.map.setView(toLL(props.focus), Math.max(s.map.getZoom(), props.tiles.zMax - 1), { animate: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.focus?.key]);

  return (
    <div style={{ position: "absolute", inset: 0 }}>
      <div ref={host} className="plan-host" style={{ position: "absolute", inset: 0 }} />
      <div ref={loupeHost} className="loupe" style={{ display: "none", left: 0, top: 0 }} />
      <div style={{ position: "absolute", left: 12, bottom: 14, zIndex: 1000 }}><div ref={scaleHost} className="scalebar" /></div>
      <div ref={hintRef} />
      {draft && (
        <div className="draft-bar" onMouseDown={(e) => e.stopPropagation()}>
          <span className="draft-info">{draft.ext ? <>Prolongement de « {draft.ext} »</> : <>{draft.n} point{draft.n > 1 ? "s" : ""}</>}</span>
          {draft.validate ? (
            <button className="draft-btn ok" disabled={!draft.can} onClick={() => st.current?.finish()} title="Entrée ou double-clic">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="m4 12.5 5 5L20 6.5" /></svg>
              Valider <kbd>Entrée</kbd>
            </button>
          ) : null}
          <button className="draft-btn" disabled={!draft.undo} onClick={() => st.current?.undoPoint()} title="Retire le dernier point posé">
            Retirer le dernier point <kbd>⌫</kbd>
          </button>
          <button className="draft-btn danger" onClick={() => st.current?.resetDraft()} title={draft.ext ? "La longueur reste telle qu'elle était" : "Abandonne ce tracé"}>
            {draft.ext ? "Annuler le prolongement" : "Annuler le tracé"} <kbd>Échap</kbd>
          </button>
        </div>
      )}
    </div>
  );
}
