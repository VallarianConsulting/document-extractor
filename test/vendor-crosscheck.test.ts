// Vendor/buyer cross-check — a gate fix: "the danger isn't 93%,
// it's a WRONG vendor landing in Main at 0.9." Two halves:
//   1. the equality check — the model always names the buyer (bill-to) next to the vendor;
//      the same company in both means the two blocks could not be separated -> Review;
//   2. the second reading — when the first pass names two DIFFERENT companies, a forced-choice
//      call asks which one is the SELLER. The real model's SAP-sample failure is a SWAP
//      (vendor=customer, buyer=seller, both at 0.95): asked to choose, with the tax number and
//      the letterhead in front of it, the second reading gets it right and the contradiction
//      forces the row to Review.
// The fakes below stand in for both the first pass and the second reading; the live run
// (scripts/accuracy.ts) exercises the real ones — test-set/real/sap-*.pdf must land in Review.

import { describe, it, expect, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { extractDocument, normaliseCompany, type GenerateFn, type VerifySellerFn } from "../src/extract.js";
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
  doc.addPage([612, 792]);
  return doc.save();
};

const money = { invoice_number: "3420987413543", date: "2023-10-30", currency: "EUR", subtotal: 185347.62, tax: 1000, total: 186347.62, line_items: "[]" };
const conf09 = Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, 0.9]));

/** The SAP-sample failure, exactly as the real model answered it: the customer's name as vendor
 *  at 0.9 — and the buyer too, the same name. */
const confusedModel: GenerateFn = async () => ({
  values: { vendor: "Locksmithery Alex Dubois", buyer: "Locksmithery Alex Dubois", ...money },
  confidence: conf09,
});

/** The SWAP the real model makes on the SAP layout: two different companies, roles reversed —
 *  vendor is the customer, buyer is the seller. */
const swappedModel: GenerateFn = async () => ({
  values: { vendor: "Locksmithery Alex Dubois", buyer: "SAP SE", ...money },
  confidence: conf09,
});

/** The first pass got it right: vendor is the seller, buyer is the customer. */
const separatedModel: GenerateFn = async () => ({
  values: { vendor: "SAP SE", buyer: "Locksmithery Alex Dubois", ...money },
  confidence: conf09,
});

/** A model from before the buyer field existed: no buyer in the answer at all. */
const noBuyerModel: GenerateFn = async () => ({
  values: { vendor: "Acme Paper Co", ...money, subtotal: 100, tax: 8, total: 108 },
  confidence: Object.fromEntries(DEFAULT_FIELDS.map((f) => [f.name, 0.95])),
});

const verifySays = (name: string, confidence: number): VerifySellerFn => async () => ({ name, confidence });

describe("vendor/buyer cross-check — a wrong vendor can never ride into Main", () => {
  it("RED GATE 1: vendor == buyer (the SAP equality failure, at 0.9) forces Review, reason named", async () => {
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: confusedModel });
    expect(result.routed).toBe("review");
    expect(result.reason).toContain("vendor may be the customer");
  });

  it("RED GATE 2: the SWAP (vendor=customer, buyer=seller) is caught by the second reading", async () => {
    // The second reading answers the truth — SAP SE is the seller — contradicting the first pass.
    const result = await extractDocument({
      config, pdf: await blankPdf(), generate: swappedModel, verifySeller: verifySays("SAP SE", 0.9),
    });
    expect(result.routed).toBe("review");
    expect(result.reason).toContain("vendor may be the customer");
    expect(result.reason).toContain("second reading");
  });

  it("a second reading that cannot separate the blocks (low confidence) forces Review", async () => {
    const result = await extractDocument({
      config, pdf: await blankPdf(), generate: swappedModel, verifySeller: verifySays("SAP SE", 0.3),
    });
    expect(result.routed).toBe("review");
    expect(result.reason).toContain("could not separate");
  });

  it("a second reading that fails is Review too — an unverified vendor is not a confident vendor", async () => {
    const broken: VerifySellerFn = async () => {
      throw new Error("provider 503");
    };
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: swappedModel, verifySeller: broken });
    expect(result.routed).toBe("review");
    expect(result.reason).toContain("could not be verified");
  });

  it("NO SPILL: first pass right AND second reading confirms it -> Main, buyer never in the row", async () => {
    const verify = vi.fn(verifySays("SAP SE", 0.95));
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: separatedModel, verifySeller: verify });
    expect(result.routed).toBe("main");
    expect(result.reason).toBeNull();
    expect(result.fields.vendor).toBe("SAP SE");
    expect(result.fields.buyer).toBeUndefined(); // buyer is internal — never a row column
    expect(verify).toHaveBeenCalledOnce();
  });

  it("NO SPILL: a one-company document (no buyer) is never sent to the second reading", async () => {
    const verify = vi.fn(verifySays("Acme Paper Co", 0.9));
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: noBuyerModel, verifySeller: verify });
    expect(result.routed).toBe("main");
    expect(verify).not.toHaveBeenCalled();
  });

  it("normalisation catches case and spacing variants of the same company", async () => {
    const variant: GenerateFn = async () => ({
      values: { vendor: "  LOCKSMITHERY   alex dubois ", buyer: "Locksmithery Alex Dubois", ...money },
      confidence: conf09,
    });
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: variant });
    expect(result.routed).toBe("review");
    expect(result.reason).toContain("vendor may be the customer");
  });

  it("normalisation catches legal-suffix variants (Acme Paper GmbH vs ACME PAPER)", async () => {
    const suffix: GenerateFn = async () => ({
      values: { vendor: "Acme Paper GmbH", buyer: "ACME PAPER", ...money, subtotal: 100, tax: 19, total: 119 },
      confidence: conf09,
    });
    const result = await extractDocument({ config, pdf: await blankPdf(), generate: suffix });
    expect(result.routed).toBe("review");
    expect(result.reason).toContain("vendor may be the customer");
  });

  it("normaliseCompany ignores case, punctuation, accents and legal suffixes", () => {
    expect(normaliseCompany("SAP SE")).toBe(normaliseCompany("sap se"));
    expect(normaliseCompany("Flour Mills GmbH")).toBe(normaliseCompany("flour mills"));
    expect(normaliseCompany("Bäckerei & Söhne Ltd.")).toBe(normaliseCompany("backerei sohne"));
    // two genuinely different companies must NOT collapse together
    expect(normaliseCompany("SAP SE")).not.toBe(normaliseCompany("Locksmithery Alex Dubois"));
  });
});