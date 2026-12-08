// THE live Sheet run: the one place the real googleapis wiring is proven, end to
// end, through the same entry point the daily cron runs (src/cli.ts).
//
// What it does, in order:
//   1. Creates (or reuses, via DOCX_SHEET_ID) a Google Sheet owned by the client's service
//      account and prints its URL — the URL goes in the PR.
//   2. Writes a client config YAML for a folder of documents (argument), with the daily report
//      wired to the SMTP values already in the environment (password by env-var NAME, as the
//      config demands).
//   3. Runs `tsx src/cli.ts <config>` TWICE over the same folder with one state file:
//      the first pass extracts and writes; the second pass must add ZERO rows (the state file
//      and the Sheet's own hash column both dedupe).
//   4. Reads the Sheet back and prints the row counts of both tabs as the proof.
//
// Usage (on the backend, with the key sourced):
//   DOCX_SA_FILE=/path/to/your-service-account.json \
//   npx tsx scripts/live-sheet-run.ts <folder-of-documents> [state-dir]
//
// Secrets: the service-account file is a PATH; the SMTP password stays an env-var name. Nothing
// secret is read into this file or printed.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { google } from "googleapis";
import { realSheetClient } from "../src/sheet.js";
import { loadConfig, type FieldSpec } from "../src/config.js";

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

async function main(): Promise<void> {
  const folder = process.argv[2];
  const stateDir = process.argv[3] ?? "data";
  const saFile = process.env.DOCX_SA_FILE;
  if (!folder || !saFile) {
    console.error("usage: DOCX_SA_FILE=<key.json> npx tsx scripts/live-sheet-run.ts <folder> [state-dir]");
    process.exit(2);
  }
  mkdirSync(stateDir, { recursive: true });

  const auth = new google.auth.GoogleAuth({
    keyFile: saFile,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const sheets = google.sheets({ version: "v4", auth });

  // 1. The Sheet: created once, reused when DOCX_SHEET_ID says so.
  let sheetId = process.env.DOCX_SHEET_ID;
  let sheetUrl =
    process.env.DOCX_SHEET_URL ??
    (sheetId ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : undefined);
  if (!sheetId) {
    const res = await sheets.spreadsheets.create({
      requestBody: { properties: { title: `Live run ${new Date().toISOString().slice(0, 10)}` } },
    });
    sheetId = res.data.spreadsheetId!;
    sheetUrl = res.data.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${sheetId}/edit`;
  }
  console.log(`SHEET_URL ${sheetUrl}`);
  console.log(`SHEET_ID ${sheetId}`);

  // 2. The client config for this run. The SMTP password is an env-var NAME (SMTP_PASS), never
  //    a value; the host/port/user are the ones already in the environment.
  const configPath = join(stateDir, "live-client.yaml");
  const reportBlock =
    process.env.REPORT_TEST_TO && process.env.SMTP_HOST
      ? [
          "report:",
          `  emailTo: ${process.env.REPORT_TEST_TO}`,
          "  smtp:",
          `    host: ${process.env.SMTP_HOST}`,
          `    port: ${process.env.SMTP_PORT ?? "465"}`,
          `    user: ${process.env.SMTP_USER ?? ""}`,
          "    passwordEnv: SMTP_PASS",
        ].join("\n")
      : "# no report configured (REPORT_TEST_TO / SMTP_HOST absent) — no report is sent";
  writeFileSync(
    configPath,
    [
      `client: live-run`,
      "source:",
      "  kind: folder",
      `  path: ${folder}`,
      "  extensions: [.pdf, .jpg, .jpeg]",
      "fields:",
      ...FIELDS.map((f) => {
        const lines = [
          `  - name: ${JSON.stringify(f.name)}`,
          `    type: ${JSON.stringify(f.type)}`,
          `    required: ${f.required ? "true" : "false"}`,
        ];
        if (f.example) lines.push(`    example: ${JSON.stringify(f.example)}`);
        if (f.hint) lines.push(`    hint: ${JSON.stringify(f.hint)}`);
        return lines.join("\n");
      }),
      "sheet:",
      `  id: ${sheetId}`,
      "  mainTab: Invoices",
      "  reviewTab: Review",
      `  serviceAccountFile: ${saFile}`,
      "confidenceThreshold: 0.8",
      reportBlock,
      "",
    ].join("\n"),
    "utf8",
  );
  const config = loadConfig(configPath); // fails loudly here if the YAML is wrong

  // 3. Two passes over the SAME folder, one state file. cli.ts is the cron's entry point.
  const statePath = join(stateDir, "state-live-run.json");
  const run = (label: string): void => {
    const r = spawnSync("npx", ["tsx", "src/cli.ts", configPath], {
      encoding: "utf8",
      env: { ...process.env, DOCX_STATE: statePath },
    });
    console.log(`RUN ${label} exit=${r.status}`);
    if (r.stdout.trim()) console.log(`RUN ${label} counts: ${r.stdout.trim()}`);
    if (r.stderr.trim()) console.log(`RUN ${label} stderr: ${r.stderr.trim().slice(0, 400)}`);
    if (r.status !== 0) process.exit(r.status ?? 1);
  };
  run("1");
  run("2");

  // 4. Read the Sheet back: rows per tab, and the hash column's distinct count (the dedupe
  //    proof straight from Google, not from our state file).
  const client = realSheetClient(saFile);
  for (const tab of [config.sheet.mainTab, config.sheet.reviewTab]) {
    const hashIdx = config.fields.length + 1; // fields, then source_link, then doc_hash
    const hashes = (await client.getColumn(sheetId, tab, hashIdx).catch(() => [] as string[])).filter(Boolean);
    console.log(`TAB ${tab}: ${hashes.length} rows, ${new Set(hashes).size} distinct doc hashes`);
  }
  console.log(`FILES in folder: ${readdirSync(folder).length}`);
}

main().catch((e) => {
  console.error((e as Error)?.stack ?? String(e));
  process.exit(1);
});
