// the per-client config: ONE YAML file, no code edits. A client points us at
// an inbox or a folder; this is everything the extractor needs to know about them: where
// documents come from, which fields they care about, where the rows go, and how sure the
// model has to be before a row lands in the main tab instead of Review.
//
// Secrets never live in the file: the IMAP password is an ENVIRONMENT VARIABLE NAME
// (passwordEnv), and the Google service-account key is a FILE PATH the client provides
// (serviceAccountFile) — the setup kit README walks a new client through both.

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

export const FIELD_TYPES = ["string", "number", "date", "currency", "json"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const fieldSpecSchema = z.object({
  /** The field's name in the Sheet header and the prompt — the client's word for it. */
  name: z.string().min(1),
  type: z.enum(FIELD_TYPES),
  /** A row is only confident enough for the main tab when every REQUIRED field passes
   *  the confidence threshold; optional fields below threshold are left blank, not guessed. */
  required: z.boolean().default(false),
  /** An example value — shown to the model so it knows the shape (a date format, a currency). */
  example: z.string().optional(),
  /** What the CLIENT means by this field, in one line — shown to the model next to the name.
   *  Semantics are the client's to name: "vendor" means the issuing company on one client and
   *  the paying party on another, and the model should not have to guess which. */
  hint: z.string().optional(),
});
export type FieldSpec = z.infer<typeof fieldSpecSchema>;

export const clientConfigSchema = z.object({
  client: z.string().min(1),
  source: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("folder"),
      /** A local folder; every .pdf (or `extensions`) in it is a document. */
      path: z.string().min(1),
      extensions: z.array(z.string().min(1)).default([".pdf"]),
    }),
    z.object({
      kind: z.literal("imap"),
      host: z.string().min(1),
      port: z.number().int().min(1).max(65535).default(993),
      user: z.string().min(1),
      /** The NAME of the environment variable holding the password — never the password. */
      passwordEnv: z.string().min(1),
      mailBox: z.string().default("INBOX"),
    }),
  ]),
  fields: z.array(fieldSpecSchema).min(1),
  sheet: z.object({
    id: z.string().min(1),
    mainTab: z.string().min(1).default("Invoices"),
    reviewTab: z.string().min(1).default("Review"),
    /** Path to the client's Google service-account key file (JSON). The setup kit makes it. */
    serviceAccountFile: z.string().min(1),
  }),
  /** Per-field confidence the model must reach for a row to go to the main tab. 0..1. */
  confidenceThreshold: z.number().min(0).max(1).default(0.8),
  /** The daily report: processed / to review / failed, by email to the owner, through the
   *  client's OWN SMTP — password by env-var name, never in the file. Optional: no report
   *  configured, no report sent. */
  report: z
    .object({
      emailTo: z.string().email(),
      from: z.string().email().optional(),
      smtp: z
        .object({
          host: z.string().min(1),
          port: z.number().int().min(1).max(65535).default(465),
          user: z.string().min(1),
          /** The NAME of the environment variable holding the SMTP password — never the password. */
          passwordEnv: z.string().min(1),
        })
        .optional(),
    })
    .optional(),
});
export type ClientConfig = z.infer<typeof clientConfigSchema>;

/** The spec's default field list: vendor, invoice number, date, due date,
 *  currency, subtotal, tax, total, and line items as a JSON string. */
export const DEFAULT_FIELDS: FieldSpec[] = [
  { name: "vendor", type: "string", required: true, hint: "the SELLER/issuer — the party owed the money: the tax/VAT-id holder, the from/remit-to party — never the bill-to/ship-to/customer block, wherever it sits on the page" },
  { name: "invoice_number", type: "string", required: true },
  { name: "date", type: "date", required: true, example: "2026-12-01" },
  { name: "due_date", type: "date", required: false, example: "2026-12-31" },
  { name: "currency", type: "string", required: false, example: "USD", hint: "ISO 4217 code. When the document prints only a symbol: $ → USD, € → EUR, £ → GBP — unless the document shows another country (a Canadian $ document is CAD)" },
  { name: "subtotal", type: "currency", required: false },
  { name: "tax", type: "currency", required: false },
  { name: "total", type: "currency", required: true },
  { name: "line_items", type: "json", required: false, example: "[{\"description\":\"Widget\",\"qty\":2,\"unit_price\":9.99}]" },
];

/** Load and validate one client config. A malformed file fails here — loudly, naming the
 *  path and the schema problem — rather than surfacing later as a mysterious Sheet write. */
export function loadConfig(path: string): ClientConfig {
  const text = readFileSync(path, "utf8");
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new Error(`config ${path}: not valid YAML — ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  const parsed = clientConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new Error(`config ${path}: ${problems}`);
  }
  return parsed.data;
}
