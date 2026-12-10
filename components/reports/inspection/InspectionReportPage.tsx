"use client";
// components/reports/inspection/InspectionReportPage.tsx
//
// Inspection Report builder. Enter a job number and pick a building or roof
// inspection (each has its own code library and copy): the job details load from
// SimPRO and the job's photos stream in. Each photo's filename is its label
// (D10 L2 SH LF - note), and the whole report is generated from those labels
// and the code library — see lib/reports/inspection/generate.ts.
//
// Left: label check (rejected labels can be fixed in place), the site map
// (uploaded, captured from Google Maps, a job photo, or automatically a
// photo labelled MAP / Aerial), the cover photo (upload or job photo,
// repositioned by dragging it in the preview), the quote contact and the
// scope. The cover layout and report layout are fixed. Right: the live A4 preview. Map pins can be dragged on the site
// plan. The draft autosaves against the job number.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import styles from "./InspectionReportPage.module.css";
import AppleSelect from "./AppleSelect";
import MapCaptureModal, { type MapView } from "@/components/reports/shared/MapCaptureModal";
import SaveReportModal from "@/components/reports/shared/SaveReportModal";
import { useHistory } from "@/components/reports/shared/builder/useHistory";
import BuilderHeader, { HeaderButton } from "@/components/reports/shared/builder/BuilderHeader";
import DocEditor from "@/components/workspace/DocEditor";
import JobStart from "@/components/reports/shared/builder/JobStart";
import PageRail, { type RailRow } from "@/components/reports/shared/builder/PageRail";
import RichBox from "@/components/reports/shared/builder/RichBox";
import { CodeChips, PhotoGrid, PhotoTray } from "@/components/reports/shared/builder/PhotoGrid";
import SearchBox, { matches } from "@/components/reports/shared/builder/SearchBox";
import ToggleRow from "@/components/reports/shared/ToggleRow";
import PlanServices, { seedPlan } from "@/components/reports/shared/builder/PlanServices";
import { notesIsEmpty } from "@/lib/reports/richText";
import { formatTechNotes } from "@/lib/reports/techNotes";
import PanelResizer, { usePanelWidth } from "@/components/reports/shared/builder/PanelResizer";
import InspectionDocument, {
  InspectionMeasure,
  InspectionStyles,
  type InspectionAssets,
  type ZoneEdit,
} from "./InspectionDocument";
import ZoneShapeEditor from "./ZoneShapeEditor";
import { cleanShape, zoneShape, type Shape } from "@/lib/reports/inspection/shapes";
import { streamPhotoImport } from "@/lib/reports/streamPhotoImport";
import { compressImageDataUrl, compressMapImageDataUrl } from "@/lib/reports/compressImage";
import { deleteReportPhoto, uploadReportPhoto } from "@/lib/reports/uploadPhoto";
import { createUploadQueue } from "@/lib/reports/uploadQueue";
import { CARD_IMAGES, LOGO_IMAGE, type ImageKey, type Library } from "@/lib/reports/inspection/codes";
import { draftKeyFor, libraryFrom, readTag } from "@/lib/reports/settings/library";
import type { Preset, ReportSettings } from "@/lib/reports/settings/types";
import { useReportSettings } from "@/lib/reports/settings/useReportSettings";
import { buildModel, paginate, PAGE_W, type Block, type PhotoView, type SectionKey } from "@/lib/reports/inspection/generate";
import {
  createInspectionReport,
  isInspectionData,
  libraryOf,
  settingsOf,
  composeLabel,
  photoLabel,
  fixOf,
  parseLabel,
  reportImages,
  CONTACTS,
  DEFAULT_COVER_POS,
  type CoverPos,
  type ImageChoice,
  type InspectionJob,
  type InspectionPhoto,
  sectionHidden,
  zoneTone,
  type InspectionReportData,
} from "@/lib/reports/inspection/types";
import type { EnrichedJob } from "@/lib/simpro/types";
import { simproBase, simproRecordUrl, type SimproSource } from "@/components/reports/shared/builder/JobStart";
import ConfirmDetails from "@/components/reports/shared/builder/ConfirmDetails";
import { PHOTO_TOOLS_CSS } from "@/components/reports/shared/builder/PhotoTools";

/** Where a report's drafts and photos are kept: the job number, or Q + the
 *  quote number, so a quote and a job with the same number don't collide. */
const ownerKey = (source: SimproSource | undefined, id: string) => (source === "quote" ? `Q${id}` : id);
import { useDraftAutosave } from "@/components/reports/shared/builder/useDraftAutosave";
import Slider from "@/components/ui/Slider";
import CropModal from "@/components/reports/shared/builder/CropModal";
import InfoTip from "@/components/reports/shared/builder/InfoTip";

interface Props {
  onBack: () => void;
}

type ExportState =
  | { phase: "idle" }
  | { phase: "exporting" }
  | { phase: "done" }
  | { phase: "error"; message: string };


const pub = (rel: string) => "/" + rel;
const ASSETS: InspectionAssets = {
  logo: pub(LOGO_IMAGE),
  images: Object.fromEntries(
    Object.entries(CARD_IMAGES).map(([k, rel]) => [k, pub(rel)]),
  ) as Record<ImageKey, string>,
};


function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

const CONTACT_OPTIONS = CONTACTS.map((c) => ({ value: c.name, label: c.name, detail: c.title || undefined }));

type Kept = Pick<InspectionPhoto, "label" | "title" | "desc" | "pos" | "off" | "order" | "fix" | "fixed" | "after">;

type Sel = "cover" | SectionKey;
const SECTION_ORDER: SectionKey[] = ["about", "map", "defects", "findings", "index", "summary", "plan", "works"];
const SECTION_NAMES: Record<SectionKey, string> = {
  about: "About this report",
  map: "Site map",
  defects: "Defects explained",
  findings: "Findings",
  index: "Location index",
  summary: "Summary",
  plan: "Maintenance plan",
  works: "Recommended works",
};
/** Sections the builder can leave out (the rest always print). */
const HIDEABLE: Sel[] = ["map", "defects", "index", "summary", "plan"];

/** The section a clicked key on the page belongs to. */
function sectionOfKey(key: string): Sel {
  const [a, b] = key.split(".");
  if (a === "sec") return b as SectionKey;
  if (key === "job.scope" || a === "about" || a === "ex") return "about";
  if (key === "job.technicianNotes") return "findings";
  if (key === "job.contact" || a === "works" || a === "extra") return "works";
  if (a === "job") return "cover";
  if (a === "map") return "map";
  if (a === "defect") return "defects";
  if (a === "sum") return "summary";
  if (a === "plan") return "plan";
  return "cover";
}



