// the cli's report wiring: the Review-tab row link (FR-008). The sheet is injected, so these
// tests never touch Google — they prove the cli builds the full row URL from a mocked sheet's gid,
// and that a missing Review tab degrades to a text link instead of breaking the run.

import { describe, it, expect } from "vitest";
import { buildReportOptions } from "../src/cli.js";
import { reviewRowLink } from "../src/report.js";
import { DEFAULT_FIELDS, type ClientConfig } from "../src/config.js";
import type { SheetClient } from "../src/sheet.js";

const config: ClientConfig = {
  client: "test-client",
  source: { kind: "folder", path: "/tmp/x", extensions: [".pdf"] },
  fields: DEFAULT_FIELDS,
  sheet: { id: "sheet-abc123", mainTab: "Invoices", reviewTab: "Review", serviceAccountFile: "/tmp/sa.json" },
  confidenceThreshold: 0.8,
};

describe("the cli report wiring — the Review-tab link (FR-008)", () => {
  it("R: FR-008 the cli builds the full row URL from a mocked sheet's gid", async () => {
    // A mocked sheet: the Review tab has internal gid 987654.
    const sheet: SheetClient = {
      ensureTab: async () => {},
      getColumn: async () => [],
      appendRows: async () => [],
      sheetIdFor: async (_id, tab) => (tab === "Review" ? 987654 : 0),
    };
    const opts = await buildReportOptions(config, sheet);
    expect(opts.spreadsheetUrl).toBe("https://docs.google.com/spreadsheets/d/sheet-abc123/edit");
    expect(opts.reviewGid).toBe(987654);
    // The report turns those into the full row link — the URL a real email would carry.
    const link = reviewRowLink(opts, 42);
    expect(link).toContain("Review tab, row 42");
    expect(link).toContain(
      "https://docs.google.com/spreadsheets/d/sheet-abc123/edit#gid=987654&range=A42",
    );
  });

  it("R: FR-008 a sheet whose Review tab is missing still produces a working report (text link)", async () => {
    // The Review tab does not exist yet: the gid fetch fails, the link falls back to text.
    const sheet: SheetClient = {
      ensureTab: async () => {},
      getColumn: async () => [],
      appendRows: async () => [],
      sheetIdFor: async () => {
        throw new Error("sheet tab not found: Review");
      },
    };
    const opts = await buildReportOptions(config, sheet);
    expect(opts.spreadsheetUrl).toBe("https://docs.google.com/spreadsheets/d/sheet-abc123/edit");
    expect(opts.reviewGid).toBeUndefined();
    // The report still lists the row — just without a URL.
    const link = reviewRowLink(opts, 42);
    expect(link).toBe("Review tab, row 42");
  });
});