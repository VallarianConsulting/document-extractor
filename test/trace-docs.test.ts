// R: FR-015
// The docs-only downgrade: a trailer-less commit whose every changed file is
// documentation (.md .adoc .txt .rst) OUTSIDE every spec's declared paths is
// FLAGGED for a human decision, not failed. Ported from spec-driven-delivery's
// FR-016 (Kira-prime, 2026-12-15). The red for this test is document-extractor
// PR #3's own gate failure, run 49622757554:
//   [commit-without-task] Commit 788c5f6 has no "Task: T-###" trailer.
// That commit touched only README.md and had nowhere to land.

import { describe, it, expect } from "vitest";
// @ts-expect-error — the checker is plain .mjs (the CI collector imports it the same way)
import { checkTraceability } from "../src/trace/check.mjs";

const specText = `---
paths:
  - src/
---

# Fixture spec

Status: APPROVED
APPROVED: Kira-prime (product owner) 2026-12-15

## Requirements
- **FR-900**: the fixture requirement, so the fixture chain is complete.
`;
const tasksText = `- **T-900**: the fixture task. (FR-900)\n`;

const base = {
  specs: [
    {
      name: "specs/900/spec.md",
      specFile: "specs/900/spec.md",
      specText,
      tasksText,
      decisionsText: "",
    },
  ],
  testTags: ["FR-900"],
  changedFiles: [] as string[],
};

const commit = (sha: string, files: string[], taskTrailer: string | null = null) => ({
  sha,
  taskTrailer,
  files,
});

describe("FR-015 — docs-only commits are flagged, not failed", () => {
  it("a trailer-less commit touching only docs outside every area is flagged, not failed", () => {
    const r = checkTraceability({
      ...base,
      commits: [commit("a1", ["README.md", "docs/notes.md"])],
      changedFiles: ["README.md", "docs/notes.md"],
    });
    expect(r.failures.filter((f) => f.rule === "commit-without-task")).toHaveLength(0);
    expect(r.ok).toBe(true);
    expect(r.flags.some((f) => f.kind === "docs" && f.commit === "a1")).toBe(true);
  });

  it("a trailer-less commit touching code still fails", () => {
    const r = checkTraceability({
      ...base,
      commits: [commit("b2", ["README.md", "src/report.ts"])],
      changedFiles: ["README.md", "src/report.ts"],
    });
    expect(r.failures.some((f) => f.rule === "commit-without-task")).toBe(true);
    expect(r.ok).toBe(false);
  });

  it("a documentation file INSIDE a spec area is not documentation-only", () => {
    // src/ is the fixture's declared area: src/README.md is documentation by
    // extension but inside the area, so the downgrade does not swallow it.
    const r = checkTraceability({
      ...base,
      commits: [commit("c3", ["src/README.md"])],
      changedFiles: ["src/README.md"],
    });
    expect(r.failures.some((f) => f.rule === "commit-without-task")).toBe(true);
    expect(r.flags.some((f) => f.kind === "docs")).toBe(false);
  });

  it("the extension list is .md .adoc .txt .rst — nothing else", () => {
    const r = checkTraceability({
      ...base,
      commits: [commit("d4", ["README.adoc", "NOTES.txt", "guide.rst", "README.md"])],
      changedFiles: ["README.adoc", "NOTES.txt", "guide.rst", "README.md"],
    });
    expect(r.failures).toHaveLength(0);
    expect(r.flags.some((f) => f.kind === "docs" && f.commit === "d4")).toBe(true);

    const r2 = checkTraceability({
      ...base,
      commits: [commit("e5", ["README.md", "scripts/notes.js"])],
      changedFiles: ["README.md", "scripts/notes.js"],
    });
    expect(r2.failures.some((f) => f.rule === "commit-without-task")).toBe(true);
  });

  it("a commit with a valid trailer is unaffected by the downgrade", () => {
    const r = checkTraceability({
      ...base,
      commits: [commit("f6", ["README.md"], "T-900")],
      changedFiles: ["README.md"],
    });
    expect(r.failures).toHaveLength(0);
    expect(r.flags.some((f) => f.kind === "docs")).toBe(false);
  });
});
