"use client";
// components/reports/condition/ConditionReportPage.tsx
//
// Job Overview builder. Enter a job number: the job details, photos and
// schedule load from SimPRO (photos stream in; a job with several
// attachment folders waits for one to be picked). Left: the pages. Middle:
// the report itself (OverviewDocument), scaled to the column — drag the
// cover photo to reposition it, click a caption to rename a photo. Right:
// the selected page's editor. Hours are edited in a
// sheet over the preview. The draft autosaves against the job number.

import { useHistory } from "@/components/reports/shared/builder/useHistory";
import { readSource } from "@/components/reports/shared/JobImportInput";
import { methodFromDescription, methodIsEmpty } from "@/lib/reports/methodology";
import { simproBase, simproRecordUrl } from "@/components/reports/shared/builder/JobStart";
import React, { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import styles from "../shared/ReportPage.module.css";
import OptionsPanel from "./OptionsPanel";
import HoursEditor from "./HoursEditor";
import OverviewDocument, { OverviewStyles, type OverviewAssets } from "./OverviewDocument";
import SaveReportModal, { postSave } from "../shared/SaveReportModal";
import BuilderHeader, { HeaderButton } from "@/components/reports/shared/builder/BuilderHeader";
import { compressImageDataUrl } from "@/lib/reports/compressImage";
import { streamPhotoImport } from "@/lib/reports/streamPhotoImport";
import { uploadReportPhoto, deleteReportPhoto, photosFromFiles } from "@/lib/reports/uploadPhoto";
import { ANCHOR_IMAGES, type AnchorImageKey } from "@/lib/reports/anchor.layout";
import { buildOverviewModel, DEFAULT_OVERVIEW_COVER, PAGE_W } from "@/lib/reports/overview.layout";
import {
  mapJobToReportDetails,
  filterPhotosByDateRange,
  filterScheduleByDateRange,
  shownSchedule,
  DEFAULT_COVER_POS,
  type ConditionReportData,
  type CoverPos,
  type ImportStatus,
  type PhotoFolder,
  type ReportPhoto,
  type ReportJobDetails,
  type ReportScope,
  type ReportSettings,
  type ScheduleCostCenter,
  type ScheduleImportStatus,
  type ScheduleRow,
  type PhotoSection,
  type SimproVariation,
  type Variation,
  mergeVariations,
  pickedPhotoIds,
} from "@/lib/reports/condition.types";
import { richFromSimpro } from "@/lib/reports/richText";
import { tidyName } from "@/lib/reports/projectProgress";
import type { EnrichedJob } from "@/lib/simpro/types";
import { useDraftAutosave } from "@/components/reports/shared/builder/useDraftAutosave";
import { usePagePanel, SidePanel } from "@/components/reports/shared/builder/PagePanel";
import PageRail from "@/components/reports/shared/builder/PageRail";
import PanelResizer, { usePanelWidth } from "@/components/reports/shared/builder/PanelResizer";
import { usePhotoAdjust } from "@/components/reports/shared/builder/CropModal";
import JobStart from "@/components/reports/shared/builder/JobStart";
import { PHOTO_TOOLS_CSS } from "@/components/reports/shared/builder/PhotoTools";
import { movedOrder } from "@/lib/reports/photos";
import ProjectSections, { sectionOn, setSection, type ProjectSection } from "./ProjectSections";
import { warrantyGaps } from "@/lib/reports/warranty";

const pub = (rel: string) => "/" + rel;
const ASSETS: OverviewAssets = {
  images: Object.fromEntries(Object.entries(ANCHOR_IMAGES).map(([k, rel]) => [k, pub(rel)])) as Record<AnchorImageKey, string>,
};
const DEFAULT_COVER_URL = pub(DEFAULT_OVERVIEW_COVER);

interface ConditionReportPageProps {
  onBack: () => void;
}


const DEFAULT_SETTINGS: ReportSettings = {
  showPhotos: true,
  showDates: false,
  filterByDate: false,
  dateFrom: null,
  dateTo: null,
  photoLayout: "small",
  showSchedule: false,
  scheduleLoaded: false,
  showScheduleNotes: false,
  hoursToToday: true,
  scheduleSections: false,
  showSummary: true,
};

const DEFAULT_REPORT: ConditionReportData = {
  job: {
    preparedFor: "",
    preparedBy: "Phil Clark",
    address: "",
    reportType: "Job Overview",
    intro:
      "This report outlines the works completed, including any updates, adjustments, and variations from the original scope.",
    project: "",
    date: new Date().toLocaleDateString("en-AU"),
    coverPhoto: null,
    siteId: "",
  },
  photos: [],
  schedule: [],
  comments:
    "A general inspection of the building was carried out. Maintenance requirements were identified and are documented within this report.",
  recommendations:
    "Carry out all identified repair works prior to application of the specified coating system. Re-inspect on completion.",
  settings: DEFAULT_SETTINGS,
};

/** Pages in the rail; each sheet's data-page and each panel group's
 *  data-pages refer to these ids. */
const PAGE_ROWS = [
  { id: "cover", name: "Cover", num: "C" },
  { id: "method", name: "Methodology" },
  { id: "hours", name: "Hours" },
  { id: "variations", name: "Variations" },
  { id: "photos", name: "Photos" },
  { id: "findings", name: "Findings" },
  { id: "plan", name: "Recommended works" },
  { id: "warranty", name: "Warranty" },
];
/** Optional sections: an eye in the rail, off until switched on. */
const OPTIONAL: ProjectSection[] = ["method", "variations", "findings", "plan", "warranty"];

/** The panel's title while a variation or finding is open on its own. */
function itemTitle(r: ConditionReportData, id: string | null): string | null {
  if (!id) return null;
  const vi = r.variations?.items.findIndex((v) => v.id === id) ?? -1;
  if (vi >= 0) return r.variations!.items[vi].title || `Variation ${vi + 1}`;
  const fi = r.findings?.items.findIndex((f) => f.id === id) ?? -1;
  if (fi >= 0) return r.findings!.items[fi].title || `Finding ${fi + 1}`;
  return null;
}

/** The SimPRO route for a loaded number ("Q11234" is a quote). */
const base = (n: string) => simproBase(readSource(n).source, readSource(n).id);

export default function ConditionReportPage({
  onBack,
}: ConditionReportPageProps) {
  // Edits are undo steps (useHistory); loading a job or draft starts a new
  // history, and what arrives from SimPRO (photos, hours, scope) is silent.
  const [report, setReport, history] = useHistory<ConditionReportData>(DEFAULT_REPORT);
  const [importStatus, setImportStatus] = useState<ImportStatus>({
    phase: "idle",
  });
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleStatus, setScheduleStatus] = useState<ScheduleImportStatus>({
    phase: "idle",
  });
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [savedFilename, setSavedFilename] = useState<string | null>(null);
  // Attachment folders / cost centres for the current job, offered as
  // filters once known — never gate the initial import on a choice.
  const [photoFolders, setPhotoFolders] = useState<PhotoFolder[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<number | null>(
    null,
  );
  const [scheduleCostCenters, setScheduleCostCenters] = useState<
    ScheduleCostCenter[]
  >([]);
  const [selectedCostCenter, setSelectedCostCenter] =
    useState<ScheduleCostCenter | null>(null);
  const [loadedJobId, setLoadedJobId] = useState<string>("");
  const [isExporting, setIsExporting] = useState(false);
  // Guards the job-detail + folder/cost-centre-list fetches that happen once
  // per job import.
  const currentLoadId = useRef(0);
  // Guard each resource's own fetch/stream independently, so re-scoping
  // photos to a folder doesn't cancel an in-flight schedule fetch (or vice
  // versa).
  const photoLoadId = useRef(0);
  const scheduleLoadId = useRef(0);

  const updateSettings = useCallback((s: ReportSettings) => {
    setReport((prev) => ({ ...prev, settings: s }));
  }, []);

  const updateJobField = useCallback(
    (field: keyof ReportJobDetails, value: string) => {
      setReport((prev) => ({ ...prev, job: { ...prev.job, [field]: value } }));
    },
    [],
  );

  const setCoverPos = useCallback((patch: Partial<CoverPos>) => {
    setReport((prev) => ({ ...prev, coverPos: { ...(prev.coverPos ?? DEFAULT_COVER_POS), ...patch } }));
  }, []);

  const updateCoverPhoto = useCallback(
    (dataUrl: string | null) => {
      const previous = report.job.coverPhoto;
      if (previous) deleteReportPhoto(previous);
      setReport((prev) => ({ ...prev, coverPos: { ...DEFAULT_COVER_POS } }));

      if (!dataUrl) {
        setReport((prev) => ({ ...prev, job: { ...prev.job, coverPhoto: null, coverPhotoId: null } }));
        return;
      }
      compressImageDataUrl(dataUrl).then(async (compressed) => {
        setReport((prev) => ({
          ...prev,
          job: { ...prev.job, coverPhoto: compressed, coverPhotoId: null },
        }));
        // Same reasoning as every other photo — see uploadPhoto.ts. This
        // was previously the one image left as base64 forever, in the DB
        // row and every autosave PATCH.
        const blobUrl = await uploadReportPhoto(
          compressed,
          `condition-reports/${loadedJobId || "manual"}/cover-${Date.now()}.jpg`,
        );
        history.silent((prev) => ({
          ...prev,
          job: { ...prev.job, coverPhoto: blobUrl },
        }));
      });
    },
    [report.job.coverPhoto, loadedJobId],
  );
  // A photo from the job's library as the cover (an uploaded cover it
  // replaces is deleted).
  const pickCoverPhoto = useCallback(
    (id: string) => {
      if (report.job.coverPhoto) deleteReportPhoto(report.job.coverPhoto);
      setReport((prev) => ({ ...prev, coverPos: { ...DEFAULT_COVER_POS }, job: { ...prev.job, coverPhoto: null, coverPhotoId: id } }));
    },
    [report.job.coverPhoto],
  );

  // Off the report, not deleted: it stays in the library (under the photo
  // settings) to add back, as in every report.
  const removePhoto = useCallback((id: string) => {
    setReport((prev) => ({ ...prev, photos: prev.photos.map((p) => (p.id === id ? { ...p, off: true } : p)) }));
  }, []);
  const restorePhoto = useCallback((id: string) => {
    setReport((prev) => ({ ...prev, photos: prev.photos.map((p) => (p.id === id ? { ...p, off: undefined } : p)) }));
  }, []);

  // Uploaded from the computer: on the report straight away, then moved to
  // Blob storage in the background.
  const uploadPhotos = useCallback(
    async (files: File[]) => {
      const added = await photosFromFiles(
        files,
        (id) => `condition-reports/${loadedJobId || "manual"}/${id}.jpg`,
        (id, url) => history.silent((prev) => ({ ...prev, photos: prev.photos.map((p) => (p.id === id ? { ...p, url } : p)) })),
      );
      if (added.length) setReport((prev) => ({ ...prev, photos: [...prev.photos, ...added], settings: { ...prev.settings, showPhotos: true } }));
    },
    [loadedJobId],
  );
  // An upload deleted from the library (SimPRO's photos are only ever taken
  // off). Its Blob file stays, so Undo can bring it back.
  const deletePhoto = useCallback((id: string) => {
    setReport((prev) => {
      const p = prev.photos.find((x) => x.id === id);
      if (!p?.uploaded) return prev;
      return {
        ...prev,
        photos: prev.photos.filter((x) => x.id !== id),
        photoSections: prev.photoSections?.map((sec) => ({ ...sec, photoIds: sec.photoIds.filter((x) => x !== id) })),
      };
    });
  }, []);

  const renamePhoto = useCallback((id: string, name: string) => {
    setReport((prev) => ({
      ...prev,
      photos: prev.photos.map((p) => (p.id !== id ? p : { ...p, name })),
    }));
  }, []);

  const updateSchedule = useCallback((rows: ScheduleRow[]) => {
    setReport((prev) => ({ ...prev, schedule: rows }));
  }, []);

  // The report as it is now, for callbacks that run later (photo loads).
  const reportRef = useRef(report);
  reportRef.current = report;

  /** Every photo on the job in SimPRO, from all its folders: the library
   *  always has them all. A fresh load replaces the library, except the
   *  photos the cover, methodology, findings and variations use; `merge`
   *  downloads only photos not in it yet (the rest just take their folder),
   *  so uploads, photos taken off and adjustments stay as they are.
   *  `offPage`: which new photos go in the library without going on the
   *  photo pages. */
  const fetchPhotos = useCallback(
    (jobNumber: string, merge = false, offPage: (p: ReportPhoto) => boolean = () => false) => {
      const myGen = ++photoLoadId.current;
      const isStale = () => photoLoadId.current !== myGen;
      if (!merge)
        history.silent((prev) => {
          const keep = pickedPhotoIds(prev);
          return { ...prev, photos: prev.photos.filter((p) => keep.has(p.id)).map((p) => ({ ...p, off: true })) };
        });
      setImportStatus({ phase: "fetching-photos", loaded: 0, total: 0 });
      const skip = merge ? reportRef.current.photos.filter((p) => p.id.startsWith("simpro_")).map((p) => p.id.slice(7)) : [];
      return streamPhotoImport(
        `${base(jobNumber)}/attachments?companyId=0`,
        (photoId) => `condition-reports/${jobNumber}/${photoId}.jpg`,
        {
          isStale,
          onPhoto: (photo) =>
            history.silent((prev) => {
              const had = prev.photos.find((p) => p.id === photo.id);
              // A kept photo that's in the new folder goes back on the pages.
              if (had) return merge || !had.off ? prev : { ...prev, photos: prev.photos.map((p) => (p === had ? { ...p, off: false } : p)) };
              return { ...prev, photos: [...prev.photos, offPage(photo) ? { ...photo, off: true } : photo] };
            }),
          onKnown: (id, folder) =>
            history.silent((prev) => ({ ...prev, photos: prev.photos.map((p) => (p.id === id && p.folder !== folder ? { ...p, folder } : p)) })),
          // On a merge the photo already in the library keeps its URL.
          onPhotoUploaded: (id, blobUrl) =>
            history.silent((prev) => ({
              ...prev,
              photos: prev.photos.map((p) =>
                p.id === id && p.url.startsWith("data:") ? { ...p, url: blobUrl } : p,
              ),
            })),
          onProgress: (loaded, total) =>
            setImportStatus({ phase: "fetching-photos", loaded, total }),
          onDone: () => setImportStatus({ phase: "done" }),
          onError: (message) => setImportStatus({ phase: "error", message }),
        },
        skip,
      );
    },
    [],
  );

  // Drafts saved before times were kept have hours but no start or finish.
  // Showing times fetches them and fills them in by schedule entry, leaving
  // any hours edited here as they are.
  const timesWanted =
    !!report.settings.showScheduleTimes &&
    !!loadedJobId &&
    readSource(loadedJobId).source === "job" &&
    report.schedule.some((r) => r.start == null);
  useEffect(() => {
    if (!timesWanted) return;
    let live = true;
    fetch(`/api/simpro/jobs/${loadedJobId}/schedule?companyId=0`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live || !d?.rows) return;
        const byId = new Map<string, ScheduleRow>((d.rows as ScheduleRow[]).map((x) => [x.id, x]));
        history.silent((prev) => ({
          ...prev,
          schedule: prev.schedule.map((r) => (r.start != null ? r : { ...r, start: byId.get(r.id)?.start ?? "", finish: byId.get(r.id)?.finish ?? "" })),
        }));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [timesWanted, loadedJobId]);

  const fetchSchedule = useCallback(
    (jobNumber: string, costCenter: ScheduleCostCenter | null) => {
      const myGen = ++scheduleLoadId.current;
      const isStale = () => scheduleLoadId.current !== myGen;
      return (async () => {
        if (isStale()) return;
        history.silent((prev) => ({ ...prev, schedule: [] }));
        setScheduleStatus({ phase: "loading" });
        try {
          const scopeQuery = costCenter
            ? `&sectionId=${costCenter.sectionId}&costCentreId=${costCenter.id}`
            : "";
          // Quotes have no timesheets: no hours to load.
          if (readSource(jobNumber).source === "quote") throw new Error("quote");
          const res = await fetch(
            `/api/simpro/jobs/${jobNumber}/schedule?companyId=0${scopeQuery}`,
          );
          if (isStale()) return;
          if (!res.ok) {
            if (!isStale()) {
              history.silent((prev) => ({
                ...prev,
                settings: { ...prev.settings, scheduleLoaded: true },
              }));
              setScheduleStatus({ phase: "done" });
            }
            return;
          }
          const data = await res.json();
          if (isStale()) return;
          const rows: ScheduleRow[] = data.rows ?? [];
          history.silent((prev) => ({
            ...prev,
            schedule: rows,
            settings: {
              ...prev.settings,
              scheduleLoaded: true,
              // Hours stay off until switched on.
            },
          }));
          setScheduleStatus({ phase: "done" });
        } catch {
          if (!isStale()) {
            history.silent((prev) => ({
              ...prev,
              settings: { ...prev.settings, scheduleLoaded: true },
            }));
            setScheduleStatus({ phase: "done" });
          }
        }
      })();
    },
    [],
  );

  const handleImport = useCallback(
    async (jobNumber: string) => {
      const loadId = ++currentLoadId.current;
      const isStale = () => currentLoadId.current !== loadId;

      history.reset({
        ...DEFAULT_REPORT,
        job: {
          ...DEFAULT_REPORT.job,
          date: new Date().toLocaleDateString("en-AU"),
        },
      });
      setSavedFilename(null);
      setSaveStatus("idle");
      setImportStatus({ phase: "fetching-job" });
      setScheduleStatus({ phase: "idle" });
      setScheduleLoading(false);
      setPhotoFolders([]);
      setSelectedFolderId(null);
      setScheduleCostCenters([]);
      setSelectedCostCenter(null);

      // Job details, attachment folders, and any saved draft only depend on
      // `jobNumber` — fire all three immediately rather than serially.
      // (.catch on folders/draft is just to avoid an unhandled-rejection
      // warning if we return early before ever awaiting them below.)
      // A quote loads as "Q" + its number, which also keys its draft.
      const jobPromise = fetch(simproRecordUrl(readSource(jobNumber).source, readSource(jobNumber).id));
      const foldersPromise = fetch(
        `${base(jobNumber)}/attachments/folders?companyId=0`,
      ).catch(() => null);
      const draftPromise = fetch(
        `/api/condition-reports/${jobNumber}`,
      ).catch(() => null);

      // 1. Job details — required; abort the whole import on failure.
      let jobData: EnrichedJob;
      try {
        const jobRes = await jobPromise;
        if (isStale()) return;
        if (!jobRes.ok)
          throw new Error(`Job fetch failed: HTTP ${jobRes.status}`);
        jobData = await jobRes.json();
        if (isStale()) return;
      } catch (err) {
        if (isStale()) return;
        setImportStatus({
          phase: "error",
          message: err instanceof Error ? err.message : "Failed to fetch job",
        });
        return;
      }

      // The quote's description, for the methodology. Loaded
      // on every import (a draft resumes with the quote as it is now) and in
      // the background — the report is usable without it.
      const loadScope = () =>
        fetch(`${base(jobNumber)}/scope`)
          .then((r) => (r.ok ? r.json() : null))
          .then((scope: ReportScope | null) => {
            if (scope && !isStale())
              history.silent((prev) => {
                // Methodology switched on before the description arrived, and
                // still untouched: fill it from the description now.
                const fill = prev.method?.on && methodIsEmpty(prev.method) ? methodFromDescription(scope.description) : null;
                return { ...prev, scope, ...(fill ? { method: { ...fill, on: true } } : {}) };
              });
          })
          .catch(() => {});

      // The job's variation cost centres, each with its description and
      // hours: on every load, in the background. What's written here stays;
      // SimPRO's hours refresh, and new variations are added.
      const loadVariations = () => {
        if (readSource(jobNumber).source === "quote") return;
        fetch(`/api/simpro/jobs/${readSource(jobNumber).id}/variations`)
          .then((r) => (r.ok ? r.json() : null))
          .then((data: { variations?: SimproVariation[] } | null) => {
            if (!data?.variations || isStale()) return;
            history.silent((prev) => ({
              ...prev,
              variations: mergeVariations(prev.variations, data.variations!, (v) => ({ title: tidyName(v.name), desc: richFromSimpro(v.description) })),
            }));
          })
          .catch(() => {});
      };

      // 1b. Resume an in-progress draft if one exists for this job number —
      // keep the tech's own work (photos, schedule, comments,
      // recommendations, settings) and only refresh the SimPRO-sourced job
      // fields, so a corrected address/date shows up without discarding
      // anything already entered. Schedule/photos are deliberately NOT
      // re-fetched here — the draft already has them, and firing those
      // fetches in parallel with the draft check would race and overwrite
      // whatever the draft branch just set.
      try {
        const draftRes = await draftPromise;
        if (isStale()) return;
        if (draftRes?.ok) {
          const { report: draft } = (await draftRes.json()) as {
            report: ConditionReportData;
          };
          if (isStale()) return;
          const fresh = mapJobToReportDetails(jobData);
          const dj = draft.job ?? fresh;
          history.reset({
            ...DEFAULT_REPORT,
            ...draft,
            // Shallow-merged above like every other field, but settings is
            // itself an object — a draft saved before a new setting existed
            // (e.g. showPhotos) has it undefined, which is falsy and would
            // silently turn that feature off on resume. Backfill per-key
            // instead of trusting the draft's settings object wholesale.
            settings: { ...DEFAULT_SETTINGS, ...draft.settings },
            // SimPRO's fields refresh (a corrected address or date shows
            // up); what was typed or chosen here stays.
            job: {
              ...fresh,
              coverPhoto: dj.coverPhoto ?? null,
              coverPhotoId: dj.coverPhotoId ?? null,
              // A draft still on the old default intro takes the new one.
              intro: dj.intro && !/This report outlines the repairs and maintenance works completed, including any updates, adjustments, and variations from the original scope\.(<\/p>)?$/.test(dj.intro.trim()) ? dj.intro : fresh.intro,
              preparedBy: dj.preparedBy || fresh.preparedBy,
              reportType:
                !dj.reportType || dj.reportType === "Building Condition Report" ? fresh.reportType : dj.reportType,
            },
          });
          setLoadedJobId(jobNumber);
          setImportStatus({ phase: "done" });
          setScheduleStatus({ phase: "done" });
          loadScope();
          loadVariations();
          // The library always has every photo on the job: any not in the
          // draft yet come in, off the photo pages, to choose from.
          foldersPromise
            .then((r) => (r?.ok ? r.json() : null))
            .then((d) => !isStale() && (d?.folders?.length ?? 0) > 1 && setPhotoFolders(d.folders))
            .catch(() => {});
          fetchPhotos(jobNumber, true, () => true);
          return;
        }
      } catch {
        // Treat as "no draft" — fall through to a fresh import.
      }
      if (isStale()) return;

      history.silent((prev) => ({
        ...prev,
        job: mapJobToReportDetails(jobData),
      }));
      loadScope();
      loadVariations();

      // Schedule loads in the background, independent of photos — the
      // report is editable while it fetches. Cost centres are fetched in
      // parallel purely to offer as a filter afterwards.
      (async () => {
        try {
          if (readSource(jobNumber).source === "quote") return;
          const res = await fetch(
            `/api/simpro/jobs/${jobNumber}/schedule/cost-centers?companyId=0`,
          );
          if (isStale()) return;
          if (res.ok) {
            const data = await res.json();
            const costCenters: ScheduleCostCenter[] = data.costCenters ?? [];
            if (!isStale() && costCenters.length > 1)
              setScheduleCostCenters(costCenters);
          }
        } catch {
          // Filter just won't be offered.
        }
      })();
      fetchSchedule(jobNumber, null);

      // 2. Attachment folders — optional, already in flight above. With a
      // real choice to make (more than one folder), wait for the user to
      // pick one instead of downloading every folder's photos up front.
      let folders: PhotoFolder[] = [];
      try {
        const foldersRes = await foldersPromise;
        if (isStale()) return;
        if (foldersRes?.ok) {
          const data = await foldersRes.json();
          folders = data.folders ?? [];
        }
      } catch {
        // Treat as "no folders" — fall through to importing everything.
      }
      if (isStale()) return;

      // Every folder's photos, always; the folders are offered as a filter.
      if (folders.length > 1) setPhotoFolders(folders);
      fetchPhotos(jobNumber);
    },
    [fetchPhotos, fetchSchedule],
  );

  // ── Autosave the draft, debounced, whenever the report changes ───────────
  // Only once the import is fully done: `report` sits at the blank default
  // while a job loads, and a manual schedule refresh briefly empties
  // report.schedule. Saving then would overwrite the real draft.
  const { status: saveStatus, setStatus: setSaveStatus } = useDraftAutosave(
    loadedJobId ? `/api/condition-reports/${loadedJobId}` : null,
    report,
    { ready: importStatus.phase === "done" && scheduleStatus.phase !== "loading" },
  );

  // Discards the saved draft for the current job and re-imports everything
  // fresh from SimPRO — the self-serve fix for a draft that got stuck with
  // stale/missing photos (e.g. one saved mid-import before this was guarded
  // against), without needing direct database access to clear it.
  const handleResetDraft = useCallback(async () => {
    if (!loadedJobId) return;
    if (
      !window.confirm(
        "Discard the saved draft and reload this job fresh from SimPRO? Any comments or recommendations typed here will be lost — photos and schedule will be re-fetched.",
      )
    )
      return;
    try {
      await fetch(`/api/condition-reports/${loadedJobId}`, {
        method: "DELETE",
      });
    } catch {
      // Even if the delete fails, re-importing below will just overwrite
      // the stale draft on the next autosave — not a blocker either way.
    }
    handleImport(loadedJobId);
  }, [loadedJobId, handleImport]);

  // A folder chosen in Photos: its photos are the ones on the photo pages
  // (All photos: every SimPRO photo). The library keeps every folder.
  const folderName = (id: number | null) => (id == null ? null : (photoFolders.find((f) => f.id === id)?.name.trim() ?? null));
  const selectFolder = useCallback(
    (folderId: number | null) => {
      setSelectedFolderId(folderId);
      const name = folderId == null ? null : (photoFolders.find((f) => f.id === folderId)?.name.trim() ?? null);
      setReport((prev) => ({
        ...prev,
        photos: prev.photos.map((p) => (p.uploaded || !p.id.startsWith("simpro_") ? p : { ...p, off: name != null && p.folder !== name })),
      }));
    },
    [photoFolders],
  );

  // A variation's hours schedule: the days logged to its cost centre.
  const loadVariationHours = useCallback(
    async (v: Variation): Promise<ScheduleRow[] | null> => {
      if (!loadedJobId || !v.sectionId) return null;
      const res = await fetch(`/api/simpro/jobs/${loadedJobId}/schedule?companyId=0&sectionId=${v.sectionId}&costCentreId=${v.ccId}`).catch(() => null);
      const data = res?.ok ? await res.json().catch(() => null) : null;
      return data?.rows ?? null;
    },
    [loadedJobId],
  );

  const selectCostCenter = useCallback(
    (costCenter: ScheduleCostCenter | null) => {
      setSelectedCostCenter(costCenter);
      if (loadedJobId) fetchSchedule(loadedJobId, costCenter);
    },
    [loadedJobId, fetchSchedule],
  );

  // What leaves the browser for the PDF: only what the report shows (same
  // date filter as the preview), and any image still held as a data: URL
  // recompressed first — a self-healing net for drafts from before photos
  // went to Blob storage. Blob URLs pass straight through.
  const reportForTransfer = useCallback(async (): Promise<ConditionReportData> => {
    const s = report.settings;
    const onPage = report.photos.filter((p) => !p.off);
    const shown = !s.showPhotos ? [] : s.filterByDate ? filterPhotosByDateRange(onPage, s.dateFrom, s.dateTo) : onPage;
    // Findings and the methodology use their own photos, whatever the
    // photo pages show: keep those too.
    const kept = new Set([
      ...(report.findings?.on ? report.findings.items.flatMap((f) => f.photoIds) : []),
      ...(report.job.coverPhotoId ? [report.job.coverPhotoId] : []),
      ...(report.variations?.on ? report.variations.items.filter((v) => !v.off).flatMap((v) => v.photoIds) : []),
      ...(report.method?.on && report.method.photoId ? [report.method.photoId] : []),
    ]);
    const photos = [...shown, ...report.photos.filter((p) => kept.has(p.id) && !shown.includes(p))];
    const schedule = shownSchedule(report.schedule, s);
    const shrink = (url: string) => (url.startsWith("data:") ? compressImageDataUrl(url) : Promise.resolve(url));
    return {
      ...report,
      job: { ...report.job, coverPhoto: report.job.coverPhoto ? await shrink(report.job.coverPhoto) : null },
      photos: await Promise.all(photos.map(async (p) => ({ ...p, url: await shrink(p.url) }))),
      schedule,
    };
  }, [report]);

  const handleExportPDF = useCallback(async () => {
    setIsExporting(true);
    try {
      const filename = report.job.site || report.job.project
        ? `Job Overview - ${report.job.site || report.job.project}`
        : "Job Overview";
      const res = await fetch("/api/reports/export-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename, report: await reportForTransfer() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Export failed");
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = filename + ".pdf";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("[ExportPDF]", err);
      alert(err instanceof Error ? err.message : "Export failed. Please try again.");
    } finally {
      setIsExporting(false);
    }
  }, [report, reportForTransfer]);

  const hasReport = report.photos.length > 0 || !!report.job.preparedFor;


  const filteredSchedule = shownSchedule(report.schedule, report.settings);

  // ── The document ───────────────────────────────────────────────────────
  // Picking photos for a section: the pages hold still (photos don't jump
  // into their section mid-pick, which put a different photo under the
  // cursor); they regroup once picking is done.
  const [pickingSection, setPickingState] = useState<string | null>(null);
  const [frozenSections, setFrozenSections] = useState<PhotoSection[] | null>(null);
  const setPickingSection = useCallback(
    (id: string | null) => {
      setPickingState(id);
      setFrozenSections(id ? (report.photoSections ?? []) : null);
    },
    [report.photoSections],
  );
  const model = useMemo(
    () => buildOverviewModel(frozenSections ? { ...report, photoSections: frozenSections } : report, DEFAULT_COVER_URL),
    [report, frozenSections],
  );
  const [hoursOpen, setHoursOpen] = useState(false);

  // ── Photo sections: picking photos on the page ───────────────────────────
  // Drag a photo onto another in the preview: it takes that photo's place —
  // in a section (joining it, if it wasn't in one), or among the other
  // photos, which then keep the order they're shown in.
  const movePhoto = useCallback(
    (from: string, to: string) => {
      const shown = model.pages.flatMap((pg) => (pg.kind === "photos" ? pg.days.flatMap((d) => d.rows.flat().map((p) => p.id)) : []));
      setReport((r) => {
        const secs = r.photoSections ?? [];
        const target = secs.find((sec) => sec.photoIds.includes(to));
        const out = secs.map((sec) => (sec === target ? sec : { ...sec, photoIds: sec.photoIds.filter((x) => x !== from) }));
        if (target) {
          const ids = target.photoIds.includes(from) ? target.photoIds : [from, ...target.photoIds];
          const at = movedOrder(ids, from, to);
          if (!at) return r;
          return { ...r, photoSections: out.map((sec) => (sec === target ? { ...sec, photoIds: [...ids].sort((a, b) => at.get(a)! - at.get(b)!) } : sec)) };
        }
        const inSec = new Set(secs.flatMap((sec) => sec.photoIds));
        const rest = shown.filter((id) => id === from || !inSec.has(id));
        const at = movedOrder(rest, from, to);
        if (!at) return r;
        return { ...r, photoSections: out, photos: r.photos.map((p) => (at.has(p.id) ? { ...p, order: at.get(p.id) } : p)) };
      });
    },
    [model, setReport],
  );
  const picking = (report.photoSections ?? []).find((s) => s.id === pickingSection) ?? null;
  // A photo is in one section at most: adding it here takes it off another.
  const togglePick = (id: string) =>
    setReport((r) => ({
      ...r,
      photoSections: (r.photoSections ?? []).map((s) =>
        s.id === pickingSection
          ? { ...s, photoIds: s.photoIds.includes(id) ? s.photoIds.filter((x) => x !== id) : [...s.photoIds, id] }
          : { ...s, photoIds: s.photoIds.filter((x) => x !== id) },
      ),
    }));
  const pickProps = picking ? { selected: picking.photoIds, onToggle: togglePick } : undefined;
  useEffect(() => {
    if (!pickingSection) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setPickingSection(null);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [pickingSection]);

  // Drag the cover photo in the preview to move its focal point.
  const onCoverPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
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

  // A switched-on warranty must have its area, products and completion date
  // before the report is saved or downloaded; trying opens its editor.
  const warrantyGapList = useMemo(() => warrantyGaps(report.warranty, report.job.date), [report.warranty, report.job.date]);
  const [triedIncomplete, setTriedIncomplete] = useState(false);
  const guardWarranty = (fn: () => void) => () => {
    if (!warrantyGapList.length) return fn();
    setTriedIncomplete(true);
    pagePanel.pick("warranty", previewRef.current);
  };
  const photoAdjust = usePhotoAdjust(report.photos, (id, pos) =>
    setReport((prev) => ({ ...prev, photos: prev.photos.map((p) => (p.id === id ? { ...p, pos } : p)) })),
  );
  const panelWidth = usePanelWidth("ConditionReportPage-panel-width", 340);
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
  }, []);

  const photoStatus =
    importStatus.phase === "fetching-photos"
      ? `Loading photos${importStatus.total ? ` · ${importStatus.loaded} of ${importStatus.total}` : "…"}`
      : scheduleStatus.phase === "loading"
        ? "Loading schedule…"
        : null;

  return (
    <div className={styles.page}>
      <BuilderHeader
        history={history}
        onBack={onBack}
        title="Job overview"
        subtitle={loadedJobId ? `${readSource(loadedJobId).source === "quote" ? "Quote" : "Job"} ${readSource(loadedJobId).id}` : undefined}
        badges={[
          `${report.photos.length} photo${report.photos.length !== 1 ? "s" : ""}`,
          report.settings.showSchedule && filteredSchedule.length > 0 && `${model.totalHours.toFixed(2).replace(/\.00$/, "")} hours`,
          savedFilename && "Saved to SimPRO",
        ]}
        status={
          photoStatus
            ? { text: photoStatus, busy: true }
            : triedIncomplete && warrantyGapList.length
              ? { text: `Complete the warranty first. ${warrantyGapList.join(". ")}`, busy: true }
              : loadedJobId
                ? saveStatus
                : undefined
        }
      >
        <HeaderButton onClick={handleResetDraft} disabled={!loadedJobId}>
          Reload from SimPRO
        </HeaderButton>
        <HeaderButton onClick={guardWarranty(handleExportPDF)} disabled={!hasReport || isExporting}>
          {isExporting ? "Exporting…" : "Download PDF"}
        </HeaderButton>
        <HeaderButton primary onClick={guardWarranty(() => setShowSaveModal(true))} disabled={!hasReport || !loadedJobId}>
          Save to SimPRO
        </HeaderButton>
      </BuilderHeader>

      {/* ── Step 1: the job number ── */}
      {!loadedJobId ? (
        <JobStart
          title="New job overview"
          sub="Enter a job or quote number. Its photos, scope and (for a job) hours are loaded from SimPRO, and a saved draft carries on where it left off."
          loading={importStatus.phase === "fetching-job"}
          error={importStatus.phase === "error" ? importStatus.message : null}
          quotes
          onLoad={(n, src) => {
            const key = src === "quote" ? `Q${n}` : n;
            setLoadedJobId(key);
            handleImport(key);
          }}
        />
      ) : (
      <div className={styles.editorBody}>
        <PageRail
          rows={PAGE_ROWS.map((r) =>
            r.id === "hours"
              ? { ...r, hideable: true, hidden: !report.settings.showSchedule }
              : OPTIONAL.includes(r.id as ProjectSection)
                ? { ...r, hideable: true, hidden: !sectionOn(report, r.id as ProjectSection) }
                : r,
          )}
          sel={pagePanel.sel}
          onPick={(id) => pagePanel.pick(id, previewRef.current)}
          onToggle={(id) =>
            id === "hours"
              ? setReport((r) => ({ ...r, settings: { ...r.settings, showSchedule: !r.settings.showSchedule } }))
              : setReport((r) => setSection(r, id as ProjectSection, !sectionOn(r, id as ProjectSection)))
          }
        />

        {/* ── Preview: the report itself, scaled to the column ── */}
        <div ref={previewRef} className={styles.canvas} onClick={pagePanel.onDocClick}>
          <OverviewStyles />
          <style dangerouslySetInnerHTML={{ __html: PHOTO_TOOLS_CSS }} />
          <div style={{ zoom }}>
            <OverviewDocument
              model={model}
              assets={ASSETS}
              screen
              onCoverPointerDown={onCoverPointerDown}
              onPhotoRename={renamePhoto}
              onPhotoRemove={removePhoto}
              onPhotoAdjust={photoAdjust.adjust}
              onPhotoMove={movePhoto}
              photoPick={pickProps}
            />
          </div>
        </div>
        <PanelResizer panel={panelWidth} />
        <SidePanel panel={pagePanel} title={itemTitle(report, pagePanel.item) ?? PAGE_ROWS.find((x) => x.id === pagePanel.sel)?.name ?? ""} width={panelWidth.w}>
          <OptionsPanel
            settings={report.settings}
            photos={report.photos}
            job={report.job}
            importStatus={importStatus}
            scheduleStatus={scheduleStatus}
            onSettings={updateSettings}
            photoFolders={photoFolders}
            selectedFolderId={selectedFolderId}
            onSelectFolder={selectFolder}
            scheduleCostCenters={scheduleCostCenters}
            selectedCostCenter={selectedCostCenter}
            onSelectCostCenter={selectCostCenter}
            onRefreshSchedule={() => fetchSchedule(loadedJobId, selectedCostCenter)}
            scheduleRows={report.schedule.length}
            onEditHours={() => setHoursOpen(true)}
            onCoverPhoto={updateCoverPhoto}
            onPickCover={pickCoverPhoto}
            coverUrl={model.coverUrl}
            coverZoom={model.coverPos.zoom}
            onCoverZoom={(z) => setCoverPos({ zoom: z })}
            onJob={updateJobField}
            photoSections={report.photoSections ?? []}
            onPhotoSections={(next) => setReport((r) => ({ ...r, photoSections: next }))}
            pickingSection={pickingSection}
            onPickingSection={setPickingSection}
            onRestorePhoto={restorePhoto}
            onRemovePhoto={removePhoto}
            onUploadPhotos={uploadPhotos}
            onDeletePhoto={deletePhoto}
            onReloadPhotos={
              loadedJobId
                ? () => {
                    const name = folderName(selectedFolderId);
                    fetchPhotos(loadedJobId, true, (p) => name != null && p.folder !== name);
                  }
                : undefined
            }
          />
          <ProjectSections
            report={report}
            update={setReport}
            item={pagePanel.item}
            onItem={pagePanel.openItem}
            loadHours={loadedJobId && readSource(loadedJobId).source === "job" ? loadVariationHours : undefined}
            library={
              loadedJobId
                ? { loading: importStatus.phase === "fetching-photos", reload: () => fetchPhotos(loadedJobId, true, () => true) }
                : undefined
            }
          />
        </SidePanel>
      </div>
      )}
      {photoAdjust.modal}

      {hoursOpen && (
        <HoursEditor
          rows={report.schedule}
          loading={scheduleLoading || scheduleStatus.phase === "loading"}
          showNotes={report.settings.showScheduleNotes}
          sectioned={report.settings.scheduleSections}
          showTimes={!!report.settings.showScheduleTimes}
          onChange={updateSchedule}
          onClose={() => setHoursOpen(false)}
        />
      )}

      {/* Save Report Modal */}
      {showSaveModal && (
        <SaveReportModal
          owner={{ kind: readSource(loadedJobId).source === "quote" ? "Quote" : "Job", no: `#${readSource(loadedJobId).id}` }}
          siteId={report.job.siteId}
          defaultFilename={`Job Overview - ${new Date().getFullYear()}`}
          save={async (filename, d) =>
            postSave(`/api/simpro/jobs/${readSource(loadedJobId).id}/save-report`, {
              owner: readSource(loadedJobId).source,
              filename,
              companyId: 0,
              jobId: loadedJobId,
              siteId: report.job.siteId,
              destinations: { job: d.owner, site: d.site },
              report: await reportForTransfer(),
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
