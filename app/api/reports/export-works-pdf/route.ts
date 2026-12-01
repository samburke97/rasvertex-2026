// app/api/reports/export-works-pdf/route.ts
//
// Renders the Works report to PDF from the same component the builder
// previews (WorksDocument). Its rows are a fixed height, so it prints in one
// pass. With destinations, the PDF is also attached to the SimPRO job the
// work is under and/or its site; X-Saved-To-Job / X-Saved-To-Site say how
// each went (as export-inspection-pdf).

import fs from "fs";
import path from "path";
import { createElement } from "react";
import sharp from "sharp";
import { NextRequest, NextResponse } from "next/server";
import WorksDocument, { WORKS_CSS, PAGE_W, PAGE_H } from "@/components/reports/works/WorksDocument";
import { LOGO_IMAGE } from "@/lib/reports/inspection/codes";
import { isWorksData, type WorksReportData } from "@/lib/reports/works/types";
import { pdfDownloadResponse, readPublicAsBase64, renderPDF } from "@/lib/server/pdf-utils";
import { createImageResolver, GRID_PHOTO_RESIZE } from "@/lib/server/resolveReportImages";
import { getSimproConfig, saveReportToDestinations } from "@/lib/server/simpro";

export const maxDuration = 60;

let _assets: Promise<{ logo: string; fontCSS: string }> | null = null;

function loadAssets() {
  _assets ??= (async () => {
    let logo: string;
    try {
      const buf = await sharp(fs.readFileSync(path.join(process.cwd(), "public", LOGO_IMAGE)))
        .resize({ width: 800, withoutEnlargement: true })
        .png()
        .toBuffer();
      logo = `data:image/png;base64,${buf.toString("base64")}`;
    } catch {
      logo = readPublicAsBase64(LOGO_IMAGE);
    }
    const inter = readPublicAsBase64("fonts/inter.woff2");
    const bebas = readPublicAsBase64("fonts/bebas-neue.woff2");
    return {
      logo,
      fontCSS:
        `@font-face{font-family:'Inter';font-weight:300 700;font-style:normal;src:url("${inter}") format('woff2');}` +
        `@font-face{font-family:'Bebas Neue';font-weight:400;font-style:normal;src:url("${bebas}") format('woff2');}`,
    };
  })();
  return _assets;
}

async function buildPDF(report: WorksReportData): Promise<Buffer> {
  const { logo, fontCSS } = await loadAssets();
  const resolve = createImageResolver();
  const urls = new Set<string>();
  report.before.forEach((b) => {
    if (b.url) urls.add(b.url);
    const a = report.items[b.id]?.after?.url;
    if (a) urls.add(a);
  });
  const resolved = new Map<string, string>();
  await Promise.all([...urls].map(async (u) => resolved.set(u, await resolve(u, GRID_PHOTO_RESIZE))));

  const { renderToStaticMarkup } = await import("react-dom/server");
  const title = `Works Report - ${report.job.site} - J${report.jobId}`.replace(/[<>&"]/g, "");
  const body = renderToStaticMarkup(
    createElement(WorksDocument, { data: report, logo, photoUrl: (u: string) => resolved.get(u) ?? null }),
  );
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
${fontCSS}
@page{size:${PAGE_W}px ${PAGE_H}px;margin:0;}
html,body{margin:0;padding:0;background:#fff;}
${WORKS_CSS}
</style></head><body>${body}</body></html>`;
  return renderPDF(html, { pageSize: { width: `${PAGE_W}px`, height: `${PAGE_H}px` } });
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, " ").trim();

export async function POST(request: NextRequest) {
  let body: { report?: unknown; filename?: string; destinations?: { job?: boolean; site?: boolean } };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const report = body.report;
  if (!isWorksData(report)) return NextResponse.json({ error: "report data is required" }, { status: 400 });

  const filename =
    safeName(body.filename?.trim() || `${report.job.title} - ${report.job.site || "Site"} - J${report.jobId}`).replace(/\.pdf$/i, "") + ".pdf";

  let buffer: Buffer;
  try {
    buffer = await buildPDF(report);
  } catch (err) {
    console.error("[ExportWorksPDF]", err);
    return NextResponse.json({ error: "PDF generation failed." }, { status: 500 });
  }

  const want = { job: !!body.destinations?.job, site: !!body.destinations?.site };
  const jobId = parseInt(report.jobId, 10);
  const saved = { job: "no", site: "no" };
  if ((want.job || want.site) && jobId > 0) {
    try {
      getSimproConfig();
    } catch {
      return NextResponse.json({ error: "SimPRO configuration missing" }, { status: 500 });
    }
    const r = await saveReportToDestinations(0, jobId, report.job.siteId, want, filename, buffer, "[ExportWorksPDF]");
    if (want.job) saved.job = r.job?.success ? "yes" : "error";
    if (want.site) saved.site = r.site?.success ? "yes" : "error";
  }

  const res = pdfDownloadResponse(buffer, filename);
  res.headers.set("X-Saved-To-Job", saved.job);
  res.headers.set("X-Saved-To-Site", saved.site);
  res.headers.set("X-Filename", encodeURIComponent(filename));
  return res;
}
