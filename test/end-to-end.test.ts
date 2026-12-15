// the end-to-end proof (the spec's "Definition of working"): the daily run end to end on the
// sample set — one clean invoice plus the unclear scan — with the email going to a capture (the
// injectable transport), never a real send. The captured email is read and checked: the unchanged
// counts, a "Needs your review" line naming the unclear scan with its reason in words and a working
// Review-tab link, and no decimals or percentages anywhere. The OFF state: a run with only the
// clean invoice produces an email with NO review section.

import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Transporter } from "nodemailer";
import { runClient, type ReviewDetail, type FailedDetail } from "../src/run.js";
import { sendReport } from "../src/report.js";
import { fileHash } from "../src/state.js";
import { DEFAULT_FIELDS, type ClientConfig } from "../src/config.js";
import type { SheetClient } from "../src/sheet.js";
import type { GenerateFn } from "../src/extract.js";
import type { DocFile } from "../src/folder.js";

const dir = mkdtempSync(join(tmpdir(), "docx-e2e-"));

const config: ClientConfig = {
  client: "acme",
  source: { kind: "folder", path: join(dir, "docs"), extensions: [".pdf"] },
  fields: DEFAULT_FIELDS,
  sheet: { id: "sheet-1", mainTab: "Invoices", reviewTab: "Review", serviceAccountFile: "/tmp/sa.json" },
  confidenceThreshold: 0.8,
  report: { emailTo: "owner@acme.example" },
};

const doc = (name: string, seed: string): DocFile => {
  const bytes = new TextEncoder().encode(`invoice ${seed}`);
  return { path: join(dir, "docs", name), bytes, hash: fileHash(bytes), sourceLink: `file://${name}`, mediaType: "application/pdf" };
};

function fakeSheet(): SheetClient {
  return {
    async ensureTab() {},
    async getColumn() { return []; },
    async appendRows(_id, _tab, rows) { return rows.map((_, i) => 2 + i); },
    async sheetIdFor() { return 0; },
  };
}

// The clean invoice: every field confident, the arithmetic adds up.
const cleanValues = {
  vendor: "Acme Paper Co", invoice_number: "INV-1", date: "2026-12-01", due_date: "2026-12-31",
  currency: "USD", subtotal: 100, tax: 8, total: 108, line_items: "[]",
};
// The unclear scan's values: the vendor is present but the model was not sure of it, so the
// document routes to review with a confidence reason. The raw reason carries decimals; the email
// must not.
const unclearValues = { ...cleanValues, invoice_number: "INV-2", subtotal: 200, tax: 16, total: 216 };

// The clean invoice's generator: every field confident, the arithmetic adds up.
const cleanGenerate: GenerateFn = async () => ({
  values: cleanValues,
  confidence: Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, 0.95])),
});

function captureTransport() {
  const sent: { from?: unknown; to?: unknown; subject?: unknown; text?: unknown }[] = [];
  const t = {
    sendMail: async (msg: { from?: unknown; to?: unknown; subject?: unknown; text?: unknown }) => {
      sent.push(msg);
      return { messageId: "capture" };
    },
  };
  return { transport: t as unknown as Transporter, sent };
}

describe("the end-to-end definition of working", () => {
  it("R: FR-001 the daily run on the sample set captures an email with the counts, the review line, the link, and no decimals", async () => {
    // The sample set: one clean invoice + the unclear scan. The model answers per document, in
    // order: the first is fully confident, the second has an unsure vendor and routes to review.
    let call = 0;
    const generate: GenerateFn = async () => {
      const n = call++;
      const values = n === 0 ? cleanValues : unclearValues;
      const confidence = Object.fromEntries(
        DEFAULT_FIELDS.map((f) => [f.name, f.name === "vendor" && n === 1 ? 0.4 : 0.95]),
      );
      return { values, confidence };
    };
    const details = { review: [] as ReviewDetail[], failed: [] as FailedDetail[] };
    const counts = await runClient({
      config,
      statePath: join(dir, "state-on.json"),
      listDocs: async () => [doc("clean-invoice.pdf", "clean"), doc("unclear-scan.pdf", "unclear")],
      sheet: fakeSheet(),
      generate,
      details,
    });

    // The email goes to a capture (the injectable transport), never a real send.
    const { transport, sent } = captureTransport();
    await sendReport({
      config,
      counts,
      review: details.review,
      failed: details.failed,
      reportOptions: { spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1/edit", reviewGid: 123456 },
      transport,
    });
    const email = String(sent[0].text);

    // The unchanged counts: the clean invoice processed, the unclear scan to review.
    expect(email).toContain("processed: 1");
    expect(email).toContain("to review: 1");
    expect(email).toContain("failed: 0");
    expect(email).toContain("skipped (already in the sheet): 0");
    // The review line names the unclear scan, its reason in words, and a working Review-tab link.
    expect(email).toContain("Needs your review:");
    expect(email).toContain("unclear-scan.pdf");
    expect(email).toContain("vendor unclear");
    expect(email).toContain("Review tab, row 2");
    expect(email).toContain("https://docs.google.com/spreadsheets/d/sheet-1/edit#gid=123456&range=A2");
    // No decimals or percentages anywhere — the raw confidence numbers must not leak.
    expect(email).not.toMatch(/\d+\.\d+/);
    expect(email).not.toContain("%");
    expect(email).not.toContain("confidence");
  });

  it("R: FR-002 the OFF state — a run with only the clean invoice produces an email with NO review section", async () => {
    const counts = await runClient({
      config,
      statePath: join(dir, "state-off.json"),
      listDocs: async () => [doc("clean-invoice.pdf", "clean")],
      sheet: fakeSheet(),
      generate: cleanGenerate,
    });
    const { transport, sent } = captureTransport();
    await sendReport({ config, counts, transport });
    const email = String(sent[0].text);
    expect(email).not.toContain("Needs your review");
    expect(email).toContain("processed: 1");
    expect(email).toContain("to review: 0");
  });
});
