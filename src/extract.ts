// extraction: ONE call per document. The Vercel AI SDK's generateObject with a
// zod schema built from the client's field list, through the OpenRouter provider, on
// anthropic/claude-haiku-5.5 — the spec's model, which reads PDFs and images DIRECTLY, so
// there is no separate OCR step and no second library. The model answers per field: a value
// and a confidence from 0 to 1. A field the document does not carry comes back empty with
// confidence 0 — the prompt says so, and the router below treats empty as empty, never as a guess.
//
// The model layer is INJECTABLE (GenerateFn): the unit tests stand in for the ways a real
// model fails on a blank or garbage page (empty values, low confidence, a failed call), and
// the live accuracy run (scripts/accuracy.ts) exercises the real one against the same routing.

import { generateObject } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { z } from "zod";
import type { ClientConfig, FieldSpec } from "./config.js";

/** The spec's model, verbatim — it reads PDFs directly, so no OCR runs anywhere. */
const MODEL = "anthropic/claude-haiku-5.5";

/** The internal companion field. A WRONG vendor riding into Main at high confidence is the one
 *  failure that corrupts a row silently, so the model is ALWAYS asked to name the buyer (the
 *  bill-to party) next to the vendor — and the cross-check in extractDocument forces a row to
 *  Review when the two names turn out to be the same company: the model could not separate the
 *  page's two company blocks. Buyer is never a client field: it is not in the row, not written
 *  to the Sheet, not in the client's field list — it exists only for the check. A client that
 *  names their OWN field "buyer" keeps theirs; the internal one is not added twice. */
const BUYER_FIELD: FieldSpec = {
  name: "buyer",
  type: "string",
  required: false,
  hint: "the CUSTOMER — the bill-to/ship-to party, the company being billed, the party that OWES the money. Never the seller.",
};

/** The client's fields plus the internal buyer field (unless the client already has one). */
function schemaFields(fields: FieldSpec[]): FieldSpec[] {
  return fields.some((f) => f.name === BUYER_FIELD.name) ? fields : [...fields, BUYER_FIELD];
}

/** What the model layer answers: a value per field and a 0..1 confidence per field. */
export type GenerateFn = (o: { pdf: Uint8Array; fields: FieldSpec[]; mediaType?: string }) => Promise<{
  values: Record<string, unknown>;
  confidence: Record<string, number>;
}>;

/** The second reading: a forced-choice call that answers ONE question — which of the two
 *  company names found on the page is the SELLER. Injected in unit tests like GenerateFn. */
export type VerifySellerFn = (o: { pdf: Uint8Array; candidates: [string, string]; mediaType?: string }) => Promise<{
  name: string;
  confidence: number;
}>;

export type ExtractResult = {
  /** The row's values — optional fields the model was not sure of are BLANKED here, never guessed. */
  fields: Record<string, unknown>;
  /** Per-field confidence, after the arithmetic check has dropped what it drops. */
  confidence: Record<string, number>;
  /** subtotal + tax = total within one cent. null when the check does not apply (a field missing or not a number). */
  arithmeticOk: boolean | null;
  routed: "main" | "review";
  /** Why the row is in Review (null for main). Names every problem, so the client sees all of them at once. */
  reason: string | null;
};

/** The real model call. The key is read from the environment at call time — never committed,
 *  never printed; the operator supplies OPENROUTER_API_KEY from their own secret store. */
const realGenerate: GenerateFn = async ({ pdf, fields, mediaType }) => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set — the extractor runs only with its key");
  const schema = schemaFields(fields);
  const openrouter = createOpenRouter({ apiKey });
  const { object } = await generateObject({
    model: openrouter(MODEL),
    schema: zodFor(schema),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: buildPrompt(schema) },
          { type: "file", data: pdf, mediaType: mediaType ?? "application/pdf" },
        ],
      },
    ],
  });
  const extracted = (object as { extracted?: Record<string, { value?: unknown; confidence?: number }> }).extracted ?? {};
  const values: Record<string, unknown> = {};
  const confidence: Record<string, number> = {};
  for (const f of schema) {
    const cell = extracted[f.name];
    values[f.name] = cell?.value ?? "";
    confidence[f.name] = typeof cell?.confidence === "number" ? Math.min(1, Math.max(0, cell.confidence)) : 0;
  }
  return { values, confidence };
};

