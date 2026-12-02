"use client";
// components/reports/anchor-inspection/AnchorInspectionPage.tsx

import { useHistory } from "@/components/reports/shared/builder/useHistory";
import React, {
  useState,
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  type PointerEvent as ReactPointerEvent,
} from "react";
import styles from "../shared/ReportPage.module.css";
import SaveReportModal, { postSave } from "../shared/SaveReportModal";
import BuilderHeader, { HeaderButton } from "@/components/reports/shared/builder/BuilderHeader";
import {
  compressImageDataUrl,
  compressMapImageDataUrl,
} from "@/lib/reports/compressImage";
import { streamPhotoImport } from "@/lib/reports/streamPhotoImport";
import {
  uploadReportPhoto,
  deleteReportPhoto,
} from "@/lib/reports/uploadPhoto";
import AnchorOptionsPanel from "./AnchorOptionsPanel";
import ZoneMapEditor from "./ZoneMapEditor";
import { useReportSettings } from "@/lib/reports/settings/useReportSettings";
import { defaultSettings } from "@/lib/reports/settings/defaults";
import { readSource } from "@/components/reports/shared/JobImportInput";
import { simproBase, simproRecordUrl } from "@/components/reports/shared/builder/JobStart";
import AnchorDocument, {
  AnchorStyles,
  type AnchorAssets,
} from "./AnchorDocument";
import {
  ANCHOR_ICON_NAMES,
  ANCHOR_IMAGES,
  PAGE_W,
  anchorIconPath,
  buildAnchorModel,
  type AnchorImageKey,
} from "@/lib/reports/anchor.layout";
import {
  DEFAULT_ANCHOR_REPORT,
  DEFAULT_COVER_IMAGE,
  DEFAULT_COVER_POS,
  anchorGroupOrder,
  generateId,
  withJobField,
  type CoverPos,
  type AnchorReportData,
  type AnchorReportJob,
  type PhotoFolder,
  type ReportPhoto,
  type Zone,
} from "@/lib/reports/anchor.types";
import { filterPhotosByDateRange, movedOrder } from "@/lib/reports/photos";
import { PHOTO_TOOLS_CSS } from "@/components/reports/shared/builder/PhotoTools";
import {
  formatReportDate,
  formatReportDateText,
  parseReportDate,
} from "@/lib/reports/format-report-date";
import type { EnrichedJob } from "@/lib/simpro/types";
import { useDraftAutosave } from "@/components/reports/shared/builder/useDraftAutosave";
import { usePagePanel, SidePanel } from "@/components/reports/shared/builder/PagePanel";
import PageRail from "@/components/reports/shared/builder/PageRail";
import PanelResizer, { usePanelWidth } from "@/components/reports/shared/builder/PanelResizer";
import { usePhotoAdjust } from "@/components/reports/shared/builder/CropModal";

interface AnchorInspectionPageProps {
  onBack: () => void;
}

type View = "editor" | "zone-map";

export type AnchorImportStatus =
  | { phase: "idle" }
  | { phase: "fetching-job" }
  | { phase: "done" }
  | { phase: "error"; message: string };

type PhotoLoadStatus =
  | { phase: "idle" }
  | { phase: "fetching-photos"; loaded: number; total: number }
  | { phase: "done" }
  | { phase: "error"; message: string };

const pub = (rel: string) => "/" + rel;
const ASSETS: AnchorAssets = {
  images: Object.fromEntries(
    Object.entries(ANCHOR_IMAGES).map(([k, rel]) => [k, pub(rel)]),
  ) as Record<AnchorImageKey, string>,
  icons: Object.fromEntries(
    ANCHOR_ICON_NAMES.map((n) => [n, pub(anchorIconPath(n))]),
  ),
};
const DEFAULT_COVER_URL = pub(DEFAULT_COVER_IMAGE);

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}


/** Pages in the rail; each sheet's data-page and each panel group's
 *  data-pages refer to these ids. */
