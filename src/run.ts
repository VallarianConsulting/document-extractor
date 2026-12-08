// one pass over a client's source: list the documents, skip the ones already in the
// Sheet (file hash), extract each with the model, write the row to Main or Review, record the
// hash, and count. This is the piece the daily cron runs, and the piece the idempotency proof
// runs twice: the second pass over the same folder adds 0 rows.
//
// A document that cannot be read counts as FAILED (it never becomes a row). A document the model
// cannot read is a REVIEW row (the off-state rule) — not a failure, not a crash. One bad document
// never stops the run.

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

export type RunDeps = {
  config: ClientConfig;
  statePath: string;
  /** The documents to process — folder listing, or IMAP fetch (src/imap.ts plugs in here). */
  listDocs: () => Promise<DocFile[]>;
  /** Injectable so tests never touch Google; defaults to the client's real service account. */
  sheet?: SheetClient;
  /** Injectable so tests never call the model; defaults to the real generateObject path. */
  generate?: GenerateFn;
};

export async function runClient(o: RunDeps): Promise<RunCounts> {
  const { config } = o;
  const sheet = o.sheet ?? realSheetClient(config.sheet.serviceAccountFile);
  const state = loadState(o.statePath);
  const counts: RunCounts = { processed: 0, toReview: 0, failed: 0, skipped: 0 };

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
    if (doc.unreadable) {
      counts.failed++;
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
      else counts.toReview++;
    } catch {
      // The Sheet refused this row (down, permissions). Counted as failed; the run goes on.
      counts.failed++;
    }
  }
  return counts;
}
