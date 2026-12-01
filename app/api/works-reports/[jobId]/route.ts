// app/api/works-reports/[jobId]/route.ts
// Draft persistence for Works reports, keyed by the SimPRO job the work is
// done under (see lib/reports/drafts.ts and lib/reports/works/types.ts).

import { draftRoutes } from "@/lib/reports/drafts";
import { isWorksData, worksBlobUrls, type WorksReportData } from "@/lib/reports/works/types";

export const { GET, PATCH, DELETE } = draftRoutes<WorksReportData>({
  table: "works_reports",
  key: "job_id",
  param: "jobId",
  isValid: isWorksData,
  blobUrls: worksBlobUrls,
});
