"use client";
// components/reports/works/WorksReportPage.tsx
//
// Works report builder. Three steps:
//   1. the SimPRO job the work is done under (resumes its draft if any)
//   2. the inspection it comes from (those on the same site are offered) and
//      the issue codes to cover, with how many items each has
//   3. the item list: each item's status, After photo and note. On a phone
//      that's the whole screen; wider screens also show the report.
// After photos are taken or picked here, or matched from the job's SimPRO
// photos by their labels ("D10 L2 RS"): lib/reports/works/match.ts.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./WorksReportPage.module.css";
import WorksDocument, { PAGE_W } from "./WorksDocument";
import BuilderHeader, { HeaderButton } from "@/components/reports/shared/builder/BuilderHeader";
import JobStart, { simproRecordUrl } from "@/components/reports/shared/builder/JobStart";
import SaveReportModal from "@/components/reports/shared/SaveReportModal";
import { useHistory } from "@/components/reports/shared/builder/useHistory";
import { useDraftAutosave } from "@/components/reports/shared/builder/useDraftAutosave";
import { buildModel } from "@/lib/reports/inspection/generate";
import { LOGO_IMAGE } from "@/lib/reports/inspection/codes";
import { isInspectionData, libraryOf, type InspectionReportData } from "@/lib/reports/inspection/types";
import { compressImageDataUrl } from "@/lib/reports/compressImage";
import { deleteReportPhoto, uploadReportPhoto } from "@/lib/reports/uploadPhoto";
import { streamPhotoImport } from "@/lib/reports/streamPhotoImport";
import { matchJobPhotos } from "@/lib/reports/works/match";
import {
  STATUSES,
  beforeCards,
  codesFound,
  createWorksReport,
  isWorksData,
  itemOf,
  tally,
  type ItemStatus,
  type WorksCode,
  type WorksItem,
  type WorksJob,
  type WorksReportData,
} from "@/lib/reports/works/types";
import type { EnrichedJob } from "@/lib/simpro/types";

interface Props {
  onBack: () => void;
}

interface InspectionRow {
  key: string;
  ref: string;
  source?: "quote";
  kind: string;
  site: string;
  date: string;
  photos: number;
}

const LOGO = "/" + LOGO_IMAGE;
const KIND_LABEL: Record<string, string> = { building: "Building inspection", roof: "Roof inspection" };
const kindLabel = (k: string) => KIND_LABEL[k] ?? "Inspection";
const STATUS_CLASS: Record<ItemStatus, string> = { todo: "", done: styles.done, "not-done": styles.notDone, "no-access": styles.noAccess };

/** Today in Queensland, YYYY-MM-DD. */
const todayIso = () => new Date(Date.now() + 10 * 3600_000).toISOString().slice(0, 10);

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function fetchInspection(key: string): Promise<InspectionReportData | null> {
  const res = await fetch(`/api/inspection-reports/${encodeURIComponent(key)}`).catch(() => null);
  const json = res?.ok ? await res.json().catch(() => null) : null;
  return isInspectionData(json?.report) ? json.report : null;
}

