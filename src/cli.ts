// the entry point: tsx src/cli.ts <config.yaml>
// One pass over the client's source (folder or IMAP), then the daily report if one is configured.
// The daily cron runs exactly this; the state file lives under data/ (gitignored) unless
// DOCX_STATE points elsewhere.

import { loadConfig } from "./config.js";
import { runClient, type ReviewDetail, type FailedDetail } from "./run.js";
import { listFolder } from "./folder.js";
import { realImapClient, imapDocs, type ImapClient } from "./imap.js";
import { sendReport } from "./report.js";
import type { DocFile } from "./folder.js";

async function main(): Promise<void> {
  const configPath = process.argv[2];
  if (!configPath) {
    console.error("usage: tsx src/cli.ts <config.yaml>");
    process.exit(2);
  }
  const config = loadConfig(configPath);
  const statePath = process.env.DOCX_STATE ?? `data/state-${config.client}.json`;

  let listDocs: () => Promise<DocFile[]>;
  let imap: ImapClient | undefined;
  const src = config.source; // captured so the narrowing survives into the closures below
  if (src.kind === "folder") {
    listDocs = () => listFolder(src);
  } else {
    imap = realImapClient(src);
    await imap.connect();
    listDocs = () => imapDocs(imap as ImapClient, src);
  }

  try {
    const details = { review: [] as ReviewDetail[], failed: [] as FailedDetail[] };
    const counts = await runClient({ config, statePath, listDocs, details });
    console.log(JSON.stringify(counts));
    const report = await sendReport({ config, counts, review: details.review, failed: details.failed });
    if (!report.sent && report.reason) console.error(`report: ${report.reason}`);
  } finally {
    await imap?.close();
  }
}

main().catch((e) => {
  console.error(String((e as Error)?.message ?? e));
  process.exit(1);
});
