"use client";
// components/reports/works/WorksReportPage.tsx
//
// Works report builder: the technicians' work list. Three steps:
//   1. the SimPRO job the work is done under (resumes its draft if any)
//   2. the inspection it comes from (those on the same site are offered) and
//      the issue codes to list (or all of them)
//   3. the list, grouped by code with each item's location, beside the
//      report preview (the list alone on a phone). Issues can be switched on
//      and off here at any time; Back always leads out to the reports.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./WorksReportPage.module.css";
import WorksDocument, { PAGE_W } from "./WorksDocument";
import BuilderHeader, { HeaderButton } from "@/components/reports/shared/builder/BuilderHeader";
import JobStart, { simproRecordUrl } from "@/components/reports/shared/builder/JobStart";
import SaveReportModal from "@/components/reports/shared/SaveReportModal";
import { useHistory } from "@/components/reports/shared/builder/useHistory";
import { useDraftAutosave } from "@/components/reports/shared/builder/useDraftAutosave";
import { buildModel } from "@/lib/reports/inspection/generate";
import { LOGO_IMAGE } from "@/lib/reports/inspection/codes";
import { isInspectionData, type InspectionReportData } from "@/lib/reports/inspection/types";
import {
  beforeCards,
  codesFound,
  createWorksReport,
  defaultTitle,
  groupsOf,
  isWorksData,
  type WorksCode,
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
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((d) => d?.name && setMe(String(d.name)))
      .catch(() => {});
  }, []);

  const update = useCallback((fn: (p: WorksReportData) => WorksReportData) => setR((p) => (p ? fn(p) : p)), [setR]);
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
      setMessage(null);
      history.reset(isWorksData(draft) ? draft : null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load job");
    } finally {
      setLoading(false);
    }
  };

  // The inspection behind the open list: every issue it found, to switch on and off.
  const [insp, setInsp] = useState<{ key: string; data: InspectionReportData; found: (WorksCode & { count: number })[] } | "missing" | null>(null);
  const inspKey = r?.inspection.key;
  useEffect(() => {
    if (!inspKey) return;
    let live = true;
    setInsp(null);
    fetchInspection(inspKey).then((data) => {
      if (!live) return;
      setInsp(data ? { key: inspKey, data, found: codesFound(data, buildModel(data)) } : "missing");
    });
    return () => {
      live = false;
    };
  }, [inspKey]);

  /** Issues on the list: their items re-read from the inspection. The title
   *  follows unless it was typed over. */
  const setCodes = (next: string[]) => {
    if (!r || !insp || insp === "missing") return;
    const codes = insp.found.filter((c) => next.includes(c.code)).map(({ code, name, fg, bg }) => ({ code, name, fg, bg }));
    const before = beforeCards(insp.data, buildModel(insp.data), codes.map((c) => c.code));
    update((p) => ({
      ...p,
      codes,
      before,
      job: p.job.title === defaultTitle(p.codes) ? { ...p.job, title: defaultTitle(codes) } : p.job,
    }));
  };

  const { status: saveStatus } = useDraftAutosave(r ? `/api/works-reports/${r.jobId}` : null, r, { ready: !busy });

  // ── Refresh from the inspection ───────────────────────────────────────────
  const refresh = async () => {
    if (!r || busy) return;
    setBusy("Reading the inspection…");
    try {
      const insp = await fetchInspection(r.inspection.key);
      if (!insp) {
        setMessage("The inspection report couldn't be found any more, so the list was left as it is.");
        return;
      }
      const before = beforeCards(insp, buildModel(insp), r.codes.map((c) => c.code));
      const gone = r.before.filter((b) => !before.some((x) => x.id === b.id)).length;
      const added = before.filter((b) => !r.before.some((x) => x.id === b.id)).length;
      update((p) => ({ ...p, before }));
      setMessage(`Updated from the inspection: ${added} item${added === 1 ? "" : "s"} added, ${gone} removed.`);
    } finally {
      setBusy(null);
    }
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
      const filename = decodeURIComponent(res.headers.get("X-Filename") ?? "") || `Work List J${r.jobId}.pdf`;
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
  /** key: "<code>:<photo id>" — an item listed under two codes is two places. */
  const focus = (key: string, where: "panel" | "preview") => {
    setEditing(key.split(":").slice(1).join(":"));
    const root = where === "panel" ? panelRef.current : previewRef.current;
    root?.querySelector(`[data-item="${CSS.escape(key)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <div className={styles.root}>
      <BuilderHeader
        history={history}
        onBack={onBack}
        title={r ? `${r.job.site} · Work list` : "New works report"}
        subtitle={r ? `Job ${r.jobId} · ${r.inspection.label} #${r.inspection.ref}` : job ? `Job ${job.id}` : "Not started"}
        badges={r ? [`${r.before.length} items`] : undefined}
        status={busy ? { text: busy, busy: true } : r ? saveStatus : undefined}
      >
        {r && (
          <>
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
              Enter the job the work is done under. Then pick the inspection it comes from and the issues to list (e.g. every{" "}
              <code>RS</code> rust spot, or all of them), grouped by code with where each one is.
            </>
          }
          loading={loading}
          error={loadError}
          onLoad={(n) => loadJob(n)}
        />
      )}

      {job && !r && <Setup job={job} me={me} onCreate={(d) => history.reset(d)} />}

      {r && (
        <div className={styles.body}>
          <aside ref={panelRef} className={styles.panel}>
            <section className={styles.group}>
              <div className={styles.groupHead}>
                <h2 className={styles.groupTitle}>Issues on the list</h2>
                {insp && insp !== "missing" && (
                  <button
                    className={styles.linkBtn}
                    onClick={() => setCodes(r.codes.length === insp.found.length ? [] : insp.found.map((c) => c.code))}
                  >
                    {r.codes.length === insp.found.length ? "Clear" : "Select all"}
                  </button>
                )}
              </div>
              {insp === null ? (
                <p className={styles.hint}>Reading the inspection…</p>
              ) : insp === "missing" ? (
                <p className={styles.note}>The inspection report can&apos;t be found any more, so the issues can&apos;t be changed.</p>
              ) : (
                <div className={styles.chips}>
                  {insp.found.map((c) => {
                    const on = r.codes.some((x) => x.code === c.code);
                    return (
                      <button
                        key={c.code}
                        className={`${styles.chip}${on ? ` ${styles.chipOn}` : ` ${styles.chipOff}`}`}
                        aria-pressed={on}
                        onClick={() => setCodes(on ? r.codes.filter((x) => x.code !== c.code).map((x) => x.code) : [...r.codes.map((x) => x.code), c.code])}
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
              )}
              {message && <p className={styles.note}>{message}</p>}
              <div className={styles.btnRow}>
                <button className={styles.linkBtn} onClick={refresh} disabled={!!busy}>
                  Refresh from inspection
                </button>
                <button className={styles.linkBtn} onClick={() => history.reset(null)}>
                  Use a different inspection
                </button>
              </div>
            </section>

            <section className={styles.group}>
              <h2 className={styles.groupTitle}>Report</h2>
              <Field label="Title" value={r.job.title} onChange={(title) => setJobField({ title })} />
              <Field label="Prepared for" value={r.job.forName} onChange={(forName) => setJobField({ forName })} />
              <Field label="Prepared by" value={r.job.by} onChange={(by) => setJobField({ by })} />
              <Field label="Date" value={r.job.date} onChange={(date) => setJobField({ date })} />
            </section>

            <div className={styles.items}>
              {!r.before.length && <div className={styles.empty}>No items: the inspection has no photos with these codes.</div>}
              {groupsOf(r).map((g) => (
                <div key={g.code.code} className={styles.list}>
                  <div className={styles.listHead}>
                    <span className={styles.code} style={{ background: g.code.bg, color: g.code.fg }}>
                      {g.code.code}
                    </span>
                    {g.code.name}
                    <span className={styles.count}>{g.items.length}</span>
                  </div>
                  {g.items.map((b) => {
                    const key = `${g.code.code}:${b.id}`;
                    return (
                      <div
                        key={key}
                        data-item={key}
                        className={`${styles.item}${editing === b.id ? ` ${styles.itemOn}` : ""}`}
                        onClick={() => focus(key, "preview")}
                      >
                        <div className={styles.itemTop}>
                          <div className={styles.thumb} style={{ backgroundImage: b.url ? `url("${b.url}")` : undefined }} />
                          <div className={styles.itemText}>
                            <div className={styles.itemTitle}>{b.where || "Location not tagged"}</div>
                            <div className={styles.itemMeta}>
                              Photo {b.num} · {b.title}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </aside>

          <main ref={previewRef} className={styles.preview}>
            <div style={{ zoom }}>
              <WorksDocument
                data={r}
                logo={LOGO}
                photoUrl={(u) => u || null}
                screen
                editing={editing}
                onItemClick={(id) => {
                  const g = groupsOf(r).find((x) => x.items.some((b) => b.id === id));
                  if (g) focus(`${g.code.code}:${id}`, "panel");
                }}
              />
            </div>
          </main>
        </div>
      )}

      {saving && r && (
        <SaveReportModal
          owner={{ kind: "Job", no: `#${r.jobId}` }}
          siteId={r.job.siteId}
          defaultFilename={`Work List - ${r.job.title} - ${r.job.site || "Site"} - J${r.jobId}`}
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
    // In the inspection's code order, whatever order they were clicked.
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

  const allOn = !!insp && insp.codes.length > 0 && codes.length === insp.codes.length;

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
          <div className={styles.groupHead} style={{ marginTop: 16 }}>
            <h2 className={styles.h1} style={{ fontSize: 20 }}>
              Which issues?
            </h2>
            <button className={styles.linkBtn} onClick={() => setCodes(allOn ? [] : insp.codes.map((c) => c.code))}>
              {allOn ? "Clear" : "Select all"}
            </button>
          </div>
          <p className={styles.sub}>Every photo in the inspection with these codes is listed, grouped by code.</p>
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
              Create work list
            </button>
          </div>
        </>
      )}
      {error && <div className={styles.error}>{error}</div>}
    </div>
  );
}