/** The zod schema, built from the client's field list — one cell per field: value + confidence.
 *  The internal buyer cell is string-only: the provider compiles the schema into a constrained
 *  grammar and a five-way value union per cell makes it grow fast (the provider rejects grammars
 *  over its size cap); buyer only ever holds a name. */
function zodFor(fields: FieldSpec[], internalBuyer = false) {
  const shape: Record<string, z.ZodType> = {};
  for (const f of fields) {
    const stringOnly = internalBuyer && f.name === BUYER_FIELD.name;
    // A json cell is a STRING of json (the sheet writes it verbatim, src/sheet.ts) — typing it
    // as a real array would put a recursive unknown[] into the provider's compiled grammar, and
    // a long field list plus the internal buyer cell then exceeds the provider's grammar cap.
    const value = stringOnly || f.type === "json"
      ? z.string().describe(`The ${f.name} exactly as printed on the document (${f.type}${f.example ? `, shaped like: ${f.example}` : ""})${f.hint ? `. ${f.hint}` : ""}. Empty string when the document does not carry it.`)
      : z
          .union([z.string(), z.number(), z.boolean(), z.null()])
          .describe(`The ${f.name} exactly as printed on the document (${f.type}${f.example ? `, shaped like: ${f.example}` : ""})${f.hint ? `. ${f.hint}` : ""}. Empty string when the document does not carry it.`);
    shape[f.name] = z.object({
      value,
      confidence: z.number().min(0).max(1).describe("0..1 — how sure you are that this value is exactly right. 0 when the field is not on the document."),
    });
  }
  return z.object({ extracted: z.object(shape) });
}

