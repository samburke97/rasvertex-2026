// lib/reports/photos.ts
//
// "Supporting photos" data model + date-grouping/pagination logic shared by
// every report type that has a photo section (Condition Report's
// PhotoSection.tsx, and the Anchor Inspection report's photo section).
// Centralizing this here means the pagination math — which page a given
// photo lands on, in both the live preview and the printed PDF — only has
// to be got right in one place instead of hand-copied per report type.

export interface ReportPhoto {
  id: string;
  name: string;
  url: string;
  size: number;
  dateAdded?: string | null;
  /** How it sits in its frame, set in Adjust. Unset = centred. */
  pos?: PhotoPos;
  /** Taken off the report in the builder. It stays in the job's photo
   *  library (from SimPRO) and can be added back. */
  off?: boolean;
  /** Uploaded from the computer, not from SimPRO: can be deleted. */
  uploaded?: boolean;
  /** The SimPRO attachment folder it's in ("Progress Photos"). */
  folder?: string | null;
  /** Its place, once photos have been dragged into order in the builder.
   *  Unset = after the ordered ones, grouped by title (arrangePhotos). */
  order?: number;
}

/** How a photo sits in its frame: focal point (0–100 %) and zoom (1 = just
 *  fills the frame). */
export interface PhotoPos {
  x: number;
  y: number;
  zoom: number;
}

/** Style for an <img> filling its frame (which clips it), so every report
 *  frames a photo the same way, on screen and in the PDF. */
export function photoPosStyle(pos?: PhotoPos | null) {
  const x = pos?.x ?? 50;
  const y = pos?.y ?? 50;
  const z = Math.max(1, pos?.zoom ?? 1);
  return {
    objectFit: "cover" as const,
    objectPosition: `${x}% ${y}%`,
    transform: z > 1 ? `scale(${z})` : undefined,
    transformOrigin: `${x}% ${y}%`,
  };
}

// ── Attachment folders (SimPRO job attachments, grouped) ────────────────────

export interface PhotoFolder {
  id: number;
  name: string;
}

/** Photo grid density: large = 4/page, medium = 6/page, small = 9/page. */
export type PhotoLayout = "large" | "medium" | "small";

// Content width is fixed (706px on an A4 page), so column count sets the
// thumbnail width. large/small use square thumbs, sized so whole rows fit
// the 1035px page exactly; medium uses a mild landscape crop so 3 rows fill
// the page exactly with no leftover gap.
export const PHOTO_LAYOUTS: Record<
  PhotoLayout,
  { columns: number; rowH: number; aspectRatio: string }
> = {
  large: { columns: 2, rowH: 390, aspectRatio: "1 / 1" },
  medium: { columns: 2, rowH: 345, aspectRatio: "346 / 301" },
  small: { columns: 3, rowH: 270, aspectRatio: "1 / 1" },
};

// A4 at 96dpi: 794 x 1123px. Page padding 2.75rem = 44px each side.
// Available vertical space: 1123 - (44 * 2) = 1035px.
// Date header height (incl. 1rem margin-bottom): 18 + 16 = 34px.
// Group gap between date groups: 2.25rem = 36px.
export const PAGE_AVAILABLE_H = 1035;
export const DATE_HEADER_H = 34;
export const GROUP_GAP = 36;

export function filterPhotosByDateRange(
  photos: ReportPhoto[],
  dateFrom: string | null,
  dateTo: string | null,
): ReportPhoto[] {
  if (!dateFrom && !dateTo) return photos;
  return photos.filter((p) => {
    if (!p.dateAdded) return true;
    const day = p.dateAdded.slice(0, 10);
    if (dateFrom && day < dateFrom) return false;
    if (dateTo && day > dateTo) return false;
    return true;
  });
}

// Natural sort — handles filenames like "01 Anchor.jpg", "2 Roof.jpg" etc.
export function naturalSort(a: string, b: string): number {
  const chunkify = (s: string) => s.split(/(\d+)/).filter(Boolean);
  const ca = chunkify(a);
  const cb = chunkify(b);
  for (let i = 0; i < Math.max(ca.length, cb.length); i++) {
    const x = ca[i] ?? "";
    const y = cb[i] ?? "";
    if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
      const diff = parseInt(x, 10) - parseInt(y, 10);
      if (diff !== 0) return diff;
    } else {
      const r = x.localeCompare(y);
      if (r !== 0) return r;
    }
  }
  return 0;
}

export function stripExt(name: string): string {
  return name.replace(/\.[^/.]+$/, "");
}

/** A photo's title without its number: "Tape Before 2.jpg" → "tape before"
 *  and 2; "Tape Before" is 1. */
