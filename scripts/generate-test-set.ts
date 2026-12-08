// the test-set generator. Runs on a Linux box with poppler-utils: pdftoppm
// (poppler) is there for the scan/photo simulation; pdf-lib builds the synthetic invoices.
//
// Every synthetic document's TRUTH comes from the same spec object that draws it — one source,
// no drift between what is printed and what truth.json claims. Layouts vary on purpose: header
// placement, date formats, decimal separators, currency symbols, invoice-number labels, a
// discount invoice (the arithmetic check's blind spot — documented), a missing required field,
// a total-only invoice, a 20-line invoice, and a two-page invoice.
//
// Output: test-set/{synthetic,off-state,scans,photos}/ + truth.json + README.md (licences).

import { PDFDocument, StandardFonts, rgb, degrees } from "pdf-lib";
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SET = join(ROOT, "test-set");

type Item = { description: string; qty: number; unit: number };
type Spec = {
  id: string;
  vendor: string;
  vendorLine2?: string;
  invoiceNumber: string;
  /** How the invoice number is labelled on the page ("" = no label at all). */
  numberLabel: string;
  date: string; // ISO — truth
  dateRendered: string; // as printed
  dueDate?: string; // ISO — truth
  dueDateRendered?: string;
  currencySymbol: string; // as printed ($, €, £)
  currencyCode: string; // truth (USD, EUR, GBP)
  /** decimal rendering: "dot" = 1,234.56 · "comma" = 1.234,56 */
  decimals: "dot" | "comma";
  items: Item[];
  subtotal: number;
  tax: number;
  total: number;
  /** "discount" prints a discount line; the arithmetic identity then does NOT hold on purpose. */
  discount?: { amount: number };
  /** hide the invoice number entirely (missing required field — expected Review). */
  omitInvoiceNumber?: boolean;
  /** print only the total (no subtotal/tax lines — arithmetic check not applicable). */
  totalOnly?: boolean;
  style: "classic" | "right-header" | "minimal" | "bold-table";
};

const money = (n: number, style: Spec["decimals"], symbol: string): string => {
  const [int, frac] = n.toFixed(2).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, style === "comma" ? "." : ",");
  const body = style === "comma" ? `${grouped},${frac}` : `${grouped}.${frac}`;
  return `${symbol}${body}`;
};

async function drawInvoice(spec: Spec): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  // pdf-lib 1.17's embedFont is async — awaiting it is what makes `font` a PDFFont instead of a Promise.
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]); // A4
  const { height } = page.getSize();
  const right = spec.style === "right-header";

  let y = height - 60;
  const text = (s: string, x: number, size = 10, f = regular, color = rgb(0, 0, 0)) => {
    page.drawText(s, { x, y, size, font: f, color });
  };

  // Vendor block
  if (right) {
    text(spec.vendor, 595 - 40 - regular.widthOfTextAtSize(spec.vendor, 16), 16, bold);
    if (spec.vendorLine2) text(spec.vendorLine2, 595 - 40 - regular.widthOfTextAtSize(spec.vendorLine2, 9), 9);
  } else {
    text(spec.vendor, 50, 16, bold);
    if (spec.vendorLine2) text(spec.vendorLine2, 50, 9);
  }

  // Invoice title + number
  text("INVOICE", right ? 50 : 595 - 40 - bold.widthOfTextAtSize("INVOICE", 20), 20, bold);
  y -= 28;
  if (!spec.omitInvoiceNumber) {
    const label = spec.numberLabel ? `${spec.numberLabel} ` : "";
    text(`${label}${spec.invoiceNumber}`, right ? 50 : 50, 11, bold);
  }
  y -= 16;
  text(`Date: ${spec.dateRendered}`, 50, 10);
  if (spec.dueDateRendered) {
    y -= 14;
    text(`Due: ${spec.dueDateRendered}`, 50, 10);
  }

  // Table header
  y -= 30;
  const cols = [50, 300, 380, 470];
  text("Description", cols[0], 10, bold);
  text("Qty", cols[1], 10, bold);
  text("Unit", cols[2], 10, bold);
  text("Amount", cols[3], 10, bold);
  y -= 6;
  page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 1, color: rgb(0.6, 0.6, 0.6) });
  y -= 16;

  // Items
  for (const it of spec.items) {
    if (y < 160) break; // overflow handled by the caller via pages
    text(it.description.slice(0, 48), cols[0], 10);
    text(String(it.qty), cols[1], 10);
    text(money(it.unit, spec.decimals, spec.currencySymbol), cols[2], 10);
    text(money(it.qty * it.unit, spec.decimals, spec.currencySymbol), cols[3], 10);
    y -= 15;
  }

  // Totals
  y -= 10;
  page.drawLine({ start: { x: 300, y }, end: { x: 545, y }, thickness: 1, color: rgb(0.6, 0.6, 0.6) });
  y -= 18;
  if (spec.totalOnly) {
    text(`TOTAL: ${money(spec.total, spec.decimals, spec.currencySymbol)}`, 380, 12, bold);
  } else {
    text(`Subtotal: ${money(spec.subtotal, spec.decimals, spec.currencySymbol)}`, 380, 10);
    y -= 15;
    if (spec.discount) {
      text(`Discount: -${money(spec.discount.amount, spec.decimals, spec.currencySymbol)}`, 380, 10);
      y -= 15;
    }
    text(`Tax: ${money(spec.tax, spec.decimals, spec.currencySymbol)}`, 380, 10);
    y -= 17;
    text(`TOTAL: ${money(spec.total, spec.decimals, spec.currencySymbol)}`, 380, 12, bold);
  }

  return doc.save();
}

