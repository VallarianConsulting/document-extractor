# Tasks — 001 review reasons

## Plan

Implement the review reasons in the daily report across three files, in the
order the tasks list them: run.ts collects the per-document details during the
run, report.ts renders the review and failed lists (with the cap, the repeat
flags, the row link, the reason mapping, and the edge cases), and sheet.ts adds
the Resolved column and surfaces the row numbers. Each task is one commit
carrying a Task trailer; every requirement gets a test tagged with its
requirement id. The end-to-end proof runs the daily run on the sample set with
the email captured through the injectable transport, per the spec's definition
of working.

## Tasks

Each task line carries the requirement ids it implements, so the trace gate can
map a task to its requirements, the commits that carry them, and the tests.

- **T-001**: The review and failed lists — report.ts renders the "Needs your review" list (file name, plain-word reason, Review-tab row link) and the failed list; run.ts collects the per-document details during the run; the counts stay unchanged; the review list is hidden when nothing went to review. (FR-001, FR-002, FR-003, FR-004)
- **T-002**: The long-list cap and repeat flags — report.ts shows the first 20 review items then "and N more in the Review tab", and marks a still-unresolved repeat "still waiting since <date>". (FR-005, FR-006)
- **T-003**: The row link and the reason mapping — report.ts formats the Review-tab row link (the spreadsheets URL plus #gid and range, link text "Review tab, row N") and turns each raw extract reason into plain words, an unknown reason giving "reason not recorded". (FR-008, FR-014)
- **T-004**: The edge cases — report.ts handles an empty or missing reason ("reason not recorded"), very long file names (truncate mid-string keeping the extension), a document that failed AND went to review (listed once, under Failed), and a Review row deleted before the email is built (name only, no link). (FR-009, FR-010, FR-011, FR-012)
- **T-005**: No numbers or personal data — the report carries no decimals, percentages, document contents, amounts, or personal data beyond the file name and the plain-word reason. (FR-013)
- **T-006**: The Resolved column — sheet.ts adds the "Resolved" checkbox column (blank means unresolved; a row moved or deleted counts as resolved) and surfaces the row numbers and reads still-unresolved rows. (FR-007)
- **T-007**: The end-to-end proof — the daily run on the sample set (one clean invoice plus the unclear scan) with the email captured through the injectable transport; the captured email shows the unchanged counts, a review line naming the unclear scan with its reason in words and a working Review-tab link, and no decimals or percentages; the OFF state (only the clean invoice) has no review section. (FR-001, FR-002, FR-004, FR-005, FR-008, FR-013, FR-014)
- **T-008**: The docs-only downgrade — collect.mjs attaches each commit's changed paths; check.mjs flags (not fails) a trailer-less commit whose every changed file is documentation outside every spec's declared paths; the CI comment step renders docs flags separately. Ported from spec-driven-delivery's documentation-only rule implementation. (FR-015)