function buildPrompt(fields: FieldSpec[]): string {
  const lines = fields.map((f) => {
    const bits: string[] = [f.type];
    if (f.required) bits.push("REQUIRED");
    if (f.example) bits.push(`shaped like: ${f.example}`);
    return `- ${f.name} (${bits.join(", ")})${f.hint ? ` — ${f.hint}` : ""}`;
  });
  return (
    "You are extracting data from ONE invoice, receipt or form so it can become a single row in a spreadsheet.\n" +
    "For EVERY field below, give the value and a confidence from 0 to 1.\n" +
    "If the document does not contain a field, give an empty string and confidence 0 — NEVER guess a value.\n" +
    "VENDOR — read this before you answer. The vendor is the SELLER / issuer: the party the document is\n" +
    "FROM and the party OWED the money. It is the holder of the tax/VAT number printed on the document\n" +
    "and the \"from\" / remit-to party — the company the invoice number and tax number belong to. It is\n" +
    "NEVER the \"bill to\" / \"ship to\" / customer block, WHATEVER PART of the page that block sits on —\n" +
    "a customer address at the very top of the page is still the customer. A document usually shows TWO\n" +
    "companies; the vendor is the one the money flows TO. Decide by these rules, in order:\n" +
    "1. A block labelled Seller / Verkäufer / Absender / From / Vendor: the vendor is the name in THAT\n" +
    "   block — not a variant of the name printed in a footer or address line elsewhere.\n" +
    "2. Otherwise: find the tax/VAT number and the invoice number on the page — they belong to the\n" +
    "   vendor. The vendor is the company block associated with them (the letterhead: company name,\n" +
    "   street, postal code, city, country), not the recipient's address line.\n" +
    "Example: a page whose top line reads \"Bakery John | 12 Main St | Springfield\" above a letterhead\n" +
    "\"Flour Mills GmbH, Kornweg 4, 70173 Stuttgart, Germany\" with the invoice number and tax number —\n" +
    "the vendor is Flour Mills GmbH (it holds the tax number and is owed the money), and Bakery John is\n" +
    "the customer, even though its address sits at the very top.\n" +
    "BUYER — the customer: the bill-to/ship-to party, the company being billed, the party that OWES\n" +
    "the money. A document usually shows TWO companies; name BOTH, and the two answers must be\n" +
    "DIFFERENT companies. If the document shows only ONE company and no bill-to/customer block\n" +
    "(a simple receipt), leave the buyer EMPTY — do not repeat the vendor's name there. If you\n" +
    "genuinely cannot tell which company is the seller and which is the customer, give BOTH fields\n" +
    "the same name and a confidence of at most 0.5 — the system routes such a row to a human\n" +
    "instead of guessing, so naming the ambiguity is always safe.\n" +
    "Dates: ALWAYS convert to ISO form (YYYY-MM-DD), even when the document prints them differently —\n" +
    "read the document's own convention first (a US layout prints MM/DD/YYYY, a European layout DD.MM.YYYY;\n" +
    "12/05/2026 in a US layout is 2026-12-05, 08.12.2026 in a European layout is 2026-12-08).\n" +
    "If a date is genuinely ambiguous — both readings plausible and the document gives no other clue —\n" +
    "give an empty string and confidence 0 rather than a coin flip.\n" +
    "Money amounts: give the number only (no currency symbol, no thousands separators).\n" +
    "Currency: give the ISO 4217 CODE (USD, EUR, GBP), never the symbol. When the document prints only a\n" +
    "symbol ($, €, £) and shows no other country, the code IS determined — give USD, EUR or GBP\n" +
    "respectively; that is a rule, not a guess. Only when the document shows a different country\n" +
    "(a Canadian address, a CAD reference) use that country's code; if the country truly cannot be\n" +
    "determined, give an empty string and confidence 0.\n" +
    "Fields:\n" + lines.join("\n")
  );
}

/** Company-name normalisation for the vendor/buyer cross-check: case, punctuation, accents and
 *  common legal suffixes ignored, so "SAP SE" and "sap se" and "SAP" are one company. Conservative
 *  on purpose — the check forces a row to Review, a false positive is a spill and a false
 *  negative is the old behaviour, so only near-certain matches fire it. */
const COMPANY_SUFFIXES = new Set([
  "gmbh", "mbh", "ag", "se", "ug", "kg", "asa", "as", "ab", "oy", "bv", "nv", "cv", "pt", "lda", "ltda", "sarl", "sas",
  "eirl", "eirc", "ltd", "limited", "llc", "inc", "incorporated", "plc", "corp", "corporation", "company",
  "co", "gbr", "srl", "spa", "snc",
]);

export function normaliseCompany(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // accents
    .replace(/[^a-z0-9 ]+/g, " ") // punctuation -> space
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w && !COMPANY_SUFFIXES.has(w))
    .join(" ");
}

/** The vendor/buyer cross-check (a gate requirement): the model is always asked to name
 *  the buyer next to the vendor. When the two names are the SAME company, the page's two company
 *  blocks could not be separated — the row may carry the customer as its vendor at high
 *  confidence, the one silent corruption a spreadsheet row can suffer — so it is forced to
 *  Review with the reason named. A missing or uncomparable buyer never fires the check: the
 *  absence of evidence is not evidence of confusion. */
function vendorBuyerProblem(values: Record<string, unknown>): string | null {
  const vendor = values.vendor;
  const buyer = values.buyer;
  if (typeof vendor !== "string" || typeof buyer !== "string") return null;
  const v = normaliseCompany(vendor);
  const b = normaliseCompany(buyer);
  if (!v || !b) return null;
  if (v === b) {
    return "vendor may be the customer (the vendor and the bill-to name are the same company — the page shows two company blocks and they could not be separated)";
  }
  return null;
}