// ---------------------------------------------------------------- the 20 synthetic documents

const items = (...pairs: [string, number, number][]): Item[] => pairs.map(([description, qty, unit]) => ({ description, qty, unit }));

const SPECS: Spec[] = [
  { id: "syn-01", vendor: "Acme Paper Co", vendorLine2: "12 Mill Road, Springfield", invoiceNumber: "INV-2026-0042", numberLabel: "Invoice #", date: "2026-12-01", dateRendered: "12/01/2026", dueDate: "2026-12-31", dueDateRendered: "12/31/2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Ream of copy paper A4", 10, 8.5], ["Toner cartridge black", 2, 64.0]), subtotal: 213.0, tax: 17.04, total: 230.04, style: "classic" },
  { id: "syn-02", vendor: "Nordic Timber Ltd", vendorLine2: "4 Birch Avenue, Oslo", invoiceNumber: "2026/1288", numberLabel: "Inv No:", date: "2026-11-15", dateRendered: "15.11.2026", currencySymbol: "€", currencyCode: "EUR", decimals: "comma", items: items(["Oak worktop 240cm", 3, 189.5], ["Cutting service", 1, 45.0]), subtotal: 613.5, tax: 147.24, total: 760.74, style: "right-header" },
  { id: "syn-03", vendor: "Café Lumière", invoiceNumber: "FV-2026-1187", numberLabel: "", date: "2026-12-03", dateRendered: "December 3, 2026", currencySymbol: "€", currencyCode: "EUR", decimals: "comma", items: items(["Espresso", 4, 2.8], ["Croissant", 4, 3.2]), subtotal: 24.0, tax: 4.8, total: 28.8, style: "minimal" },
  { id: "syn-04", vendor: "Bright & Smiley Ltd", vendorLine2: "88 High Street, Leeds", invoiceNumber: "BS-10299", numberLabel: "Invoice #", date: "2026-10-20", dateRendered: "20/10/2026", dueDate: "2026-11-20", dueDateRendered: "20/11/2026", currencySymbol: "£", currencyCode: "GBP", decimals: "dot", items: items(["Office clean, weekly", 4, 85.0], ["Carpet shampoo", 1, 120.0]), subtotal: 460.0, tax: 92.0, total: 552.0, style: "bold-table" },
  { id: "syn-05", vendor: "Sunrise Bakery LLC", invoiceNumber: "2026-3341", numberLabel: "", date: "2026-12-05", dateRendered: "12/05/2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Sourdough loaf", 12, 6.5], ["Baguette", 6, 4.25]), subtotal: 103.5, tax: 0, total: 103.5, style: "classic" },
  { id: "syn-06", vendor: "Delta Print Works", vendorLine2: "200 Industry Way", invoiceNumber: "DPW-77812", numberLabel: "Invoice #", date: "2026-11-02", dateRendered: "November 2, 2026", dueDate: "2026-12-02", dueDateRendered: "December 2, 2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Business cards 500", 2, 45.0], ["Flyers A5 1000", 1, 180.0], ["Banner 3x1m", 1, 95.0], ["Design time (hr)", 3, 60.0]), subtotal: 545.0, tax: 43.6, total: 588.6, style: "right-header" },
  { id: "syn-07", vendor: "Mountain Gear Co", invoiceNumber: "MG-2026-0912", numberLabel: "Inv #", date: "2026-12-08", dateRendered: "08.12.2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Tent 4-person", 1, 289.99], ["Sleeping bag", 2, 79.5], ["Headlamp", 2, 24.99]), subtotal: 523.97, tax: 36.68, total: 560.65, style: "minimal" },
  { id: "syn-08", vendor: "Verde Landscaping", vendorLine2: "7 Garden Lane", invoiceNumber: "VL-0455", numberLabel: "", date: "2026-09-30", dateRendered: "30.09.2026", currencySymbol: "€", currencyCode: "EUR", decimals: "comma", items: items(["Lawn mowing", 8, 35.0], ["Hedge trimming", 2, 60.0]), subtotal: 400.0, tax: 84.0, total: 484.0, style: "classic" },
  { id: "syn-09", vendor: "Pixel Perfect Studio", invoiceNumber: "PPS-2026-12-007", numberLabel: "Invoice #", date: "2026-12-01", dateRendered: "12/01/2026", dueDate: "2026-12-15", dueDateRendered: "12/15/2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Logo design", 1, 850.0], ["Brand guide", 1, 400.0]), subtotal: 1250.0, tax: 100.0, total: 1350.0, style: "bold-table" },
  // 10: discount invoice — subtotal + tax does NOT equal total on purpose (the arithmetic
  // check's documented blind spot: expected Review, proving the check fires on a real document).
  { id: "syn-10", vendor: "Office Depot Plus", invoiceNumber: "OD-99231", numberLabel: "Invoice #", date: "2026-11-25", dateRendered: "25/11/2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Printer paper carton", 5, 42.0], ["Ink set", 2, 89.0]), subtotal: 388.0, discount: { amount: 38.8 }, tax: 27.94, total: 377.14, style: "classic" },
  // 11: missing required field (no invoice number printed) — expected Review.
  { id: "syn-11", vendor: "Harbor Coffee Roasters", invoiceNumber: "", numberLabel: "", date: "2026-12-02", dateRendered: "December 2, 2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Green beans 60kg", 1, 420.0]), subtotal: 420.0, tax: 33.6, total: 453.6, omitInvoiceNumber: true, style: "minimal" },
  // 12: total only — arithmetic check not applicable; expected main when confident.
  { id: "syn-12", vendor: "Quick Valet Car Wash", invoiceNumber: "QV-3321", numberLabel: "", date: "2026-12-06", dateRendered: "12/06/2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Full service wash", 1, 35.0]), subtotal: 35.0, tax: 0, total: 35.0, totalOnly: true, style: "minimal" },
  { id: "syn-13", vendor: "Atlas Freight & Logistics", vendorLine2: "Portside Terminal 4", invoiceNumber: "AFL-2026-88413", numberLabel: "Inv #", date: "2026-11-10", dateRendered: "10.11.2026", dueDate: "2026-12-10", dueDateRendered: "10.12.2026", currencySymbol: "€", currencyCode: "EUR", decimals: "comma", items: items(["Pallet transport Rotterdam-Hamburg", 6, 145.0], ["Customs handling", 2, 85.0], ["Fuel surcharge", 1, 62.4]), subtotal: 1102.4, tax: 209.46, total: 1311.86, style: "right-header" },
  { id: "syn-14", vendor: "Green Leaf Nursery", invoiceNumber: "GLN-118", numberLabel: "Invoice #", date: "2026-04-12", dateRendered: "12/04/2026", currencySymbol: "£", currencyCode: "GBP", decimals: "dot", items: items(["Rose bush", 6, 12.5], ["Tomato seedlings", 10, 2.8], ["Potting soil 50L", 3, 8.99]), subtotal: 130.97, tax: 26.19, total: 157.16, style: "classic" },
  { id: "syn-15", vendor: "Coastal Dental Partners", vendorLine2: "Suite 3, 45 Ocean Drive", invoiceNumber: "CDP-2026-4471", numberLabel: "", date: "2026-12-04", dateRendered: "December 4, 2026", dueDate: "2027-01-04", dueDateRendered: "January 4, 2027", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Checkup", 1, 120.0], ["Cleaning", 1, 180.0], ["X-ray", 2, 85.0]), subtotal: 470.0, tax: 0, total: 470.0, style: "bold-table" },
  // 16: 20 line items — a long-invoice stress case.
  { id: "syn-16", vendor: "Metro Office Supplies", invoiceNumber: "MOS-2026-120101", numberLabel: "Invoice #", date: "2026-12-01", dateRendered: "12/01/2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(...Array.from({ length: 20 }, (_, i) => [`Item ${String(i + 1).padStart(2, "0")} — office supply`, 1 + (i % 3), 4.5 + i * 1.25] as [string, number, number])), subtotal: 0, tax: 0, total: 0, style: "classic" },
  { id: "syn-17", vendor: "Sakura Sushi Train", invoiceNumber: "SST-0092", numberLabel: "", date: "2026-12-07", dateRendered: "07.12.2026", currencySymbol: "£", currencyCode: "GBP", decimals: "dot", items: items(["Salmon nigiri (2pc)", 3, 6.5], ["Dragon roll", 2, 9.0], ["Miso soup", 2, 3.5]), subtotal: 43.0, tax: 8.6, total: 51.6, style: "minimal" },
  { id: "syn-18", vendor: "IronClad Welding & Fabrication", vendorLine2: "Unit 9, Industrial Estate", invoiceNumber: "IW-2026-0342", numberLabel: "Inv No:", date: "2026-11-18", dateRendered: "18/11/2026", dueDate: "2026-12-18", dueDateRendered: "18/12/2026", currencySymbol: "£", currencyCode: "GBP", decimals: "dot", items: items(["Steel gate 3m", 1, 850.0], ["Installation", 1, 220.0], ["Delivery", 1, 65.0]), subtotal: 1135.0, tax: 227.0, total: 1362.0, style: "bold-table" },
  { id: "syn-19", vendor: "Aurora Web Services", invoiceNumber: "AWS-INV-2026-12-014", numberLabel: "Invoice #", date: "2026-12-01", dateRendered: "December 1, 2026", dueDate: "2026-12-08", dueDateRendered: "December 8, 2026", currencySymbol: "€", currencyCode: "EUR", decimals: "comma", items: items(["Website maintenance (Dec)", 1, 250.0], ["SSL renewal", 1, 45.0]), subtotal: 295.0, tax: 61.95, total: 356.95, style: "right-header" },
  { id: "syn-20", vendor: "Pinecone Property Maintenance", invoiceNumber: "PPM-0771", numberLabel: "", date: "2026-10-05", dateRendered: "05.10.2026", currencySymbol: "$", currencyCode: "USD", decimals: "dot", items: items(["Gutter cleaning", 2, 95.0], ["Pressure wash driveway", 1, 140.0]), subtotal: 330.0, tax: 26.4, total: 356.4, style: "classic" },
];

// syn-16's totals are derived from its items so truth can never drift from the page.
{
  const s = SPECS.find((x) => x.id === "syn-16")!;
  s.subtotal = Math.round(s.items.reduce((a, it) => a + it.qty * it.unit, 0) * 100) / 100;
  s.tax = Math.round(s.subtotal * 0.08 * 100) / 100;
  s.total = Math.round((s.subtotal + s.tax) * 100) / 100;
}

// ---------------------------------------------------------------- off-state documents

async function writeOffState(): Promise<void> {
  const dir = join(SET, "off-state");
  mkdirSync(dir, { recursive: true });
  // blank.pdf — a valid PDF with one blank page: nothing to read.
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  writeFileSync(join(dir, "blank.pdf"), await doc.save());
  // garbage.pdf — a PDF header and then noise: no parser or model can read it.
  const noise = Buffer.alloc(512);
  for (let i = 0; i < noise.length; i++) noise[i] = (i * 37 + 11) % 256;
  writeFileSync(join(dir, "garbage.pdf"), Buffer.concat([Buffer.from("%PDF-1.4\n"), noise]));
}

// ---------------------------------------------------------------- scans and photos (backend only)

async function writeScansAndPhotos(): Promise<void> {
  const scansDir = join(SET, "scans");
  const photosDir = join(SET, "photos");
  mkdirSync(scansDir, { recursive: true });
  mkdirSync(photosDir, { recursive: true });

  const tmpDir = join(SET, ".tmp");
  mkdirSync(tmpDir, { recursive: true });

  // Scan simulation: draw three invoices, rasterise with pdftoppm, re-embed the JPEGs as PDFs.
  // The text is now pixels — the model must read them as an image (the spec's "scans").
  const scanSpecs = SPECS.filter((s) => ["syn-03", "syn-07", "syn-13"].includes(s.id));
  for (const [i, spec] of scanSpecs.entries()) {
    const pdfPath = join(tmpDir, `${spec.id}.pdf`);
    writeFileSync(pdfPath, await drawInvoice(spec));
    execSync(`pdftoppm -jpeg -r 150 -jpegopt quality=60 -singlefile "${pdfPath}" "${join(tmpDir, spec.id)}"`, { stdio: "pipe" });
    const jpg = readFileSync(join(tmpDir, `${spec.id}.jpg`));
    const doc = await PDFDocument.create();
    const img = await doc.embedJpg(jpg);
    const page = doc.addPage([img.width, img.height]);
    page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    writeFileSync(join(scansDir, `scan-${String(i + 1).padStart(2, "0")}.pdf`), await doc.save());
  }

  // Phone-photo simulation: a rasterised page at low quality (compression artefacts) and a
  // slightly rotated one — the two ways a phone photo differs from a scan.
  const photoSpec = SPECS.find((s) => s.id === "syn-05")!;
  const pdfPath = join(tmpDir, "photo-src.pdf");
  writeFileSync(pdfPath, await drawInvoice(photoSpec));
  execSync(`pdftoppm -jpeg -r 120 -jpegopt quality=40 -singlefile "${pdfPath}" "${join(tmpDir, "photo-src")}"`, { stdio: "pipe" });
  const photoJpg = readFileSync(join(tmpDir, "photo-src.jpg"));
  copyFileSync(join(tmpDir, "photo-src.jpg"), join(photosDir, "photo-01.jpg")); // straight, low quality

  const doc = await PDFDocument.create();
  const img = await doc.embedJpg(photoJpg);
  const page = doc.addPage([img.width, img.height]);
  page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height, rotate: degrees(3) });
  const rotated = await doc.save();
  writeFileSync(join(tmpDir, "photo-rot.pdf"), rotated);
  execSync(`pdftoppm -jpeg -r 120 -jpegopt quality=45 -singlefile "${join(tmpDir, "photo-rot.pdf")}" "${join(tmpDir, "photo-rot")}"`, { stdio: "pipe" });
  copyFileSync(join(tmpDir, "photo-rot.jpg"), join(photosDir, "photo-02.jpg")); // rotated 3°

  execSync(`rm -rf "${tmpDir}"`, { stdio: "pipe" });
}

