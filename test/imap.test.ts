// the IMAP pass: unseen messages' attachments become documents with the right
// source link, hash, and media type; every message is marked seen once handled. The IMAP client
// is injected — no server here (the real wiring is type-checked against imapflow 2.x and lives
// in src/imap.ts; a client's live inbox is where it is proven, noted in the PR).

import { describe, it, expect } from "vitest";
import { imapDocs, type ImapClient } from "../src/imap.js";
import { fileHash } from "../src/state.js";

const source = { host: "imap.client.example", port: 993, user: "x@client.example", passwordEnv: "X_PW", mailBox: "INBOX" };

type Msg = { uid: number; atts: { filename: string; bytes: Uint8Array; mediaType: string }[] };

function fakeClient(msgs: Msg[]) {
  const seen: number[] = [];
  const client: ImapClient = {
    async connect() {},
    async unseenUids() {
      return msgs.map((m) => m.uid);
    },
    async attachments(uid) {
      return msgs.find((m) => m.uid === uid)?.atts ?? [];
    },
    async markSeen(uid) {
      seen.push(uid);
    },
    async close() {},
  };
  return { client, seen };
}

const pdfBytes = new TextEncoder().encode("%PDF-1.4 fake invoice attachment");
const pngBytes = new TextEncoder().encode("\u0089PNG fake photo attachment");

describe("imapDocs — one IMAP pass", () => {
  it("attachments become documents with the source link, hash, and media type", async () => {
    const { client } = fakeClient([
      { uid: 101, atts: [{ filename: "invoice-42.pdf", bytes: pdfBytes, mediaType: "application/pdf" }] },
      { uid: 102, atts: [{ filename: "scan.png", bytes: pngBytes, mediaType: "image/png" }] },
    ]);
    const docs = await imapDocs(client, source);
    expect(docs).toHaveLength(2);
    expect(docs[0].sourceLink).toBe("imap://imap.client.example/INBOX/101/invoice-42.pdf");
    expect(docs[0].hash).toBe(fileHash(pdfBytes));
    expect(docs[0].mediaType).toBe("application/pdf");
    expect(docs[1].mediaType).toBe("image/png");
    expect(docs[1].sourceLink).toBe("imap://imap.client.example/INBOX/102/scan.png");
  });

  it("every message is marked seen — including one whose attachments were all skipped", async () => {
    const { client, seen } = fakeClient([
      { uid: 101, atts: [{ filename: "invoice.pdf", bytes: pdfBytes, mediaType: "application/pdf" }] },
      { uid: 102, atts: [] }, // e.g. a .docx attachment the pipeline skips
    ]);
    const docs = await imapDocs(client, source);
    expect(docs).toHaveLength(1);
    expect(seen).toEqual([101, 102]);
  });

  it("an empty mailbox is a clean no-op", async () => {
    const { client, seen } = fakeClient([]);
    const docs = await imapDocs(client, source);
    expect(docs).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });

  it("a filename with spaces survives the source link (encoded), and the hash keys idempotency", async () => {
    const { client } = fakeClient([
      { uid: 7, atts: [{ filename: "invoice final v2.pdf", bytes: pdfBytes, mediaType: "application/pdf" }] },
    ]);
    const docs = await imapDocs(client, source);
    expect(docs[0].sourceLink).toBe("imap://imap.client.example/INBOX/7/invoice%20final%20v2.pdf");
    // the same bytes under a different filename are the SAME document (idempotency by hash)
    expect(docs[0].hash).toBe(fileHash(pdfBytes));
  });
});