/** The real second reading. A forced-choice call: the two company names the first pass found
 *  are laid out and the model answers ONE question — which of them is the SELLER. This is the
 *  check that catches the swap the first pass makes on layouts where the customer's address
 *  sits above the letterhead (the model answers vendor=customer, buyer=seller, both at 0.95):
 *  asked to CHOOSE, with the tax number and the letterhead in front of it, it gets it right. */
const realVerifySeller: VerifySellerFn = async ({ pdf, candidates, mediaType }) => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set — the extractor runs only with its key");
  const openrouter = createOpenRouter({ apiKey });
  const { object } = await generateObject({
    model: openrouter(MODEL),
    schema: z.object({
      name: z.string().describe("The EXACT spelling of ONE of the two candidate company names — the one that is the SELLER / issuer of the document."),
      confidence: z.number().min(0).max(1).describe("0..1 — how sure you are FROM THE DOCUMENT ITSELF: the tax/VAT number, the letterhead, the block the invoice number sits with, who the payment is addressed to. At most 0.4 when the document does not make it clear."),
    }),
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "This document shows (at least) TWO company names:\n" +
              candidates.map((c, i) => `${i + 1}. ${c}`).join("\n") +
              "\n\nONE of them is the SELLER / issuer — the party the document is FROM, the party OWED the money,\n" +
              "the holder of the tax/VAT number, the letterhead the invoice number sits with. The other is the\n" +
              "CUSTOMER (the bill-to party, the one being billed).\n" +
              "Read the document and answer which candidate is the SELLER, with the EXACT spelling of that one\n" +
              "candidate. A customer address printed at the very top of the page — a single line above the\n" +
              "letterhead — is the CUSTOMER, not the seller; do not pick it just because it comes first. If the\n" +
              "document genuinely does not make it clear, give your best candidate with confidence at most 0.4.",
          },
          { type: "file", data: pdf, mediaType: mediaType ?? "application/pdf" },
        ],
      },
    ],
  });
  const answer = object as { name?: unknown; confidence?: unknown };
  return {
    name: typeof answer.name === "string" ? answer.name : "",
    confidence: typeof answer.confidence === "number" ? Math.min(1, Math.max(0, answer.confidence)) : 0,
  };
};

/** The second reading, as a problem: null when it confirms the first pass. Runs ONLY when the
 *  first pass named two DIFFERENT companies (the equality check above covers the same-name
 *  case). A low-confidence or unmatchable answer means the two company blocks could not be
 *  separated — the rule: that row goes to Review, reason named. A failed verify call
 *  is also Review: an unverified vendor is not a confident vendor. */
async function vendorSecondReading(
  o: { pdf: Uint8Array; mediaType?: string; verifySeller?: VerifySellerFn },
  values: Record<string, unknown>,
): Promise<string | null> {
  const vendor = typeof values.vendor === "string" ? values.vendor.trim() : "";
  const buyer = typeof values.buyer === "string" ? values.buyer.trim() : "";
  if (!vendor || !buyer) return null; // nothing to compare; the equality check already ran
  const verify = o.verifySeller ?? realVerifySeller;
  let answer: { name: string; confidence: number };
  try {
    answer = await verify({ pdf: o.pdf, candidates: [vendor, buyer], mediaType: o.mediaType });
  } catch (e) {
    return `vendor could not be verified — the second reading failed: ${String((e as Error)?.message ?? e).slice(0, 160)}`;
  }
  const v = normaliseCompany(vendor);
  const b = normaliseCompany(buyer);
  const a = normaliseCompany(answer.name);
  const matches = (x: string) => Boolean(a) && (a === x || (a.length >= 4 && (x.includes(a) || a.includes(x))));
  if (answer.confidence < 0.6 || (!matches(v) && !matches(b)) || (matches(v) && matches(b))) {
    return `vendor may be the customer — the document shows two company blocks and the second reading could not separate them (answer "${answer.name}" at ${answer.confidence.toFixed(2)})`;
  }
  if (matches(b) && !matches(v)) {
    return `vendor may be the customer — the second reading assigns the seller role to "${buyer}", not "${vendor}"`;
  }
  return null; // the second reading confirms the first: the vendor is the seller
}

