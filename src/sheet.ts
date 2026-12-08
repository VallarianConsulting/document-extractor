// the write: a row in the client's Google Sheet. Main tab when the row is confident,
// Review tab when it is not (with the reason), and ALWAYS the source link, the document hash, and
// when it was processed. The hash column is the idempotency backup: the state file can be wiped,
// the Sheet's column cannot.
//
// The Google client is INJECTABLE (SheetClient): unit tests run against a fake and never touch
// Google; the live run (scripts/accuracy.ts, and the one live Sheet run the spec requires) is
// where the real googleapis wiring is proven — with the Sheet URL in the PR.

import { google } from "googleapis";
import type { ClientConfig, FieldSpec, FieldType } from "./config.js";
import type { ExtractResult } from "./extract.js";

/** The minimal Sheets surface this package needs. */
export interface SheetClient {
  /** Ensure a tab exists with the given header row. */
  ensureTab(sheetId: string, tab: string, headers: string[]): Promise<void>;
  /** One column (0-based index) of a tab as raw strings, empty cells included. */
  getColumn(sheetId: string, tab: string, columnIndex: number): Promise<string[]>;
  /** Append rows; returns the 1-based Sheet row number of each appended row. */
  appendRows(sheetId: string, tab: string, rows: (string | number)[][]): Promise<number[]>;
}

/** The real googleapis client. The service-account key file is the client's — the setup kit
 *  walks them through sharing the Sheet with its service account. */
export function realSheetClient(serviceAccountFile: string): SheetClient {
  const auth = new google.auth.GoogleAuth({
    keyFile: serviceAccountFile,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const sheets = google.sheets({ version: "v4", auth });

  const titles = async (sheetId: string): Promise<Set<string>> => {
    const res = await sheets.spreadsheets.get({ spreadsheetId: sheetId });
    return new Set((res.data.sheets ?? []).map((s) => String(s.properties?.title ?? "")));
  };

  return {
    async ensureTab(sheetId, tab, headers) {
      const have = await titles(sheetId);
      if (!have.has(tab)) {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId: sheetId,
          requestBody: { requests: [{ addSheet: { properties: { title: tab } } }] },
        });
      }
      const last = colLetter(headers.length - 1);
      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId,
        range: `'${tab}'!A1:${last}1`,
        valueInputOption: "RAW",
        requestBody: { values: [headers] },
      });
    },
    async getColumn(sheetId, tab, columnIndex) {
      const letter = colLetter(columnIndex);
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId: sheetId,
        range: `'${tab}'!${letter}:${letter}`,
      });
      return (res.data.values ?? []).map((row) => String(row[0] ?? ""));
    },
    async appendRows(sheetId, tab, rows) {
      const res = await sheets.spreadsheets.values.append({
        spreadsheetId: sheetId,
        range: `'${tab}'!A1`,
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: rows },
      });
      const range = res.data.updates?.updatedRange ?? "";
      const m = /!A(\d+)/.exec(range);
      const start = m ? Number(m[1]) : 0;
      return rows.map((_, i) => start + i);
    },
  };
}

/** Header row: the client's fields, then the bookkeeping the spec requires. */
export function headersFor(config: ClientConfig): string[] {
  return [...config.fields.map((f) => f.name), "source_link", "doc_hash", "review_reason", "processed_at"];
}

/** One row's cells: the fields (line items as a JSON string, per the spec), then the
 *  source link (ALWAYS stored), the hash, the review reason (Review rows), the timestamp. */
export function rowFor(o: {
  config: ClientConfig;
  result: ExtractResult;
  sourceLink: string;
  docHash: string;
}): (string | number)[] {
  const { config, result } = o;
  return [
    ...config.fields.map((f) => cellFor(result.fields[f.name], f.type)),
    o.sourceLink,
    o.docHash,
    result.routed === "review" ? result.reason ?? "" : "",
    new Date().toISOString(),
  ];
}

function cellFor(v: unknown, type: FieldType): string | number {
  if (v === undefined || v === null || v === "") return "";
  if (type === "json") return typeof v === "string" ? v : JSON.stringify(v);
  if (type === "currency" || type === "number") {
    const n = Number(v);
    return Number.isFinite(n) ? n : String(v);
  }
  return String(v);
}

/** The hash column index: after the fields, then source_link. */
function hashColumnIndex(config: ClientConfig): number {
  return config.fields.length + 1;
}

/** Every hash already in the Sheet (both tabs) — the idempotency backup. */
export async function existingHashes(client: SheetClient, config: ClientConfig): Promise<string[]> {
  const idx = hashColumnIndex(config);
  const [main, review] = await Promise.all([
    client.getColumn(config.sheet.id, config.sheet.mainTab, idx).catch(() => [] as string[]),
    client.getColumn(config.sheet.id, config.sheet.reviewTab, idx).catch(() => [] as string[]),
  ]);
  return [...main, ...review].filter(Boolean);
}

/** Write one extracted document to its tab. Returns where it landed (tab + row) for the state file. */
export async function writeRow(o: {
  client: SheetClient;
  config: ClientConfig;
  result: ExtractResult;
  sourceLink: string;
  docHash: string;
}): Promise<{ tab: string; row: number }> {
  const { client, config, result } = o;
  const headers = headersFor(config);
  await client.ensureTab(config.sheet.id, config.sheet.mainTab, headers);
  await client.ensureTab(config.sheet.id, config.sheet.reviewTab, headers);
  const tab = result.routed === "main" ? config.sheet.mainTab : config.sheet.reviewTab;
  const rows = await client.appendRows(config.sheet.id, tab, [rowFor(o)]);
  return { tab, row: rows[0] ?? 0 };
}

/** 0-based column index -> spreadsheet column letter (0 -> A, 26 -> AA). */
function colLetter(n: number): string {
  let s = "";
  let i = n;
  do {
    s = String.fromCharCode(65 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return s;
}
