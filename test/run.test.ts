// the run: one pass over a source. The spec's idempotency proof lives here: run the
// same folder twice, the second pass adds 0 rows. Everything is injected — no Google, no model.

import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runClient, type RunCounts } from "../src/run.js";
import { listFolder } from "../src/folder.js";
import { fileHash, record, saveState, emptyState } from "../src/state.js";
import { DEFAULT_FIELDS, type ClientConfig } from "../src/config.js";
import type { SheetClient } from "../src/sheet.js";
import type { GenerateFn } from "../src/extract.js";
import type { DocFile } from "../src/folder.js";

const dir = mkdtempSync(join(tmpdir(), "docx-run-"));

const config: ClientConfig = {
  client: "test-client",
  source: { kind: "folder", path: join(dir, "docs"), extensions: [".pdf"] },
  fields: DEFAULT_FIELDS,
  sheet: { id: "sheet-1", mainTab: "Invoices", reviewTab: "Review", serviceAccountFile: "/tmp/sa.json" },
  confidenceThreshold: 0.8,
};

const goodDoc = (name: string, seed: string): DocFile => {
  const bytes = new TextEncoder().encode(`invoice ${seed}`);
  return { path: join(dir, "docs", name), bytes, hash: fileHash(bytes), sourceLink: `file://${name}`, mediaType: "application/pdf" };
};

function fakeSheet(opts: { columns?: Record<string, string[]>; failAppend?: boolean } = {}) {
  const appended: { tab: string; rows: (string | number)[][] }[] = [];
  const client: SheetClient = {
    async ensureTab() {},
    async getColumn(_id, tab) {
      return opts.columns?.[tab] ?? [];
    },
    async appendRows(_id, tab, rows) {
      if (opts.failAppend) throw new Error("the sheet is down");
      appended.push({ tab, rows });
      return rows.map((_, i) => 2 + i);
    },
    async sheetIdFor() {
      return 0;
    },
  };
  return { client, appended };
}

const goodGenerate: GenerateFn = async () => ({
  values: {
    vendor: "Acme Paper Co", invoice_number: "INV-1", date: "2026-12-01", due_date: "2026-12-31",
    currency: "USD", subtotal: 100, tax: 8, total: 108, line_items: "[]",
  },
  confidence: Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, 0.95])),
});

const throwingGenerate: GenerateFn = async () => {
  throw new Error("unreadable document");
};

