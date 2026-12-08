// the IMAP source: unseen messages' attachments become documents. The spec's stack
// says imapflow; the model (claude-haiku-5.5 via OpenRouter) reads PDFs AND images directly, so
// PDF and image attachments flow through the same pipeline as folder documents. An attachment
// the pipeline cannot read (a .docx, say) is SKIPPED, not guessed — noted in the PR, not hidden.
//
// The IMAP client is INJECTABLE (ImapClient): unit tests run against a fake; the real wiring is
// type-checked against imapflow 2.x and exercised by a client's live inbox (there is no test
// inbox here — same honesty note as the live Sheet run).

import { ImapFlow } from "imapflow";
import type { Readable } from "node:stream";
import type { DocFile } from "./folder.js";
import { fileHash } from "./state.js";

export type ImapSource = { host: string; port: number; user: string; passwordEnv: string; mailBox: string };

export interface ImapClient {
  connect(): Promise<void>;
  /** UIDs of the messages the mailbox has not seen yet. */
  unseenUids(): Promise<number[]>;
  /** The readable attachments (PDFs and images) of one message, as bytes. */
  attachments(uid: number): Promise<{ filename: string; bytes: Uint8Array; mediaType: string }[]>;
  markSeen(uid: number): Promise<void>;
  close(): Promise<void>;
}

/** What the pipeline can read: PDFs and images — the model takes both directly. Everything else
 *  (docx, xlsx, zip…) is skipped: a skipped attachment is honest, a guessed row is not. */
function mediaTypeFor(contentType: string): string | null {
  const t = (contentType ?? "").toLowerCase().split(";")[0].trim();
  if (t === "application/pdf" || t.startsWith("image/")) return t;
  return null;
}

/** A structural view of imapflow's MessageStructureObject — the package does not export the
 *  type from its root, and a structural type keeps this file honest without importing internals. */
type StructureNode = {
  part?: string;
  type?: string;
  disposition?: string;
  filename?: string;
  childNodes?: StructureNode[];
};

export function realImapClient(source: ImapSource): ImapClient {
  const password = process.env[source.passwordEnv];
  if (!password) {
    throw new Error(`${source.passwordEnv} is not set — the IMAP password is an environment variable, never the config file`);
  }
  const flow = new ImapFlow({
    host: source.host,
    port: source.port,
    secure: source.port === 993,
    auth: { user: source.user, pass: password },
    logger: false,
  });

  return {
    async connect() {
      await flow.connect();
      await flow.mailboxOpen(source.mailBox);
    },
    async unseenUids() {
      const uids = await flow.search({ seen: false });
      // imapflow's search answers with the UIDs, or false/undefined when the server refuses —
      // both mean "nothing to do this pass", never a crash.
      return Array.isArray(uids) ? uids : [];
    },
    async attachments(uid) {
      const status = await flow.fetchOne(String(uid), { uid: true, bodyStructure: true });
      const structure = status === false ? undefined : (status as { bodyStructure?: StructureNode }).bodyStructure;
      if (!structure) return [];

      const parts: { part: string; contentType: string; filename: string }[] = [];
      const walk = (node: StructureNode): void => {
        const ct = node.type ?? "";
        const isAttachment = node.disposition === "attachment" || (!!node.filename && ct !== "multipart");
        if (isAttachment && node.part) parts.push({ part: node.part, contentType: ct, filename: node.filename ?? "attachment" });
        for (const child of node.childNodes ?? []) walk(child);
      };
      walk(structure);

      const out: { filename: string; bytes: Uint8Array; mediaType: string }[] = [];
      for (const p of parts) {
        const mediaType = mediaTypeFor(p.contentType);
        if (!mediaType) continue; // not readable by the pipeline — skipped, not guessed
        const dl = await flow.download(String(uid), p.part, { uid: true });
        if (!dl || !("content" in dl) || !dl.content) continue; // DownloadNotFound — nothing to take
        out.push({ filename: p.filename, bytes: await toBytes(dl.content), mediaType });
      }
      return out;
    },
    async markSeen(uid) {
      await flow.messageFlagsAdd([uid], ["\\Seen"], { uid: true });
    },
    async close() {
      await flow.logout();
    },
  };
}

async function toBytes(stream: Readable): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
}

/** Build the document list for one IMAP pass: every unread message's readable attachments,
 *  then mark the message seen (handled — even when its row went to Review). */
export async function imapDocs(client: ImapClient, source: ImapSource): Promise<DocFile[]> {
  const uids = await client.unseenUids();
  const docs: DocFile[] = [];
  for (const uid of uids) {
    const atts = await client.attachments(uid);
    for (const a of atts) {
      docs.push({
        path: `imap://${source.host}/${source.mailBox}/${uid}/${a.filename}`,
        bytes: a.bytes,
        hash: fileHash(a.bytes),
        sourceLink: `imap://${source.host}/${source.mailBox}/${uid}/${encodeURIComponent(a.filename)}`,
        mediaType: a.mediaType,
      });
    }
    await client.markSeen(uid);
  }
  return docs;
}
