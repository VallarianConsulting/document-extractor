// the folder source: every document in a client's folder, read, hashed, and queued.
// One unreadable file is flagged (the run counts it as failed) — it never kills the listing, and
// it never becomes a confident row: an empty byte array is a garbage document like any other.

import { readdir, readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { fileHash } from "./state.js";

export type DocFile = {
  path: string;
  bytes: Uint8Array;
  /** SHA-256 of the bytes — the idempotency key. "" for an unreadable file. */
  hash: string;
  /** The source link stored in every row (the spec: ALWAYS store the source link). */
  sourceLink: string;
  /** What the model should treat these bytes as — application/pdf or an image type. The model
   *  (claude-haiku-5.5) reads PDFs AND images directly, so phone photos and scans flow through
   *  the same pipeline as folder PDFs. */
  mediaType: string;
  /** Set when the file could not be read at all — the run counts it as failed, not as a document. */
  unreadable?: boolean;
};

/** Extension -> media type. Anything unknown falls back to application/pdf (the common case). */
const MEDIA_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export type FolderSource = { path: string; extensions: string[] };

/** List a folder's documents in a deterministic order (path-sorted, so a re-run sees the same
 *  sequence and the report is reproducible). */
export async function listFolder(o: FolderSource): Promise<DocFile[]> {
  const entries = await readdir(o.path, { withFileTypes: true });
  const wanted = new Set(o.extensions.map((e) => e.toLowerCase()));
  const docs: DocFile[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!wanted.has(extname(e.name).toLowerCase())) continue;
    const path = join(o.path, e.name);
    const mediaType = MEDIA_BY_EXT[extname(e.name).toLowerCase()] ?? "application/pdf";
    let bytes: Uint8Array;
    try {
      bytes = await readFile(path);
    } catch {
      docs.push({ path, bytes: new Uint8Array(0), hash: "", sourceLink: `file://${path}`, mediaType, unreadable: true });
      continue;
    }
    docs.push({ path, bytes, hash: fileHash(bytes), sourceLink: `file://${path}`, mediaType });
  }
  return docs.sort((a, b) => a.path.localeCompare(b.path));
}
