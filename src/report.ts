// the daily report: processed / to review / failed, by email to the owner.
// Product design: the client's OWN SMTP, in their config, password by
// env-var name — never in the file. Our test run uses the test relay that lives in docx.env on
// the backend (SMTP_HOST/PORT/USER/PASS + REPORT_TEST_TO); that fallback is the documented test
// path below and in the PR, not a hidden shortcut. No report configured and no test relay →
// the run finishes with a note, never a crash: a missing report must not lose the day's rows.

import nodemailer, { type Transporter } from "nodemailer";
import type { ClientConfig } from "./config.js";
import type { RunCounts } from "./run.js";

export type ReportResult = { sent: boolean; to: string | null; reason?: string };

type Resolved =
  | { transport: Transporter; to: string; from: string }
  | { reason: string };

/** Work out WHO the report goes to and THROUGH what — without sending anything, so the choice
 *  is testable and a missing credential is a named reason, not a crash at send time. */
export function resolveTransport(o: { config: ClientConfig }): Resolved {
  const { config } = o;
  if (!config.report) return { reason: "no report configured" };

  if (config.report.smtp) {
    // The product path: the client's SMTP, password by env-var name.
    const pass = process.env[config.report.smtp.passwordEnv];
    if (!pass) return { reason: `${config.report.smtp.passwordEnv} is not set` };
    return {
      transport: nodemailer.createTransport({
        host: config.report.smtp.host,
        port: config.report.smtp.port,
        secure: config.report.smtp.port === 465,
        auth: { user: config.report.smtp.user, pass },
      }),
      to: config.report.emailTo,
      from: config.report.from ?? config.report.smtp.user,
    };
  }

  if (process.env.SMTP_HOST) {
    // TEST PATH: docx.env carries the test relay (SMTP_HOST/PORT/USER/PASS + REPORT_TEST_TO,
    // added for the test report run). Product clients never need this.
    const port = Number(process.env.SMTP_PORT ?? 465);
    return {
      transport: nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      }),
      to: process.env.REPORT_TEST_TO ?? config.report.emailTo,
      from: config.report.from ?? process.env.SMTP_USER ?? "doc-extractor",
    };
  }

  return { reason: "no SMTP configured — set report.smtp in the client config" };
}

export async function sendReport(o: {
  config: ClientConfig;
  counts: RunCounts;
  /** Injectable so tests never open a socket; defaults to the resolved SMTP transport. */
  transport?: Transporter;
  /** Overrides the resolved recipient (tests). */
  to?: string;
  /** Overrides the resolved sender (tests). */
  from?: string;
}): Promise<ReportResult> {
  const { config, counts } = o;
  if (!config.report) return { sent: false, to: null, reason: "no report configured" };

  // An injected transport (tests, or a caller that already resolved one) is used as-is; the
  // config still decides the recipient.
  const resolved = o.transport ? null : resolveTransport({ config });
  if (resolved && "reason" in resolved) return { sent: false, to: null, reason: resolved.reason };

  const transport = o.transport ?? (resolved as { transport: Transporter }).transport;
  const to = o.to ?? (resolved ? (resolved as { to: string }).to : config.report.emailTo);
  const from = o.from ?? (resolved ? (resolved as { from: string }).from : config.report.from ?? "doc-extractor");
  await transport.sendMail({
    from,
    to,
    subject: `doc-extractor — ${config.client} — ${new Date().toISOString().slice(0, 10)}`,
    text: reportBody(config.client, counts),
  });
  return { sent: true, to: String(to) };
}

export function reportBody(client: string, c: RunCounts): string {
  return (
    `doc-extractor daily report — ${client}\n` +
    `${new Date().toISOString()}\n\n` +
    `processed: ${c.processed}\n` +
    `to review: ${c.toReview}\n` +
    `failed: ${c.failed}\n` +
    `skipped (already in the sheet): ${c.skipped}\n`
  );
}
