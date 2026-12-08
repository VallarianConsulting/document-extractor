# Accuracy run — real model (claude-haiku-5.5 via OpenRouter)

Routed as expected: **38/43** (88%)
Fields matching truth: **283/289** (98%)

## Per-field accuracy (the gate's bar: ≥95% on each)

| Field | Matched | Accuracy | ≥95% |
| --- | --- | --- | --- |
| vendor | 41/41 | 100% | ✓ |
| invoice_number | 41/41 | 100% | ✓ |
| date | 41/41 | 100% | ✓ |
| currency | 40/40 | 100% | ✓ |
| subtotal | 32/36 | 89% | ✗ |
| tax | 34/36 | 94% | ✗ |
| total | 41/41 | 100% | ✓ |
| due_date | 13/13 | 100% | ✓ |

## Per document

| Document | Kind | Routing | Fields | Review reason |
| --- | --- | --- | --- | --- |
| off-state/blank.pdf | off-state | ✓ | ✓ all | vendor: required field is empty; invoice_number: required field is empty; date: required field is empty; total: required |
| off-state/garbage.pdf | off-state | ✓ | ✓ all | extraction failed: [Anthropic] messages.0.content.1.pdf.source.base64.data: The PDF specified was not valid. |
| photos/photo-01.jpg | photo | ✓ | ✓ all | — |
| photos/photo-02.jpg | photo | ✓ | ✓ all | — |
| real/EN16931_1_Teilrechnung.pdf | real | ✓ | ✓ all | — |
| real/EN16931_Betriebskostenabrechnung.pdf | real | ✓ | ✓ all | — |
| real/EN16931_Einfach.pdf | real | ✓ | ✓ all | — |
| real/EN16931_Gutschrift.pdf | real | ✓ | ✓ all | — |
| real/EN16931_Kraftfahrversicherung_Bruttopreise.pdf | real | ✗ (got review, expected main) | ✓ all | total: confidence 0.60 is below the threshold 0.8 |
| real/EN16931_Miete.pdf | real | ✓ | ✓ all | — |
| real/EN16931_Physiotherapeut.pdf | real | ✓ | ✓ all | — |
| real/EN16931_Rabatte.pdf | real | ✓ | ✓ all | — |
| real/EN16931_Reisekostenabrechnung.pdf | real | ✓ | ✓ all | — |
| real/EN16931_SEPA_Prenotification.pdf | real | ✓ | ✓ all | — |
| real/MustangGnuaccountingBeispielRE-20140519_499.pdf | real | ✓ | ✓ all | — |
| real/acme_invoice-42_ZUGFeRD.pdf | real | ✓ | ✗ subtotal: got "" want 1420; tax: got "" want 269.8 | total: confidence 0.79 is below the threshold 0.8; arithmetic: subtotal + tax does not equal total within one cent |
| real/azure-invoice-1.pdf | real | ✓ | ✓ all | — |
| real/sap-1.pdf | real | ✓ | ✓ all | — |
| real/sap-2.pdf | real | ✓ | ✓ all | — |
| real/sap-3.pdf | real | ✓ | ✓ all | — |
| scans/scan-01.pdf | scan | ✓ | ✓ all | — |
| scans/scan-02.pdf | scan | ✗ (got review, expected main) | ✗ subtotal: got "" want 523.97 | date: confidence 0.60 is below the threshold 0.8 |
| scans/scan-03.pdf | scan | ✓ | ✓ all | — |
| synthetic/syn-01.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-02.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-03.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-04.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-05.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-06.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-07.pdf | synthetic | ✗ (got review, expected main) | ✗ subtotal: got "" want 523.97 | date: confidence 0.70 is below the threshold 0.8 |
| synthetic/syn-08.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-09.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-10.pdf | synthetic | ✓ | ✗ subtotal: got "" want 388; tax: got "" want 27.94 | total: confidence 0.79 is below the threshold 0.8; arithmetic: subtotal + tax does not equal total within one cent |
| synthetic/syn-11.pdf | synthetic | ✓ | ✓ all | invoice_number: required field is empty |
| synthetic/syn-12.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-13.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-14.pdf | synthetic | ✗ (got review, expected main) | ✓ all | date: confidence 0.70 is below the threshold 0.8 |
| synthetic/syn-15.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-16.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-17.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-18.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-19.pdf | synthetic | ✓ | ✓ all | — |
| synthetic/syn-20.pdf | synthetic | ✗ (got review, expected main) | ✓ all | date: confidence 0.70 is below the threshold 0.8 |

## Misses

- real/acme_invoice-42_ZUGFeRD.pdf subtotal: got "" want 1420
- real/acme_invoice-42_ZUGFeRD.pdf tax: got "" want 269.8
- scans/scan-02.pdf subtotal: got "" want 523.97
- synthetic/syn-07.pdf subtotal: got "" want 523.97
- synthetic/syn-10.pdf subtotal: got "" want 388
- synthetic/syn-10.pdf tax: got "" want 27.94
