import unittest
from backend.ingestion.invoice import project_invoice
from backend.ingestion.fachchecks import de_vat_checksum,review_signals,compare_reference,combine_decision

def sample(number="A-1",vat="DE123456788",issue="2026-03-01",due="2026-03-30",delivery="2026-03-01",amount="100.00"):
    return f'''<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
    <cbc:ID>{number}</cbc:ID><cbc:IssueDate>{issue}</cbc:IssueDate><cbc:DueDate>{due}</cbc:DueDate><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
    <cac:AccountingSupplierParty><cac:Party><cac:PartyTaxScheme><cbc:CompanyID>{vat}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme></cac:Party></cac:AccountingSupplierParty>
    <cac:Delivery><cbc:ActualDeliveryDate>{delivery}</cbc:ActualDeliveryDate></cac:Delivery>
    <cac:LegalMonetaryTotal><cbc:PayableAmount currencyID="EUR">{amount}</cbc:PayableAmount></cac:LegalMonetaryTotal></Invoice>'''.encode()

def findings(data):
    return [f["code"] for f in review_signals(data,project_invoice(data))["findings"]]

class LocalReviewTest(unittest.TestCase):
    def test_vat_checksum_not_existence(self):
        for identifier in ("DE123456788","DE111111125"):
            self.assertTrue(de_vat_checksum(identifier))
        self.assertFalse(de_vat_checksum("DE123456878"))
        self.assertIsNone(de_vat_checksum("FR123456788"))
    def test_due_dates(self):
        self.assertIn("PP-DUE-BEFORE-ISSUE",findings(sample(due="2026-02-28")))
        self.assertNotIn("PP-DUE-BEFORE-ISSUE",findings(sample(due="2026-03-01")))
        self.assertNotIn("PP-DUE-BEFORE-ISSUE",findings(sample(due="2026-04-01")))
    def test_delivery_threshold(self):
        self.assertIn("PP-DELIVERY-FAR-AFTER-ISSUE",findings(sample(delivery="2027-03-01")))
        self.assertNotIn("PP-DELIVERY-FAR-AFTER-ISSUE",findings(sample(delivery="2026-04-01")))
    def test_invalid_vat_is_local_review(self):
        self.assertIn("PP-DE-VAT-CHECKSUM",findings(sample(vat="DE123456878")))
        self.assertNotIn("PP-DE-VAT-CHECKSUM",findings(sample()))
    def test_same_supplier_number_different_amount(self):
        a,b=project_invoice(sample()),project_invoice(sample(amount="101.00"))
        self.assertEqual(compare_reference(b,a,"old.xml")["findings"][0]["code"],"PP-DUPLICATE-NUMBER-AMOUNT-CONFLICT")
    def test_different_supplier_or_number_not_conflict(self):
        a=project_invoice(sample())
        for data in (sample(vat="DE111111125"),sample(number="B-2")):
            self.assertFalse(compare_reference(project_invoice(data),a,"old.xml")["findings"])
    def test_same_source_repeat(self):
        a=project_invoice(sample())
        self.assertEqual(compare_reference(a,a,"old.xml")["status"],"EXACT_SOURCE_REPEAT")
    def test_hold_preserves_original_technical_reasons(self):
        original={"status":"BLOCKED","blockers":["KOSIT_REJECTED"],"releaseAllowed":False}
        d=combine_decision(original,[{"code":"PP-LOCAL"}])
        self.assertEqual(d["blockers"],["KOSIT_REJECTED","PP-LOCAL"])
        self.assertEqual(original["blockers"],["KOSIT_REJECTED"])
        self.assertFalse(d["releaseAllowed"])
    def test_unsupported_scope_not_inferred(self):
        self.assertFalse(review_signals(b"",{"syntax":"OTHER"})["applicable"])

if __name__=="__main__":
    unittest.main()
