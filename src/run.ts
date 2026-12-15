// one pass over a client's source: list the documents, skip the ones already in the
// Sheet (file hash), extract each with the model, write the row to Main or Review, record the
// hash, and count. This is the piece the daily cron runs, and the piece the idempotency proof
// runs twice: the second pass over the same folder adds 0 rows.
//
// A document that cannot be read counts as FAILED (it never becomes a row). A document the model
// cannot read is a REVIEW row (the off-state rule) — not a failure, not a crash. One bad document
// never stops the run.
//
// The daily report needs more than counts. Alongside them the run collects, per document, the
// file name and — for a review row — the reason and the Review-tab row number, or — for a failure
// — the error. That detail goes into the caller-supplied `details` accumulator so the report can
// list what needs attention; a caller that does not pass it is unaffected.

import type { ClientConfig } from "./config.js";
import { extractDocument, type GenerateFn } from "./extract.js";
import { loadState, saveState, record, shouldSkip } from "./state.js";
import { existingHashes, writeRow, realSheetClient, type SheetClient } from "./sheet.js";
import type { DocFile } from "./folder.js";

export type RunCounts = {
  /** Rows written to the main tab — confident, every required field over the threshold. */
  processed: number;
  /** Rows written to the Review tab — the model was not sure, or the arithmetic did not add up. */
  toReview: number;
  /** Documents that could not be read or written at all. */
  failed: number;
  /** Documents already in the Sheet (file hash known) — a re-run adds nothing. */
  skipped: number;
};

/** One document the run routed to review — what the daily report's review list needs. */
export type ReviewDetail = {
  /** The file name (basename of the document's path). */
  file: string;
  /** The raw review reason from extraction; the report maps it to plain words. */
  reason: string;
  /** The 1-based row number the document landed on in the Review tab. */
  sheetRow: number;
  /** True when the Review row was deleted before the email was built: the report then shows the
   *  document by name only, with no link (FR-012). */
  rowDeleted?: boolean;
};

/** One document the run could not process — what the daily report's failed list needs. */
export type FailedDetail = {
  /** The file name (basename of the document's path). */
  file: string;
  /** Why it failed, in the extractor's own words. */
  error: string;
};

export type RunDeps = {
  config: ClientConfig;
  statePath: string;
  /** The documents to process — folder listing, or IMAP fetch (src/imap.ts plugs in here). */
  listDocs: () => Promise<DocFile[]>;
  /** Injectable so tests never touch Google; defaults to the client's real service account. */
  sheet?: SheetClient;
  /** Injectable so tests never call the model; defaults to the real generateObject path. */
  generate?: GenerateFn;
  /** Optional accumulator the caller provides: runClient fills review[] and failed[] with the
   *  per-document details the daily report needs. A caller that omits it is unaffected. */
  details?: { review: ReviewDetail[]; failed: FailedDetail[] };
};

export async function runClient(o: RunDeps): Promise<RunCounts> {
  const { config } = o;
  const sheet = o.sheet ?? realSheetClient(config.sheet.serviceAccountFile);
  const state = loadState(o.statePath);
  const counts: RunCounts = { processed: 0, toReview: 0, failed: 0, skipped: 0 };
  const details = o.details ?? { review: [], failed: [] };

  // The Sheet's hash column is read ONCE per run — the idempotency backup that survives a wiped
  // state file. If the Sheet is unreachable this run, the local state still dedupes.
  let sheetHashes: string[] = [];
  try {
    sheetHashes = await existingHashes(sheet, config);
  } catch {
    sheetHashes = [];
  }

  const docs = await o.listDocs();
  for (const doc of docs) {
    const file = doc.path.split("/").pop() ?? doc.path;
    if (doc.unreadable) {
      counts.failed++;
      details.failed.push({ file, error: "the file could not be read" });
      continue;
    }
    if (shouldSkip(state, sheetHashes, doc.hash)) {
      counts.skipped++;
      continue;
    }
    const result = await extractDocument({ config, pdf: doc.bytes, mediaType: doc.mediaType, ...(o.generate ? { generate: o.generate } : {}) });
    try {
      const where = await writeRow({ client: sheet, config, result, sourceLink: doc.sourceLink, docHash: doc.hash });
      record(state, doc.hash, where.tab, where.row);
      saveState(o.statePath, state); // after every document — a crash mid-run loses no dedupe
      if (result.routed === "main") counts.processed++;
      else {
        counts.toReview++;
        details.review.push({ file, reason: result.reason ?? "", sheetRow: where.row });
      }
    } catch (e) {
      // The Sheet refused this row (down, permissions). Counted as failed; the run goes on.
      counts.failed++;
      details.failed.push({ file, error: String((e as Error)?.message ?? e) });
    }
  }
  return counts;
}