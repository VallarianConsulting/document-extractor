# Real-sample truth derived from the PRINTED page (no embedded XML in the corpus for these)

Derivation notes, one block per file. Values are EXACTLY what the page prints; dates converted
to ISO. Fields the page does not print are absent from truth (not guessed, not checked).

## real/sap-1.pdf — SAP SE sample invoice (Apache-2.0, SAP-samples/btp-cap-dox-invoice-validation)
Vendor: SAP SE (letterhead); customer "Locksmithery Alex Dubois".
Invoice Number: 3420987413543 · Invoice Date: 30.10.2023 → 2023-10-30 · currency EUR ("Unit Price [€]")
Grand Total [€]: 186,347.62 → 186347.62. No net/tax breakdown printed → subtotal/tax absent.

## real/sap-2.pdf — same repo/licence
Invoice Number: 5435569865439 · Invoice Date: 05.10.2023 → 2023-10-05 · currency EUR
Grand Total [€]: 36,592.33 → 36592.33. Breakdown absent.

## real/sap-3.pdf — same repo/licence
Invoice Number: 6632559877890 · Invoice Date: 21.10.2023 → 2023-10-21 · currency EUR
Grand Total [€]: 118,693.75 → 118693.75. Breakdown absent.

## real/azure-invoice-1.pdf — Microsoft Contoso sample (MIT, Azure-Samples)
Vendor: CONTOSO (letterhead). Invoice Number: 3847193 · Delv. Date: 5/16/2024 → 2024-05-16
(US layout, MM/DD). "Payable on or before 5/24/2024" → due_date 2024-05-24.
Total Price: 1075.70 → total 1075.70. NO currency symbol printed anywhere → currency absent.
No tax/net split printed → subtotal/tax absent.

## real/acme_invoice-42_ZUGFeRD.pdf — ZUGFeRD corpus v1 (Apache-2.0, Konik; parties fictitious)
Vendor: Acme GmbH · Rechnung Nr. 42 → invoice_number "42" · Rechnungsdatum: 31.01.2014 → 2014-01-31
currency EUR ("Einzel/€"). Summe netto 1.420,00 → 1420.00 · Umsatzsteuer 19% 269,80 → 269.80
Rechnungsbetrag 1.589,80 → 1589.80.
NOTE: the printed page does not add up — 1420.00 + 269.80 = 1689.80, printed total 1589.80.
The truth records what is printed; the arithmetic check MUST fail this document and route it to
Review. That is the check working on a real-world sample, not a defect of the extractor.
expectedRouted: review.

## real/MustangGnuaccountingBeispielRE-20140519_499.pdf — ZUGFeRD corpus v1 (Apache-2.0,
## Mustangproject; parties fictitious)
Vendor: Bei Spiel GmbH · Rechnung # RE-20140519/499 → invoice_number "RE-20140519/499"
vom 19.05.2014 → 2014-05-19 · "Bitte überweisen Sie bis zum 09.06.2014" → due_date 2014-06-09
currency EUR. Summe netto: 496,00 € → 496.00 · Zuzügl. USt: 63,84 € → 63.84
Summe inkl. USt: 559,84 € → 559.84. (496.00 + 63.84 = 559.84 — adds up.)

## Excluded from the real set, with reasons (stated in the PR)
- real/mindee-invoice.jpg, real/mindee-receipt.jpg (MIT, mindee/demo-Nodejs-SDK): these are
  low-resolution website thumbnails (514x376 / 602x388); OCR returns unreadable fragments and no
  field can be derived. No truth derivable → not in the accuracy table.
- real/mindee-2190.pdf (same repo): a property/parcel record ("Property Location", "Vision ID",
  "CURRENT OWNER"), not an invoice or receipt — outside the spec's "real invoices/receipts".
The 16 real samples included still exceed the spec's 15.

## CORRECTION 2026-12-08 — the three SAP samples: the vendor is the contractor, not SAP SE

The original truth entries for sap-1/2/3 said vendor = "SAP SE", read off the multi-line
block that looks like a letterhead. That was WRONG, and it is why five accuracy runs showed
"vendor 93%" with three stable misses. The model's answers (the contractor's name as vendor)
were right all along. The evidence, from the documents themselves:

- sap-1's payment block: "Please transfer the entire amount to the account specified below."
  → "Luxembourg Bank - BIC FFNODE88KFF. IBAN LX88 5999 0000 0001 0148 99". The payee is the
  issuer, and the issuer — "Locksmithery Alex Dubois | 24, rue Mirabeau | L-1234 Dudelange" —
  is in Luxembourg. SAP SE is in Walldorf, Germany.
- "Notes: Thanks for your purchase!" — the issuer thanks the reader for the purchase: the
  reader (SAP) is the customer.
- The line items are construction work performed by the issuer: scaffolding, grating covers,
  steel stairs, doors, "Hourly wages for assembly". "Project: SAP St. Ingbert" / "SAP Walldorf
  Building 78" is the customer's site — the job the contractor did.
- The source (SAP-samples/btp-cap-dox-invoice-validation) is a VENDOR-invoice validation
  scenario: supplier invoices SAP receives, dispatches to a processor, and validates before
  payment. The sample PDFs are supplier invoices addressed TO SAP.
- sap-2 (Electric Installations - Urs Schmid, Chur, CH) and sap-3 (Below Ground Construction -
  Karl Maier, Mainstetten, D) follow the same template: contractor at top, SAP SE block below,
  "Project: SAP Walldorf Building 78".

truth.json now records vendor = the contractor and expectedRouted = "main" for all three, with
the correction and its evidence in each entry's note. The lesson for the prompt rules: a
letterhead-LOOKING block is not proof of issuance — the payment terms and who is owed decide.