export default function InspectionReportPage({ onBack }: Props) {
  const [r, setR, history] = useHistory<InspectionReportData | null>(null);
  // After loading, the details are confirmed before the report opens.
  const [confirmed, setConfirmed] = useState(false);
  const settings = useReportSettings();
  // The report and type picked to start with ("roof" + "membrane").
  const [pick, setPick] = useState<{ report: string; type?: string }>({ report: "building" });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [folders, setFolders] = useState<{ id: number; name: string }[]>([]);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState({ loaded: 0, total: 0 });
  const [importError, setImportError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [exp, setExp] = useState<ExportState>({ phase: "idle" });

  const importGen = useRef(0);

  const update = useCallback((fn: (prev: InspectionReportData) => InspectionReportData) => {
    setR((prev) => (prev ? fn(prev) : prev));
  }, []);
  const setJob = (patch: Partial<InspectionJob>) => update((p) => ({ ...p, job: { ...p.job, ...patch } }));

  // ── Photo import ──────────────────────────────────────────────────────────
  // Replaces the draft's SimPRO photos with the job's current attachments,
  // keeping photos uploaded in the builder and any label already fixed.
  const importPhotos = useCallback((jobId: string, folder: string, keepLabels: Map<string, Kept>, source?: SimproSource) => {
    const gen = ++importGen.current;
    setImporting(true);
    setImportError(null);
    setProgress({ loaded: 0, total: 0 });
    // SimPRO's photos arriving: not edits, so no undo steps.
    history.silent((prev) => (prev ? { ...prev, photos: prev.photos.filter((p) => p.uploaded) } : prev));
    const folderQ = folder !== "all" ? `&folderId=${encodeURIComponent(folder)}` : "";
    const finish = () => {
      if (importGen.current === gen) setImporting(false);
    };
    streamPhotoImport(
      `${simproBase(source, jobId)}/attachments?companyId=0${folderQ}`,
      (photoId) => `inspection-reports/${ownerKey(source, jobId)}/${photoId}.jpg`,
      {
        isStale: () => importGen.current !== gen,
        onPhoto: (photo) =>
          history.silent((prev) =>
            !prev || prev.photos.some((x) => x.id === photo.id)
              ? prev
              : {
                  ...prev,
                  photos: [
                    ...prev.photos,
                    {
                      id: photo.id,
                      name: photo.name,
                      url: photo.url,
                      dateAdded: photo.dateAdded,
                      ...keepLabels.get(photo.id),
                    },
                  ],
                },
          ),
        onPhotoUploaded: (id, url) =>
          history.silent((prev) =>
            prev ? { ...prev, photos: prev.photos.map((x) => (x.id === id ? { ...x, url } : x)) } : prev,
          ),
        onProgress: (loaded, total) => setProgress({ loaded, total }),
        onDone: finish,
        onError: (message) => {
          if (importGen.current === gen) setImportError(message);
          finish();
        },
      },
    );
  }, []);

  const reimport = (folder?: string) => {
    if (!r) return;
    const f = folder ?? r.folder;
    // Labels, titles and descriptions typed here survive a re-import.
    const keep = new Map<string, Kept>(
      r.photos
        .filter((p) => p.label != null || p.title != null || p.desc != null || p.pos != null || p.off || p.order != null || p.fix || p.fixed)
        .map((p) => [p.id, { label: p.label, title: p.title, desc: p.desc, pos: p.pos, off: p.off, order: p.order, fix: p.fix, fixed: p.fixed, after: p.after }]),
    );
    if (folder != null) update((p) => ({ ...p, folder: f }));
    importPhotos(r.jobId, f, keep, r.source);
  };

  // ── Load (or resume) a job ────────────────────────────────────────────────
  // fresh: Reload from SimPRO, the saved draft discarded and the report built
  // again from SimPRO alone, as the same report and type.
  const loadJob = useCallback(async (input: string, source: SimproSource = "job", fresh?: { report: string; type?: string }) => {
    const jobId = input.trim().replace(/^#/, "");
    const what = source === "quote" ? "quote" : "job";
    if (!jobId || loading) return;
    const want = fresh ?? pick;
    setLoading(true);
    setLoadError(null);
    const safe = (url: string) => fetch(url).catch(() => null);
    const [jRes, dRes, fRes, tRes] = await Promise.all([
      safe(simproRecordUrl(source, jobId)),
      fresh ? Promise.resolve(null) : safe(`/api/inspection-reports/${draftKeyFor(settings, ownerKey(source, jobId), want.report, want.type)}`),
      safe(`${simproBase(source, jobId)}/attachments/folders?companyId=0`),
      safe(`${simproBase(source, jobId)}/technician-notes`),
    ]);
    try {
      if (!jRes?.ok) {
        const data = await jRes?.json().catch(() => ({}));
        throw new Error(data?.error ?? `Couldn't find ${what} ${jobId} in SimPRO.`);
      }
      const job: EnrichedJob = await jRes.json();
      const draftJson = dRes?.ok ? await dRes.json().catch(() => null) : null;
      const draft = isInspectionData(draftJson?.report) ? draftJson.report : null;
      const folderList = fRes?.ok ? ((await fRes.json()).folders ?? []) : [];

      let next: InspectionReportData;
      if (draft) {
        // Keep the draft's edits; only fill fields it's missing.
        // A resumed draft keeps the settings it was started with.
        const blank = createInspectionReport(jobId, job, settingsOf(draft), want.report, want.type);
        const j = { ...draft.job };
        (Object.keys(j) as (keyof InspectionJob)[]).forEach((k) => {
          if (!j[k]) j[k] = blank.job[k];
        });
        next = { ...draft, kind: want.report, type: draft.type ?? want.type, jobId, job: j };
      } else {
        next = createInspectionReport(jobId, job, settings, want.report, want.type);
      }
      if (source === "quote") next = { ...next, source: "quote" };
      // The technicians' notes from SimPRO fill an empty comments box.
      const techNotes = tRes?.ok ? formatTechNotes((await tRes.json().catch(() => ({}))).notes ?? []) : "";
      if (techNotes && notesIsEmpty(next.job.technicianNotes ?? "")) next = { ...next, job: { ...next.job, technicianNotes: techNotes } };

      importGen.current++; // drop any import still running for another job
      setImporting(false);
      setFolders(folderList);
      setSaveStatus("idle");
      setExp({ phase: "idle" });
      setConfirmed(false);
      // A job loaded: a new undo history.
      history.reset(next);
      if (!next.photos.some((p) => !p.uploaded)) importPhotos(jobId, next.folder, new Map(), next.source);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load job");
    } finally {
      setLoading(false);
    }
  }, [pick, settings, loading, importPhotos]);

  const [reloading, setReloading] = useState(false);
  // Reload from SimPRO: nothing kept. The saved draft (and its photo copies)
  // is deleted and the report built again from the job as it is now.
  const reloadFromSimpro = useCallback(async () => {
    if (!r) return;
    const ok = window.confirm(
      "Reload this report fresh from SimPRO? The job details, technician notes and every photo are read again. Everything changed here is discarded: labels, wording, the site map, sections and uploads.",
    );
    if (!ok) return;
    const report = r.kind ?? "building";
    importGen.current++; // stop any photo import still running
    // No autosave until the fresh report is in: a save still pending for the
    // old one would write it back after the delete.
    setReloading(true);
    try {
      await fetch(`/api/inspection-reports/${draftKeyFor(settingsOf(r), ownerKey(r.source, r.jobId), report, r.type)}`, { method: "DELETE" }).catch(() => null);
      await loadJob(r.jobId, r.source ?? "job", { report, type: r.type });
    } finally {
      setReloading(false);
    }
  }, [r, loadJob]);

  // ── Autosave (never mid-import: photos sit on data: URLs until uploaded) ──
  const { status: saveStatus, setStatus: setSaveStatus } = useDraftAutosave(
    r ? `/api/inspection-reports/${draftKeyFor(settingsOf(r), ownerKey(r.source, r.jobId), r.kind ?? "building", r.type)}` : null,
    r,
    { ready: !importing && !uploading && !reloading },
  );

  // ── Generate, measure, paginate ───────────────────────────────────────────
  const model = useMemo(() => (r ? buildModel(r) : null), [r]);
  const measureRef = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let live = true;
    document.fonts.ready.then(() => live && setFontsReady(true));
    return () => {
      live = false;
    };
  }, []);
  // Pins don't change any block's height, so dragging one doesn't re-measure.
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const next: Record<string, number> = {};
    let changed = false;
    el.querySelectorAll<HTMLElement>("[data-bk]").forEach((n) => {
      const k = n.dataset.bk!;
      next[k] = n.offsetHeight;
      if (!(k in heights) || Math.abs(heights[k] - next[k]) > 1) changed = true;
    });
    if (changed) setHeights(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r?.photos, r?.job, r?.text, r?.hidden, !!model?.mapPhotoId, fontsReady, !!model, confirmed]);
  const layout = useMemo(() => (model ? paginate(model.blocks, heights, model.works.pages.length, model.toc.length) : null), [model, heights]);

  const urlById = useMemo(() => new Map((r ? reportImages(r) : []).map((p) => [p.id, p.url])), [r]);
  const photoUrl = useCallback((id: string | null) => (id ? (urlById.get(id) ?? null) : null), [urlById]);

  // ── Preview zoom (fixed 1280px pages, scaled to the column) ───────────────
  const previewRef = useRef<HTMLElement>(null);
  const [zoom, setZoom] = useState(0.5);
  useLayoutEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const fit = () => {
      const z = Math.max(0.15, Math.min(0.75, (el.clientWidth - 64) / PAGE_W));
      setZoom((prev) => (Math.abs(prev - z) > 0.003 ? z : prev));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [!!r, confirmed]);

  // ── Map pins ──────────────────────────────────────────────────────────────
  const onPinPointerDown = useCallback(
    (zone: string, e: ReactPointerEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const box = e.currentTarget.parentElement!.getBoundingClientRect();
      const move = (ev: PointerEvent) => {
        const x = Math.min(97, Math.max(3, ((ev.clientX - box.left) / box.width) * 100));
        const y = Math.min(96, Math.max(4, ((ev.clientY - box.top) / box.height) * 100));
        update((p) => ({
          ...p,
          pins: { ...p.pins, [zone]: [Math.round(x * 10) / 10, Math.round(y * 10) / 10] },
        }));
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [update],
  );

  // ── Zone sections ─────────────────────────────────────────────────────────
  // A tech picks a zone in the panel and draws its section on the map in the
  // preview (ZoneShapeEditor), then edits it there. The editor hands over a
  // shape once per edit; each edit is an undo step (the report's history).
  const [drawZone, setDrawZone] = useState<string | null>(null);
  const [selZone, setSelZone] = useState<string | null>(null);
  const writeShape = useCallback(
    (zone: string, shape: Shape | undefined) =>
      update((p) => {
        const shapes = { ...p.shapes };
        const boxes = { ...p.boxes };
        // A redrawn zone leaves its old rectangle behind for good.
        delete boxes[zone];
        if (shape && shape.length >= 3) shapes[zone] = cleanShape(shape);
        else delete shapes[zone];
        return { ...p, shapes, boxes };
      }),
    [update],
  );
  const setShape = useCallback(
    (zone: string, shape: Shape | null) => {
      writeShape(zone, shape ?? undefined);
    },
    [writeShape],
  );
  const pickZone = useCallback((zone: string | null) => {
    setSelZone(zone);
    if (zone) setSel("map");
  }, []);
  const zoneEdit: ZoneEdit = {
    Editor: ZoneShapeEditor,
    drawZone,
    selected: selZone,
    zoom,
    onSelect: pickZone,
    onCommit: setShape,
    onDrawEnd: () => setDrawZone(null),
  };

  // ── Site map & cover images ───────────────────────────────────────────────
  const [imgBusy, setImgBusy] = useState<null | "map" | "cover">(null);
  const [imgError, setImgError] = useState<{ which: "map" | "cover"; message: string } | null>(null);
  const [mapModal, setMapModal] = useState(false);
  const [picker, setPicker] = useState<null | "map" | "cover">(null);
  const mapFileRef = useRef<HTMLInputElement>(null);
  const coverFileRef = useRef<HTMLInputElement>(null);

  const setChoice = (which: "map" | "cover", c: ImageChoice | null) =>
    update((p) =>
      which === "map" ? { ...p, siteMap: c } : { ...p, cover: c, coverPos: { ...DEFAULT_COVER_POS } },
    );

  // Compress + upload to Blob, then make it the site map or cover.
  const saveImage = async (
    which: "map" | "cover",
    dataUrl: string,
    source: "upload" | "satellite",
    view?: MapView,
  ) => {
    if (!r) return;
    setImgBusy(which);
    setImgError(null);
    try {
      const url = await uploadReportPhoto(
        await compressMapImageDataUrl(dataUrl),
        `inspection-reports/${ownerKey(r.source, r.jobId)}/${which}_${Date.now()}.jpg`,
      );
      setChoice(which, { source, url, ...(view ?? {}) });
      setPicker(null);
    } catch (err) {
      setImgError({ which, message: err instanceof Error ? err.message : "Upload failed." });
    } finally {
      setImgBusy(null);
    }
  };

  const onFile = (which: "map" | "cover") => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) await saveImage(which, await readBlobAsDataUrl(f), "upload");
  };

  // ── Cover reposition: drag on the preview's cover, zoom in the panel ──────
  const setCoverPos = (patch: Partial<CoverPos>) =>
    update((p) => ({ ...p, coverPos: { ...(p.coverPos ?? DEFAULT_COVER_POS), ...patch } }));

  const onCoverPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (!model?.coverPhotoId) return;
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      const start = { cx: e.clientX, cy: e.clientY, ...model.coverPos };
      const clamp = (v: number) => Math.min(100, Math.max(0, v));
      const move = (ev: PointerEvent) => {
        // Dragging right moves the photo right, i.e. the focal point left.
        const dx = ((ev.clientX - start.cx) / box.width) * 100 * 1.5;
        const dy = ((ev.clientY - start.cy) / box.height) * 100 * 1.5;
        update((p) => ({
          ...p,
          coverPos: {
            zoom: start.zoom,
            x: Math.round(clamp(start.x - dx / start.zoom) * 10) / 10,
            y: Math.round(clamp(start.y - dy / start.zoom) * 10) / 10,
          },
        }));
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [model?.coverPhotoId, model?.coverPos, update],
  );

  // ── Upload & tag photos ───────────────────────────────────────────────────
  const photoFileRef = useRef<HTMLInputElement>(null);

  const uploadPhotos = async (files: File[]) => {
    if (!r || !files.length) return;
    const jobId = r.jobId;
    const stamp = Date.now();
    const schedule = createUploadQueue(4);
    let done = 0;
    setUploading({ done, total: files.length });
    const added = await Promise.all(
      files.map((file, n) =>
        schedule(async () => {
          // The trailing number keeps upload order (see uploadOrd in generate.ts).
          const id = `upload_${stamp}${String(n).padStart(3, "0")}`;
          const dataUrl = await compressImageDataUrl(await readBlobAsDataUrl(file));
          const url = await uploadReportPhoto(dataUrl, `inspection-reports/${ownerKey(r.source, jobId)}/${id}.jpg`);
          const photo: InspectionPhoto = { id, name: file.name, url, uploaded: true };
          setR((prev) => (prev ? { ...prev, photos: [...prev.photos, photo] } : prev));
          setUploading({ done: ++done, total: files.length });
          return photo;
        }),
      ),
    );
    setUploading(null);
  };

  const removePhoto = (photo: InspectionPhoto) => {
    update((p) => ({ ...p, photos: p.photos.filter((x) => x.id !== photo.id) }));
    deleteReportPhoto(photo.url);
  };

  // ── Labels needing attention ──────────────────────────────────────────────

  const setPhoto = (id: string, patch: Partial<Kept>) =>
    update((p) => ({ ...p, photos: p.photos.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));

  // Click a photo on the page to edit it; the panel shows just that photo.
  const [editing, setEditing] = useState<string | null>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const photoViews = useMemo(() => {
    const out: PhotoView[] = [];
    for (const b of model?.blocks ?? [])
      if (b.type === "row") for (const v of b.photos) if (!out.some((x) => x.id === v.id)) out.push(v);
    return out;
  }, [model]);
  const offPhotos = r?.photos.filter((p) => p.off) ?? [];
  /** Drag in the grid: the new order, kept within each zone and code. */
  const movePhoto = (from: number, to: number) => {
    const ids = photoViews.map((v) => v.id);
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    update((p) => ({ ...p, photos: p.photos.map((x) => (ids.includes(x.id) ? { ...x, order: ids.indexOf(x.id) } : x)) }));
  };
  const pickPhoto = (id: string | null, scroll = false) => {
    setEditing(id);
    if (id && scroll)
      requestAnimationFrame(() =>
        docRef.current?.querySelector(`[data-photo="${id}"]`)?.scrollIntoView({ block: "center" }),
      );
  };

  // ── Sections: rail, panel and click-to-edit ───────────────────────────────
  const [sel, setSel] = useState<Sel>("cover");
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const panel = usePanelWidth("ir-panel-width", 360);
  const secOf = (k: SectionKey) => model?.sections.find((s) => s.key === k);
  const pageOf = (k: Sel) => (k === "cover" ? 1 : layout?.secPage[k]);
  const railRows: RailRow[] = (["cover", ...SECTION_ORDER] as Sel[]).map((key) => {
    if (key === "cover") return { id: key, name: "Cover", num: "C" };
    const s = secOf(key);
    const hidden = !!r && sectionHidden(r, key);
    // Site map needs zones, the index needs locations: without them the
    // section is left out on its own.
    const absent = !s && !hidden;
    return {
      id: key,
      name: s?.title ?? SECTION_NAMES[key],
      num: pageOf(key) != null ? String(pageOf(key)).padStart(2, "0") : "",
      hideable: HIDEABLE.includes(key),
      hidden,
      absent,
      title: absent ? (key === "plan" ? "No services picked yet" : "Nothing to show: no photo is tagged with a location") : undefined,
    };
  });
  const scrollToPage = (n: number | undefined) =>
    n && requestAnimationFrame(() => docRef.current?.querySelector(`[data-pageno="${n}"]`)?.scrollIntoView({ block: "start" }));
  const pickSection = (k: Sel, scroll = false) => {
    setSel(k);
    setEditing(null);
    setFocusKey(null);
    if (scroll) scrollToPage(pageOf(k));
  };
  const editKey = (key: string) => {
    setSel(sectionOfKey(key));
    setEditing(null);
    setFocusKey(key);
  };
  // Clicked text on the page: bring its field into view and focus it.
  useEffect(() => {
    if (!focusKey) return;
    const id = requestAnimationFrame(() => {
      const el = panelRef.current?.querySelector<HTMLElement>(`[data-field="${focusKey}"]`);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      el.querySelector<HTMLElement>("input, textarea, .tiptap")?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [focusKey, sel]);

  const setText = (key: string, v: string | undefined) =>
    update((p) => {
      const text = { ...p.text };
      if (v === undefined) delete text[key];
      else text[key] = v;
      return { ...p, text };
    });
  /** An editable wording: the edit if there is one, else what's printed. */
  const txt = (key: string, printed: string) => ({
    fieldKey: key,
    value: r?.text?.[key] ?? printed,
    onChange: (v: string) => setText(key, v),
    onReset: r?.text?.[key] != null ? () => setText(key, undefined) : undefined,
  });
  const exBlock = model?.blocks.find((b): b is Extract<Block, { type: "ex" }> => b.type === "ex");
  const sumBlock = model?.blocks.find((b): b is Extract<Block, { type: "sum" }> => b.type === "sum");
  const defectBlocks = (model?.blocks ?? []).filter((b): b is Extract<Block, { type: "defect" }> => b.type === "defect");

  const editPhoto = editing ? r?.photos.find((p) => p.id === editing) : undefined;
  // A photo whose label stops parsing drops off the page; keep editing it.
  const editView: PhotoView | undefined = editPhoto
    ? (photoViews.find((v) => v.id === editPhoto.id) ?? { id: editPhoto.id, num: "—", chips: [], gname: "", where: "", note: "", autoName: "", autoNote: "" })
    : undefined;

  const setLabel = (id: string, label: string | undefined) =>
    update((p) => ({
      ...p,
      // undefined drops the override (and the key, once saved as JSON).
      photos: p.photos.map((x) => (x.id === id ? { ...x, label } : x)),
    }));

  // ── Export ────────────────────────────────────────────────────────────────
  const canExport = !!r && !!model && model.parsed.length > 0 && !importing && !uploading;
  const exportPdf = async () => {
    if (!r || !canExport || exp.phase === "exporting") return;
    setExp({ phase: "exporting" });
    try {
      const res = await fetch("/api/reports/export-inspection-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ report: r }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Export failed");
      }
      const filename =
        decodeURIComponent(res.headers.get("X-Filename") ?? "") || `Inspection Report ${r.source === "quote" ? "Q" : "J"}${r.jobId}.pdf`;
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExp({ phase: "done" });
    } catch (err) {
      setExp({ phase: "error", message: err instanceof Error ? err.message : "Export failed" });
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────
  const lib = r ? libraryOf(r) : libraryFrom(settings, pick.report, pick.type);
  // The photos panel's search: title, file name, codes (and their names),
  // location and photo number.
  const [photoQuery, setPhotoQuery] = useState("");
  const foundPhotos = useMemo(() => {
    if (!photoQuery.trim()) return [];
    const nameOf = new Map((r?.photos ?? []).map((p) => [p.id, p.name ?? ""]));
    return photoViews.filter((v) =>
      matches([v.gname, nameOf.get(v.id), v.where, v.num, ...v.chips.flatMap((c) => [c.code, lib.codeMap[c.code]?.name ?? ""])].join(" "), photoQuery),
    );
  }, [photoQuery, photoViews, r?.photos, lib]);

  return (
    <div className={styles.root}>
      <InspectionStyles />
      <style dangerouslySetInnerHTML={{ __html: PHOTO_TOOLS_CSS }} />
      <BuilderHeader
          history={history}
        onBack={onBack}
        title={r ? `${r.job.site} · ${lib.label}` : "New inspection report"}
        subtitle={r ? `${r.source === "quote" ? "Quote" : "Job"} ${r.jobId} · ${r.job.forName}` : "Not started"}
        status={r ? (importing ? { text: "Loading photos…", busy: true } : saveStatus) : undefined}
      >
        {r && confirmed && (
          <>
            <HeaderButton onClick={reloadFromSimpro} disabled={loading || importing || reloading}>
              {loading ? "Reloading…" : "Reload from SimPRO"}
            </HeaderButton>
            <HeaderButton onClick={exportPdf} disabled={!canExport || exp.phase === "exporting"}>
              {exp.phase === "exporting" ? "Exporting…" : "Download PDF"}
            </HeaderButton>
            <HeaderButton primary onClick={() => setSaving(true)} disabled={!canExport}>
              Save to SimPRO
            </HeaderButton>
          </>
        )}
      </BuilderHeader>

      {!r && (
        <JobStart
          title="New inspection report"
          sub={
            <>
              Enter a job or quote number. The report is generated from its photo labels, e.g.{" "}
              <code>D10 L2 SH LF - awning screws backing out</code>.
            </>
          }
          action="Generate"
          loading={loading}
          error={loadError}
          quotes
          onLoad={(n, src) => loadJob(n, src)}
        >
            <ReportPicker settings={settings} pick={pick} onPick={setPick} />
        </JobStart>
      )}

      {r && !confirmed && (
        <ConfirmDetails
          title="Confirm the details"
          sub={
            <>
              {r.source === "quote" ? "Quote" : "Job"} {r.jobId} · {lib.label}
              {lib.type ? ` · ${settingsOf(r).reports.find((x) => x.key === r.kind)?.types.find((t) => t.key === lib.type)?.name ?? ""}` : ""}. Check
              what goes on the cover, then open the report. Everything can still be changed in the report.
            </>
          }
          fields={[
            { key: "site", label: "Site", value: r.job.site },
            { key: "address", label: "Address", value: r.job.address },
            { key: "forName", label: "Prepared for", value: r.job.forName },
            { key: "by", label: "Prepared by", value: r.job.by },
            { key: "byTitle", label: "Title", value: r.job.byTitle },
            { key: "date", label: "Date", value: r.job.date },
            { key: "contact", label: "Quote contact", value: r.job.contact, kind: "select", options: CONTACT_OPTIONS },
            { key: "scope", label: "Scope", value: r.job.scope, kind: "long" },
          ]}
          onField={(k, v) => setJob({ [k]: v } as Partial<InspectionJob>)}
          photos={{
            folders: folders.map((f) => ({ id: String(f.id), name: f.name })),
            current: r.folder,
            onFolder: (f) => reimport(f),
            busy: importing,
            status: importing
              ? `Loading photos from SimPRO${progress.total ? `… ${progress.loaded} of ${progress.total}` : "…"}`
              : `${r.photos.length} photo${r.photos.length === 1 ? "" : "s"} loaded. Labels like “D10 L2 SH” are read when the report opens.`,
          }}
          onBack={() => {
            importGen.current++; // stop any photo import for this job
            setImporting(false);
            history.reset(null);
          }}
          onOpen={() => setConfirmed(true)}
        />
      )}

      {r && confirmed && model && layout && (
        <div className={styles.body}>
          <PageRail
            rows={railRows}
            sel={sel}
            onPick={(k) => pickSection(k as Sel, true)}
            onToggle={(k) => update((p) => ({ ...p, hidden: { ...p.hidden, [k]: !sectionHidden(p, k as SectionKey) } }))}
          />

          <main ref={previewRef} className={styles.preview}>
            <div ref={measureRef}>
              <InspectionMeasure model={model} assets={ASSETS} />
            </div>
            <div ref={docRef} style={{ zoom }}>
              <InspectionDocument
                onPhotoClick={(id) => {
                  setSel("findings");
                  pickPhoto(id);
                }}
                onPhotoRemove={(id) => {
                  // Off the page; a SimPRO photo can be brought back from the
                  // tray under the photo grid, an upload is deleted.
                  const ph = r.photos.find((x) => x.id === id);
                  if (!ph) return;
                  if (ph.uploaded) removePhoto(ph);
                  else setPhoto(id, { off: true });
                  if (editing === id) pickPhoto(null);
                }}
                onPhotoMove={(from, to) => {
                  const a = photoViews.findIndex((v) => v.id === from);
                  const b = photoViews.findIndex((v) => v.id === to);
                  if (a >= 0 && b >= 0) movePhoto(a, b);
                }}
                onEdit={editKey}
                onPickSection={(k) => pickSection(k as Sel)}
                selectedSection={sel}
                editing={editing}
                model={model}
                layout={layout}
                job={r.job}
                photoUrl={photoUrl}
                assets={ASSETS}
                screen
                onPinPointerDown={onPinPointerDown}
                zoneEdit={zoneEdit}
                onCoverPointerDown={onCoverPointerDown}
              />
            </div>
          </main>

          <PanelResizer panel={panel} />

          <aside ref={panelRef} className={styles.panel} style={{ width: panel.w }}>
            <div className={styles.panelHead}>
              <span className={styles.panelTitle}>{railRows.find((x) => x.id === sel)?.name}</span>
            </div>
            {exp.phase === "done" && (
              <div className={styles.notice}>
                PDF downloaded.
              </div>
            )}
            {exp.phase === "error" && <div className={styles.error}>{exp.message}</div>}
            <input ref={mapFileRef} type="file" accept="image/*" hidden onChange={onFile("map")} />
            <input ref={coverFileRef} type="file" accept="image/*" hidden onChange={onFile("cover")} />


            {sel === "cover" && (
              <>
                <section className={styles.group}>
                  <Field label="Building name" fieldKey="job.site" value={r.job.site} onChange={(site) => setJob({ site })} />
                  <Field label="Intro" fieldKey="job.blurb" value={r.job.blurb} multiline onChange={(blurb) => setJob({ blurb })} />
                  <Field label="Prepared for" fieldKey="job.forName" value={r.job.forName} onChange={(forName) => setJob({ forName })} />
                  <Field label="Prepared by" fieldKey="job.by" value={r.job.by} onChange={(by) => setJob({ by })} />
                  <Field label="Their title" fieldKey="job.byTitle" value={r.job.byTitle} onChange={(byTitle) => setJob({ byTitle })} />
                  <Field label="Date" fieldKey="job.date" value={r.job.date} onChange={(date) => setJob({ date })} />
                </section>
            {/* Cover photo */}
            <section className={styles.group}>
              <div className={styles.groupHead}>
                <h2 className={styles.groupTitle}>Cover photo</h2>
                {r.cover && (
                  <button className={styles.linkBtn} onClick={() => setChoice("cover", null)}>
                    Use the default photo
                  </button>
                )}
              </div>
              <div className={styles.btnRow}>
                <button
                  className={`${styles.smallBtn} ${styles.smallBtnPrimary}`}
                  disabled={!!imgBusy}
                  onClick={() => coverFileRef.current?.click()}
                >
                  Upload photo
                </button>
                <button
                  className={`${styles.smallBtn} ${picker === "cover" ? styles.smallBtnOn : ""}`}
                  disabled={!!imgBusy || !r.photos.length}
                  onClick={() => setPicker(picker === "cover" ? null : "cover")}
                >
                  Job photo
                </button>
              </div>
              {picker === "cover" && (
                <PhotoPicker
                  photos={r.photos}
                  selected={model.coverPhotoId}
                  onPick={(id) => {
                    setChoice("cover", { source: "photo", photoId: id });
                    setPicker(null);
                  }}
                />
              )}
              {imgBusy === "cover" && <p className={styles.hint}>Uploading cover photo…</p>}
              {imgError?.which === "cover" && <div className={styles.error}>{imgError.message}</div>}
              {model.coverPhotoId && (
                <>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>
                      Zoom <span className={styles.fieldValue}>{Math.round(model.coverPos.zoom * 100)}%</span>
                    </span>
                    <Slider
                      className={styles.range}
                      min={1}
                      max={3}
                      step={0.05}
                      value={model.coverPos.zoom}
                      onChange={(zoom) => setCoverPos({ zoom })}
                    />
                  </label>
                  <p className={styles.hint}>
                    Drag the photo on the cover in the preview to reposition it.{" "}
                    {(model.coverPos.x !== 50 || model.coverPos.y !== 50 || model.coverPos.zoom !== 1) && (
                      <button className={styles.linkBtn} onClick={() => setCoverPos({ ...DEFAULT_COVER_POS })}>
                        Reset
                      </button>
                    )}
                  </p>
                </>
              )}
            </section>

              </>
            )}

            {sel === "about" && (
              <>
                <section className={styles.group}>
                  <Field {...txt("sec.about.title", secOf("about")?.title ?? "")} label="Title" />
                  <Field label="Intro" fieldKey="job.scope" value={r.job.scope} multiline onChange={(scope) => setJob({ scope })} />
                </section>
                {model.about.map((a, i) => (
                  <section key={i} className={styles.group}>
                    <Field {...txt(`about.${i}.t`, a.t)} label={`Card ${i + 1} title`} />
                    <Field {...txt(`about.${i}.d`, a.d)} label="Text" multiline />
                  </section>
                ))}
                {exBlock && (
                  <section className={styles.group}>
                    <Field {...txt("ex.title", exBlock.title)} label="Reading a photo · title" />
                    <Field {...txt("ex.intro", exBlock.intro)} label="Text" multiline />
                    {exBlock.legend.map((l, i) => (
                      <Field key={l.part} {...txt(`ex.mean.${i}`, l.mean)} label={l.part} multiline />
                    ))}
                  </section>
                )}
              </>
            )}

            {sel === "map" && (
              <>
                {secOf("map") ? (
                  <section className={styles.group}>
                    <Field {...txt("sec.map.title", secOf("map")!.title)} label="Title" />
                    <Field {...txt("sec.map.intro", secOf("map")!.intro)} label="Intro" multiline />
                  </section>
                ) : (
                  <section className={styles.group}>
                    <p className={styles.hint}>
                      {model.zoneRows.length
                        ? "Hidden. Show it from the eye in the page list."
                        : "Left out: no photo is tagged with a drop (D#) or section (S#). Tag one and the site map comes back."}
                    </p>
                  </section>
                )}
            {/* Site map */}
            <section className={styles.group} data-field="map">
              <div className={styles.groupHead}>
                <h2 className={styles.groupTitle}>Site map</h2>
                {r.siteMap && (
                  <button className={styles.linkBtn} onClick={() => setChoice("map", null)}>
                    {model.labelMapPhotoId ? "Use photo labelled Aerial" : "Remove"}
                  </button>
                )}
              </div>
              {model.mapPhotoId && (
                <div className={styles.mapThumb} style={{ backgroundImage: `url("${photoUrl(model.mapPhotoId)}")` }} />
              )}
              <p className={styles.hint}>
                {model.mapSource === "label"
                  ? `Using the job photo labelled “${photoLabel(r.photos.find((p) => p.id === model.mapPhotoId) ?? r.photos[0])}”.`
                  : model.mapSource === "upload"
                    ? "Using an uploaded image."
                    : model.mapSource === "satellite"
                      ? "Using a Google Maps capture."
                      : model.mapSource === "photo"
                        ? "Using a job photo."
                        : "No photo labelled “Aerial” on this job. Upload a site map or capture one from Google Maps."}
              </p>
              <div className={styles.btnRow}>
                <button
                  className={`${styles.smallBtn} ${styles.smallBtnPrimary}`}
                  disabled={!!imgBusy}
                  onClick={() => mapFileRef.current?.click()}
                >
                  Upload image
                </button>
                <button
                  className={styles.smallBtn}
                  disabled={!!imgBusy || !r.job.address}
                  onClick={() => setMapModal(true)}
                >
                  Capture from map
                </button>
                <button
                  className={`${styles.smallBtn} ${picker === "map" ? styles.smallBtnOn : ""}`}
                  disabled={!!imgBusy || !r.photos.length}
                  onClick={() => setPicker(picker === "map" ? null : "map")}
                >
                  Job photo
                </button>
              </div>
              {picker === "map" && (
                <PhotoPicker
                  photos={r.photos}
                  selected={r.siteMap?.source === "photo" ? r.siteMap.photoId : null}
                  onPick={(id) => {
                    setChoice("map", { source: "photo", photoId: id });
                    setPicker(null);
                  }}
                />
              )}
              {imgBusy === "map" && <p className={styles.hint}>Adding site map…</p>}
              {imgError?.which === "map" && <div className={styles.error}>{imgError.message}</div>}
              {model.zoneRows.length > 0 && (
                <p className={styles.hint}>
                  {model.zoneRows.length} tag{model.zoneRows.length === 1 ? "" : "s"} from the photo labels (
                  {model.zoneRows.map((z) => z.zone).join(", ")})
                  {model.mapPhotoId
                    ? ". Drag a tag into place, or draw a section round the area it covers."
                    : ". Add a site map to place them."}
                </p>
              )}
              {model.mapPhotoId && model.zoneRows.length > 0 && (
                <div className={styles.zoneList}>
                  {model.zoneRows.map((z) => {
                    const t = zoneTone(z.tone);
                    const shaped = !!zoneShape(r, z.zone);
                    const drawing = drawZone === z.zone;
                    return (
                      <div
                        key={z.zone}
                        className={`${styles.zoneItem} ${selZone === z.zone ? styles.zoneItemOn : ""}`}
                        onClick={() => shaped && !drawZone && pickZone(z.zone)}
                      >
                        <span
                          className={styles.zoneSwatch}
                          style={shaped ? { background: t.fill, borderColor: t.line, borderStyle: "solid" } : undefined}
                        />
                        <span className={styles.zoneName}>
                          <b>{z.zone}</b> {z.title !== z.zone && <span>{z.title}</span>}
                        </span>
                        {drawing ? (
                          <button
                            className={`${styles.smallBtn} ${styles.smallBtnOn}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDrawZone(null);
                            }}
                          >
                            Cancel
                          </button>
                        ) : (
                          <>
                            {shaped && (
                              <button
                                className={styles.linkBtn}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setShape(z.zone, null);
                                  if (selZone === z.zone) setSelZone(null);
                                }}
                              >
                                Remove
                              </button>
                            )}
                            <button
                              className={styles.smallBtn}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelZone(null);
                                setDrawZone(z.zone);
                              }}
                            >
                              {shaped ? "Redraw" : "Draw section"}
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })}
                  {drawZone ? (
                    <p className={styles.hint}>
                      Click to place points. Click the first point to finish. Enter to finish, Backspace to undo a point, Esc to
                      cancel. Or press and drag for a rectangle.
                    </p>
                  ) : (
                    selZone && (
                      <p className={styles.hint}>
                        Drag the section to move it, a corner to move a point, or a + to add one. Double-click a point to remove it.
                      </p>
                    )
                  )}
                </div>
              )}
            </section>

              </>
            )}

            {sel === "defects" && (
              <>
                {secOf("defects") ? (
                  <>
                    <section className={styles.group}>
                      <Field {...txt("sec.defects.title", secOf("defects")!.title)} label="Title" />
                      <Field {...txt("sec.defects.intro", secOf("defects")!.intro)} label="Intro" multiline />
                    </section>
                    {defectBlocks.map((b) => (
                      <section key={b.chip.code} className={styles.group}>
                        <h2 className={styles.groupTitle}>
                          {b.chip.code} · {b.name}
                        </h2>
                        <Field {...txt(`defect.${b.chip.code}.what`, b.what)} label="What it is" multiline />
                        <Field {...txt(`defect.${b.chip.code}.act`, b.act)} label="Recommended action" multiline />
                      </section>
                    ))}
                  </>
                ) : (
                  <section className={styles.group}>
                    <p className={styles.hint}>Hidden. Show it from the eye in the page list.</p>
                  </section>
                )}
              </>
            )}

            {sel === "findings" &&
              (editPhoto && editView ? (
                <PhotoEditor
                  key={editPhoto.id}
                  photo={editPhoto}
                  view={editView}
                  index={photoViews.indexOf(editView)}
                  count={photoViews.length}
                  lib={lib}
                  others={r!.photos.filter((p) => p.id !== editPhoto.id && !p.off)}
                  onBack={() => pickPhoto(null)}
                  onStep={(by) => pickPhoto(photoViews[photoViews.indexOf(editView) + by]?.id ?? editView.id, true)}
                  onChange={(patch) => setPhoto(editPhoto.id, patch)}
                  onRemove={() => {
                    if (editPhoto.uploaded) removePhoto(editPhoto);
                    else setPhoto(editPhoto.id, { off: true });
                    pickPhoto(null);
                  }}
                />
              ) : (
                <>
                  <section className={styles.group}>
                    <Field {...txt("sec.findings.title", secOf("findings")?.title ?? "")} label="Title" />
                    <Field {...txt("sec.findings.intro", secOf("findings")?.intro ?? "")} label="Intro" multiline />
                  </section>
            {/* Photos & labels */}
            <section className={styles.group}>
              <div className={styles.groupHead}>
                <h2 className={styles.groupTitle}>
                  Photos <InfoTip>Click a photo to edit its codes, location, title and description. Drag to reorder it within its section and code.</InfoTip>
                </h2>
                <button className={styles.linkBtn} onClick={() => reimport()} disabled={importing}>
                  Re-import
                </button>
              </div>
              <input
                ref={photoFileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  uploadPhotos(files);
                }}
              />
              <div className={styles.btnRow}>
                <button
                  className={`${styles.smallBtn} ${styles.smallBtnPrimary}`}
                  disabled={!!uploading}
                  onClick={() => photoFileRef.current?.click()}
                >
                  Upload photos
                </button>
              </div>
              {uploading && (
                <div className={styles.progress}>
                  <div
                    className={styles.progressBar}
                    style={{ width: `${(uploading.done / uploading.total) * 100}%` }}
                  />
                  <span>
                    Uploading {uploading.done} of {uploading.total}
                  </span>
                </div>
              )}
              {folders.length > 0 && (
                <div className={styles.field}>
                  <span className={styles.fieldLabel}>Folder</span>
                  <AppleSelect
                    value={r.folder}
                    disabled={importing}
                    options={[
                      { value: "all", label: "All photos" },
                      ...folders.map((f) => ({ value: String(f.id), label: f.name })),
                    ]}
                    onChange={(v) => v !== r.folder && reimport(v)}
                  />
                </div>
              )}
              {importing && (
                <div className={styles.progress}>
                  <div
                    className={styles.progressBar}
                    style={{ width: progress.total ? `${(progress.loaded / progress.total) * 100}%` : "4%" }}
                  />
                  <span>
                    {progress.total ? `${progress.loaded} of ${progress.total} photos` : "Connecting to SimPRO…"}
                  </span>
                </div>
              )}
              {importError && <div className={styles.error}>{importError}</div>}
              {photoViews.length > 0 && (
                <>
                  <SearchBox value={photoQuery} onChange={setPhotoQuery} placeholder="Search by title, file name, code or location" />
                  {photoQuery.trim() && (
                    <span className={styles.hint}>
                      {foundPhotos.length ? `${foundPhotos.length} of ${photoViews.length} photos. Click one to edit it.` : "No photos match."}
                    </span>
                  )}
                  <PhotoGrid
                    items={(photoQuery.trim() ? foundPhotos : photoViews).map((v) => ({
                      id: v.id,
                      src: photoUrl(v.id) ?? "",
                      title: v.gname,
                      label: photoQuery.trim() ? v.num : undefined,
                    }))}
                    onOpen={(i) => pickPhoto((photoQuery.trim() ? foundPhotos : photoViews)[i].id, true)}
                    onMove={photoQuery.trim() ? undefined : movePhoto}
                    full={!!photoQuery.trim()}
                  />
                </>
              )}
              {offPhotos.length > 0 && (
                <>
                  <h2 className={styles.groupTitle}>Not on the page · {offPhotos.length}</h2>
                  <PhotoTray
                    items={offPhotos.map((p) => ({ id: p.id, src: p.url, title: `Add “${photoLabel(p)}”` }))}
                    onAdd={(i) => setPhoto(offPhotos[i].id, { off: undefined })}
                  />
                </>
              )}
              {!importing && r.photos.length === 0 && !importError && (
                <p className={styles.hint}>No photos are attached to this job in SimPRO. Upload them here instead.</p>
              )}
            </section>

            <section className={styles.group} data-field="job.technicianNotes">
              <h2 className={styles.groupTitle}>
                Technician comments{" "}
                <InfoTip>
                  Filled from the technician notes on the job in SimPRO when the box is empty. Type / for headings and lists. Printed
                  after the findings.
                </InfoTip>
              </h2>
              <div className={styles.editorBox}>
                <DocEditor value={r.job.technicianNotes ?? ""} onChange={(technicianNotes) => setJob({ technicianNotes })} />
              </div>
              <PullTechNotes
                base={simproBase(r.source, r.jobId)}
                hasText={!notesIsEmpty(r.job.technicianNotes ?? "")}
                onPull={(technicianNotes) => setJob({ technicianNotes })}
              />
            </section>

                </>
              ))}

            {sel === "index" && (
              <section className={styles.group}>
                {secOf("index") ? (
                  <>
                    <Field {...txt("sec.index.title", secOf("index")!.title)} label="Title" />
                    <Field {...txt("sec.index.intro", secOf("index")!.intro)} label="Intro" multiline />
                  </>
                ) : (
                  <p className={styles.hint}>
                    {r.hidden?.index
                      ? "Hidden. Show it from the eye in the page list."
                      : "Left out: no photo has a zone, level or unit, so there are no locations to list."}
                  </p>
                )}
              </section>
            )}

            {sel === "plan" && r && (
              <PlanEditor
                lib={lib}
                plan={r.plan}
                on={!sectionHidden(r, "plan")}
                present={model.works.items.map((w) => w.chip.code)}
                title={txt("sec.plan.title", secOf("plan")?.title ?? "Maintenance plan")}
                intro={txt("sec.plan.intro", secOf("plan")?.intro ?? "Future maintenance considerations and lifecycle planning to assist with ongoing asset management and budgeting.")}
                onOn={(v) => update((p) => ({ ...p, hidden: { ...p.hidden, plan: !v } }))}
                onPlan={(plan) => update((p) => ({ ...p, plan }))}
              />
            )}

            {sel === "summary" && (
              <section className={styles.group}>
                {secOf("summary") ? (
                  <>
                    <Field {...txt("sec.summary.title", secOf("summary")!.title)} label="Title" />
                    <Field {...txt("sec.summary.intro", secOf("summary")!.intro)} label="Intro" multiline />
                    {sumBlock?.rows.map((row) => (
                      <Field key={row.band} {...txt(`sum.${row.band}`, row.text)} label={row.name} multiline />
                    ))}
                    {sumBlock && <Field {...txt("sum.note", sumBlock.note)} label="Please note" multiline />}
                    {sumBlock && <h2 className={styles.groupTitle}>Summary box</h2>}
                    {sumBlock?.stats.map((s, i) => (
                      <Field key={s.k} {...txt(`sum.stat.${i}`, s.v)} label={s.k} />
                    ))}
                  </>
                ) : (
                  <p className={styles.hint}>Hidden. Show it from the eye in the page list.</p>
                )}
              </section>
            )}

            {sel === "works" && (
              <>
                <section className={styles.group}>
                  <Field {...txt("sec.works.title", secOf("works")?.title ?? "")} label="Title" />
                  <ToggleRow
                    label="End with Also worth adding"
                    sub="Our other services, Request a quote and who to call, under the works"
                    checked={r.ending !== false}
                    onChange={(v) => update((p) => ({ ...p, ending: v }))}
                  />
                </section>
                {model.works.items.map((w) => (
                  <section key={w.chip.code} className={styles.group}>
                    <h2 className={styles.groupTitle}>{w.chip.code}</h2>
                    <Field {...txt(`works.${w.chip.code}.name`, w.name)} label="Work" />
                    <Field {...txt(`works.${w.chip.code}.why`, w.why)} label="Why" multiline />
                  </section>
                ))}
                {model.works.extras.map((x) => (
                  <section key={x.n} className={styles.group}>
                    <Field {...txt(`extra.${x.n}.t`, x.t)} label="Also worth adding · title" />
                    <Field {...txt(`extra.${x.n}.d`, x.d)} label="Text" multiline />
                  </section>
                ))}
            <section className={styles.group} data-field="job.contact">
              <h2 className={styles.groupTitle}>Contact for quotes</h2>
              <AppleSelect value={r.job.contact} options={CONTACT_OPTIONS} onChange={(contact) => setJob({ contact })} />
            </section>

              </>
            )}
          </aside>
        </div>
      )}

      {saving && r && (
        <SaveReportModal
          owner={{ kind: r.source === "quote" ? "Quote" : "Job", no: `#${r.jobId}` }}
          siteId={r.job.siteId}
          defaultFilename={`${lib.label} Report - ${r.job.site || "Building"} - ${r.source === "quote" ? "Q" : "J"}${r.jobId}`}
          save={async (filename, d) => {
            const res = await fetch("/api/reports/export-inspection-pdf", {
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

      {mapModal && r && (
        <MapCaptureModal
          address={r.job.address}
          initial={
            r.siteMap?.source === "satellite" && r.siteMap.zoom
              ? { lat: r.siteMap.lat, lng: r.siteMap.lng, zoom: r.siteMap.zoom }
              : undefined
          }
          onCancel={() => setMapModal(false)}
          onCapture={async (dataUrl, view) => {
            await saveImage("map", dataUrl, "satellite", view);
            setMapModal(false);
          }}
        />
      )}
    </div>
  );
}

function PhotoPicker({
  photos,
  selected,
  onPick,
}: {
  photos: InspectionPhoto[];
  selected: string | null;
  onPick: (id: string) => void;
}) {
  return (
    <div className={styles.thumbs}>
      {photos.map((p) => (
        <button
          key={p.id}
          className={`${styles.thumb} ${selected === p.id ? styles.thumbOn : ""}`}
          style={{ backgroundImage: `url("${p.url}")` }}
          title={photoLabel(p)}
          onClick={() => onPick(p.id)}
        />
      ))}
    </div>
  );
}

/** One photo, picked on the page: its label (tags), and the title and
 *  description the card prints. Left blank, the card uses the defect names
 *  and the label's note. */
function PhotoEditor({
  photo,
  view,
  index,
  count,
  lib,
  others,
  onBack,
  onStep,
  onChange,
  onRemove,
}: {
  photo: InspectionPhoto;
  view: PhotoView;
  index: number;
  count: number;
  lib: Library;
  /** The other photos on the page, to pick the one after a fix. */
  others: InspectionPhoto[];
  onBack: () => void;
  onStep: (by: number) => void;
  onChange: (patch: Partial<Kept>) => void;
  onRemove: () => void;
}) {
  const parsed = parseLabel(photoLabel(photo), lib);
  const tags = parsed.kind === "photo" ? parsed : { zone: "", level: "", unit: null, codes: [] as string[], note: "" };
  const [adjusting, setAdjusting] = useState(false);
  // Typed freely; only complete tags (D10, L2, U403) reach the label.
  const [where, setWhere] = useState([tags.zone, tags.level, tags.unit].filter(Boolean).join(" "));
  const setLocation = (v: string) => {
    setWhere(v);
    const t = v.toUpperCase().split(/\s+/);
    onChange({
      label: composeLabel({
        ...tags,
        zone: t.find((x) => readTag(x, lib.tags)?.kind === "zone") ?? "",
        level: t.find((x) => readTag(x, lib.tags)?.kind === "level") ?? "",
        unit: t.find((x) => readTag(x, lib.tags)?.kind === "unit") ?? null,
      }),
    });
  };
  const toggle = (c: string) =>
    onChange({ label: composeLabel({ ...tags, codes: tags.codes.includes(c) ? tags.codes.filter((x) => x !== c) : [...tags.codes, c] }) });
  /** Codes and location typed in capitals at the start of the title
   *  ("U5 UF Flashing lifted"), as in a SimPRO file name: flagged and
   *  placed, and the rest stays the title (none: the defect name). */
  const readTitle = (raw: string) => {
    const toks = raw.trim().split(/\s+/).filter(Boolean);
    const found = { zone: "", level: "", unit: "", codes: [] as string[] };
    let k = 0;
    for (; k < toks.length; k++) {
      const tok = toks[k].replace(/[,;.]$/, "");
      // Capitals only, so a word like "Al" or "Co" stays a word.
      if (tok !== tok.toUpperCase()) break;
      const hit = readTag(tok, lib.tags);
      const code = lib.aliases[tok] ?? tok;
      if (hit) found[hit.kind] ||= tok;
      else if (lib.codeMap[code]) {
        if (!found.codes.includes(code)) found.codes.push(code);
      } else break;
    }
    if (!k) return;
    const next = {
      ...tags,
      zone: found.zone || tags.zone,
      level: found.level || tags.level,
      unit: found.unit || tags.unit,
      codes: [...tags.codes, ...found.codes.filter((c) => !tags.codes.includes(c))],
    };
    const rest = toks.slice(k).join(" ").replace(/^[-–:]\s*/, "");
    onChange({ label: composeLabel(next), title: rest || undefined });
    setWhere([next.zone, next.level, next.unit].filter(Boolean).join(" "));
  };
  return (
    <section className={styles.group}>
      <div className={styles.focusBar}>
        <button className={styles.linkBtn} onClick={onBack}>
          ‹ Back
        </button>
        <span className={styles.focusCount}>
          {index + 1} / {count}
        </span>
        <button className={styles.stepBtn} title="Previous photo" disabled={index <= 0} onClick={() => onStep(-1)}>
          ↑
        </button>
        <button className={styles.stepBtn} title="Next photo" disabled={index >= count - 1} onClick={() => onStep(1)}>
          ↓
        </button>
      </div>
      <div className={styles.editThumb} style={{ backgroundImage: `url("${photo.url}")` }} />
      <div className={styles.btnRow}>
        <button className={styles.smallBtn} onClick={() => setAdjusting(true)} title="Drag to move the photo in its frame; zoom in to crop">
          Adjust
        </button>
      </div>
      {adjusting && (
        <CropModal
          src={photo.url}
          aspect={4 / 3}
          pos={photo.pos}
          onDone={(pos) => {
            onChange({ pos });
            setAdjusting(false);
          }}
          onClose={() => setAdjusting(false)}
        />
      )}

      <div className={styles.field}>
        <span className={styles.fieldLabel}>Codes</span>
        <CodeChips
          codes={lib.codes.map((c) => ({ code: c.code, name: c.name, bg: lib.bands[c.band].bg, fg: lib.bands[c.band].fg }))}
          on={tags.codes}
          onToggle={toggle}
        />
        <span className={styles.editHint}>
          {tags.codes.length ? tags.codes.map((c) => lib.codeMap[c].name).join(" · ") : "No code: shown under Other items of note"}
        </span>
      </div>

      <label className={styles.field}>
        <span className={styles.fieldLabel}>
          Location <InfoTip>Optional. Zone (S# or D#), level (LG, L2, LR) and unit.</InfoTip>
        </span>
        <input className={styles.input} value={where} placeholder="e.g. D10 L2 U403" onChange={(e) => setLocation(e.target.value)} />
      </label>

      <label className={styles.field}>
        <span className={styles.fieldLabel}>
          Title <InfoTip>Start it with codes or a location in capitals (U5 UF Flashing lifted) and they are flagged for you.</InfoTip>
        </span>
        <input
          className={styles.input}
          // The title as it prints (from the photo's name), there to edit;
          // emptied, the photo prints with no title.
          value={photo.title ?? view.autoName}
          placeholder="No title"
          onChange={(e) => onChange({ title: e.target.value === view.autoName ? undefined : e.target.value })}
          onBlur={(e) => readTitle(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && readTitle(e.currentTarget.value)}
        />
      </label>

      <div className={styles.field}>
        <span className={styles.fieldLabel}>Description</span>
        <RichBox
          value={photo.desc ?? ""}
          placeholder="Optional: anything the client should know about this photo"
          onChange={(html) => onChange({ desc: notesIsEmpty(html) ? undefined : html })}
        />
      </div>
      <ToggleRow
        label="Fixed on site"
        sub="The team fixed this for good during the inspection"
        checked={fixOf(photo) === "permanent"}
        onChange={(v) => onChange({ fix: v ? "permanent" : undefined, fixed: undefined, after: v ? photo.after : undefined })}
      />
      <ToggleRow
        label="Temporary fix"
        sub="Made safe on site; still needs a permanent repair"
        checked={fixOf(photo) === "temporary"}
        onChange={(v) => onChange({ fix: v ? "temporary" : undefined, fixed: undefined, after: v ? photo.after : undefined })}
      />
      {fixOf(photo) && (
        <div className={styles.field}>
          <span className={styles.fieldLabel}>
            Photo after the fix <InfoTip>Optional. It prints straight after this photo instead of in its own place.</InfoTip>
          </span>
          <AppleSelect
            value={photo.after ?? ""}
            options={[{ value: "", label: "None" }, ...others.map((o) => ({ value: o.id, label: photoLabel(o) }))]}
            onChange={(v) => onChange({ after: v || undefined })}
          />
        </div>
      )}
      <div className={styles.btnRow}>
        <button className={styles.smallBtn} onClick={onRemove}>
          Remove from page
        </button>
      </div>
    </section>
  );
}

/** A text field in the panel. data-field lets a click on the page find it. */
function Field({
  label,
  fieldKey,
  value,
  onChange,
  onReset,
  multiline,
}: {
  label: string;
  fieldKey: string;
  value: string;
  onChange: (v: string) => void;
  onReset?: () => void;
  multiline?: boolean;
}) {
  return (
    <div className={styles.field} data-field={fieldKey}>
      <span className={styles.fieldLabel}>
        {label}
        {onReset && (
          <button className={styles.linkBtn} onClick={onReset} title="Back to the standard wording">
            Reset
          </button>
        )}
      </span>
      {multiline ? (
        <RichBox value={value} onChange={onChange} />
      ) : (
        <input className={styles.input} value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  );
}

/** Maintenance plan: on or off, the wording, then the services. Tick a
 *  preset (or add your own), set how often and whether it's required; the
 *  technician's comments print under the table. Switching it on the first
 *  time ticks the required services and any that match defects found. */
type TextProps = { fieldKey: string; value: string; onChange: (v: string) => void; onReset?: () => void };

function PlanEditor({
  lib,
  plan,
  on,
  present,
  title,
  intro,
  onOn,
  onPlan,
}: {
  lib: Library;
  plan: InspectionReportData["plan"];
  on: boolean;
  present: string[];
  /** Editable wordings, as txt() gives them. */
  title: TextProps;
  intro: TextProps;
  onOn: (v: boolean) => void;
  onPlan: (plan: NonNullable<InspectionReportData["plan"]>) => void;
}) {
  const switchOn = (v: boolean) => {
    if (v && !plan?.items.length) onPlan({ ...plan, items: seedPlan(lib.plan, present) });
    onOn(v);
  };
  return (
    <>
      <section className={styles.group}>
        <ToggleRow label="Include a maintenance plan" sub="Services, how often, and what's required" checked={on} onChange={switchOn} />
      </section>
      {on && (
        <>
          <section className={styles.group}>
            <Field {...title} label="Title" />
            <Field {...intro} label="Intro" multiline />
          </section>
          <section className={styles.group}>
            <PlanServices presets={lib.plan} plan={plan} onPlan={onPlan} />
          </section>
        </>
      )}
    </>
  );
}

/** Fetches the job's technician notes from SimPRO into the comments box.
 *  Over existing text it asks first: one click arms it, the next replaces. */
function PullTechNotes({ base, hasText, onPull }: { base: string; hasText: boolean; onPull: (html: string) => void }) {
  const [state, setState] = useState<"idle" | "confirm" | "loading" | "none" | "error">("idle");
  const pull = async () => {
    if (hasText && state !== "confirm") return setState("confirm");
    setState("loading");
    try {
      const res = await fetch(`${base}/technician-notes`);
      if (!res.ok) throw new Error();
      const html = formatTechNotes((await res.json()).notes ?? []);
      if (!html) return setState("none");
      onPull(html);
      setState("idle");
    } catch {
      setState("error");
    }
  };
  return (
    <div className={styles.pullRow}>
      <button className={styles.pullBtn} onClick={pull} disabled={state === "loading"}>
        {state === "loading" ? "Pulling…" : state === "confirm" ? "Replace your comments? Click again" : "Pull from SimPRO"}
      </button>
      {state === "none" && <span className={styles.pullNote}>No technician notes on this job yet.</span>}
      {state === "error" && <span className={styles.pullNote}>Couldn&apos;t reach SimPRO. Try again.</span>}
    </div>
  );
}

// ── Report picker ─────────────────────────────────────────────────────────────
// The reports first; a report with types (roof: membrane, tiled…) shows them
// once it's picked. Reports and types not set up yet in Reports › Report
// types (no wording) aren't offered.

const presetEmpty = (p: Preset) => !p.scope.trim() && !p.intro.trim() && !p.about.length && !p.plan.length;

/** A report's types that can be used ([] = none, so it isn't offered). */
const readyTypes = (r: ReportSettings["reports"][number]): Preset[] =>
  r.types.length ? r.types.filter((t) => !presetEmpty(t)) : presetEmpty(r) ? [] : [r];

function ReportPicker({
  settings,
  pick,
  onPick,
}: {
  settings: ReportSettings;
  pick: { report: string; type?: string };
  onPick: (p: { report: string; type?: string }) => void;
}) {
  const reports = settings.reports.filter((r) => readyTypes(r).length);
  const current = reports.find((r) => r.key === pick.report);
  const types = current && current.types.length ? readyTypes(current) : [];
  return (
    <>
      <div className={styles.kinds} role="radiogroup" aria-label="Report">
        {reports.map((r) => {
          const on = r.key === pick.report;
          const ready = readyTypes(r);
          return (
            <button
              key={r.key}
              role="radio"
              aria-checked={on}
              className={`${styles.kind} ${on ? styles.kindOn : ""}`}
              onClick={() => onPick({ report: r.key, type: r.types.length ? ready[0].key : undefined })}
            >
              <span className={styles.kindRadio} />
              <span className={styles.kindText}>
                <span className={styles.kindLabel}>{r.name}</span>
                <span className={styles.kindHint}>{r.types.length ? ready.map((t) => t.name).join(", ") : r.scope}</span>
              </span>
            </button>
          );
        })}
      </div>
      {types.length > 1 && (
        <div className={styles.subKinds}>
          <span className={styles.subKindsLabel}>Type</span>
          <div className={styles.subKindRow} role="radiogroup" aria-label={`${current!.name} type`}>
            {types.map((t) => (
              <button
                key={t.key}
                role="radio"
                aria-checked={pick.type === t.key}
                title={t.scope}
                className={`${styles.subKind} ${pick.type === t.key ? styles.subKindOn : ""}`}
                onClick={() => onPick({ report: current!.key, type: t.key })}
              >
                {t.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