const PAGE_ROWS = [
  { id: "cover", name: "Cover", num: "C" },
  { id: "zones", name: "Zones & summary" },
  { id: "register", name: "Asset register" },
  { id: "photos", name: "Supporting photos" },
  { id: "cert", name: "Certification" },
  { id: "end", name: "Also worth adding" },
];

export default function AnchorInspectionPage({
  onBack,
}: AnchorInspectionPageProps) {
  // Edits are undo steps (useHistory); loads start a new history, and
  // imports, uploads finishing and settings merges are silent.
  const [report, setReport, history] = useHistory<AnchorReportData>(DEFAULT_ANCHOR_REPORT);
  // Anchor types are copied into each new report, so later edits to the
  // settings don't change a report already started.
  const settings = useReportSettings();
  const [view, setView] = useState<View>("editor");
  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<AnchorImportStatus>({
    phase: "idle",
  });
  const [loadedJobId, setLoadedJobId] = useState<string>("");

  // Anchor types added in Reports › Settings reach reports already open or
  // resumed. Types the report already has keep the wording it started with,
  // so a renamed or re-rated type never changes a report already sent.
  useEffect(() => {
    if (!loadedJobId) return;
    history.silent((prev) => {
      const have = prev.anchorTypes ?? defaultSettings().anchors;
      const added = settings.anchors.filter((a) => !have.some((h) => h.key === a.key));
      return added.length ? { ...prev, anchorTypes: [...have, ...added] } : prev;
    });
  }, [settings, loadedJobId]);
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [savedFilename, setSavedFilename] = useState<string | null>(null);
  const currentLoadId = useRef(0);
  const [isExporting, setIsExporting] = useState(false);

  // ── Supporting photos (optional) ───────────────────────────────────────
  const [photoImportStatus, setPhotoImportStatus] = useState<PhotoLoadStatus>({
    phase: "idle",
  });
  const [photoFolders, setPhotoFolders] = useState<PhotoFolder[]>([]);
  const [selectedPhotoFolderId, setSelectedPhotoFolderId] = useState<
    number | null
  >(null);
  const photoLoadId = useRef(0);

  // Self-healing safety net for reports saved before zone-map images were
  // compressed at capture/upload time (see ZoneMapEditor.tsx) — re-compresses
  // whatever is currently in state right before it leaves the browser, so an
  // old draft with a multi-MB uncompressed map doesn't need a manual
  // re-upload to export or save cleanly. Cheap when already small: both
  // compressors skip their own re-encode below ~150KB. Map images use the
  // higher-quality compressMapImageDataUrl (not the photo-thumbnail
  // compressImageDataUrl) — the map is a full-bleed background shown near
  // page width, not a small grid cell, so re-running it through the
  // thumbnail settings here would silently undo ZoneMapEditor's capture
  // quality on every save/export.
  const compressReportForTransfer = useCallback(
    async (r: AnchorReportData): Promise<AnchorReportData> => ({
      ...r,
      zones: await Promise.all(
        r.zones.map(async (zone) => ({
          ...zone,
          mapImageUrl: zone.mapImageUrl
            ? await compressMapImageDataUrl(zone.mapImageUrl)
            : zone.mapImageUrl,
        })),
      ),
      coverUrl: r.coverUrl?.startsWith("data:")
        ? await compressMapImageDataUrl(r.coverUrl)
        : r.coverUrl,
      photos: await Promise.all(
        r.photos.map(async (photo) => ({
          ...photo,
          url: await compressImageDataUrl(photo.url),
        })),
      ),
    }),
    [],
  );

  // ── Export PDF — builds clean print HTML via anchor.print.ts ──────────────
  const handleExport = useCallback(async () => {
    setIsExporting(true);
    try {
      const filename = report.job.address
        ? `Anchor Inspection Report - ${report.job.address}`
        : "Anchor Inspection Report";

      // Match what's actually shown on screen — export the same
      // enabled/date-filtered photo set as the live preview (filteredPhotos
      // below), not the full unfiltered pool. Also means the server only
      // has to resolve/inline photos that will actually appear in the PDF.
      const photosToExport = !report.photoSettings.enabled
        ? []
        : report.photoSettings.filterByDate
          ? filterPhotosByDateRange(
              report.photos,
              report.photoSettings.dateFrom,
              report.photoSettings.dateTo,
            )
          : report.photos;

      const exportReport = await compressReportForTransfer({
        ...report,
        photos: photosToExport,
      });
      const res = await fetch("/api/reports/export-anchor-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename, report: exportReport }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Export failed");
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename + ".pdf";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("[ExportPDF]", err);
      alert(
        err instanceof Error ? err.message : "Export failed. Please try again.",
      );
    } finally {
      setIsExporting(false);
    }
  }, [report, compressReportForTransfer]);

  // ── Job detail handlers ────────────────────────────────────────────────
  const updateJob = useCallback(
    (field: keyof AnchorReportJob, value: string | null) => {
      setReport((prev) => withJobField(prev, field, value));
    },
    [],
  );

  // Builds the SimPRO-sourced admin fields (address, prepared-for, dates,
  // etc.) fresh from a job fetch. These always come from SimPRO — never
  // trusted from a stale draft snapshot — so a resumed draft can't get
  // stuck showing site data that's since been corrected upstream.
  const buildJobFields = useCallback(
    (jobData: EnrichedJob, fallback: AnchorReportJob): AnchorReportJob => {
      let inspectionDate = fallback.inspectionDate;
      let nextInspectionDate = fallback.nextInspectionDate;
      const d = parseReportDate(jobData.date);
      if (d) {
        inspectionDate = formatReportDate(d);
        const ny = new Date(d);
        ny.setFullYear(ny.getFullYear() + 1);
        nextInspectionDate = formatReportDate(ny);
      }
      return {
        ...fallback,
        preparedFor: jobData.preparedFor || "",
        address: jobData.siteAddress || "",
        date: jobData.date ? formatReportDateText(jobData.date) : fallback.date,
        certNumber: jobData.jobNo?.replace(/^#/, "") || "",
        buildingName: jobData.siteName || "",
        inspectionDate,
        nextInspectionDate,
        authorisedBy: "Archer Dutch",
        siteId: jobData.siteId || "",
      };
    },
    [],
  );

  // ── Load job from SimPRO — resuming an existing draft if one exists ───────
  const handleImport = useCallback(
    async (jobNumber: string) => {
      const loadId = ++currentLoadId.current;
      const isStale = () => currentLoadId.current !== loadId;

      setImportStatus({ phase: "fetching-job" });
      setSaveStatus("idle");
      setSavedFilename(null);
      setPhotoImportStatus({ phase: "idle" });
      setPhotoFolders([]);
      setSelectedPhotoFolderId(null);

      try {
        // Fetch the SimPRO job details and check for an in-progress draft in
        // parallel — typing the same job number a tech already started is
        // the entire "resume" UX, no extra list/search UI needed.
        const [jobRes, draftRes] = await Promise.all([
          // A quote loads as "Q" + its number, which also keys its draft.
          fetch(simproRecordUrl(readSource(jobNumber).source, readSource(jobNumber).id)),
          fetch(`/api/anchor-inspection-reports/${jobNumber}`),
        ]);
        if (isStale()) return;

        const jobData: EnrichedJob | null = jobRes.ok
          ? await jobRes.json()
          : null;
        if (isStale()) return;

        if (draftRes.ok) {
          const { report: draft } = (await draftRes.json()) as {
            report: AnchorReportData;
          };
          if (isStale()) return;
          history.reset({
            // Backfills fields added after this draft was first saved (e.g.
            // photos/photoSettings) — an old draft's JSON simply doesn't
            // have them, so without this a resumed draft crashes on
            // whatever new field the rest of the page assumes exists.
            ...DEFAULT_ANCHOR_REPORT,
            ...draft,
            // Zones/anchors/comments are the tech's own work — keep them
            // from the draft. Admin fields refresh from SimPRO so a fixed
            // address (or any other corrected site detail) actually shows
            // up next time the draft is opened, instead of staying frozen
            // at whatever was true when the draft was first created.
            job: jobData ? buildJobFields(jobData, draft.job) : draft.job,
          });
          setLoadedJobId(jobNumber);
          setImportStatus({ phase: "done" });
          return;
        }

        if (!jobData)
          throw new Error(`Job fetch failed: HTTP ${jobRes.status}`);

        // Start from a clean report (not the previous job's zones/anchors —
        // only merge job fields on top of a fresh draft).
        history.reset({
          ...DEFAULT_ANCHOR_REPORT,
          job: buildJobFields(jobData, DEFAULT_ANCHOR_REPORT.job),
          anchorTypes: settings.anchors,
        });

        setLoadedJobId(jobNumber);
        setImportStatus({ phase: "done" });
      } catch (err) {
        if (isStale()) return;
        setImportStatus({
          phase: "error",
          message: err instanceof Error ? err.message : "Failed to fetch job",
        });
      }
    },
    [buildJobFields, settings],
  );

  // ── Autosave the draft, debounced, whenever the report changes ───────────
  // Never while photos are still streaming in: the draft would resume with a
  // partial photo set (see useDraftAutosave).
  const { status: saveStatus, setStatus: setSaveStatus } = useDraftAutosave(
    loadedJobId ? `/api/anchor-inspection-reports/${loadedJobId}` : null,
    report,
    { ready: photoImportStatus.phase !== "fetching-photos" },
  );

  // ── Zone handlers ──────────────────────────────────────────────────────
  const addZone = useCallback(() => {
    const newZone: Zone = {
      id: generateId(),
      name: `Zone ${report.zones.length + 1}`,
      mapImageUrl: null,
      anchors: [],
    };
    setReport((prev) => ({ ...prev, zones: [...prev.zones, newZone] }));
  }, [report.zones.length]);

  const openZoneMap = useCallback((zoneId: string) => {
    setEditingZoneId(zoneId);
    setView("zone-map");
  }, []);

  const deleteZone = useCallback(
    (zoneId: string) => {
      const zone = report.zones.find((z) => z.id === zoneId);
      if (zone?.mapImageUrl) deleteReportPhoto(zone.mapImageUrl);
      setReport((prev) => ({
        ...prev,
        zones: prev.zones.filter((z) => z.id !== zoneId),
      }));
      setView("editor");
      setEditingZoneId(null);
    },
    [report.zones],
  );

  // Zone maps go through the same Blob pipeline as every other photo — see
  // uploadPhoto.ts. ZoneMapEditor always hands back a fresh data: URL
  // (freshly captured or uploaded, already compressed) via this one update
  // path, so it's the single place to upload it and swap the field over.
  // The mapImageUrl === dataUrl check on the swap-back guards against a
  // second update landing (e.g. re-cropping again) before the first
  // upload finishes — don't clobber newer state with a stale result.
  const handleZoneUpdate = useCallback(
    (updatedZone: Zone) => {
      const prevMapUrl = report.zones.find(
        (z) => z.id === updatedZone.id,
      )?.mapImageUrl;

      setReport((prev) => ({
        ...prev,
        zones: prev.zones.map((z) =>
          z.id === updatedZone.id ? updatedZone : z,
        ),
      }));

      if (updatedZone.mapImageUrl?.startsWith("data:")) {
        if (prevMapUrl && prevMapUrl !== updatedZone.mapImageUrl)
          deleteReportPhoto(prevMapUrl);
        const dataUrl = updatedZone.mapImageUrl;
        uploadReportPhoto(
          dataUrl,
          `anchor-reports/${loadedJobId || "manual"}/zone-${updatedZone.id}-${Date.now()}.jpg`,
        ).then((blobUrl) => {
          history.silent((prev) => ({
            ...prev,
            zones: prev.zones.map((z) =>
              z.id === updatedZone.id && z.mapImageUrl === dataUrl
                ? { ...z, mapImageUrl: blobUrl }
                : z,
            ),
          }));
        });
      } else if (!updatedZone.mapImageUrl && prevMapUrl) {
        deleteReportPhoto(prevMapUrl);
      }
    },
    [report.zones, loadedJobId],
  );

  // ── Supporting photos ──────────────────────────────────────────────────
  // Entirely optional — nothing here fires until the tech turns on "Add
  // Photos" in the options panel, unlike the condition report where photos
  // load automatically on import.

  const updatePhotoSettings = useCallback(
    (s: AnchorReportData["photoSettings"]) => {
      setReport((prev) => ({ ...prev, photoSettings: s }));
    },
    [],
  );

  // Off the report, not deleted: it stays in the library (under Supporting
  // photos) to add back, as in every report.
  const removePhoto = useCallback((id: string) => {
    setReport((prev) => ({ ...prev, photos: prev.photos.map((p) => (p.id === id ? { ...p, off: true } : p)) }));
  }, []);
  const restorePhoto = useCallback((id: string) => {
    setReport((prev) => ({ ...prev, photos: prev.photos.map((p) => (p.id === id ? { ...p, off: undefined } : p)) }));
  }, []);

  const renamePhoto = useCallback((id: string, name: string) => {
    setReport((prev) => ({
      ...prev,
      photos: prev.photos.map((p) => (p.id !== id ? p : { ...p, name })),
    }));
  }, []);

  // Manual upload — compresses each file, shows it immediately, then
  // uploads it to Blob in the background and swaps in that URL once ready.
  // Same reasoning as fetchPhotos below: uncompressed camera photos here
  // were the worst offender for payload size (SimPRO photos at least got
  // compressed on the way in) since this stored the raw FileReader result
  // straight into state with no compression at all.
  const handleUploadPhotos = useCallback(
    (files: FileList) => {
      Array.from(files).forEach((file) => {
        const reader = new FileReader();
        reader.onload = async (ev) => {
          const result = ev.target?.result;
          if (typeof result !== "string") return;
          const compressedUrl = await compressImageDataUrl(result);
          const photoId = generateId();
          const photo: ReportPhoto = {
            id: photoId,
            name: file.name,
            url: compressedUrl,
            size: file.size,
            dateAdded: new Date().toISOString(),
          };
          setReport((prev) => ({ ...prev, photos: [...prev.photos, photo] }));

          const blobUrl = await uploadReportPhoto(
            compressedUrl,
            `anchor-reports/${loadedJobId || "manual"}/${photoId}.jpg`,
          );
          history.silent((prev) => ({
            ...prev,
            photos: prev.photos.map((p) =>
              p.id === photoId ? { ...p, url: blobUrl } : p,
            ),
          }));
        };
        reader.readAsDataURL(file);
      });
    },
    [loadedJobId],
  );

  // Pull from job — streams photos in via SSE, same protocol/endpoint as
  // Condition Report's photo import (lib/reports/condition.types.ts's
  // ImportStatus "fetching-photos" phase mirrors this one).
  const fetchPhotos = useCallback(
    (jobNumber: string, folderId: number | null) => {
      const myGen = ++photoLoadId.current;
      const isStale = () => photoLoadId.current !== myGen;
      history.silent((prev) => ({ ...prev, photos: [] }));
      setPhotoImportStatus({ phase: "fetching-photos", loaded: 0, total: 0 });
      const folderQuery = folderId != null ? `&folderId=${folderId}` : "";
      return streamPhotoImport(
        `${simproBase(readSource(jobNumber).source, readSource(jobNumber).id)}/attachments?companyId=0${folderQuery}`,
        (photoId) => `anchor-reports/${jobNumber}/${photoId}.jpg`,
        {
          isStale,
          onPhoto: (photo) =>
            history.silent((prev) => ({ ...prev, photos: [...prev.photos, photo] })),
          onPhotoUploaded: (id, blobUrl) =>
            history.silent((prev) => ({
              ...prev,
              photos: prev.photos.map((p) =>
                p.id === id ? { ...p, url: blobUrl } : p,
              ),
            })),
          onProgress: (loaded, total) =>
            setPhotoImportStatus({ phase: "fetching-photos", loaded, total }),
          onDone: () => setPhotoImportStatus({ phase: "done" }),
          onError: (message) =>
            setPhotoImportStatus({ phase: "error", message }),
        },
      );
    },
    [],
  );

  const handleSelectPhotoFolder = useCallback(
    (folderId: number | null) => {
      setSelectedPhotoFolderId(folderId);
      if (loadedJobId) fetchPhotos(loadedJobId, folderId);
    },
    [loadedJobId, fetchPhotos],
  );

  // Discards the saved draft for the current job and re-imports everything
  // fresh from SimPRO — see the identical handler in ConditionReportPage.tsx.
  const handleResetDraft = useCallback(async () => {
    if (!loadedJobId) return;
    if (
      !window.confirm(
        "Discard the saved draft and reload this job fresh from SimPRO? Any zones, anchors, or comments typed here will be lost.",
      )
    )
      return;
    try {
      await fetch(`/api/anchor-inspection-reports/${loadedJobId}`, {
        method: "DELETE",
      });
    } catch {
      // Even if the delete fails, re-importing below will just overwrite
      // the stale draft on the next autosave — not a blocker either way.
    }
    handleImport(loadedJobId);
  }, [loadedJobId, handleImport]);

  // "Pull From Job" button — fetches the folder list (if not already
  // fetched) and either shows a folder picker (more than one folder) or
  // imports everything straight away (0 or 1 folder, nothing to choose).
  const handleLoadPhotosFromJob = useCallback(async () => {
    if (!loadedJobId) return;
    if (photoFolders.length > 0) {
      fetchPhotos(loadedJobId, selectedPhotoFolderId);
      return;
    }
    try {
      const res = await fetch(
        `${simproBase(readSource(loadedJobId).source, readSource(loadedJobId).id)}/attachments/folders?companyId=0`,
      );
      const data = res.ok ? await res.json() : {};
      const folders: PhotoFolder[] = data.folders ?? [];
      if (folders.length > 1) {
        setPhotoFolders(folders);
        return;
      }
    } catch {
      // Treat as "no folders" — fall through to importing everything.
    }
    fetchPhotos(loadedJobId, null);
  }, [loadedJobId, photoFolders, selectedPhotoFolderId, fetchPhotos]);

  // ── Derived ────────────────────────────────────────────────────────────
  const totalAnchors = report.zones.reduce(
    (sum, z) => sum + z.anchors.length,
    0,
  );
  const totalPassed = report.zones.reduce(
    (sum, z) => sum + z.anchors.filter((a) => a.result === "PASSED").length,
    0,
  );
  const filteredPhotos = report.photoSettings.filterByDate
    ? filterPhotosByDateRange(
        report.photos,
        report.photoSettings.dateFrom,
        report.photoSettings.dateTo,
      )
    : report.photos;

  const groupOrder = useMemo(
    () => anchorGroupOrder(report.zones),
    [report.zones],
  );
  const model = useMemo(
    () =>
      buildAnchorModel(
        { ...report, photos: filteredPhotos },
        DEFAULT_COVER_URL,
      ),
    [report, filteredPhotos],
  );

  // Drag a photo onto another in the preview: it takes that photo's place,
  // and the photos keep the order they're shown in.
  const movePhoto = useCallback(
    (from: string, to: string) => {
      const shown = model.pages.flatMap((pg) => (pg.kind === "photos" ? pg.photos.map((p) => p.id) : []));
      const at = movedOrder(shown, from, to);
      if (at) setReport((r) => ({ ...r, photos: r.photos.map((p) => (at.has(p.id) ? { ...p, order: at.get(p.id) } : p)) }));
    },
    [model, setReport],
  );

  // ── Cover photo: upload, zoom, drag to reposition ──────────────────────
  const [coverBusy, setCoverBusy] = useState(false);
  const handleUploadCover = useCallback(
    async (file: File) => {
      setCoverBusy(true);
      try {
        const dataUrl = await compressMapImageDataUrl(
          await readFileAsDataUrl(file),
        );
        const blobUrl = await uploadReportPhoto(
          dataUrl,
          `anchor-reports/${loadedJobId || "manual"}/cover-${Date.now()}.jpg`,
        );
        if (report.coverUrl) deleteReportPhoto(report.coverUrl);
        setReport((prev) => ({
          ...prev,
          coverUrl: blobUrl,
          coverPos: { ...DEFAULT_COVER_POS },
        }));
      } catch (err) {
        alert(err instanceof Error ? err.message : "Cover upload failed.");
      } finally {
        setCoverBusy(false);
      }
    },
    [loadedJobId, report.coverUrl],
  );
  const handleResetCover = useCallback(() => {
    if (report.coverUrl) deleteReportPhoto(report.coverUrl);
    setReport((prev) => ({
      ...prev,
      coverUrl: null,
      coverPos: { ...DEFAULT_COVER_POS },
    }));
  }, [report.coverUrl]);
  const setCoverPos = useCallback((patch: Partial<CoverPos>) => {
    setReport((prev) => ({
      ...prev,
      coverPos: { ...(prev.coverPos ?? DEFAULT_COVER_POS), ...patch },
    }));
  }, []);
  const onCoverPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      const start = { cx: e.clientX, cy: e.clientY, ...model.coverPos };
      const clamp = (v: number) => Math.min(100, Math.max(0, v));
      const move = (ev: PointerEvent) => {
        // Dragging right moves the photo right, i.e. the focal point left.
        const dx = ((ev.clientX - start.cx) / box.width) * 100 * 1.5;
        const dy = ((ev.clientY - start.cy) / box.height) * 100 * 1.5;
        setCoverPos({
          x: Math.round(clamp(start.x - dx / start.zoom) * 10) / 10,
          y: Math.round(clamp(start.y - dy / start.zoom) * 10) / 10,
        });
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [model.coverPos, setCoverPos],
  );

  // ── Preview zoom (fixed 1280px pages, scaled to the column) ────────────
  const previewRef = useRef<HTMLDivElement>(null);
  const pagePanel = usePagePanel("cover");
  const photoAdjust = usePhotoAdjust(report.photos, (id, pos) =>
    setReport((prev) => ({ ...prev, photos: prev.photos.map((p) => (p.id === id ? { ...p, pos } : p)) })),
  );
  const panelWidth = usePanelWidth("AnchorInspectionPage-panel-width", 340);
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
  }, [view]);

  // ── Zone map view ──────────────────────────────────────────────────────
  if (view === "zone-map" && editingZoneId) {
    const zone = report.zones.find((z) => z.id === editingZoneId);
    if (zone) {
      return (
        <ZoneMapEditor
          zone={zone}
          jobAddress={report.job.address}
          defaultInspectionDate={report.job.inspectionDate}
          defaultNextInspection={report.job.nextInspectionDate}
          groupOrder={groupOrder}
          defs={report.anchorTypes}
          onUpdate={handleZoneUpdate}
          onBack={() => {
            setView("editor");
            setEditingZoneId(null);
          }}
          onDelete={() => deleteZone(editingZoneId)}
        />
      );
    }
  }

  return (
    <div className={styles.page}>
      <BuilderHeader
        history={history}
        onBack={onBack}
        title="Anchor inspection"
        subtitle={loadedJobId ? `${readSource(loadedJobId).source === "quote" ? "Quote" : "Job"} ${readSource(loadedJobId).id}` : undefined}
        badges={[
          `${report.zones.length} zone${report.zones.length !== 1 ? "s" : ""}`,
          totalAnchors > 0 && `${totalAnchors} anchor${totalAnchors !== 1 ? "s" : ""}`,
          savedFilename && "Saved to SimPRO",
        ]}
        status={loadedJobId ? saveStatus : undefined}
      >
        <HeaderButton onClick={handleResetDraft} disabled={!loadedJobId}>
          Reload from SimPRO
        </HeaderButton>
        <HeaderButton onClick={handleExport} disabled={isExporting}>
          {isExporting ? "Exporting…" : "Download PDF"}
        </HeaderButton>
        <HeaderButton primary onClick={() => setShowSaveModal(true)} disabled={!loadedJobId}>
          Save to SimPRO
        </HeaderButton>
      </BuilderHeader>

      {/* ── Body ── */}
      <div className={styles.editorBody}>
        <PageRail
          rows={PAGE_ROWS.map((r) => (r.id === "end" ? { ...r, hideable: true, hidden: report.ending === false } : r))}
          sel={pagePanel.sel}
          onPick={(id) => pagePanel.pick(id, previewRef.current)}
          onToggle={(id) => id === "end" && setReport((r) => ({ ...r, ending: r.ending === false }))}
        />

        {/* ── Preview: the report itself, scaled to the column ── */}
        <div ref={previewRef} className={styles.canvas} onClick={pagePanel.onDocClick}>
          <AnchorStyles />
          <style dangerouslySetInnerHTML={{ __html: PHOTO_TOOLS_CSS }} />
          <div style={{ zoom }}>
            <AnchorDocument
              model={model}
              assets={ASSETS}
              screen
              onCoverPointerDown={onCoverPointerDown}
              onPhotoRename={renamePhoto}
              onPhotoRemove={removePhoto}
              onPhotoAdjust={photoAdjust.adjust}
              onPhotoMove={movePhoto}
            />
          </div>
        </div>
        <PanelResizer panel={panelWidth} />
        <SidePanel panel={pagePanel} title={PAGE_ROWS.find((x) => x.id === pagePanel.sel)?.name ?? ""} width={panelWidth.w}>
          <AnchorOptionsPanel
            onRestorePhoto={restorePhoto}
            zones={report.zones}
            onAddZone={addZone}
            onOpenZone={openZoneMap}
            onDeleteZone={deleteZone}
            totalAnchors={totalAnchors}
            totalPassed={totalPassed}
            importStatus={importStatus}
            onImport={handleImport}
            hasLoadedJob={!!loadedJobId}
            photos={report.photos}
            photoSettings={report.photoSettings}
            onPhotoSettings={updatePhotoSettings}
            photoImportStatus={photoImportStatus}
            photoFolders={photoFolders}
            selectedPhotoFolderId={selectedPhotoFolderId}
            onSelectPhotoFolder={handleSelectPhotoFolder}
            onLoadPhotosFromJob={handleLoadPhotosFromJob}
            onUploadPhotos={handleUploadPhotos}
            coverUrl={model.coverUrl ?? DEFAULT_COVER_URL}
            hasCustomCover={!!report.coverUrl}
            coverBusy={coverBusy}
            coverZoom={model.coverPos.zoom}
            onUploadCover={handleUploadCover}
            onResetCover={handleResetCover}
            onCoverZoom={(z) => setCoverPos({ zoom: z })}
            job={report.job}
            onJob={updateJob}
            comments={report.job.certComments}
            onComments={(v) => updateJob("certComments", v)}
            ending={report.ending !== false}
            onEnding={(v) => setReport((r) => ({ ...r, ending: v }))}
            technicianNotes={report.job.technicianNotes ?? ""}
            onTechnicianNotes={(v) => updateJob("technicianNotes", v)}
          />
        </SidePanel>
      </div>
      {photoAdjust.modal}

      {/* Save Report Modal */}
      {showSaveModal && (
        <SaveReportModal
          owner={{ kind: readSource(loadedJobId).source === "quote" ? "Quote" : "Job", no: `#${readSource(loadedJobId).id}` }}
          siteId={report.job.siteId}
          defaultFilename={`Anchor Inspection Report - ${new Date().getFullYear()}`}
          save={async (filename, d) =>
            postSave(`/api/simpro/jobs/${readSource(loadedJobId).id}/save-anchor-report`, {
              owner: readSource(loadedJobId).source,
              filename,
              companyId: 0,
              siteId: report.job.siteId,
              destinations: { job: d.owner, site: d.site },
              report: await compressReportForTransfer(report),
            })
          }
          onClose={() => setShowSaveModal(false)}
          onSuccess={(filename) => {
            setSavedFilename(filename);
            setShowSaveModal(false);
          }}
        />
      )}
    </div>
  );
}
