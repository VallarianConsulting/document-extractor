# document-extractor

Invoice and document data extraction: PDFs, photos, scans — and email attachments via IMAP —
in; structured rows in a Google Sheet out. Low-confidence rows never guess their way into the
main tab: they land in a **Review** tab with the reason named. Re-running the same document
never creates a duplicate row.

**Hire us:** [Document Extractor on Upwork](https://www.upwork.com/services/product/2132882263760021116)

## What it does

- **Sources**: a client folder (every document listed, hashed, queued) and/or an IMAP inbox
  (attachments of unseen messages). One YAML config file per client — no code edits.
- **Extraction**: one call per document — Vercel AI SDK `generateObject` over OpenRouter
  (vision models read PDFs and images). Fields are the client's own: name, type, required,
  an example value and a one-line hint of what the field means *to them* ("vendor" is the
  issuing company on one client, the paying party on another — the model is told, not left
  to guess).
- **Confidence gate**: a row reaches the main tab only when every required field clears the
  configured threshold; optional fields below threshold are left blank, not filled in.
  A vendor/buyer cross-check catches the dangerous case — a confident extraction of the
  WRONG vendor — and routes it to Review.
- **Off-state, fail-closed**: a blank or garbage document lands in Review with the failure
  named. Nothing is ever invented to fill a page.
- **Idempotent**: documents are content-hashed; a second pass over the same file is a no-op.
- **Daily report**: processed / to-review / failed, emailed to the client's own address over
  their own SMTP. Secrets never live in the config file: the IMAP password is an environment
  variable *name*, the Google service-account key a file *path* the client provides.

## Setup

1. **Prereqs**: Node ≥ 22, an OpenRouter API key, a Google Sheet + service account with
   access to it, optionally an IMAP inbox and SMTP credentials for the daily report.
2. `npm ci`
3. Write the client's config YAML: source (folder path or IMAP host), fields, sheet id,
   confidence threshold, report address. See `src/config.ts` for the full schema — it is
   zod-validated, and a bad config fails at load, not mid-run.
4. Export `OPENROUTER_API_KEY` (plus `SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS` if the daily
   report is on).
5. `npx tsx src/cli.ts <config.yaml>` — one pass over the source, then the report. The
   daily cron runs exactly this command; state lives under `data/` (gitignored).

## Prove it works

- `npm test` — the offline suite: config validation, idempotency, the off-state (blank and
  garbage PDFs must route to Review, never fabricate), the Sheet write and its routing, the
  run loop, the report, the IMAP source, and the vendor/buyer cross-check.
- `npx tsx scripts/accuracy.ts` — the live accuracy run: every document in `test-set/`
  through the real model, scoring routing and every field against `test-set/truth.json`
  and writing `test-set/accuracy-report.md`.

## Measured results

Live accuracy run (claude-haiku-5.5 via OpenRouter, 2026-12-07), 43 documents:

- **Routing: 38/43 (88%)** — every misroute a review-routed document, never a fabricated row.
- **Fields matching truth: 283/289 (98%)** — vendor, invoice number, date, currency, total
  and due date all at **100%**; subtotal 89% and tax 94% sit below the ≥95% per-field bar
  and are reported as failures, not rounded away.
- The test set (`test-set/`) is public sample corpora only — ZUGFeRD/EN16931 (Apache-2.0,
  all parties fictitious), SAP samples (Apache-2.0), Microsoft Contoso (MIT), Mindee demo
  documents (MIT) — plus synthetic PDFs, phone photos, scans and the off-state pair.
  Provenance and licences: `test-set/real/MANIFEST.md`. No client documents, ever.
- Offline suite: **51/51 green** (Node 24, vitest 5, run 2026-12-08 on a clean install).

## Layout

```
src/      config.ts folder.ts imap.ts extract.ts sheet.ts run.ts report.ts state.ts cli.ts
scripts/  generate-test-set.ts accuracy.ts add-real-truth.py derive-real-truth.py live-sheet-run.ts
test/     the offline suite (8 files)
test-set/ the accuracy corpus + truth.json + the generated accuracy report
```

---

© Vallarian. All rights reserved.