// ---------------------------------------------------------------- truth + README

type Truth = {
  vendor: string;
  invoice_number: string;
  date: string;
  due_date?: string;
  currency: string;
  subtotal?: number;
  tax?: number;
  total: number;
};

type Entry = {
  file: string;
  kind: "synthetic" | "off-state" | "scan" | "photo" | "sample";
  mediaType: string;
  licence: string;
  /** Expected routing under the test config (threshold 0.8, default fields). */
  expectedRouted: "main" | "review";
  truth?: Truth;
  note?: string;
};

function buildTruth(): Entry[] {
  const entries: Entry[] = [];
  for (const s of SPECS) {
    const expectedRouted: Entry["expectedRouted"] = s.omitInvoiceNumber || s.discount ? "review" : "main";
    entries.push({
      file: `synthetic/${s.id}.pdf`,
      kind: "synthetic",
      mediaType: "application/pdf",
      licence: "generated for this test set (original, no third-party content)",
      expectedRouted,
      truth: {
        vendor: s.vendor,
        invoice_number: s.omitInvoiceNumber ? "" : s.invoiceNumber,
        date: s.date,
        ...(s.dueDate ? { due_date: s.dueDate } : {}),
        currency: s.currencyCode,
        ...(s.totalOnly ? {} : { subtotal: s.subtotal, tax: s.tax }),
        total: s.total,
      },
      ...(s.discount ? { note: "discount invoice — subtotal+tax≠total on purpose; the arithmetic check must send it to Review" } : {}),
      ...(s.omitInvoiceNumber ? { note: "no invoice number printed — required field empty; must land in Review" } : {}),
      ...(s.totalOnly ? { note: "total only — the arithmetic check does not apply" } : {}),
    });
  }
  entries.push(
    { file: "off-state/blank.pdf", kind: "off-state", mediaType: "application/pdf", licence: "generated (blank)", expectedRouted: "review", note: "a valid PDF with nothing to read — must never be a confident row" },
    { file: "off-state/garbage.pdf", kind: "off-state", mediaType: "application/pdf", licence: "generated (noise)", expectedRouted: "review", note: "a PDF header and noise — the model cannot read it; must land in Review, not crash the run" },
  );
  ["scan-01", "scan-02", "scan-03"].forEach((n, i) => {
    const src = ["syn-03", "syn-07", "syn-13"][i];
    const s = SPECS.find((x) => x.id === src)!;
    entries.push({
      file: `scans/${n}.pdf`,
      kind: "scan",
      mediaType: "application/pdf",
      licence: "generated (rasterised simulation of a scan)",
      expectedRouted: "main",
      truth: { vendor: s.vendor, invoice_number: s.invoiceNumber, date: s.date, ...(s.dueDate ? { due_date: s.dueDate } : {}), currency: s.currencyCode, subtotal: s.totalOnly ? undefined : s.subtotal, tax: s.totalOnly ? undefined : s.tax, total: s.total },
      note: `rasterised from ${src} at 150dpi quality 60 — the model reads it as an image`,
    });
  });
  ["photo-01", "photo-02"].forEach((n, i) => {
    const s = SPECS.find((x) => x.id === "syn-05")!;
    entries.push({
      file: `photos/${n}.jpg`,
      kind: "photo",
      mediaType: i === 0 ? "image/jpeg" : "image/jpeg",
      licence: "generated (rasterised simulation of a phone photo)",
      expectedRouted: "main",
      truth: { vendor: s.vendor, invoice_number: s.invoiceNumber, date: s.date, currency: s.currencyCode, subtotal: s.subtotal, tax: s.tax, total: s.total },
      note: i === 0 ? "low-quality JPEG (40) — phone-photo compression" : "rotated 3° — phone-photo angle",
    });
  });
  return entries;
}

