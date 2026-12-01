// lib/reports/works/types.ts
//
// Works report: the items of chosen issue codes (e.g. every RS Rust spot)
// from a building or roof inspection, for the technicians doing the work.
// Before any work it's a work list (where every item is); as each item gets
// a status and an After photo it becomes the completion report.
//
// The draft is keyed by the SimPRO job the work is done under. It keeps a
// snapshot of the inspection's cards for the chosen codes (photo, number,
// chips, location, title), so later edits to the inspection don't move
// things under the technicians; "Refresh from inspection" re-reads them.

import type { Chip, InspectionModel, PhotoView } from "@/lib/reports/inspection/generate";
import type { InspectionReportData } from "@/lib/reports/inspection/types";
import { libraryOf, todayLong } from "@/lib/reports/inspection/types";
import type { PhotoPos } from "@/lib/reports/photos";

export type ItemStatus = "todo" | "done" | "not-done" | "no-access";

export const STATUSES: { key: ItemStatus; label: string }[] = [
  { key: "todo", label: "To do" },
  { key: "done", label: "Done" },
  { key: "not-done", label: "Not done" },
  { key: "no-access", label: "No access" },
];

export const statusLabel = (s: ItemStatus) => STATUSES.find((x) => x.key === s)?.label ?? "To do";

/** An inspection photo the report covers: its card, as the inspection prints it. */
export interface WorksBefore {
  id: string;
  url: string;
  num: string;
  title: string;
  where: string;
  note: string;
  chips: Chip[];
  codes: string[];
  zone: string;
  level: string;
  unit: string | null;
  pos?: PhotoPos;
}

export interface WorksAfter {
  id: string;
  url: string;
  name?: string;
  /** Taken / uploaded in the app, or matched from the job's SimPRO photos. */
  from: "upload" | "simpro";
}

export interface WorksItem {
  status: ItemStatus;
  after?: WorksAfter;
  note?: string;
  /** Who set the status, and when (YYYY-MM-DD). */
  by?: string;
  at?: string;
}

export interface WorksCode {
  code: string;
  name: string;
  fg: string;
  bg: string;
}

export interface WorksJob {
  site: string;
  address: string;
  forName: string;
  by: string;
  date: string;
  /** The cover headline under the site, e.g. "Rust spot repairs". */
  title: string;
  /** SimPRO Site ID, for saving the PDF — not rendered. */
  siteId: string;
}

export interface WorksReportData {
  version: 1;
  /** The SimPRO job the work is done under. */
  jobId: string;
  job: WorksJob;
  /** The inspection it comes from: its draft key (inspection_reports.job_id),
   *  its number and what it was. */
  inspection: { key: string; ref: string; source?: "quote"; label: string; date: string };
  codes: WorksCode[];
  before: WorksBefore[];
  /** By inspection photo id. */
  items: Record<string, WorksItem>;
}

export function isWorksData(x: unknown): x is WorksReportData {
  const d = x as WorksReportData | null;
  return !!d && d.version === 1 && typeof d.jobId === "string" && !!d.job && Array.isArray(d.before) && !!d.items;
}

export const itemOf = (d: WorksReportData, id: string): WorksItem => d.items[id] ?? { status: "todo" };

/** "Flashing" → "flashing", but "UV degradation" stays. */
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

/** "Rust spot repairs", "Rust spot and crack repairs", else a general title. */
export function defaultTitle(codes: WorksCode[]): string {
  if (!codes.length) return "Inspection items";
  const names = codes.map((c, i) => (i ? lowerFirst(c.name) : c.name));
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${list} repairs`;
}

/** The codes an inspection found (not Overview / Other), with how many photos each. */
export function codesFound(insp: InspectionReportData, model: InspectionModel): (WorksCode & { count: number })[] {
  const lib = libraryOf(insp);
  return lib.codes
    .filter((c) => !c.system)
    .map((c) => {
      const b = lib.bands[c.band];
      return { code: c.code, name: c.name, fg: b.fg, bg: b.bg, count: model.parsed.filter((p) => p.codes.includes(c.code)).length };
    })
    .filter((c) => c.count > 0);
}

/** The inspection's cards for these codes, in the inspection's photo order. */
export function beforeCards(insp: InspectionReportData, model: InspectionModel, codes: string[]): WorksBefore[] {
  const url = new Map(insp.photos.map((p) => [p.id, p.url]));
  const lib = libraryOf(insp);
  const defects = (cs: string[]) =>
    cs
      .filter((c) => lib.codeMap[c] && !lib.codeMap[c].system)
      .sort((x, y) => Number(codes.includes(y)) - Number(codes.includes(x)))
      .map((c, i) => (i ? lowerFirst(lib.codeMap[c].name) : lib.codeMap[c].name))
      .join(", ");
  return model.parsed
    .filter((p) => p.codes.some((c) => codes.includes(c)))
    .map((p) => ({ p, v: model.cards[p.id] as PhotoView }))
    .filter(({ v }) => !!v)
    .sort((a, b) => Number(a.v.num) - Number(b.v.num))
    .map(({ p, v }) => ({
      id: p.id,
      url: url.get(p.id) ?? "",
      num: v.num,
      // A title emptied in the inspection still needs a name here: its defects.
      title: v.gname || defects(p.codes),
      where: v.where,
      note: v.note,
      // The chosen code(s) first.
      chips: [...v.chips].sort((x, y) => Number(codes.includes(y.code)) - Number(codes.includes(x.code))),
      codes: p.codes,
      zone: p.zone,
      level: p.level,
      unit: p.unit,
      pos: p.pos,
    }));
}

export function createWorksReport(args: {
  jobId: string;
  site: string;
  address: string;
  forName: string;
  siteId: string;
  by: string;
  inspection: WorksReportData["inspection"];
  codes: WorksCode[];
  before: WorksBefore[];
}): WorksReportData {
  return {
    version: 1,
    jobId: args.jobId,
    job: {
      site: args.site,
      address: args.address,
      forName: args.forName,
      by: args.by,
      date: todayLong(),
      title: defaultTitle(args.codes),
      siteId: args.siteId,
    },
    inspection: args.inspection,
    codes: args.codes,
    before: args.before,
    items: {},
  };
}

/** Counts by status. */
export function tally(d: WorksReportData) {
  const t: Record<ItemStatus, number> = { todo: 0, done: 0, "not-done": 0, "no-access": 0 };
  d.before.forEach((b) => t[itemOf(d, b.id).status]++);
  return t;
}

/** Every image URL the draft owns (After photos), for deleting with it. */
export const worksBlobUrls = (d: Partial<WorksReportData>) =>
  Object.values(d.items ?? {}).map((i) => i.after?.url);
