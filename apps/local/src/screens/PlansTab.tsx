import { useState } from "react";
import { nextIndice, formatDateFr, type PlanFolder, type PlanVersion } from "@chantier/core";
import { DropZone, Empty, Field, Icon, Modal, Progress, useUi } from "@chantier/ui";
import {
  createPlanFolder, deletePlan, deletePlanFolder, listPlanFolders, listPlans, movePlansToFolder, renamePlanFolder, updatePlan,
  type PlanWithVersions,
} from "../data/repo";
import { db } from "../data/db";
import { useData } from "../data/useData";
import { useApp } from "../nav";
import { platform } from "../platform";
import { describePages, tileLevels, TILE, type PageInfo } from "../pdf/pdf";
import { importNewIndice, importNewPlans, openLocalPdf, type LoadedPdf, type PageChoice } from "../pdf/importPlans";
import { schema as s } from "@chantier/core";
import { and, inArray, isNull } from "drizzle-orm";

async function calibratedVersions(pvids: string[]): Promise<Set<string>> {
  if (!pvids.length) return new Set();
  const rows = await db.select({ id: s.planCalibrations.plan_version_id }).from(s.planCalibrations)
    .where(and(inArray(s.planCalibrations.plan_version_id, pvids), isNull(s.planCalibrations.deleted_at)));
  return new Set(rows.map((r) => r.id));
}

export const thumbUrl = (v: PlanVersion) => platform.tileUrl(v.id, tileLevels(v.largeur_pt, v.hauteur_pt).zMin, 0, 0);

/** Vignette = tuile la plus large, recadrée sur la page. */
export function thumbStyle(v: PlanVersion): React.CSSProperties {
  const { zMin } = tileLevels(v.largeur_pt, v.hauteur_pt);
  const pagePx = v.largeur_pt * 2 ** zMin;
  return {
    backgroundImage: `url(${thumbUrl(v)})`,
    backgroundSize: `${(TILE / pagePx) * 100}% auto`,
    backgroundPosition: "0 0",
    aspectRatio: `${v.largeur_pt} / ${v.hauteur_pt}`,
  };
}

