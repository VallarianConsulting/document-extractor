// the entry point: tsx src/cli.ts <config.yaml>
// One pass over the client's source (folder or IMAP), then the daily report if one is configured.
// The daily cron runs exactly this; the state file lives under data/ (gitignored) unless
// DOCX_STATE points elsewhere.

import { loadConfig, type ClientConfig } from "./config.js";
import { runClient, type ReviewDetail, type FailedDetail } from "./run.js";
import { listFolder } from "./folder.js";
import { realImapClient, imapDocs, type ImapClient } from "./imap.js";
import { sendReport, type ReportOptions } from "./report.js";
import { realSheetClient, type SheetClient } from "./sheet.js";
import type { DocFile } from "./folder.js";

/** The report's link options (FR-008): the spreadsheet URL + the Review tab's internal gid, so a
 *  real email carries a working row link. The gid is fetched from the sheet; if the Review tab does
 *  not exist yet, the link falls back to text (the report still lists the rows). */
export async function buildReportOptions(
  config: ClientConfig,
  sheet: SheetClient,
): Promise<ReportOptions> {
  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${config.sheet.id}/edit`;
  let reviewGid: number | undefined;
  try {
    reviewGid = await sheet.sheetIdFor(config.sheet.id, config.sheet.reviewTab);
  } catch {
    reviewGid = undefined; // the Review tab may not exist yet; the report falls back to text
  }
  return { spreadsheetUrl, reviewGid };
}

async function main(): Promise<void> {
  const configPath = process.argv[2];
  if (!configPath) {
    console.error("usage: tsx src/cli.ts <config.yaml>");
    process.exit(2);
  }
  const config = loadConfig(configPath);
  const statePath = process.env.DOCX_STATE ?? `data/state-${config.client}.json`;

  let listDocs: () => Promise<DocFile[]>;
  let imap: ImapClient | undefined;
  const src = config.source; // captured so the narrowing survives into the closures below
  if (src.kind === "folder") {
    listDocs = () => listFolder(src);
  } else {
    imap = realImapClient(src);
    await imap.connect();
    listDocs = () => imapDocs(imap as ImapClient, src);
  }

  try {
    // One real Sheet client, injected into both the run (the writes) and the report (the row-link
    // gid) — the Review tab exists by the time the report is built, so the link works in production.
    const sheet = realSheetClient(config.sheet.serviceAccountFile);
    const details = { review: [] as ReviewDetail[], failed: [] as FailedDetail[] };
    const counts = await runClient({ config, statePath, listDocs, details, sheet });
    console.log(JSON.stringify(counts));
    const reportOptions = await buildReportOptions(config, sheet);
    const report = await sendReport({
      config,
      counts,
      review: details.review,
      failed: details.failed,
      reportOptions,
    });
    if (!report.sent && report.reason) console.error(`report: ${report.reason}`);
  } finally {
    await imap?.close();
  }
}

// Run main() only when this file is the entry point — not when a test imports buildReportOptions.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => {
    console.error(String((e as Error)?.message ?? e));
    process.exit(1);
  });
}