export function titleParts(name: string): { key: string; n: number } {
  const base = stripExt(name).trim();
  const m = /^(.*?)[\s_\-#(]*(\d+)\)?$/.exec(base);
  if (m && m[1].trim()) return { key: m[1].trim().toLowerCase(), n: parseInt(m[2], 10) };
  return { key: base.toLowerCase(), n: 1 };
}

/** Photos of the same title together ("Tape Before", "Tape Before 2", …),
 *  each title where its first photo was, numbered ones in number order. */
export function groupByTitle<T>(list: T[], nameOf: (x: T) => string): T[] {
  const first = new Map<string, number>();
  const parts = list.map((x, i) => {
    const t = titleParts(nameOf(x));
    if (!first.has(t.key)) first.set(t.key, i);
    return { x, i, ...t };
  });
  return parts
    .sort((a, b) => first.get(a.key)! - first.get(b.key)! || a.n - b.n || a.i - b.i)
    .map((p) => p.x);
}

/** A report's photos in order: the ones dragged into place first, as placed,
 *  then the rest grouped by title. */
export function arrangePhotos<T extends { order?: number }>(list: T[], nameOf: (x: T) => string): T[] {
  return groupByTitle(list, nameOf)
    .map((x, i) => ({ x, i }))
    .sort((a, b) => (a.x.order ?? 1e9) - (b.x.order ?? 1e9) || a.i - b.i)
    .map((p) => p.x);
}

/** After dragging `from` onto `to` in `ids` (the order shown): each photo's
 *  new place. */
export function movedOrder(ids: string[], from: string, to: string): Map<string, number> | null {
  const a = ids.indexOf(from);
  const b = ids.indexOf(to);
  if (a < 0 || b < 0 || a === b) return null;
  const next = [...ids];
  next.splice(b, 0, next.splice(a, 1)[0]);
  return new Map(next.map((id, i) => [id, i]));
}

function getDayKey(iso: string | null | undefined): string {
  if (!iso) return "undated";
  try {
    return new Date(iso).toISOString().slice(0, 10);
  } catch {
    return "undated";
  }
}

function formatGroupDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("en-AU", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  } catch {
    return iso;
  }
}

export interface PhotoGroup {
  key: string;
  label: string | null;
  photos: ReportPhoto[];
}

export function groupPhotosByDate(photos: ReportPhoto[]): PhotoGroup[] {
  const map = new Map<string, ReportPhoto[]>();
  for (const p of photos) {
    const key = getDayKey(p.dateAdded);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(p);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, group]) => {
      const sorted = [...group].sort((a, b) => naturalSort(a.name, b.name));
      return {
        key,
        label:
          key === "undated" ? null : formatGroupDate(sorted[0].dateAdded!),
        photos: sorted,
      };
    });
}

export type PhotoPageItem =
  | { type: "dateHeader"; label: string }
  | { type: "photoRow"; photos: ReportPhoto[] };

export function paginatePhotoGroups(
  groups: PhotoGroup[],
  showDates: boolean,
  layout: PhotoLayout,
): PhotoPageItem[][] {
  const { columns, rowH } = PHOTO_LAYOUTS[layout] ?? PHOTO_LAYOUTS.small;
  const pages: PhotoPageItem[][] = [];
  let current: PhotoPageItem[] = [];
  let usedH = 0;

  function flush() {
    if (current.length > 0) {
      pages.push(current);
      current = [];
      usedH = 0;
    }
  }

  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];

    if (showDates && group.label) {
      const neededH = DATE_HEADER_H + rowH;
      if (usedH > 0 && usedH + neededH > PAGE_AVAILABLE_H) flush();
      current.push({ type: "dateHeader", label: group.label });
      usedH += DATE_HEADER_H;
    }

    const rows: ReportPhoto[][] = [];
    for (let i = 0; i < group.photos.length; i += columns) {
      rows.push(group.photos.slice(i, i + columns));
    }
    for (const row of rows) {
      if (usedH > 0 && usedH + rowH > PAGE_AVAILABLE_H) flush();
      current.push({ type: "photoRow", photos: row });
      usedH += rowH;
    }

    const isLastGroup = g === groups.length - 1;
    if (!isLastGroup && usedH > 0 && usedH + GROUP_GAP < PAGE_AVAILABLE_H) {
      usedH += GROUP_GAP;
    }
  }

  flush();
  return pages;
}

/** Sorted/grouped photo pages, ready to paginate — shared by the live
 *  preview (React) and the print/PDF HTML builders. */
export function buildPhotoPages(
  photos: ReportPhoto[],
  showDates: boolean,
  layout: PhotoLayout,
): PhotoPageItem[][] {
  const flatSorted = [...photos].sort((a, b) => naturalSort(a.name, b.name));
  const groups = showDates
    ? groupPhotosByDate(photos)
    : [{ key: "all", label: null, photos: flatSorted }];
  return paginatePhotoGroups(groups, showDates, layout);
}
