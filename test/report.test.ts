// the daily report: who it goes to, through what, and what it says. No sockets:
// the transport is injected or inspected lazily (nodemailer's createTransport opens nothing
// until sendMail). Env vars are set and cleaned per test so the paths stay isolated.

import { describe, it, expect, afterEach } from "vitest";
import type { Transporter } from "nodemailer";
import { sendReport, resolveTransport, reportBody } from "../src/report.js";
import type { ReviewDetail, FailedDetail } from "../src/run.js";
import { DEFAULT_FIELDS, type ClientConfig } from "../src/config.js";

const counts = { processed: 3, toReview: 1, failed: 0, skipped: 2 };

const base: ClientConfig = {
  client: "acme",
  source: { kind: "folder", path: "/tmp/x", extensions: [".pdf"] },
  fields: DEFAULT_FIELDS,
  sheet: { id: "s", mainTab: "Invoices", reviewTab: "Review", serviceAccountFile: "/tmp/sa.json" },
  confidenceThreshold: 0.8,
};

const withReport = (extra: Partial<NonNullable<ClientConfig["report"]>> = {}): ClientConfig => ({
  ...base,
  report: { emailTo: "owner@acme.example", ...extra },
});

const savedEnv = { ...process.env };
afterEach(() => {
  process.env = { ...savedEnv };
});

function fakeTransport() {
  const sent: { from?: unknown; to?: unknown; subject?: unknown; text?: unknown }[] = [];
  const t = {
    sendMail: async (msg: { from?: unknown; to?: unknown; subject?: unknown; text?: unknown }) => {
      sent.push(msg);
      return { messageId: "test-message-id" };
    },
  };
  return { transport: t as unknown as Transporter, sent };
}

describe("resolveTransport — who and through what", () => {
  it("no report configured → a named reason, not a crash", () => {
    const r = resolveTransport({ config: base });
    expect("reason" in r && r.reason).toMatch(/no report configured/);
  });

  it("the client's SMTP block: password by env-var name, never in the config", () => {
    process.env.ACME_SMTP_PW = "hunter2";
    const r = resolveTransport({ config: withReport({ smtp: { host: "smtp.acme.example", port: 465, user: "bot@acme.example", passwordEnv: "ACME_SMTP_PW" } }) });
    expect("transport" in r).toBe(true);
    if ("transport" in r) {
      const opts = (r.transport as unknown as { options: { host: string; port: number; auth: { user: string } } }).options;
      expect(opts.host).toBe("smtp.acme.example");
      expect(opts.port).toBe(465);
      expect(opts.auth.user).toBe("bot@acme.example");
      expect(r.to).toBe("owner@acme.example");
      expect(r.from).toBe("bot@acme.example");
    }
  });

  it("a missing SMTP password is a named reason — the report is skipped, not guessed", () => {
    const r = resolveTransport({ config: withReport({ smtp: { host: "smtp.acme.example", port: 465, user: "bot@acme.example", passwordEnv: "ACME_SMTP_PW" } }) });
    expect("reason" in r && r.reason).toMatch(/ACME_SMTP_PW is not set/);
  });

  it("the test relay path: docx.env's SMTP_HOST + REPORT_TEST_TO (documented in the PR)", () => {
    process.env.SMTP_HOST = "smtp.test.example";
    process.env.SMTP_PORT = "465";
    process.env.REPORT_TEST_TO = "report@example.com";
    const r = resolveTransport({ config: withReport() });
    expect("transport" in r).toBe(true);
    if ("transport" in r) {
      expect(r.to).toBe("report@example.com");
      expect((r.transport as unknown as { options: { host: string } }).options.host).toBe("smtp.test.example");
    }
  });

  it("neither a config block nor the test relay → a named reason", () => {
    delete process.env.SMTP_HOST;
    const r = resolveTransport({ config: withReport() });
    expect("reason" in r && r.reason).toMatch(/no SMTP configured/);
  });
});

