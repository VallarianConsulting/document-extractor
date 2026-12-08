// Idempotency — the spec: "Re-running the same document must never create a duplicate
// row (keyed on a file hash)." The key is the SHA-256 of the document's BYTES, so the same file
// renamed, moved, or re-downloaded from the inbox is still the same document. Two layers: a
// local state file (fast, per-machine) and the Sheet's own hash column (the source of truth the
// state file can never contradict — a wiped state file still cannot duplicate a row).

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

export type RunState = {
  /** sha256 hex -> where the row went (tab + 1-based row number in the Sheet). */
  written: Record<string, { writtenAt: string; tab: string; row: number }>;
};

export function emptyState(): RunState {
  return { written: {} };
}

/** SHA-256 of the document's bytes — the idempotency key. */
export function fileHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** True when this document is already in the Sheet — local state OR the Sheet's hash column. */
export function shouldSkip(state: RunState, sheetHashes: readonly string[], hash: string): boolean {
  return hash in state.written || sheetHashes.includes(hash);
}

/** Remember a written row so the next run skips it. */
export function record(state: RunState, hash: string, tab: string, row: number): void {
  state.written[hash] = { writtenAt: new Date().toISOString(), tab, row };
}

/** Load the state file. Missing or corrupt starts EMPTY — a run must never die on bad local state;
 *  the Sheet's hash column is the backup that keeps it honest. */
export function loadState(path: string): RunState {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<RunState>;
    if (raw && typeof raw === "object" && raw.written && typeof raw.written === "object") {
      return { written: raw.written };
    }
    return emptyState();
  } catch {
    return emptyState();
  }
}

/** Save the state file (directory created if needed). A failed save is not fatal: the Sheet's
 *  hash column still prevents duplicates on the next run. */
export function saveState(path: string, state: RunState): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(state, null, 2), "utf8");
  } catch {
    // best-effort — the Sheet column is the source of truth
  }
}
