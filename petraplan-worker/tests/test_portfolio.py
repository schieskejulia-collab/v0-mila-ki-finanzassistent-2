import json,tempfile,unittest
from pathlib import Path
from hashlib import sha256
from copy import deepcopy
from backend.ingestion.portfolio import compare_portfolio
from backend.ingestion.fachchecks import review_signals
from backend.ingestion.invoice import project_invoice
from bestand import select_files,record_review,write_json

def case(i,seller="DE123456788",num="A1",amount="10",source=None,xml=None,currency="EUR",tech="READY_FOR_REVIEW"):
    return {"id":i,"inputName":i+".xml","inputSha256":source or "src-"+i,
            "projection":{"sourceSha256":xml or "xml-"+i,"duplicateSignals":{"number":num,"amount":amount,"currency":currency,
            "seller":{"identifiers":[{"kind":"vat","value":seller}]} if seller else {"identifiers":[]}}},
            "technicalDecision":{"status":tech,"releaseAllowed":False,"blockers":[]}}
class PortfolioTest(unittest.TestCase):
    def test_conflict_symmetric_independent_of_order(self):
        a,b=case("C001"),case("C002",amount="11")
        x=compare_portfolio([a,b]);self.assertEqual(x,compare_portfolio([b,a]))
        self.assertEqual(x["findings"][0]["code"],"PP-BATCH-NUMBER-AMOUNT-CONFLICT")
        self.assertEqual(x["byCase"]["C001"],x["byCase"]["C002"])
    def test_exact_file_and_xml(self):
        a=case("C001",source="same",xml="x")
        b=case("C002",source="same",xml="x")
        c=case("C003",source="pdf",xml="x")
        hits=compare_portfolio([a,b,c])["findings"]
        self.assertEqual([x["code"] for x in hits],["PP-BATCH-EXACT-FILE","PP-BATCH-EXACT-INVOICE-XML","PP-BATCH-EXACT-INVOICE-XML"])
    def test_same_number_different_seller_no_false_match(self):
        self.assertEqual(compare_portfolio([case("C001"),case("C002",seller="DE111111125")])["findings"],[])
    def test_different_number_no_false_match(self):
        self.assertEqual(compare_portfolio([case("C001"),case("C002",num="B1")])["findings"],[])
    def test_missing_identity_is_explicit(self):
        r=compare_portfolio([case("C001",seller=None),case("C002")])
        self.assertEqual(r["findings"],[])
        self.assertEqual(r["coverage"]["C001"],"LIMITED_IDENTITY_COVERAGE")
    def test_currency_difference_flagged_even_equal_number(self):
        self.assertEqual(compare_portfolio([case("C001"),case("C002",currency="CHF")])["findings"][0]["code"],"PP-BATCH-NUMBER-AMOUNT-CONFLICT")
    def test_same_amount_different_source_no_automatic_dedup(self):
        self.assertEqual(compare_portfolio([case("C001"),case("C002")])["findings"][0]["code"],"PP-BATCH-SAME-NUMBER-DIFFERENT-XML")
    def test_rejected_peer_keeps_technical_reasons(self):
        f=compare_portfolio([case("C001"),case("C002",tech="BLOCKED")])["findings"][0]
        self.assertEqual(f["technicalStatuses"],["READY_FOR_REVIEW","BLOCKED"])
    def test_selected_folder_refuses_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp);(d/"real.xml").write_text("<x/>");(d/"link.xml").symlink_to(d/"real.xml")
            with self.assertRaises(ValueError):select_files(d)
    def test_review_bound_and_nonrelease_and_tamper(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp);p=d/"C001";p.mkdir()
            evidence={"id":"C001","inputSha256":"original","technicalEvidence":None}
            h=write_json(p/"case.json",evidence)
            manifest={"cases":[{"id":"C001","inputSha256":"original","caseEvidenceSha256":h,"decision":{"status":"BLOCKED","releaseAllowed":False,"blockers":["OLD"]}}]}
            write_json(d/"bestand.json",manifest)
            old=(d/"bestand.json").read_bytes()
            note=record_review(d,"C001","Test","Betrag klären")
            n=json.loads(note.read_text())
            self.assertFalse(n["releaseAllowed"]);self.assertEqual(n["existingDecision"]["blockers"],["OLD"])
            self.assertEqual((d/"bestand.json").read_bytes(),old)
            (p/"case.json").write_text("{}")
            with self.assertRaises(ValueError):record_review(d,"C001","Test","erneut")
    def test_cii_due_and_vat(self):
        xml=b'''<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100"><rsm:ExchangedDocument><ram:ID>C1</ram:ID><ram:TypeCode>380</ram:TypeCode><ram:IssueDateTime><udt:DateTimeString format="102">20261025</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument><rsm:SupplyChainTradeTransaction><ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">DE 123456878</ram:ID></ram:SpecifiedTaxRegistration></ram:SellerTradeParty></ram:ApplicableHeaderTradeAgreement><ram:ApplicableHeaderTradeSettlement><ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime><udt:DateTimeString format="102">20261024</udt:DateTimeString></ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms></ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>'''
        p=project_invoice(xml);r=review_signals(xml,p)
        self.assertTrue(r["applicable"])
        self.assertEqual({f["code"] for f in r["findings"]},{"PP-DE-VAT-CHECKSUM","PP-DUE-BEFORE-ISSUE"})
if __name__=="__main__":unittest.main()
