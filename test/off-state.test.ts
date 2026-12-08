// Off-state — the spec's red-first requirement: "a blank or garbage PDF lands in
// Review, never as a confident row. Proven with a red test."
//
// The model layer is INJECTED (GenerateFn): on a blank or unreadable page the real model
// has nothing to read and answers with empty values, low confidence, or a failed call.
// These fakes stand in for exactly those answers; the live 50-document run (scripts/accuracy)
// exercises the real model against the same routing.

import { describe, it, expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import { extractDocument, type GenerateFn } from "../src/extract.js";
import { DEFAULT_FIELDS, type ClientConfig } from "../src/config.js";

const config: ClientConfig = {
  client: "test-client",
  source: { kind: "folder", path: "/tmp/does-not-matter-for-unit-tests", extensions: [".pdf"] },
  fields: DEFAULT_FIELDS,
  sheet: { id: "sheet-id", mainTab: "Invoices", reviewTab: "Review", serviceAccountFile: "/tmp/sa.json" },
  confidenceThreshold: 0.8,
};

const blankPdf = async (): Promise<Uint8Array> => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]); // one blank page — nothing to read
  return doc.save();
};

const allEmpty: GenerateFn = async () => ({
  values: Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, f.type === "json" ? "[]" : ""])),
  confidence: Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, 0.1])),
});

const throwingModel: GenerateFn = async () => {
  throw new Error("the model could not read this file");
};

const goodModel: GenerateFn = async () => ({
  values: {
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
});

describe("off-state — blank or garbage lands in Review, never as a confident row", () => {
  it("a blank PDF (a valid file with nothing to read) routes to Review with a reason", async () => {
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: allEmpty });
    expect(result.routed).toBe("review");
    expect(result.reason).toBeTruthy();
    expect(result.routed).not.toBe("main");
  });

  it("garbage bytes the model cannot read route to Review — the run does not crash on one bad file", async () => {
    const garbage = new Uint8Array([0x00, 0x01, 0x02, 0xff, 0xfe, ...new TextEncoder().encode("not a pdf at all")]);
    const result = await extractDocument({ config, pdf: garbage, generate: throwingModel });
    expect(result.routed).toBe("review");
    expect(result.reason).toBeTruthy();
  });

  it("a model that returns nothing usable (no values, no confidence) routes to Review", async () => {
    const emptyModel: GenerateFn = async () => ({ values: {}, confidence: {} });
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: emptyModel });
    expect(result.routed).toBe("review");
    expect(result.reason).toBeTruthy();
  });

  it("the contrast: a readable document with confident fields routes to MAIN — the check is not 'everything is Review'", async () => {
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: goodModel });
    expect(result.routed).toBe("main");
    expect(result.reason).toBeNull();
    expect(result.fields.vendor).toBe("Acme Paper Co");
  });

  it("arithmetic that does not add up drops the currency fields' confidence below the threshold — Review, not main", async () => {
    // subtotal 100 + tax 8 = 108 here is WRONG on purpose: the document says total 999.
    const wrongArithmetic: GenerateFn = async () => ({
      values: { vendor: "Acme Paper Co", invoice_number: "INV-1", date: "2026-12-01", currency: "USD", subtotal: 100, tax: 8, total: 999, line_items: "[]" },
      confidence: Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, 0.97])),
    });
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: wrongArithmetic });
    expect(result.arithmeticOk).toBe(false);
    expect(result.routed).toBe("review");
    expect(result.reason).toBeTruthy();
  });
});