describe("sendReport — the mail itself", () => {
  it("sends to the configured owner with the client and the date in the subject", async () => {
    const { transport, sent } = fakeTransport();
    const r = await sendReport({ config: withReport(), counts, transport });
    expect(r.sent).toBe(true);
    expect(r.to).toBe("owner@acme.example");
    expect(sent).toHaveLength(1);
    expect(String(sent[0].subject)).toContain("acme");
    expect(String(sent[0].text)).toContain("processed: 3");
    expect(String(sent[0].text)).toContain("to review: 1");
    expect(String(sent[0].text)).toContain("failed: 0");
  });

  it("no report configured → sent false with the reason; no mail", async () => {
    const { transport, sent } = fakeTransport();
    const r = await sendReport({ config: base, counts, transport });
    expect(r.sent).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

describe("reportBody", () => {
  it("carries the spec's counts: processed / to review / failed", () => {
    const body = reportBody("acme", counts);
    expect(body).toContain("processed: 3");
    expect(body).toContain("to review: 1");
    expect(body).toContain("failed: 0");
  });
});

// spec 001: the review reasons. The report carries WHY a document went to review, not just a count.
describe("the review and failed lists (spec 001)", () => {
  const review: ReviewDetail[] = [
    { file: "invoice-42.pdf", reason: "vendor: confidence 0.55 is below the threshold 0.8", sheetRow: 3 },
  ];
  const failed: FailedDetail[] = [{ file: "scan.pdf", error: "the file could not be read" }];

  it("R: FR-001 a document routed to review appears with its file, its reason, and a link to its Review-tab row", () => {
    const body = reportBody("acme", counts, review, failed);
    expect(body).toContain("Needs your review");
    expect(body).toContain("invoice-42.pdf");
    expect(body).toContain("vendor");
    expect(body).toContain("Review tab, row 3");
  });

  it("R: FR-002 when nothing went to review, the report has no review section at all", () => {
    const body = reportBody("acme", counts, [], []);
    expect(body).not.toContain("Needs your review");
  });

  it("R: FR-003 a document that failed appears in the failed list with its file and the error", () => {
    const body = reportBody("acme", counts, [], failed);
    expect(body).toContain("Failed");
    expect(body).toContain("scan.pdf");
    expect(body).toContain("the file could not be read");
  });

  it("R: FR-004 the counts are unchanged whether or not the lists are present", () => {
    const withLists = reportBody("acme", counts, review, failed);
    const without = reportBody("acme", counts, [], []);
    for (const line of ["processed: 3", "to review: 1", "failed: 0", "skipped (already in the sheet): 2"]) {
      expect(withLists).toContain(line);
      expect(without).toContain(line);
    }
  });

  it("R: FR-005 25 review items render 20 plus 'and 5 more in the Review tab', and the cap line carries the Review-tab link", () => {
    const many: ReviewDetail[] = Array.from({ length: 25 }, (_, i) => ({
      file: `inv-${String(i).padStart(2, "0")}.pdf`,
      reason: "vendor: confidence 0.40 is below the threshold 0.8",
      sheetRow: i + 2,
    }));
    const body = reportBody("acme", counts, many, [], {
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      reviewGid: 123456,
    });
    expect(body).toContain("inv-00.pdf");
    expect(body).toContain("inv-19.pdf");
    expect(body).not.toContain("inv-20.pdf");
    expect(body).not.toContain("inv-24.pdf");
    expect(body).toContain("and 5 more in the Review tab");
    // The cap line itself carries the Review-tab link, so the reader can jump to the full list.
    const capLine = body.split("\n").find((l) => l.includes("and 5 more"))!;
    expect(capLine).toContain("https://docs.google.com/spreadsheets/d/abc123/edit#gid=123456");
  });

  it("R: FR-006 a document already in review and still unresolved is marked 'still waiting since <date>'", () => {
    const reviewList: ReviewDetail[] = [
      { file: "old-scan.pdf", reason: "vendor: confidence 0.40 is below the threshold 0.8", sheetRow: 3 },
      { file: "new-scan.pdf", reason: "vendor: confidence 0.40 is below the threshold 0.8", sheetRow: 4 },
    ];
    const body = reportBody("acme", counts, reviewList, [], {
      stillWaiting: [{ file: "old-scan.pdf", since: "2026-12-14" }],
    });
    const oldLine = body.split("\n").find((l) => l.includes("old-scan.pdf"))!;
    const newLine = body.split("\n").find((l) => l.includes("new-scan.pdf"))!;
    expect(oldLine).toContain("still waiting since 2026-12-14");
    expect(newLine).not.toContain("still waiting");
  });

  it("R: FR-008 each review line's link is the spreadsheet URL plus #gid and range, with the row text", () => {
    const linkReview: ReviewDetail[] = [
      { file: "invoice-42.pdf", reason: "vendor: confidence 0.55 is below the threshold 0.8", sheetRow: 42 },
    ];
    const body = reportBody("acme", counts, linkReview, [], {
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit",
      reviewGid: 0,
    });
    expect(body).toContain("Review tab, row 42");
    expect(body).toContain("https://docs.google.com/spreadsheets/d/abc123/edit#gid=0&range=A42");
  });

  it("R: FR-014 a raw reason becomes plain words, and an unknown or empty reason gives 'reason not recorded'", () => {
    const mapped: ReviewDetail[] = [
      { file: "a.pdf", reason: "date: confidence 0.60 is below the threshold 0.8", sheetRow: 2 },
      { file: "b.pdf", reason: "vendor: required field is empty", sheetRow: 3 },
      { file: "c.pdf", reason: "something nobody has seen before", sheetRow: 4 },
      { file: "d.pdf", reason: "", sheetRow: 5 },
    ];
    const body = reportBody("acme", counts, mapped, []);
    expect(body).toContain("invoice date unclear");
    expect(body).toContain("vendor missing");
    expect(body).toContain("reason not recorded");
    // The raw decimals must not leak into the email.
    expect(body).not.toContain("0.60");
    expect(body).not.toContain("0.8");
  });

  it("R: FR-009 an empty or missing review reason shows 'reason not recorded', never a blank", () => {
    const blank: ReviewDetail[] = [
      { file: "a.pdf", reason: "", sheetRow: 2 },
      { file: "b.pdf", reason: "   ", sheetRow: 3 },
    ];
    const body = reportBody("acme", counts, blank, []);
    expect(body).toContain("a.pdf: reason not recorded");
    expect(body).toContain("b.pdf: reason not recorded");
  });

  it("R: FR-010 a very long file name is truncated in the middle, keeping the head, the tail, and the extension", () => {
    const longName = "quarterly-expense-report-for-the-entire-finance-department-final.pdf";
    const review: ReviewDetail[] = [{ file: longName, reason: "vendor: required field is empty", sheetRow: 2 }];
    const body = reportBody("acme", counts, review, []);
    // The head of the name survives (the first characters are kept).
    expect(body).toContain("quarterly-expense");
    // The tail of the name and the extension survive (the last characters are kept).
    expect(body).toContain("department-final.pdf");
    // Only the middle is replaced by "...".
    expect(body).toContain("...");
    expect(body).not.toContain(longName); // the full name is not shown verbatim
  });

  it("R: FR-011 a document that both failed and went to review is listed once, under Failed", () => {
    const both: ReviewDetail[] = [{ file: "dual.pdf", reason: "vendor: required field is empty", sheetRow: 2 }];
    const failedBoth: FailedDetail[] = [{ file: "dual.pdf", error: "the sheet is down" }];
    const body = reportBody("acme", counts, both, failedBoth);
    const reviewSection = body.split("Failed:")[0];
    expect(reviewSection).not.toContain("dual.pdf"); // not in the review list
    expect(body.split("Failed:")[1]).toContain("dual.pdf"); // listed under Failed
  });

  it("R: FR-012 a Review row deleted before the email is built shows the document by name only, with no link", () => {
    const deleted: ReviewDetail[] = [
      { file: "gone.pdf", reason: "vendor: required field is empty", sheetRow: 7, rowDeleted: true },
    ];
    const body = reportBody("acme", counts, deleted, [], {
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc/edit",
      reviewGid: 0,
    });
    expect(body).toContain("gone.pdf");
    expect(body).not.toContain("Review tab, row 7");
    expect(body).not.toContain("#gid=");
  });

  it("R: FR-013 the report carries no decimals, percentages, amounts, or personal data", () => {
    const pii: ReviewDetail[] = [
      { file: "invoice-42.pdf", reason: "date: confidence 0.60 is below the threshold 0.8", sheetRow: 2 },
      { file: "scan.pdf", reason: "vendor: required field is empty", sheetRow: 3 },
    ];
    const failedPii: FailedDetail[] = [{ file: "broken.pdf", error: "the file could not be read" }];
    const body = reportBody("acme", { processed: 3, toReview: 2, failed: 1, skipped: 0 }, pii, failedPii, {
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/abc/edit",
      reviewGid: 0,
    });
    // The data lines (the review + failed lists) carry no decimals, percentages, or amounts.
    const dataLines = body.split("\n").filter((l) => l.trim().startsWith("-"));
    expect(dataLines.length).toBeGreaterThan(0);
    for (const line of dataLines) {
      expect(line).not.toMatch(/\d+\.\d+/); // no decimals (the confidence scores are gone)
      expect(line).not.toContain("%"); // no percentages
      expect(line).not.toMatch(/[$€£]/); // no currency amounts
    }
    // The only document-specific content is the file name and the plain-word reason.
    expect(body).toContain("invoice-42.pdf");
    expect(body).toContain("invoice date unclear");
  });
});
