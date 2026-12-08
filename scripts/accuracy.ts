// the live accuracy run: every document in test-set/ through the REAL model
// (claude-haiku-5.5 via OpenRouter, the key from the environment — OPENROUTER_API_KEY, supplied
// by the operator's env file) and the routing it produces, compared field-by-field
// against test-set/truth.json. This is the spec's accuracy table; it writes
// test-set/accuracy-report.md and prints the same table.
//
// Usage: tsx scripts/accuracy.ts [test-set-dir]   (default: ./test-set)
// No Sheet is touched — this proves extraction and routing, not the write. The live Sheet run
// is the cli over a folder config (separate step).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extractDocument, type ExtractResult } from "../src/extract.js";
import type { ClientConfig, FieldSpec } from "../src/config.js";

type TruthDoc = {
  file: string;
  kind: string;
  mediaType: string;
  licence: string;
  expectedRouted: "main" | "review";
  /** Absent for the off-state docs — there is nothing on the page to be right about. */
  truth?: Record<string, unknown>;
};

/** The field list the test set's truth is written against — the spec's default list without
 *  line_items (the generated documents carry no line items to check against). */
const FIELDS: FieldSpec[] = [
  { name: "vendor", type: "string", required: true, hint: "the SELLER/issuer — the party owed the money: the tax/VAT-id holder, the from/remit-to party — never the bill-to/ship-to/customer block, wherever it sits on the page" },
  { name: "invoice_number", type: "string", required: true },
  { name: "date", type: "date", required: true, example: "2026-12-01" },
  { name: "due_date", type: "date", required: false, example: "2026-12-31" },
  { name: "currency", type: "string", required: false, example: "USD", hint: "ISO 4217 code. When the document prints only a symbol: $ → USD, € → EUR, £ → GBP — unless the document shows another country (a Canadian $ document is CAD)" },
  { name: "subtotal", type: "currency", required: false },
  { name: "tax", type: "currency", required: false },
  { name: "total", type: "currency", required: true },
];

const config: ClientConfig = {
  client: "test-set",
  source: { kind: "folder", path: "test-set", extensions: [".pdf", ".jpg", ".jpeg", ".png"] },
  fields: FIELDS,
  sheet: { id: "not-used-by-accuracy", mainTab: "Invoices", reviewTab: "Review", serviceAccountFile: "not-used-by-accuracy" },
  confidenceThreshold: 0.8,
};

/** One field matches truth when: numbers within one cent, everything else equal after trim.
 *  Internal whitespace is collapsed on both sides — the XML and the printed page wrap long
 *  vendor names across lines, and a wrap is not a different name.
 *  An empty extraction of a field truth does not carry is a match (not a guess, not a miss). */
function fieldMatches(got: unknown, want: unknown): boolean {
  if (want === undefined) return got === undefined || got === null || got === "";
  if (typeof want === "number") {
    const n = Number(got);
    return Number.isFinite(n) && Math.abs(n - want) <= 0.01;
  }
  const squish = (s: string): string => s.replace(/\s+/g, " ").trim();
  return squish(String(got ?? "")) === squish(String(want));
}

const num = (v: unknown): string => {
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : String(v ?? "");
};

async function main(): Promise<void> {
  const setDir = process.argv[2] ?? "test-set";
  const truth = JSON.parse(readFileSync(join(setDir, "truth.json"), "utf8")) as { documents: TruthDoc[] };
  if (!process.env.OPENROUTER_API_KEY) {
    console.error("OPENROUTER_API_KEY is not set — the accuracy run needs the real model");
    process.exit(1);
  }

  const rows: string[] = [];
  let routedOk = 0;
  let fieldsChecked = 0;
  let fieldsOk = 0;
  const misses: string[] = [];
  /** Per-field accuracy — the gate's bar is per field (total / date / vendor ≥95% each). */
  const perField = new Map<string, { checked: number; ok: number }>();
  const bump = (name: string, ok: boolean): void => {
    const e = perField.get(name) ?? { checked: 0, ok: 0 };
    e.checked++;
    if (ok) e.ok++;
    perField.set(name, e);
  };

  for (const doc of truth.documents) {
    const bytes = new Uint8Array(readFileSync(join(setDir, doc.file)));
    const result: ExtractResult = await extractDocument({ config, pdf: bytes, mediaType: doc.mediaType });
    const rOk = result.routed === doc.expectedRouted;
    if (rOk) routedOk++;

    const perField: string[] = [];
    for (const f of FIELDS) {
      const want = doc.truth?.[f.name];
      if (want === undefined) continue; // truth carries nothing for this field — nothing to check
      fieldsChecked++;
      const ok = fieldMatches(result.fields[f.name], want);
      bump(f.name, ok);
      if (ok) fieldsOk++;
      else {
        perField.push(`${f.name}: got ${JSON.stringify(result.fields[f.name]) ?? '""'} want ${JSON.stringify(want)}`);
        misses.push(`${doc.file} ${f.name}: got ${JSON.stringify(result.fields[f.name])} want ${JSON.stringify(want)}`);
      }
    }
    rows.push(
      `| ${doc.file} | ${doc.kind} | ${rOk ? "✓" : `✗ (got ${result.routed}, expected ${doc.expectedRouted})`} | ` +
        `${perField.length ? "✗ " + perField.join("; ") : "✓ all"} | ` +
        (result.reason ? result.reason.slice(0, 120) : "—") + " |",
    );
    // Sequential, one at a time — the run is over a paid API, not a load test.
    await new Promise((r) => setTimeout(r, 500));
  }

  const pct = (n: number, d: number): string => (d ? `${Math.round((100 * n) / d)}%` : "—");
  const perFieldLines = [...perField.entries()].map(
    ([name, e]) => `| ${name} | ${e.ok}/${e.checked} | ${pct(e.ok, e.checked)} | ${e.ok / e.checked >= 0.95 ? "✓" : "✗"} |`,
  );
  const table = [
    "# Accuracy run — real model (claude-haiku-5.5 via OpenRouter)",
    "",
    `Routed as expected: **${routedOk}/${truth.documents.length}** (${pct(routedOk, truth.documents.length)})`,
    `Fields matching truth: **${fieldsOk}/${fieldsChecked}** (${pct(fieldsOk, fieldsChecked)})`,
    "",
    "## Per-field accuracy (the gate's bar: ≥95% on each)",
    "",
    "| Field | Matched | Accuracy | ≥95% |",
    "| --- | --- | --- | --- |",
    ...perFieldLines,
    "",
    "## Per document",
    "",
    "| Document | Kind | Routing | Fields | Review reason |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    misses.length ? `## Misses\n\n${misses.map((m) => `- ${m}`).join("\n")}\n` : "## Misses\n\nNone.\n",
  ].join("\n");

  writeFileSync(join(setDir, "accuracy-report.md"), table, "utf8");
  console.log(table);
}

main().catch((e) => {
  console.error((e as Error)?.stack ?? String(e));
  process.exit(1);
});
