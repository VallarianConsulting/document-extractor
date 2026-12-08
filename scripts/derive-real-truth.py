#!/usr/bin/env python3
"""derive truth for the ZUGFeRD hybrid samples from their CII XML.

The ZUGFeRD corpus publishes the CII XML next to each hybrid PDF; the XML is the
authoritative statement of what the printed page carries (corpus README: all parties
fictitious, Apache-2.0). EN 16931 mapping used here:

  vendor         SellerTradeParty/Name (fallback PartyLegalEntity/RegistrationName)
  invoice_number ExchangedDocument/ID                      (BT-1)
  date           ExchangedDocument/IssueDateTime           (BT-2, format 102 = YYYYMMDD)
  due_date       SpecifiedTradePaymentTerms/DueDateDateTime (BT-9, when present)
  currency       InvoiceCurrencyCode                        (BT-5)
  subtotal       ...HeaderMonetarySummation/TaxBasisTotalAmount (BT-109)
  tax            ...HeaderMonetarySummation/TaxTotalAmount      (BT-110)
  total          ...HeaderMonetarySummation/GrandTotalAmount    (BT-106)

Usage: derive-real-truth.py <xml-dir>  -> prints one JSON entry per file.
The XMLs are not committed (third-party corpus); fetch them first, e.g.:
  mkdir xml && for f in EN16931_Einfach EN16931_Miete EN16931_Rabatte EN16931_Gutschrift \
    EN16931_Reisekostenabrechnung EN16931_Kraftfahrversicherung_Bruttopreise \
    EN16931_Betriebskostenabrechnung EN16931_1_Teilrechnung EN16931_SEPA_Prenotification \
    EN16931_Physiotherapeut; do \
    curl -sO "https://raw.githubusercontent.com/ZUGFeRD/corpus/HEAD/XML-Rechnung/CII/$f.cii.xml"; done
"""
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

RAM = "{urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100}"
RSM = "{urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100}"
UDT = "{urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100}"


def text(el, *path):
    cur = el
    for p in path:
        if cur is None:
            return None
        cur = cur.find(p)
    if cur is None or cur.text is None:
        return None
    return cur.text.strip() or None


def iso_date(el):
    """IssueDateTime/DueDateDateTime -> ISO. format 102 is YYYYMMDD; anything else
    with dashes is already ISO. An unrecognized format is left as printed, not guessed."""
    dt = el.find(f"{UDT}DateTimeString") if el is not None else None
    if dt is None or not dt.text:
        return None
    v = dt.text.strip()
    fmt = (dt.attrib or {}).get("format", "")
    if fmt == "102" and re.fullmatch(r"\d{8}", v):
        return f"{v[0:4]}-{v[4:6]}-{v[6:8]}"
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        return v
    return v  # as printed — the accuracy run compares exactly, so an odd format shows up as a miss, not a lie


def num(v):
    if v is None:
        return None
    try:
        f = float(v)
        return int(f) if f == int(f) else f
    except ValueError:
        return v


def derive(xml_path):
    root = ET.parse(xml_path).getroot()
    hdr = root.find(f"{RSM}ExchangedDocument")
    sct = root.find(f"{RSM}SupplyChainTradeTransaction")
    seller = sct.find(f"{RAM}ApplicableHeaderTradeAgreement/{RAM}SellerTradeParty") if sct is not None else None
    settle = sct.find(f"{RAM}ApplicableHeaderTradeSettlement") if sct is not None else None
    summ = settle.find(f"{RAM}SpecifiedTradeSettlementHeaderMonetarySummation") if settle is not None else None
    pay = settle.find(f"{RAM}SpecifiedTradePaymentTerms") if settle is not None else None

    vendor = text(seller, f"{RAM}Name")
    if vendor is None and seller is not None:
        ple = seller.find(f"{RAM}PartyLegalEntity")
        vendor = text(ple, f"{RAM}RegistrationName")

    return {
        "vendor": vendor,
        "invoice_number": text(hdr, f"{RAM}ID"),
        "date": iso_date(hdr.find(f"{RAM}IssueDateTime") if hdr is not None else None),
        "due_date": iso_date(pay.find(f"{RAM}DueDateDateTime") if pay is not None else None),
        "currency": text(settle, f"{RAM}InvoiceCurrencyCode") or text(settle, f"{RAM}DocumentCurrencyCode"),
        "subtotal": num(text(summ, f"{RAM}TaxBasisTotalAmount")),
        "tax": num(text(summ, f"{RAM}TaxTotalAmount")),
        "total": num(text(summ, f"{RAM}GrandTotalAmount")),
    }


def main():
    xml_dir = sys.argv[1]
    entries = []
    for name in sorted(os.listdir(xml_dir)):
        if not name.endswith(".xml"):
            continue
        truth = derive(os.path.join(xml_dir, name))
        stem = re.sub(r"\.cii\.xml$|\.xml$", "", name)
        clean = {k: v for k, v in truth.items() if v is not None and v != ""}
        entries.append({"stem": stem, "truth": clean})
    print(json.dumps(entries, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
