#!/usr/bin/env python3
"""merge the real-sample truth into test-set/truth.json.

Sources: the CII XMLs (scripts/derive-real-truth.py output, /tmp path passed in) for the ten
ZUGFeRD hybrids, and the hand-derived printed-page values in test-set/real/TRUTH-NOTES.md for
the other six. Idempotent: entries are keyed by file path and replaced, never duplicated.

Usage: add-real-truth.py <truth.json> <xml-derived.json>
"""
import json
import sys

LIC_ZUGFERD = "ZUGFeRD public test corpus (github.com/ZUGFeRD/corpus), Apache-2.0, all parties fictitious"
LIC_SAP = "SAP SE public sample (github.com/SAP-samples/btp-cap-dox-invoice-validation), Apache-2.0"
LIC_MS = "Microsoft Contoso public sample (github.com/Azure-Samples/azure-openai-gpt-4-vision-pdf-extraction-sample), MIT"

# Hand-derived from the printed pages — derivation notes in test-set/real/TRUTH-NOTES.md.
PRINTED = [
    {
        "file": "real/sap-1.pdf", "kind": "real", "mediaType": "application/pdf", "licence": LIC_SAP,
        "expectedRouted": "main",
        "truth": {"vendor": "SAP SE", "invoice_number": "3420987413543", "date": "2023-10-30",
                  "currency": "EUR", "total": 186347.62},
    },
    {
        "file": "real/sap-2.pdf", "kind": "real", "mediaType": "application/pdf", "licence": LIC_SAP,
        "expectedRouted": "main",
        "truth": {"vendor": "SAP SE", "invoice_number": "5435569865439", "date": "2023-10-05",
                  "currency": "EUR", "total": 36592.33},
    },
    {
        "file": "real/sap-3.pdf", "kind": "real", "mediaType": "application/pdf", "licence": LIC_SAP,
        "expectedRouted": "main",
        "truth": {"vendor": "SAP SE", "invoice_number": "6632559877890", "date": "2023-10-21",
                  "currency": "EUR", "total": 118693.75},
    },
    {
        "file": "real/azure-invoice-1.pdf", "kind": "real", "mediaType": "application/pdf", "licence": LIC_MS,
        "expectedRouted": "main",
        "truth": {"vendor": "CONTOSO", "invoice_number": "3847193", "date": "2024-05-16",
                  "due_date": "2024-05-24", "total": 1075.70},
    },
    {
        # The printed page does not add up (1420.00 + 269.80 printed as 1589.80) — the arithmetic
        # check must catch it and route to Review. Truth is what the page prints.
        "file": "real/acme_invoice-42_ZUGFeRD.pdf", "kind": "real", "mediaType": "application/pdf",
        "licence": LIC_ZUGFERD, "expectedRouted": "review",
        "truth": {"vendor": "Acme GmbH", "invoice_number": "42", "date": "2014-01-31",
                  "currency": "EUR", "subtotal": 1420.00, "tax": 269.80, "total": 1589.80},
    },
    {
        "file": "real/MustangGnuaccountingBeispielRE-20140519_499.pdf", "kind": "real",
        "mediaType": "application/pdf", "licence": LIC_ZUGFERD, "expectedRouted": "main",
        "truth": {"vendor": "Bei Spiel GmbH", "invoice_number": "RE-20140519/499", "date": "2014-05-19",
                  "due_date": "2014-06-09", "currency": "EUR", "subtotal": 496.00, "tax": 63.84,
                  "total": 559.84},
    },
]


def main():
    truth_path, xml_derived_path = sys.argv[1], sys.argv[2]
    with open(truth_path) as f:
        truth = json.load(f)
    with open(xml_derived_path) as f:
        xml_derived = json.load(f)

    by_file = {d["file"]: d for d in truth["documents"]}
    generated = set(by_file)

    # The ten ZUGFeRD hybrids whose truth comes from the corpus CII XML.
    stem_to_file = {
        "EN16931_1_Teilrechnung": "real/EN16931_1_Teilrechnung.pdf",
        "EN16931_Betriebskostenabrechnung": "real/EN16931_Betriebskostenabrechnung.pdf",
        "EN16931_Einfach": "real/EN16931_Einfach.pdf",
        "EN16931_Gutschrift": "real/EN16931_Gutschrift.pdf",
        "EN16931_Kraftfahrversicherung_Bruttopreise": "real/EN16931_Kraftfahrversicherung_Bruttopreise.pdf",
        "EN16931_Miete": "real/EN16931_Miete.pdf",
        "EN16931_Physiotherapeut": "real/EN16931_Physiotherapeut.pdf",
        "EN16931_Rabatte": "real/EN16931_Rabatte.pdf",
        "EN16931_Reisekostenabrechnung": "real/EN16931_Reisekostenabrechnung.pdf",
        "EN16931_SEPA_Prenotification": "real/EN16931_SEPA_Prenotification.pdf",
    }
    added = 0
    for entry in xml_derived:
        path = stem_to_file.get(entry["stem"])
        if path is None:
            continue
        # The vendor string may carry a line break from the XML; the printed page wraps it too,
        # so keep it as the XML states — the comparison trims, and a wrapped name is the name.
        rec = {"file": path, "kind": "real", "mediaType": "application/pdf", "licence": LIC_ZUGFERD,
               "expectedRouted": "main", "truth": entry["truth"]}
        by_file[path] = rec
        added += 1
    for rec in PRINTED:
        by_file[rec["file"]] = rec
        added += 1

    truth["documents"] = [by_file[k] for k in sorted(by_file, key=lambda p: (p.split("/")[0], p))]
    with open(truth_path, "w") as f:
        json.dump(truth, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"merged {added} real entries; {len(truth['documents'])} documents total "
          f"({sum(1 for d in truth['documents'] if d['file'] not in generated)} real, "
          f"{sum(1 for d in truth['documents'] if d['file'] in generated)} generated)")


if __name__ == "__main__":
    main()
