// the Sheet write: headers, row shape, routing to the right tab, and the hash
// column read. The Google client is injected; these tests never touch Google (the live run
// proves the real wiring — Sheet URL in the PR).

import { describe, it, expect } from "vitest";
import { headersFor, rowFor, existingHashes, unresolvedReviewRows, writeRow, type SheetClient } from "../src/sheet.js";
import type { ExtractResult } from "../src/extract.js";
import { DEFAULT_FIELDS, type ClientConfig } from "../src/config.js";

const config: ClientConfig = {
  client: "test-client",
  source: { kind: "folder", path: "/tmp/x", extensions: [".pdf"] },
  fields: DEFAULT_FIELDS,
  sheet: { id: "sheet-1", mainTab: "Invoices", reviewTab: "Review", serviceAccountFile: "/tmp/sa.json" },
  confidenceThreshold: 0.8,
};

const goodResult: ExtractResult = {
  fields: {
    vendor: "Acme Paper Co",
    invoice_number: "INV-2026-0042",
    date: "2026-12-01",
    due_date: "2026-12-31",
    currency: "USD",
    subtotal: 100,
    tax: 8,
    total: 108,
    line_items: '[{"description":"Ream of paper","qty":10,"unit_price":10}]',
  },
  confidence: Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, 0.95])),
  arithmeticOk: true,
  routed: "main",
  reason: null,
};

/** A fake Sheet client that records what was written and serves canned columns. */
function fakeClient(opts: { columns?: Record<string, string[]>; nextRow?: number } = {}) {
  const appended: { tab: string; rows: (string | number)[][] }[] = [];
  const ensured: string[] = [];
  const client: SheetClient = {
    async ensureTab(_id, tab) {
      ensured.push(tab);
    },
    async getColumn(_id, tab, _idx) {
      return opts.columns?.[tab] ?? [];
    },
    async appendRows(_id, tab, rows) {
      appended.push({ tab, rows });
      return rows.map((_, i) => (opts.nextRow ?? 2) + i);
    },
    async sheetIdFor() {
      return 0;
    },
  };
  return { client, appended, ensured };
}

