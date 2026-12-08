// the per-client config: one YAML file, validated loudly at load.

import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, DEFAULT_FIELDS, clientConfigSchema } from "../src/config.js";

const dir = mkdtempSync(join(tmpdir(), "docx-config-"));
const write = (name: string, text: string): string => {
  const p = join(dir, name);
  writeFileSync(p, text, "utf8");
  return p;
};

const VALID = `
client: acme
source:
  kind: folder
  path: /srv/invoices
fields:
  - name: vendor
    type: string
    required: true
  - name: total
    type: currency
    required: true
sheet:
  id: abc123
  serviceAccountFile: /home/acme/sa.json
confidenceThreshold: 0.7
`;

describe("loadConfig", () => {
  it("loads a valid config and applies the defaults (tabs, extensions, mailbox)", () => {
    const cfg = loadConfig(write("valid.yaml", VALID));
    expect(cfg.client).toBe("acme");
    expect(cfg.confidenceThreshold).toBe(0.7);
    expect(cfg.sheet.mainTab).toBe("Invoices");
    expect(cfg.sheet.reviewTab).toBe("Review");
    if (cfg.source.kind === "folder") expect(cfg.source.extensions).toEqual([".pdf"]);
  });

  it("an IMAP source carries an ENV VAR NAME for the password — never the password", () => {
    const cfg = clientConfigSchema.parse({
      client: "x",
      source: { kind: "imap", host: "imap.example.com", user: "x@example.com", passwordEnv: "ACME_IMAP_PW" },
      fields: [{ name: "vendor", type: "string", required: true }],
      sheet: { id: "s", serviceAccountFile: "/tmp/sa.json" },
    });
    expect(cfg.source.kind === "imap" && cfg.source.passwordEnv).toBe("ACME_IMAP_PW");
    expect(cfg.source.kind === "imap" && cfg.source.port).toBe(993);
    expect(cfg.source.kind === "imap" && cfg.source.mailBox).toBe("INBOX");
  });

  it("garbage YAML fails at load, naming the path", () => {
    const p = write("garbage.yaml", "client: [unclosed\n  ::: not yaml :::");
    expect(() => loadConfig(p)).toThrow(/garbage\.yaml/);
  });

  it("a schema violation names the problem (threshold out of range)", () => {
    const p = write("bad.yaml", VALID.replace("0.7", "1.5"));
    expect(() => loadConfig(p)).toThrow(/confidenceThreshold/);
  });

  it("the default field list is the spec's: vendor, invoice number, date, due date, currency, subtotal, tax, total, line items", () => {
    expect(DEFAULT_FIELDS.map((f) => f.name)).toEqual([
      "vendor", "invoice_number", "date", "due_date", "currency", "subtotal", "tax", "total", "line_items",
    ]);
    const li = DEFAULT_FIELDS.find((f) => f.name === "line_items");
    expect(li?.type).toBe("json");
  });
});