describe("one pass over a folder", () => {
  it("a new document becomes a main row, counted as processed", async () => {
    const statePath = join(dir, "state-1.json");
    const { client, appended } = fakeSheet();
    const counts = await runClient({ config, statePath, listDocs: async () => [goodDoc("a.pdf", "a")], sheet: client, generate: goodGenerate });
    expect(counts).toEqual({ processed: 1, toReview: 0, failed: 0, skipped: 0 });
    expect(appended[0].tab).toBe("Invoices");
  });

  it("THE IDEMPOTENCY PROOF: run the same folder twice — the second pass adds 0 rows", async () => {
    const statePath = join(dir, "state-2.json");
    const docs = [goodDoc("a.pdf", "a"), goodDoc("b.pdf", "b")];
    const first = fakeSheet();
    const c1 = await runClient({ config, statePath, listDocs: async () => docs, sheet: first.client, generate: goodGenerate });
    expect(c1.processed).toBe(2);
    const second = fakeSheet();
    // the second run sees the hashes the Sheet already carries (as a real re-run would)
    const secondHashes = first.appended.flatMap((a) => a.rows.map((r) => String(r[DEFAULT_FIELDS.length + 1])));
    second.client.getColumn = async (_id, _tab, idx) => (idx === DEFAULT_FIELDS.length + 1 ? secondHashes : []);
    const c2 = await runClient({ config, statePath, listDocs: async () => docs, sheet: second.client, generate: goodGenerate });
    expect(c2).toEqual({ processed: 0, toReview: 0, failed: 0, skipped: 2 });
    expect(second.appended).toHaveLength(0); // 0 rows added
  });

  it("a document the model cannot read is a REVIEW row — the run goes on", async () => {
    const statePath = join(dir, "state-3.json");
    const { client, appended } = fakeSheet();
    const counts = await runClient({ config, statePath, listDocs: async () => [goodDoc("a.pdf", "a"), goodDoc("b.pdf", "b")], sheet: client, generate: throwingGenerate });
    expect(counts.toReview).toBe(2);
    expect(appended.every((a) => a.tab === "Review")).toBe(true);
  });

  it("an unreadable file counts as failed and never becomes a row", async () => {
    const statePath = join(dir, "state-4.json");
    const { client, appended } = fakeSheet();
    const unreadable: DocFile = { path: "/x/gone.pdf", bytes: new Uint8Array(0), hash: "", sourceLink: "file:///x/gone.pdf", mediaType: "application/pdf", unreadable: true };
    const counts = await runClient({ config, statePath, listDocs: async () => [unreadable, goodDoc("a.pdf", "a")], sheet: client, generate: goodGenerate });
    expect(counts).toEqual({ processed: 1, toReview: 0, failed: 1, skipped: 0 });
    expect(appended).toHaveLength(1);
  });

  it("a Sheet that refuses the write counts as failed — the run does not die", async () => {
    const statePath = join(dir, "state-5.json");
    const { client } = fakeSheet({ failAppend: true });
    const counts = await runClient({ config, statePath, listDocs: async () => [goodDoc("a.pdf", "a")], sheet: client, generate: goodGenerate });
    expect(counts.failed).toBe(1);
  });

  it("listFolder reads the folder, sorts deterministically, and flags unreadable files", async () => {
    const docsDir = join(dir, "folder-test");
    mkdirSync(docsDir, { recursive: true });
    writeFileSync(join(docsDir, "b.pdf"), "B".repeat(10));
    writeFileSync(join(docsDir, "a.pdf"), "A".repeat(10));
    writeFileSync(join(docsDir, "skip.txt"), "not a pdf");
    const docs = await listFolder({ path: docsDir, extensions: [".pdf"] });
    expect(docs.map((d) => d.path.split("/").pop())).toEqual(["a.pdf", "b.pdf"]);
    expect(docs[0].hash).toBe(fileHash(new TextEncoder().encode("A".repeat(10))));
    expect(docs[0].sourceLink).toContain("file://");
  });

  it("R: FR-001 the run collects the review details (file, reason, row) for the daily report", async () => {
    const statePath = join(dir, "state-details.json");
    const { client } = fakeSheet();
    const details = { review: [] as { file: string; reason: string; sheetRow: number }[], failed: [] as { file: string; error: string }[] };
    // A low-confidence document routes to review; the run must remember WHY and WHERE.
    const reviewGenerate: GenerateFn = async () => ({
      values: { vendor: "", invoice_number: "", date: "", due_date: "", currency: "", subtotal: 0, tax: 0, total: 0, line_items: "[]" },
      confidence: Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, 0.4])),
    });
    const counts = await runClient({ config, statePath, listDocs: async () => [goodDoc("a.pdf", "a")], sheet: client, generate: reviewGenerate, details });
    expect(counts.toReview).toBe(1);
    expect(details.review).toHaveLength(1);
    expect(details.review[0].file).toBe("a.pdf");
    expect(details.review[0].reason).toContain("vendor");
    expect(details.review[0].sheetRow).toBe(2);
  });

  it("R: FR-003 a failure is collected with its file and error for the failed list", async () => {
    const statePath = join(dir, "state-faildetails.json");
    const { client } = fakeSheet({ failAppend: true });
    const details = { review: [] as { file: string; reason: string; sheetRow: number }[], failed: [] as { file: string; error: string }[] };
    const counts = await runClient({ config, statePath, listDocs: async () => [goodDoc("a.pdf", "a")], sheet: client, generate: goodGenerate, details });
    expect(counts.failed).toBe(1);
    expect(details.failed).toHaveLength(1);
    expect(details.failed[0].file).toBe("a.pdf");
    expect(details.failed[0].error).toContain("the sheet is down");
  });
});