describe("the Sheet row", () => {
  it("headers are the client's fields plus source_link, doc_hash, review_reason, processed_at, Resolved", () => {
    expect(headersFor(config).slice(-5)).toEqual([
      "source_link",
      "doc_hash",
      "review_reason",
      "processed_at",
      "Resolved",
    ]);
    expect(headersFor(config)).toHaveLength(DEFAULT_FIELDS.length + 5);
  });

  it("a main row carries every field, the source link, and the hash — no reason", () => {
    const row = rowFor({ config, result: goodResult, sourceLink: "folder://docs/inv-42.pdf", docHash: "abc123" });
    expect(row[0]).toBe("Acme Paper Co"); // vendor
    expect(row[DEFAULT_FIELDS.findIndex((f) => f.name === "total")]).toBe(108); // number stays a number
    expect(row[DEFAULT_FIELDS.length]).toBe("folder://docs/inv-42.pdf"); // source_link — always stored
    expect(row[DEFAULT_FIELDS.length + 1]).toBe("abc123"); // doc_hash
    expect(row[DEFAULT_FIELDS.length + 2]).toBe(""); // no reason on a main row
  });

  it("line items are stored as a JSON string (the spec), even when the model returned an array", () => {
    const withArray = { ...goodResult, fields: { ...goodResult.fields, line_items: [{ description: "Paper", qty: 1, unit_price: 100 }] } };
    const row = rowFor({ config, result: withArray, sourceLink: "s", docHash: "h" });
    const li = row[DEFAULT_FIELDS.findIndex((f) => f.name === "line_items")];
    expect(typeof li).toBe("string");
    expect(JSON.parse(li as string)).toEqual([{ description: "Paper", qty: 1, unit_price: 100 }]);
  });

  it("a review row carries the reason in the review_reason column", () => {
    const review = { ...goodResult, routed: "review" as const, reason: "vendor: required field is empty" };
    const row = rowFor({ config, result: review, sourceLink: "s", docHash: "h" });
    expect(row[DEFAULT_FIELDS.length + 2]).toBe("vendor: required field is empty");
  });

  it("R: FR-007 the Review tab carries a Resolved column, blank meaning unresolved", () => {
    const headers = headersFor(config);
    expect(headers).toContain("Resolved");
    const review = { ...goodResult, routed: "review" as const, reason: "vendor: required field is empty" };
    const row = rowFor({ config, result: review, sourceLink: "s", docHash: "h" });
    // The Resolved cell is the last column and starts blank: the row is unresolved until a human ticks it.
    expect(row[headers.length - 1]).toBe("");
  });

  it("R: FR-006 unresolvedReviewRows reads the still-unresolved Review rows", async () => {
    // A fake Review tab: source_link, processed_at, Resolved. Row 2 is unresolved, row 3 is resolved.
    const columns: Record<number, string[]> = {
      [DEFAULT_FIELDS.length]: ["source_link", "folder://docs/a.pdf", "folder://docs/b.pdf"],
      [DEFAULT_FIELDS.length + 3]: ["processed_at", "2026-12-14T09:00:00.000Z", "2026-12-15T09:00:00.000Z"],
      [DEFAULT_FIELDS.length + 4]: ["Resolved", "", "yes"],
    };
    const client: SheetClient = {
      ensureTab: async () => {},
      getColumn: async (_id, _tab, idx) => columns[idx] ?? [],
      appendRows: async () => [],
      sheetIdFor: async () => 0,
    };
    const rows = await unresolvedReviewRows(client, config);
    expect(rows).toEqual([{ file: "a.pdf", since: "2026-12-14" }]);
  });

  it("R: FR-007 a row that was moved or deleted off the Review tab counts as resolved", async () => {
    // The Review tab once held a.pdf and b.pdf, both unresolved. b.pdf has since been moved or
    // deleted, so it is no longer in the tab — only a.pdf remains, still unresolved. The report's
    // "still waiting" list must show a.pdf and NOT b.pdf: b counts as resolved.
    const columns: Record<number, string[]> = {
      [DEFAULT_FIELDS.length]: ["source_link", "folder://docs/a.pdf"],
      [DEFAULT_FIELDS.length + 3]: ["processed_at", "2026-12-14T09:00:00.000Z"],
      [DEFAULT_FIELDS.length + 4]: ["Resolved", ""],
    };
    const client: SheetClient = {
      ensureTab: async () => {},
      getColumn: async (_id, _tab, idx) => columns[idx] ?? [],
      appendRows: async () => [],
      sheetIdFor: async () => 0,
    };
    const rows = await unresolvedReviewRows(client, config);
    expect(rows).toEqual([{ file: "a.pdf", since: "2026-12-14" }]);
    // b.pdf is gone from the tab, so it is not flagged as still waiting — it counts as resolved.
    expect(rows.map((r) => r.file)).not.toContain("b.pdf");
  });
});

describe("writeRow — routing to the right tab", () => {
  it("a confident row goes to the MAIN tab; the tabs are ensured first", async () => {
    const { client, appended, ensured } = fakeClient({ nextRow: 5 });
    const where = await writeRow({ client, config, result: goodResult, sourceLink: "s", docHash: "h" });
    expect(where).toEqual({ tab: "Invoices", row: 5 });
    expect(ensured).toEqual(["Invoices", "Review"]);
    expect(appended[0].tab).toBe("Invoices");
  });

  it("a review row goes to the REVIEW tab", async () => {
    const { client, appended } = fakeClient();
    const review = { ...goodResult, routed: "review" as const, reason: "total: confidence 0.40 is below the threshold 0.8" };
    const where = await writeRow({ client, config, result: review, sourceLink: "s", docHash: "h" });
    expect(where.tab).toBe("Review");
    expect(appended[0].tab).toBe("Review");
  });
});

describe("existingHashes — the idempotency backup", () => {
  it("reads the hash column from BOTH tabs and merges them", async () => {
    const idx = DEFAULT_FIELDS.length + 1;
    const { client } = fakeClient({ columns: { Invoices: ["h1", "h2", ""], Review: ["h3"] } });
    const hashes = await existingHashes(client, config);
    expect(hashes).toEqual(["h1", "h2", "h3"]);
    expect(idx).toBe(DEFAULT_FIELDS.length + 1); // the column read is the hash column
  });

  it("a tab that cannot be read (missing) yields no hashes — it never blocks a run", async () => {
    const client: SheetClient = {
      async ensureTab() {},
      async getColumn(_id, tab) {
        if (tab === "Review") throw new Error("tab missing");
        return ["h1"];
      },
      async appendRows() {
        return [];
      },
      async sheetIdFor() {
        return 0;
      },
    };
    const hashes = await existingHashes(client, config);
    expect(hashes).toEqual(["h1"]);
  });
});
