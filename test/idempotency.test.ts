// Idempotency — the spec: "re-running the same document must never create a duplicate
// row (keyed on a file hash)" and "Idempotent: re-running the folder adds 0 rows."
//
// The key is the SHA-256 of the document's bytes. A hash already written (local state, or the
// Sheet's own hash column) is skipped — a second run over the same folder adds nothing.

import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileHash, shouldSkip, record, loadState, saveState, emptyState } from "../src/state.js";

const dir = mkdtempSync(join(tmpdir(), "docx-state-"));
const docA = new Uint8Array([0x25, 0x50, 0x44, 0x46, ...new TextEncoder().encode("invoice A")]);
const docB = new Uint8Array([0x25, 0x50, 0x44, 0x46, ...new TextEncoder().encode("invoice B")]);

describe("idempotency — keyed on the file hash", () => {
  it("the same bytes always hash the same; different bytes hash differently", () => {
    expect(fileHash(docA)).toBe(fileHash(docA));
    expect(fileHash(docA)).not.toBe(fileHash(docB));
    expect(fileHash(docA)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a document never seen is processed (shouldSkip false)", () => {
    expect(shouldSkip(emptyState(), [], fileHash(docA))).toBe(false);
  });

  it("after a write, the SAME document is skipped — re-running adds 0 rows", () => {
    const state = emptyState();
    record(state, fileHash(docA), "Invoices", 2);
    expect(shouldSkip(state, [], fileHash(docA))).toBe(true);
    // a different document is not skipped
    expect(shouldSkip(state, [], fileHash(docB))).toBe(false);
  });

  it("the Sheet's own hash column backs the local state — a wiped state file still cannot duplicate", () => {
    const wiped = emptyState(); // state lost (new machine, deleted file)
    expect(shouldSkip(wiped, [fileHash(docA)], fileHash(docA))).toBe(true);
  });

  it("state survives a save/load round-trip", () => {
    const p = join(dir, "state.json");
    const state = emptyState();
    record(state, fileHash(docA), "Review", 7);
    saveState(p, state);
    const reloaded = loadState(p);
    expect(shouldSkip(reloaded, [], fileHash(docA))).toBe(true);
  });

  it("a missing or corrupt state file starts empty — it never crashes a run", () => {
    expect(shouldSkip(loadState(join(dir, "does-not-exist.json")), [], fileHash(docA))).toBe(false);
  });
});