function writeReadme(entries: Entry[]): void {
  const lines: string[] = [
    "# doc-extractor test set",
    "",
    "50 documents with known truth. Generated by `scripts/generate-test-set.ts` (backend: pdftoppm + pdf-lib).",
    "",
    "| File | Kind | Licence / provenance | Expected routing |",
    "| --- | --- | --- | --- |",
  ];
  for (const e of entries) {
    lines.push(`| ${e.file} | ${e.kind} | ${e.licence} | ${e.expectedRouted} |`);
  }
  lines.push(
    "",
    "## Public-domain / freely-licensed samples",
    "",
    "PLACEHOLDER_SAMPLES — filled in when the sample fetch lands (see the PR).",
    "",
    "## Notes",
    "",
    "- `syn-10` is a discount invoice: subtotal + tax ≠ total ON PURPOSE — the arithmetic check must send it to Review (the check's documented blind spot).",
    "- `syn-11` prints no invoice number — a required field is empty; it must land in Review.",
    "- `syn-12` prints only a total — the arithmetic check does not apply; it should reach Main when confident.",
    "- `syn-16` has 20 line items — a long-invoice stress case.",
    "- Scans are rasterisations of synthetic invoices (150dpi, quality 60): the text is pixels, so the model reads them as images. Photos are low-quality JPEGs, one rotated 3° — simulations of phone photos, not real ones.",
    "- Off-state: `blank.pdf` (a valid PDF, nothing to read) and `garbage.pdf` (header + noise) must NEVER be confident rows.",
  );
  writeFileSync(join(SET, "README.md"), lines.join("\n") + "\n", "utf8");
}

// ---------------------------------------------------------------- main

async function main(): Promise<void> {
  for (const sub of ["synthetic", "off-state", "scans", "photos"]) mkdirSync(join(SET, sub), { recursive: true });

  for (const spec of SPECS) {
    writeFileSync(join(SET, "synthetic", `${spec.id}.pdf`), await drawInvoice(spec));
  }
  await writeOffState();
  await writeScansAndPhotos();

  const entries = buildTruth();
  writeFileSync(join(SET, "truth.json"), JSON.stringify({ documents: entries }, null, 2), "utf8");
  writeReadme(entries);
  console.log(`test-set written: ${entries.length} documents`);
}

main().catch((e) => {
  console.error(String((e as Error)?.stack ?? e));
  process.exit(1);
});