export default function WorksReportPage({ onBack }: Props) {
  const [r, setR, history] = useHistory<WorksReportData | null>(null);
  const [job, setJob] = useState<{ id: string; data: EnrichedJob } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [me, setMe] = useState("");

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((d) => d?.name && setMe(String(d.name)))
      .catch(() => {});
  }, []);

  const update = useCallback((fn: (p: WorksReportData) => WorksReportData) => setR((p) => (p ? fn(p) : p)), [setR]);
  const setItem = (id: string, patch: Partial<WorksItem>) =>
    update((p) => ({ ...p, items: { ...p.items, [id]: { ...itemOf(p, id), ...patch } } }));
  const setStatus = (id: string, status: ItemStatus) =>
    setItem(id, status === "todo" ? { status, by: undefined, at: undefined } : { status, by: me || undefined, at: todayIso() });
  const setJobField = (patch: Partial<WorksJob>) => update((p) => ({ ...p, job: { ...p.job, ...patch } }));

  // ── Step 1: the job ───────────────────────────────────────────────────────
  const loadJob = async (n: string) => {
    if (loading) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [jRes, dRes] = await Promise.all([
        fetch(simproRecordUrl("job", n)).catch(() => null),
        fetch(`/api/works-reports/${n}`).catch(() => null),
      ]);
      if (!jRes?.ok) throw new Error(((await jRes?.json().catch(() => ({}))) as { error?: string })?.error ?? `Couldn't find job ${n} in SimPRO.`);
      const data: EnrichedJob = await jRes.json();
      const draft = dRes?.ok ? (await dRes.json().catch(() => null))?.report : null;
      setJob({ id: n, data });
      history.reset(isWorksData(draft) ? draft : null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load job");
    } finally {
      setLoading(false);
    }
  };

  // ── Autosave (not while photos are still on data: URLs) ───────────────────
  const [busy, setBusy] = useState<{ text: string } | null>(null);
  const { status: saveStatus } = useDraftAutosave(r ? `/api/works-reports/${r.jobId}` : null, r, { ready: !busy });

  // ── After photos: take / upload ───────────────────────────────────────────
  const addAfter = async (id: string, file: File) => {
    if (!r) return;
    setBusy({ text: "Uploading photo…" });
    try {
      const pid = `after_${Date.now()}`;
      const dataUrl = await compressImageDataUrl(await readBlobAsDataUrl(file));
      const url = await uploadReportPhoto(dataUrl, `works-reports/${r.jobId}/${pid}.jpg`);
      const prev = itemOf(r, id);
      if (prev.after?.from === "upload") deleteReportPhoto(prev.after.url);
      setItem(id, {
        after: { id: pid, url, name: file.name, from: "upload" },
        // A photo of the finished item: done, unless already marked otherwise.
        ...(prev.status === "todo" ? { status: "done" as const, by: me || undefined, at: todayIso() } : {}),
      });
    } finally {
      setBusy(null);
    }
  };
  const removeAfter = (id: string) => {
    if (!r) return;
    const a = itemOf(r, id).after;
    if (a?.from === "upload") deleteReportPhoto(a.url);
    setItem(id, { after: undefined });
  };

  // ── After photos: match the job's SimPRO photos by label ──────────────────
  const [matchMsg, setMatchMsg] = useState<string | null>(null);
  const matchGen = useRef(0);
  const matchPhotos = async () => {
    if (!r || busy) return;
    const gen = ++matchGen.current;
    setMatchMsg(null);
    setBusy({ text: "Reading the job's photos…" });
    try {
      const nRes = await fetch(`/api/simpro/jobs/${r.jobId}/attachments/names`);
      if (!nRes.ok) throw new Error("Couldn't list the job's photos in SimPRO.");
      const names: { id: string; simproId: string; name: string }[] = (await nRes.json()).photos ?? [];
      const insp = await fetchInspection(r.inspection.key);
      const lib = libraryOf(insp ?? {});
      const matches = matchJobPhotos(r, names, lib);
      if (!matches.size) {
        setMatchMsg(
          names.length
            ? `None of the job's ${names.length} photos matched an item still without an After photo. Name them with the location and code, e.g. “D10 L2 RS”.`
            : "The job has no photos in SimPRO yet.",
        );
        setBusy(null);
        return;
      }
      setBusy({ text: `Loading ${matches.size} photo${matches.size === 1 ? "" : "s"}…` });
      const skip = names.filter((n) => !matches.has(n.id)).map((n) => n.simproId);
      let got = 0;
      await new Promise<void>((resolve) => {
        streamPhotoImport(
          `/api/simpro/jobs/${r.jobId}/attachments?companyId=0`,
          (pid) => `works-reports/${r.jobId}/${pid}.jpg`,
          {
            isStale: () => matchGen.current !== gen,
            onPhoto: (photo) => {
              const itemId = matches.get(photo.id);
              if (!itemId) return;
              got++;
              history.silent((p) => {
                if (!p) return p;
                const prev = itemOf(p, itemId);
                return {
                  ...p,
                  items: {
                    ...p.items,
                    [itemId]: {
                      ...prev,
                      after: { id: photo.id, url: photo.url, name: photo.name, from: "simpro" },
                      ...(prev.status === "todo" ? { status: "done" as const, by: me || undefined, at: todayIso() } : {}),
                    },
                  },
                };
              });
            },
            onPhotoUploaded: (pid, url) =>
              history.silent((p) => {
                if (!p) return p;
                const itemId = matches.get(pid);
                if (!itemId || p.items[itemId]?.after?.id !== pid) return p;
                return { ...p, items: { ...p.items, [itemId]: { ...p.items[itemId], after: { ...p.items[itemId].after!, url } } } };
              }),
            onProgress: (loaded, total) => setBusy({ text: `Loading photos… ${loaded} of ${total}` }),
            onDone: () => resolve(),
            onError: (message) => {
              setMatchMsg(message);
              resolve();
            },
          },
          skip,
        );
      });
      if (matchGen.current === gen) setMatchMsg((m) => m ?? `Matched ${got} photo${got === 1 ? "" : "s"} from SimPRO to items, and marked them done.`);
    } catch (err) {
      setMatchMsg(err instanceof Error ? err.message : "Matching failed");
    } finally {
      if (matchGen.current === gen) setBusy(null);
    }
  };

  // ── Refresh from the inspection ───────────────────────────────────────────
  const refresh = async () => {
    if (!r || busy) return;
    setBusy({ text: "Reading the inspection…" });
    try {
      const insp = await fetchInspection(r.inspection.key);
      if (!insp) {
        setMatchMsg("The inspection report couldn't be found any more, so the items were left as they are.");
        return;
      }
      const before = beforeCards(insp, buildModel(insp), r.codes.map((c) => c.code));
      const gone = r.before.filter((b) => !before.some((x) => x.id === b.id)).length;
      const added = before.filter((b) => !r.before.some((x) => x.id === b.id)).length;
      update((p) => ({ ...p, before }));
      setMatchMsg(`Updated from the inspection: ${added} item${added === 1 ? "" : "s"} added, ${gone} removed.`);
    } finally {
      setBusy(null);
    }
  };

  // ── Start again (back to choosing the inspection) ─────────────────────────
  const startAgain = async () => {
    if (!r || !window.confirm("Start this works report again? Statuses, notes and After photos added here are deleted.")) return;
    await fetch(`/api/works-reports/${r.jobId}`, { method: "DELETE" }).catch(() => null);
    history.reset(null);
  };

  // ── Export ────────────────────────────────────────────────────────────────
  const [exporting, setExporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const exportPdf = async () => {
    if (!r || exporting) return;
    setExporting(true);
    try {
      const res = await fetch("/api/reports/export-works-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: r }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Export failed");
      const filename = decodeURIComponent(res.headers.get("X-Filename") ?? "") || `Works Report J${r.jobId}.pdf`;
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Export failed");
    } finally {
      setExporting(false);
    }
  };

  // ── Panel ↔ preview ───────────────────────────────────────────────────────
  const [editing, setEditing] = useState<string | null>(null);
  const [filter, setFilter] = useState<ItemStatus | "all">("all");
  const previewRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [zoom, setZoom] = useState(0.5);
  useLayoutEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const fit = () => setZoom(Math.max(0.15, Math.min(0.75, (el.clientWidth - 64) / PAGE_W)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [!!r]);
  const focus = (id: string, where: "panel" | "preview") => {
    setEditing(id);
    const root = where === "panel" ? panelRef.current : previewRef.current;
    root?.querySelector(`[data-item="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const counts = useMemo(() => (r ? tally(r) : null), [r]);
  const shown = r ? r.before.filter((b) => filter === "all" || itemOf(r, b.id).status === filter) : [];

  return (
    <div className={styles.root}>
      <BuilderHeader
        history={history}
        onBack={job ? () => (setJob(null), history.reset(null)) : onBack}
        title={r ? `${r.job.site} · Works report` : "New works report"}
        subtitle={r ? `Job ${r.jobId} · ${r.inspection.label} #${r.inspection.ref}` : job ? `Job ${job.id}` : "Not started"}
        badges={r && counts ? [`${r.before.length} items`, `${counts.done} done`] : undefined}
        status={busy ? { text: busy.text, busy: true } : r ? saveStatus : undefined}
      >
        {r && (
          <>
            <HeaderButton onClick={matchPhotos} disabled={!!busy}>
              Match job photos
            </HeaderButton>
            <HeaderButton onClick={exportPdf} disabled={!!busy || exporting}>
              {exporting ? "Exporting…" : "Download PDF"}
            </HeaderButton>
            <HeaderButton primary onClick={() => setSaving(true)} disabled={!!busy}>
              Save to SimPRO
            </HeaderButton>
          </>
        )}
      </BuilderHeader>

      {!job && (
        <JobStart
          title="New works report"
          sub={
            <>
              Enter the job the work is done under. Next you pick the inspection it comes from and the issues to cover, e.g. every{" "}
              <code>RS</code> rust spot.
            </>
          }
          loading={loading}
          error={loadError}
          onLoad={(n) => loadJob(n)}
        />
      )}

      {job && !r && (
        <Setup
          job={job}
          me={me}
          onCreate={(d) => {
            history.reset(d);
          }}
        />
      )}

      {r && counts && (
        <div className={styles.body}>
          <aside ref={panelRef} className={styles.panel}>
            <section className={styles.group}>
              <div className={styles.groupHead}>
                <h2 className={styles.groupTitle}>Issues</h2>
                <button className={styles.linkBtn} onClick={refresh} disabled={!!busy}>
                  Refresh from inspection
                </button>
              </div>
              <div className={styles.chips}>
                {r.codes.map((c) => (
                  <span key={c.code} className={styles.chip} style={{ cursor: "default" }}>
                    <span className={styles.code} style={{ background: c.bg, color: c.fg }}>
                      {c.code}
                    </span>
                    {c.name}
                    <span className={styles.count}>{r.before.filter((b) => b.codes.includes(c.code)).length}</span>
                  </span>
                ))}
              </div>
              {matchMsg && <p className={styles.note}>{matchMsg}</p>}
              <p className={styles.hint}>
                Add an After photo to each item, or name photos in SimPRO like the inspection (e.g. “D10 L2 RS”) and use Match job photos.
              </p>
            </section>

            <section className={styles.group}>
              <h2 className={styles.groupTitle}>Report</h2>
              <Field label="Title" value={r.job.title} onChange={(title) => setJobField({ title })} />
              <Field label="Prepared for" value={r.job.forName} onChange={(forName) => setJobField({ forName })} />
              <Field label="Prepared by" value={r.job.by} onChange={(by) => setJobField({ by })} />
              <Field label="Date" value={r.job.date} onChange={(date) => setJobField({ date })} />
            </section>

            <section className={styles.group}>
              <div className={styles.seg} role="radiogroup" aria-label="Show">
                <button className={filter === "all" ? styles.segOn : ""} onClick={() => setFilter("all")}>
                  All {r.before.length}
                </button>
                {STATUSES.map((s) => (
                  <button key={s.key} className={filter === s.key ? styles.segOn : ""} onClick={() => setFilter(s.key)}>
                    {s.label} {counts[s.key]}
                  </button>
                ))}
              </div>
            </section>

            <div className={styles.items}>
              {!shown.length && <div className={styles.empty}>No items here.</div>}
              {shown.map((b) => {
                const it = itemOf(r, b.id);
                return (
                  <div key={b.id} data-item={b.id} className={`${styles.item}${editing === b.id ? ` ${styles.itemOn}` : ""}`}>
                    <div className={styles.itemTop} onClick={() => focus(b.id, "preview")}>
                      <div className={styles.thumb} style={{ backgroundImage: b.url ? `url("${b.url}")` : undefined }} />
                      <div className={styles.itemText}>
                        <div className={styles.itemMeta}>
                          {b.chips.map((c) => (
                            <span key={c.code} className={styles.code} style={{ background: c.bg, color: c.fg }}>
                              {c.code}
                            </span>
                          ))}
                          <span>
                            {b.where ? `${b.where} · ` : ""}Photo {b.num}
                          </span>
                        </div>
                        <div className={styles.itemTitle}>{b.title}</div>
                      </div>
                    </div>
                    <div className={styles.seg} role="radiogroup" aria-label="Status">
                      {STATUSES.map((s) => (
                        <button
                          key={s.key}
                          role="radio"
                          aria-checked={it.status === s.key}
                          className={`${STATUS_CLASS[s.key]}${it.status === s.key ? ` ${styles.segOn}` : ""}`}
                          onClick={() => setStatus(b.id, s.key)}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                    <div className={styles.afterRow}>
                      {it.after && <div className={styles.thumb} style={{ backgroundImage: `url("${it.after.url}")` }} />}
                      <label className={styles.afterBtn}>
                        {it.after ? "Replace" : "Add After photo"}
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          disabled={!!busy}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (f) addAfter(b.id, f);
                          }}
                        />
                      </label>
                      {it.after && (
                        <button className={styles.linkBtn} onClick={() => removeAfter(b.id)}>
                          Remove
                        </button>
                      )}
                    </div>
                    <textarea
                      className={styles.input}
                      rows={2}
                      placeholder="Note (optional), e.g. treated and touched up in Dulux Weathershield"
                      value={it.note ?? ""}
                      onChange={(e) => setItem(b.id, { note: e.target.value || undefined })}
                    />
                    {it.status !== "todo" && (it.by || it.at) && (
                      <span className={styles.by}>
                        Marked {it.status === "done" ? "done" : it.status === "not-done" ? "not done" : "no access"}
                        {it.by ? ` by ${it.by}` : ""}
                        {it.at ? `, ${it.at}` : ""}
                      </span>
                    )}
                  </div>
                );
              })}
              <button className={styles.linkBtn} style={{ alignSelf: "flex-start", marginTop: 12 }} onClick={startAgain}>
                Start again
              </button>
            </div>
          </aside>

          <main ref={previewRef} className={styles.preview}>
            <div style={{ zoom }}>
              <WorksDocument data={r} logo={LOGO} photoUrl={(u) => u || null} screen editing={editing} onItemClick={(id) => focus(id, "panel")} />
            </div>
          </main>
        </div>
      )}

      {saving && r && (
        <SaveReportModal
          owner={{ kind: "Job", no: `#${r.jobId}` }}
          siteId={r.job.siteId}
          defaultFilename={`${r.job.title} - ${r.job.site || "Site"} - J${r.jobId}`}
          save={async (filename, d) => {
            const res = await fetch("/api/reports/export-works-pdf", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ report: r, filename, destinations: { job: d.owner, site: d.site } }),
            });
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "PDF generation failed.");
            const out = (want: boolean, v: string | null) =>
              want ? { success: v === "yes", error: v === "yes" ? undefined : "Upload failed" } : undefined;
            return {
              filename: decodeURIComponent(res.headers.get("X-Filename") ?? filename),
              owner: out(d.owner, res.headers.get("X-Saved-To-Job")),
              site: out(d.site, res.headers.get("X-Saved-To-Site")),
            };
          }}
          onClose={() => setSaving(false)}
        />
      )}
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>{label}</span>
      <input className={styles.input} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

// ── Step 2: the inspection and the issues ───────────────────────────────────

function Setup({ job, me, onCreate }: { job: { id: string; data: EnrichedJob }; me: string; onCreate: (d: WorksReportData) => void }) {
  const [list, setList] = useState<InspectionRow[] | null>(null);
  const [ref, setRef] = useState("");
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<InspectionRow | null>(null);
  const [insp, setInsp] = useState<{ data: InspectionReportData; codes: (WorksCode & { count: number })[] } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const search = async (q: { siteId?: string; ref?: string }) => {
    setSearching(true);
    setError(null);
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
    const res = await fetch(`/api/works-reports/inspections?${qs}`).catch(() => null);
    const rows: InspectionRow[] = res?.ok ? ((await res.json()).inspections ?? []) : [];
    setSearching(false);
    return rows;
  };

  useEffect(() => {
    search({ siteId: job.data.siteId }).then(setList);
  }, [job.data.siteId]);

  const pick = async (row: InspectionRow) => {
    setPicked(row);
    setInsp(null);
    setCodes([]);
    setError(null);
    const data = await fetchInspection(row.key);
    if (!data) {
      setError("Couldn't open that inspection report.");
      return;
    }
    const found = codesFound(data, buildModel(data));
    setInsp({ data, codes: found });
    if (!found.length) setError("That inspection has no coded items.");
  };

  const create = () => {
    if (!insp || !picked || !codes.length) return;
    const model = buildModel(insp.data);
    const chosen = insp.codes.filter((c) => codes.includes(c.code)).map(({ code, name, fg, bg }) => ({ code, name, fg, bg }));
    onCreate(
      createWorksReport({
        jobId: job.id,
        site: job.data.siteName || insp.data.job.site,
        address: job.data.siteAddress || insp.data.job.address,
        forName: job.data.clientName || job.data.preparedFor || insp.data.job.forName,
        siteId: job.data.siteId || insp.data.job.siteId,
        by: me,
        inspection: {
          key: picked.key,
          ref: picked.ref,
          source: picked.source,
          label: kindLabel(picked.kind),
          date: insp.data.job.date,
        },
        codes: chosen,
        before: beforeCards(insp.data, model, codes),
      }),
    );
  };

  return (
    <div className={styles.setup}>
      <h1 className={styles.h1}>Which inspection?</h1>
      <p className={styles.sub}>
        Job {job.id} · {job.data.siteName || job.data.name}. Pick the inspection report this work comes from.
      </p>

      {list === null ? (
        <p className={styles.hint}>Looking for inspections on this site…</p>
      ) : list.length ? (
        <div className={styles.pickList}>
          {list.map((row) => (
            <button key={row.key} className={`${styles.pick}${picked?.key === row.key ? ` ${styles.pickOn}` : ""}`} onClick={() => pick(row)}>
              <span>
                <div className={styles.pickMain}>
                  {kindLabel(row.kind)} · {row.source === "quote" ? "Quote" : "Job"} #{row.ref}
                </div>
                <div className={styles.pickSub}>
                  {row.site} · {row.date} · {row.photos} photos
                </div>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className={styles.note}>No inspection report found for this site. Enter its job or quote number below.</p>
      )}

      <div className={styles.row}>
        <input
          className={styles.input}
          placeholder="Another inspection: job or quote number"
          inputMode="numeric"
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key === "Enter" && ref.trim()) setList(await search({ ref: ref.trim() }));
          }}
        />
        <button className={styles.go} disabled={!ref.trim() || searching} onClick={async () => setList(await search({ ref: ref.trim() }))}>
          {searching ? "Finding…" : "Find"}
        </button>
      </div>

      {insp && insp.codes.length > 0 && (
        <>
          <h2 className={styles.h1} style={{ fontSize: 20, marginTop: 16 }}>
            Which issues?
          </h2>
          <p className={styles.sub}>Every photo in the inspection with these codes becomes an item.</p>
          <div className={styles.chips}>
            {insp.codes.map((c) => {
              const on = codes.includes(c.code);
              return (
                <button
                  key={c.code}
                  className={`${styles.chip}${on ? ` ${styles.chipOn}` : ""}`}
                  aria-pressed={on}
                  onClick={() => setCodes((cs) => (on ? cs.filter((x) => x !== c.code) : [...cs, c.code]))}
                >
                  <span className={styles.code} style={{ background: c.bg, color: c.fg }}>
                    {c.code}
                  </span>
                  {c.name}
                  <span className={styles.count}>{c.count}</span>
                </button>
              );
            })}
          </div>
          <div>
            <button className={styles.go} disabled={!codes.length} onClick={create}>
              Create works report
            </button>
          </div>
        </>
      )}
      {error && <div className={styles.error}>{error}</div>}
    </div>
  );
}