export function PlansTab({ projectId }: { projectId: string }) {
  const plans = useData(() => listPlans(projectId), [projectId]);
  const folders = useData(() => listPlanFolders(projectId), [projectId]);
  const calibrated = useData(async () => calibratedVersions((plans ?? []).map((p) => p.current?.id).filter(Boolean) as string[]), [plans]);
  const [importing, setImporting] = useState(false);
  const [indiceFor, setIndiceFor] = useState<PlanWithVersions | null>(null);
  const [moveFor, setMoveFor] = useState<PlanWithVersions | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dragPlan, setDragPlan] = useState<string | null>(null);
  /** Dossier survolé pendant un glisser-déposer ("" = racine) */
  const [over, setOver] = useState<string | null>(null);
  const { go } = useApp();
  const ui = useUi();

  const rename = async (p: PlanWithVersions) => {
    const nom = await ui.prompt("Renommer le plan", "Nom", p.plan.nom);
    if (nom?.trim()) await updatePlan(p.plan.id, { nom: nom.trim() });
  };
  const niveau = async (p: PlanWithVersions) => {
    const n = await ui.prompt("Niveau / zone", "Niveau", p.plan.niveau ?? "");
    if (n != null) await updatePlan(p.plan.id, { niveau: n.trim() || null });
  };
  const remove = async (p: PlanWithVersions) => {
    if (await ui.confirm(<>Supprimer le plan <b>{p.plan.nom}</b> et toutes ses versions ? Les points restent dans la liste du chantier.</>, { danger: true, ok: "Supprimer" }))
      await deletePlan(p.plan.id);
  };
  const newFolder = async () => {
    const nom = await ui.prompt("Nouveau dossier", "Nom du dossier", "");
    if (nom?.trim()) await createPlanFolder(projectId, nom.trim());
  };
  const renameFolder = async (f: PlanFolder) => {
    const nom = await ui.prompt("Renommer le dossier", "Nom", f.nom);
    if (nom?.trim()) await renamePlanFolder(f.id, nom.trim());
  };
  const removeFolder = async (f: PlanFolder, n: number) => {
    if (await ui.confirm(<>Supprimer le dossier <b>{f.nom}</b> ?{n ? <> Ses {n} plan(s) seront remis hors dossier, ils ne sont pas supprimés.</> : null}</>, { danger: true, ok: "Supprimer le dossier" }))
      await deletePlanFolder(f.id);
  };
  const toggle = (id: string) => {
    const c = new Set(collapsed);
    if (c.has(id)) c.delete(id);
    else c.add(id);
    setCollapsed(c);
  };

  const folderIds = new Set((folders ?? []).map((f) => f.id));
  const inFolder = (fid: string | null) => (plans ?? []).filter((p) => (fid ? p.plan.folder_id === fid : !p.plan.folder_id || !folderIds.has(p.plan.folder_id)));

  /** Zone de dépôt d'un plan glissé (dossier ou racine). */
  const dropProps = (fid: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragPlan) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (over !== (fid ?? "")) setOver(fid ?? "");
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
    },
    onDrop: async (e: React.DragEvent) => {
      e.preventDefault();
      const id = dragPlan;
      setDragPlan(null);
      setOver(null);
      if (id) await movePlansToFolder([id], fid);
    },
  });

  const card = (p: PlanWithVersions) => p.current && (
    <div key={p.plan.id} className={`card plan-card ${dragPlan === p.plan.id ? "dragging" : ""}`} draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", p.plan.id); setDragPlan(p.plan.id); }}
      onDragEnd={() => { setDragPlan(null); setOver(null); }}>
      <div className="thumb" style={thumbStyle(p.current)}
        onClick={() => go({ view: "plan", projectId, planId: p.plan.id, versionId: p.current!.id })}>
        <span className="tag badge accent">Indice {p.current.indice}</span>
      </div>
      <div className="body">
        <div className="row between">
          <b className="ellipsis">{p.plan.nom}</b>
          {calibrated?.has(p.current.id) ? <span className="badge ok">Étalonné</span> : <span className="badge warn">Non étalonné</span>}
        </div>
        <div className="muted small">{p.plan.niveau || "—"} · {p.versions.length} indice(s) · {formatDateFr(p.current.created_at)}</div>
        <div className="row" style={{ marginTop: 6, gap: 4 }}>
          <button className="btn sm" onClick={() => go({ view: "plan", projectId, planId: p.plan.id, versionId: p.current!.id })}><Icon name="eye" size={14} />Ouvrir</button>
          <button className="btn sm" onClick={() => setIndiceFor(p)} title="Importer un nouvel indice"><Icon name="migrate" size={14} />Nouvel indice</button>
          <span className="grow" />
          <button className="btn sm ghost icon" title="Ranger dans un dossier" onClick={() => setMoveFor(p)}><Icon name="folder" size={14} /></button>
          <button className="btn sm ghost icon" title="Renommer" onClick={() => rename(p)}><Icon name="edit" size={14} /></button>
          <button className="btn sm ghost icon" title="Niveau" onClick={() => niveau(p)}><Icon name="layers" size={14} /></button>
          <button className="btn sm ghost icon danger" title="Supprimer" onClick={() => remove(p)}><Icon name="trash" size={14} /></button>
        </div>
      </div>
    </div>
  );

  const hasFolders = !!folders?.length;
  const loose = inFolder(null);

  return (
    <div className="page">
      <div className="row between" style={{ marginBottom: 14 }}>
        <div className="muted">{plans?.length ?? 0} plan(s){hasFolders ? ` · ${folders!.length} dossier(s)` : ""}</div>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn" onClick={newFolder}><Icon name="folder" />Nouveau dossier</button>
          <button className="btn primary" onClick={() => setImporting(true)}><Icon name="upload" />Importer des plans PDF</button>
        </div>
      </div>
      {plans && !plans.length && !hasFolders && (
        <Empty icon="layers" title="Aucun plan">
          <p>Importez les PDF exportés depuis ArchiCAD : chaque page devient un plan.</p>
          <button className="btn primary" onClick={() => setImporting(true)}><Icon name="upload" />Importer des plans PDF</button>
        </Empty>
      )}
      {folders?.map((f) => {
        const list = inFolder(f.id);
        const open = !collapsed.has(f.id);
        return (
          <section key={f.id} className={`plan-folder ${over === f.id ? "drop" : ""}`} {...dropProps(f.id)}>
            <div className="plan-folder-head">
              <button className="btn ghost sm" onClick={() => toggle(f.id)} title={open ? "Replier" : "Déplier"}>
                <span className={`chev ${open ? "open" : ""}`}><Icon name="chevron" size={14} /></span>
                <Icon name="folder" /><b>{f.nom}</b>
              </button>
              <span className="muted small">{list.length} plan(s)</span>
              <span className="grow" />
              <button className="btn sm ghost icon" title="Renommer le dossier" onClick={() => renameFolder(f)}><Icon name="edit" size={14} /></button>
              <button className="btn sm ghost icon danger" title="Supprimer le dossier" onClick={() => removeFolder(f, list.length)}><Icon name="trash" size={14} /></button>
            </div>
            {open && (list.length
              ? <div className="cards">{list.map(card)}</div>
              : <div className="plan-folder-empty small muted">Dossier vide — glissez des plans ici, ou utilisez le bouton <Icon name="folder" size={13} /> d'un plan.</div>)}
          </section>
        );
      })}
      {hasFolders ? (
        (loose.length > 0 || dragPlan) && (
          <section className={`plan-folder root ${over === "" ? "drop" : ""}`} {...dropProps(null)}>
            <div className="plan-folder-head"><span className="muted small" style={{ padding: "4px 8px" }}>Hors dossier · {loose.length} plan(s)</span></div>
            {loose.length ? <div className="cards">{loose.map(card)}</div> : <div className="plan-folder-empty small muted">Déposez ici pour sortir le plan de son dossier.</div>}
          </section>
        )
      ) : (
        <div className="cards">{loose.map(card)}</div>
      )}
      {importing && <ImportDialog projectId={projectId} folders={folders ?? []} onClose={() => setImporting(false)} />}
      {indiceFor && <IndiceDialog plan={indiceFor} projectId={projectId} onClose={() => setIndiceFor(null)} />}
      {moveFor && <MoveDialog plan={moveFor} projectId={projectId} folders={folders ?? []} onClose={() => setMoveFor(null)} />}
    </div>
  );
}

function MoveDialog({ plan, projectId, folders, onClose }: { plan: PlanWithVersions; projectId: string; folders: PlanFolder[]; onClose: () => void }) {
  const [target, setTarget] = useState<string>(plan.plan.folder_id && folders.some((f) => f.id === plan.plan.folder_id) ? plan.plan.folder_id : "");
  const [nouveau, setNouveau] = useState("");
  const run = async () => {
    let fid: string | null = target || null;
    if (target === "__new") {
      if (!nouveau.trim()) return;
      fid = await createPlanFolder(projectId, nouveau.trim());
    }
    await movePlansToFolder([plan.plan.id], fid);
    onClose();
  };
  return (
    <Modal title={`Ranger « ${plan.plan.nom} »`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={target === "__new" && !nouveau.trim()} onClick={run}>Ranger</button></>}>
      <Field label="Dossier">
        <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Hors dossier</option>
          {folders.map((f) => <option key={f.id} value={f.id}>{f.nom}</option>)}
          <option value="__new">Nouveau dossier…</option>
        </select>
      </Field>
      {target === "__new" && (
        <Field label="Nom du nouveau dossier"><input className="input" autoFocus value={nouveau} placeholder="ex. Électricité, R+1…" onChange={(e) => setNouveau(e.target.value)} /></Field>
      )}
    </Modal>
  );
}

function usePdfPicker() {
  const [pdf, setPdf] = useState<LoadedPdf | null>(null);
  const [pages, setPages] = useState<PageInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const ui = useUi();
  const pick = async (files: File[]) => {
    const f = files.find((x) => x.name.toLowerCase().endsWith(".pdf"));
    if (!f) return ui.toast("Choisissez un fichier PDF", "error");
    setLoading(true);
    try {
      const p = await openLocalPdf(f);
      setPdf(p);
      setPages(await describePages(p.doc));
    } catch (e) {
      ui.toast(`PDF illisible : ${e}`, "error");
    } finally {
      setLoading(false);
    }
  };
  return { pdf, pages, loading, pick };
}

function ImportDialog({ projectId, folders, onClose }: { projectId: string; folders: PlanFolder[]; onClose: () => void }) {
  const { pdf, pages, loading, pick } = usePdfPicker();
  const [folder, setFolder] = useState("");
  const [choices, setChoices] = useState<Record<number, PageChoice>>({});
  const [busy, setBusy] = useState<{ msg: string; frac: number } | null>(null);
  const ui = useUi();
  const { go } = useApp();

  const base = pdf?.name.replace(/\.pdf$/i, "") ?? "";
  const toggle = (pg: PageInfo, on: boolean) => {
    const c = { ...choices };
    if (on) c[pg.index] = { page: pg, nom: pages!.length > 1 ? `${base} — p.${pg.index + 1}` : base, niveau: "", indice: "A" };
    else delete c[pg.index];
    setChoices(c);
  };
  const upd = (i: number, k: keyof PageChoice, v: string) => setChoices({ ...choices, [i]: { ...choices[i], [k]: v } });

  const run = async () => {
    const list = Object.values(choices).sort((a, b) => a.page.index - b.page.index);
    if (!list.length || !pdf) return;
    setBusy({ msg: "Enregistrement du PDF", frac: 0 });
    try {
      const res = await importNewPlans(projectId, pdf, list, (msg, frac) => setBusy({ msg, frac }));
      if (folder) await movePlansToFolder(res.map((r) => r.planId), folder);
      const sc = res.reduce((a, r) => a + r.scales, 0);
      ui.toast(`${res.length} plan(s) importé(s)${sc ? ` — ${sc} échelle(s) lue(s) dans le PDF` : ""}`, "ok");
      onClose();
      if (res.length === 1) go({ view: "plan", projectId, planId: res[0].planId, versionId: res[0].versionId });
    } catch (e) {
      ui.toast(`Import impossible : ${e}`, "error");
      setBusy(null);
    }
  };

  return (
    <Modal title="Importer des plans PDF" size="wide" onClose={() => !busy && onClose()}
      footer={busy ? undefined : <><button className="btn" onClick={onClose}>Annuler</button>
        <button className="btn primary" disabled={!Object.keys(choices).length} onClick={run}>Importer {Object.keys(choices).length || ""} plan(s)</button></>}>
      {busy ? (
        <div className="col" style={{ padding: "30px 10px" }}>
          <b>{busy.msg}…</b>
          <Progress value={busy.frac} />
          <span className="muted small">Le plan est découpé en tuiles pour un affichage fluide. Ne fermez pas l'application.</span>
        </div>
      ) : !pages ? (
        <DropZone accept=".pdf,application/pdf" onFiles={pick}>
          <Icon name="pdf" size={28} /><div><b>{loading ? "Lecture du PDF…" : "Déposez un PDF ici ou cliquez pour choisir"}</b></div>
          <div className="small">Export ArchiCAD conseillé : mise en page à 100 %, format papier réel.</div>
        </DropZone>
      ) : (
        <>
          {folders.length > 0 && (
            <Field label="Ranger dans le dossier">
              <select className="select" value={folder} onChange={(e) => setFolder(e.target.value)}>
                <option value="">Hors dossier</option>
                {folders.map((f) => <option key={f.id} value={f.id}>{f.nom}</option>)}
              </select>
            </Field>
          )}
          <div className="row between">
            <span className="muted">{pdf?.name} — {pages.length} page(s). Cochez les pages à importer.</span>
            <button className="btn sm" onClick={() => setChoices(Object.fromEntries(pages.map((pg) => [pg.index, choices[pg.index] ?? { page: pg, nom: pages.length > 1 ? `${base} — p.${pg.index + 1}` : base, niveau: "", indice: "A" }])))}>Tout cocher</button>
          </div>
          <div className="col">
            {pages.map((pg) => {
              const c = choices[pg.index];
              return (
                <div key={pg.index} className="row card" style={{ padding: 8, alignItems: "flex-start", gap: 12 }}>
                  <label className="check" style={{ marginTop: 4 }}><input type="checkbox" checked={!!c} onChange={(e) => toggle(pg, e.target.checked)} /></label>
                  <img src={pg.thumb} style={{ width: 120, border: "1px solid var(--line)", borderRadius: 4 }} />
                  <div className="col grow">
                    <div className="small muted">Page {pg.index + 1} · {pg.format}</div>
                    {c && (
                      <div className="grid3">
                        <Field label="Nom du plan"><input className="input" value={c.nom} onChange={(e) => upd(pg.index, "nom", e.target.value)} /></Field>
                        <Field label="Niveau / zone"><input className="input" value={c.niveau} placeholder="RDC, R+1…" onChange={(e) => upd(pg.index, "niveau", e.target.value)} /></Field>
                        <Field label="Indice"><input className="input" value={c.indice} onChange={(e) => upd(pg.index, "indice", e.target.value)} /></Field>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Modal>
  );
}

function IndiceDialog({ plan, projectId, onClose }: { plan: PlanWithVersions; projectId: string; onClose: () => void }) {
  const { pdf, pages, loading, pick } = usePdfPicker();
  const [page, setPage] = useState<number>(0);
  const [indice, setIndice] = useState(nextIndice(plan.current?.indice));
  const [busy, setBusy] = useState<{ msg: string; frac: number } | null>(null);
  const ui = useUi();
  const { go } = useApp();
  const run = async () => {
    if (!pdf || !pages) return;
    setBusy({ msg: "Enregistrement", frac: 0 });
    try {
      const r = await importNewIndice(plan.plan.id, plan.current, pdf, pages[page], indice.trim() || nextIndice(plan.current?.indice), (msg, frac) => setBusy({ msg, frac }));
      const notes = [
        r.scales ? `${r.scales} échelle(s) lue(s) dans le PDF` : r.copied ? `étalonnage de l'indice précédent repris (à contrôler)` : "plan à étalonner",
        r.sameSize ? null : "format de page différent : recalage conseillé pour le report des points",
      ].filter(Boolean).join(" · ");
      ui.toast(`Indice ${indice} importé — ${notes}`, "ok");
      onClose();
      go({ view: "plan", projectId, planId: plan.plan.id, versionId: r.versionId });
    } catch (e) {
      ui.toast(`Import impossible : ${e}`, "error");
      setBusy(null);
    }
  };
  return (
    <Modal title={`Nouvel indice — ${plan.plan.nom}`} onClose={() => !busy && onClose()}
      footer={busy ? undefined : <><button className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={!pages} onClick={run}>Importer l'indice</button></>}>
      {busy ? (
        <div className="col" style={{ padding: "20px 4px" }}><b>{busy.msg}…</b><Progress value={busy.frac} /></div>
      ) : (
        <>
          <div className="muted small">Indice actuel : <b>{plan.current?.indice}</b>. Après l'import, vous pourrez reporter les points ouverts sur le nouvel indice depuis le plan.</div>
          {!pages ? (
            <DropZone accept=".pdf,application/pdf" onFiles={pick}><Icon name="pdf" size={26} /><div><b>{loading ? "Lecture…" : "Déposez le PDF du nouvel indice"}</b></div></DropZone>
          ) : (
            <>
              <Field label="Page"><select className="select" value={page} onChange={(e) => setPage(+e.target.value)}>
                {pages.map((p) => <option key={p.index} value={p.index}>Page {p.index + 1} — {p.format}</option>)}
              </select></Field>
              <img src={pages[page].thumb} style={{ width: 220, alignSelf: "center", border: "1px solid var(--line)" }} />
            </>
          )}
          <Field label="Indice"><input className="input" value={indice} onChange={(e) => setIndice(e.target.value)} /></Field>
        </>
      )}
    </Modal>
  );
}
