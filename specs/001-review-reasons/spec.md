---
paths:
  - src/report.ts
  - src/sheet.ts
  - src/run.ts
---

# The document-extractor daily report should carry the review reasons.

Status: APPROVED
APPROVED: Kira-prime (product owner) 2026-12-15
Type: build

## Requirements
- **FR-001**: When the daily run finishes, the report shall include a "Needs your review" list with one line per document routed to review: the file name, the reason in plain words, and a link to its row in the Review tab.
- **FR-002**: When no document was routed to review, the report shall omit the "Needs your review" list.
- **FR-003**: When a document fails to extract or write, the report shall count it as failed and list it in the failed list with the error in plain words.
- **FR-004**: When the report is built, the existing counts (processed, to review, failed, skipped) shall be unchanged.
- **FR-005**: When more than 20 documents are routed to review, the report shall show the first 20 followed by "and N more in the Review tab" with the link.
- **FR-006**: While a document is already in review and still unresolved, when the report is built, the report shall mark it "still waiting since <date>".
- **FR-007**: The Review tab shall carry a "Resolved" checkbox column, where blank means unresolved and a row that was moved or deleted counts as resolved.
- **FR-008**: Each review line's link shall be the spreadsheet URL plus #gid=<Review tab gid>&range=A<row>, with the link text "Review tab, row <row>".
- **FR-009**: When a review reason is empty or missing, the report shall show "reason not recorded" rather than a blank.
- **FR-010**: When a file name is very long, the report shall truncate it in the middle while keeping the extension.
- **FR-011**: When a document both failed and went to review, the report shall list it once, under Failed.
- **FR-012**: When a Review row is deleted before the email is built, the report shall show the document by name only, with no link.
- **FR-013**: The report shall contain no decimals, percentages, document contents, amounts, or personal data beyond the file name and the plain-word reason.
- **FR-014**: The report shall turn each raw reason into plain words (field + problem, e.g. "invoice date unclear"); an unknown reason shall give "reason not recorded".
- **FR-015**: When a commit carries no valid Task trailer and every file it changes is documentation (extension .md, .adoc, .txt or .rst) outside every spec's declared paths, the trace check shall flag the commit for a human decision instead of failing it. (Ported from spec-driven-delivery's documentation-only rule; Kira-prime, 2026-12-15.)

## Behavior
When the daily run finishes, the business owner (or whoever the report goes to) gets the usual email. Below the counts, it now has a "Needs your review" list with one line per document routed to review: the file name, then the reason in plain words (e.g. "invoice date unclear", "total missing"), then a link to its row in the Review tab. If nothing went to review, the list doesn't appear. Failed documents get their own short list with the error in plain words. The counts stay exactly as they are.

## Goal
The owner can act from the email alone. Today a count of "3 to review" forces them to open the sheet, find the rows and work out why. The goal is that they know what's wrong and which file it is before they open anything, so review takes a minute and doesn't get put off. That also builds trust: they can see the system flagged real problems, not noise.

## Who it is for
Whoever is on the report's recipient list, often a bookkeeper rather than the owner. Same email for everyone; no per-role versions in this feature. The recipient list stays configured as it is today.

## Full scope
Two more for the final version. (1) A long-list cap: show the first 20 review items, then "and N more in the Review tab" with the link, so the email never becomes a wall. (2) Repeat flags: if the same file was already in review yesterday and is still unresolved, mark it "still waiting since <date>". Nothing else. No numbers or confidence scores in the email; reasons in words only.

## Definition of working
Run the extractor's daily run end to end on the sample set (one clean invoice plus the unclear scan), with the email going to a capture (a file or mock SMTP, not a real send). Read the captured email. It must show the unchanged counts, a "Needs your review" line naming the unclear scan with its reason in words and a working Review-tab link, and no decimals or percentages anywhere. The OFF state: a run with only the clean invoice produces an email with NO review section. Plus a test that 25 review items render 20 plus "and 5 more".

## Constraints
Must: stay in the extractor's existing stack and email path, adding no new service, dependency or paid API. Must: reuse the reasons extract.ts already produces; don't re-run any model. Must not: put document contents, amounts or personal data in the email beyond the file name and the plain-word reason, since email is less safe than the sheet. Must not: break or reorder the existing counts. Performance: building the email adds no noticeable time to the run. Links point at the Review tab row, never a public URL.

## Out of scope
Out of scope: per-role versions, HTML redesign of the email, resolving items from the email (no buttons), changing how documents are routed to review, and translations. Edge cases we HANDLE: a reason that's empty or missing (show "reason not recorded", never a blank); very long file names (truncate in the middle, keep the extension); a document that failed AND went to review (list it once, under Failed); a Review row deleted before the email is built (no link, name only). PUNT: multi-day digests and email preferences.

## Surfaces and dependencies
report.ts (the email), sheet.ts (the Review tab), state.ts (idempotency), and the mail capture for the proof. The Review tab is the single source of truth — no second record in state. It gains a "Resolved" checkbox column (blank = unresolved; a row moved or deleted counts as resolved). "Still waiting since" uses the row's processed_at date. sheet.ts's appendRows already returns the 1-based row number, so the row link is available. For the proof: the injectable mail transport becomes the mail capture (file or mock SMTP, not a real send).

## Build components
Implementation view (from reading the document-extractor code):

- run.ts (runClient): currently returns only RunCounts. Extend it to collect per-document details during the run — for each review-routed doc: {file, reason, sheetRow}; for each failed doc: {file, error} — and pass them to sendReport alongside the counts.

- report.ts (sendReport / reportBody): currently emits counts only. Add the "Needs your review" list (file name, plain-word reason, Review-tab row link) and the failed list. Apply the 20-item cap + "and N more in the Review tab", the repeat flag ("still waiting since <date>"), and the edge cases: empty/missing reason → "reason not recorded"; very long file names truncated mid-string keeping the extension; a doc that failed AND went to review listed once under Failed; a Review row deleted before the email builds → name only, no link.

- sheet.ts: appendRows already returns the 1-based row number (Promise<number[]>), and writeRow returns {tab, row} — so the row number is available; surface it to the caller. Add reading the Review tab for still-unresolved rows and the new "Resolved" checkbox column (blank = unresolved; a row moved or deleted counts as resolved). "Still waiting since" uses the row's processed_at date.

- state.ts: unchanged. The sheet is the single source of truth, so no second record of review-entry is kept in state.

- Proof / mail capture: sendReport already accepts an injectable transport (o.transport), which is what report.test.ts uses (fakeTransport). That injectable transport becomes the mail capture (file or mock SMTP, not a real send) for the end-to-end definition-of-working test.

- Review-tab link (resolved): a real Google Sheets URL straight to the row — the spreadsheets URL + #gid=<Review tab gid>&range=A<row>. It opens only for people with sheet access, so it is not public, which is fine. Link text shown: "Review tab, row 42".

## Open questions
- None — every core question is answered.