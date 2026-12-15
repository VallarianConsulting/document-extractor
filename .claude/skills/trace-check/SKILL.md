---
name: trace-check
description: Use before opening or updating a PR, and whenever the trace gate is red, to run the traceability check locally. Runs the trace collector over the branch, reads its derived report and failure classes, and says what to fix for each. Never writes the approval marker.
---

# Trace check

Runs the same check CI runs, so a red gate is found before the push. The check itself lives in
`src/trace/check.mjs` and `scripts/trace/collect.mjs`; this skill runs it and interprets it.

## Run it

```
node scripts/trace/collect.mjs --base origin/main --head HEAD
```

Exit 0: the chain holds. Exit 1: it prints `TRACE CHECK FAILED` with one `[class] message` line per
failure. The report above it is derived from the repo by grepping ids (never hand-typed): for each
`FR-###` it shows the tasks, the commits and whether a test carries the tag.

The chain: `FR-###` in an approved spec, to `T-###` on a line of tasks.md, to a `Task: T-###` trailer
on a commit, to a test with a comment line `R: FR-###`.

## Failure classes

| Class | Meaning | Fix |
|---|---|---|
| `unapproved-spec` | The spec has no APPROVED marker line | Ask a human to write `Status: APPROVED`. Never write the marker yourself. |
| `open-clarification` | An open `[NEEDS CLARIFICATION]` marker remains | Get the question answered, edit the spec, remove the marker. |
| `open-decision` | An entry in open-decisions.md is open | Get the decision made by its owner, then record it as decided. |
| `commit-without-task` | A commit has no `Task: T-###` trailer | Reword the commit so its last line is `Task: T-###` for the task it serves. |
| `commit-task-unknown` | The trailer names a task no tasks.md lists | Fix the trailer, or add the task (with its FR) to tasks.md. |
| `task-without-requirement` | A task line carries no `FR-###` | Put the FR id(s) on the task's own line, `- [ ] T-001 (FR-001) text`. |
| `requirement-without-test` | An FR has no test tagged with it | Write the test first and tag it with a comment line `R: FR-###`. |
| `orphan-test` | A test is tagged to an FR no spec defines | Fix the tag, or add the requirement to the spec (a human approves spec changes). |

## Flags are questions, not failures

`AREA FLAGS` means the PR touched files inside a spec's declared `paths:` area without touching that
spec. It does not fail. Decide whether the spec should change; if so, change it and have it approved.

Do not make the check pass by loosening it, skipping a test, or editing the tag to fit: fix the
cause the class names.