/** subtotal + tax = total within one cent — the spec's arithmetic check. null when it does not
 *  apply (any of the three missing or not a number): a check that cannot run is not a failure. */
function checkArithmetic(values: Record<string, unknown>): boolean | null {
  const sub = Number(values.subtotal);
  const tax = Number(values.tax);
  const total = Number(values.total);
  if (!Number.isFinite(sub) || !Number.isFinite(tax) || !Number.isFinite(total)) return null;
  if (String(values.subtotal ?? "").trim() === "" || String(values.tax ?? "").trim() === "" || String(values.total ?? "").trim() === "") return null;
  return Math.abs(sub + tax - total) <= 0.01;
}

/** Extract one document and route it. A model that fails on this file is a Review row with the
 *  failure named — one bad document never crashes a run over fifty. */
export async function extractDocument(o: {
  config: ClientConfig;
  pdf: Uint8Array;
  generate?: GenerateFn;
  /** The second reading (forced-choice seller check). Injected in unit tests; the real one is
   *  used when a document shows two different company names. */
  verifySeller?: VerifySellerFn;
  /** What the bytes are — application/pdf or an image type (phone photos, scans). */
  mediaType?: string;
}): Promise<ExtractResult> {
  const generate = o.generate ?? realGenerate;
  let values: Record<string, unknown>;
  let confidence: Record<string, number>;
  try {
    const out = await generate({ pdf: o.pdf, fields: o.config.fields, mediaType: o.mediaType });
    values = out.values ?? {};
    confidence = out.confidence ?? {};
  } catch (e) {
    return {
      fields: {},
      confidence: {},
      arithmeticOk: null,
      routed: "review",
      reason: `extraction failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`,
    };
  }

  const arithmeticOk = checkArithmetic(values);
  if (arithmeticOk === false) {
    // "Failing that drops confidence" — dropped BELOW the client's threshold, so a document whose
    // arithmetic does not add up can never ride into the main tab on confidence alone.
    const cap = Math.max(0, o.config.confidenceThreshold - 0.01);
    for (const n of ["subtotal", "tax", "total"]) {
      if (n in confidence) confidence[n] = Math.min(confidence[n], cap);
    }
  }

  // Optional fields the model was not sure of are BLANKED, never guessed into the row.
  const fields: Record<string, unknown> = {};
  for (const f of o.config.fields) {
    const v = values[f.name];
    const c = confidence[f.name] ?? 0;
    const missing = v === undefined || v === null || v === "";
    if (!f.required && (missing || c < o.config.confidenceThreshold)) {
      fields[f.name] = "";
      continue;
    }
    fields[f.name] = missing ? "" : v;
  }

  const problems: string[] = [];
  for (const f of o.config.fields) {
    if (!f.required) continue;
    const v = fields[f.name];
    const c = confidence[f.name] ?? 0;
    if (v === undefined || v === null || v === "") problems.push(`${f.name}: required field is empty`);
    else if (c < o.config.confidenceThreshold) problems.push(`${f.name}: confidence ${c.toFixed(2)} is below the threshold ${o.config.confidenceThreshold}`);
  }
  if (arithmeticOk === false) problems.push("arithmetic: subtotal + tax does not equal total within one cent");
  // The vendor cross-check, both halves: the equality check first (cheap, no call), then the
  // second reading when the first pass named two different companies.
  let vendorProblem = vendorBuyerProblem(values);
  if (!vendorProblem) vendorProblem = await vendorSecondReading(o, values);
  if (vendorProblem) problems.push(vendorProblem);

  if (problems.length) return { fields, confidence, arithmeticOk, routed: "review", reason: problems.join("; ") };
  return { fields, confidence, arithmeticOk, routed: "main", reason: null };
}
