"""CI-only: actual public hash-pinned fixtures, no customer documents."""
import hashlib
import json
import subprocess
import sys
import urllib.request
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent
MANIFEST = json.loads((ROOT / "engine/tests/invoice-resources.json").read_text())
RUN = ["bash", str(ROOT / "run-isolated.sh")]

def fixture(name):
    item = next(x for x in MANIFEST["inputs"] if x["filename"] == name)
    with urllib.request.urlopen(item["url"], timeout=45) as response:
        data = response.read(8 * 1024 * 1024 + 1)
    assert len(data) <= 8 * 1024 * 1024 and hashlib.sha256(data).hexdigest() == item["sha256"]
    return data

def run(label, data):
    p = subprocess.run(RUN, input=data, capture_output=True, timeout=165)
    if p.returncode:
        # Only bounded JSON result, never dump invoice contents or parser logs.
        safe = json.loads(p.stdout) if p.stdout else {}
        raise AssertionError(f"{label}: worker exit {p.returncode}; code {safe.get('code', 'NO_RESULT')}")
    result = json.loads(p.stdout)
    assert result["success"] and result["releaseAllowed"] is False
    assert all(result["isolation"].values()) and len(result["isolation"]) == 11
    d = result["data"]
    assert d["inputSha256"] == hashlib.sha256(data).hexdigest()
    assert d["releaseAllowed"] is False and d["requiresApproval"] is True
    assert d["status"] in {"BLOCKED", "READY_FOR_REVIEW"}
    assert bool(d["blockerCodes"]) == (d["status"] == "BLOCKED")
    print(json.dumps({"case":label, "status":d["status"], "technicalAccepted":d["technicalAccepted"], "resourceVerification":d["resourceVerification"], "blockers":d["blockerCodes"], "reportSha256":d["reportSha256"], "kositReportSha256":d["kositReportSha256"], "pdfaAccepted":d.get("pdfaAccepted"), "hybridMatched":d.get("hybridMatched"), "pdfaReportSha256":d.get("pdfaReportSha256"), "isolation":result["isolation"]}), flush=True)
    return d

def technical(d,accepted):
    assert d["resourceVerification"] is True
    assert d["technicalAccepted"] is accepted
    assert isinstance(d["kositReportSha256"],str) and len(d["kositReportSha256"]) == 64
    assert isinstance(d["reportSha256"],str) and len(d["reportSha256"]) == 64

def main():
    ubl,cii=fixture("0114-ubl.xml"),fixture("0114-uncefact.xml")
    technical(run("positive-public-UBL",ubl),True)
    technical(run("positive-public-CII",cii),True)
    # Modify only the corresponding XML payable field, retaining the rest.
    doc=ET.fromstring(ubl)
    node=doc.find(".//{urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2}PayableAmount")
    assert node is not None
    node.text="999999.99"
    wrong=ET.tostring(doc,encoding="utf-8",xml_declaration=True)
    d=run("invalid-payable-UBL",wrong)
    technical(d,False)
    assert d["status"]=="BLOCKED" and "KOSIT_REJECTED" in d["blockerCodes"]
    malformed=run("malformed-XML",b"<Invoice")
    assert malformed["status"]=="BLOCKED" and "INPUT_OR_OCR_ERROR" in malformed["blockerCodes"]
    for delta in ("0","1"):
        pdf=subprocess.run(RUN+["fixture",delta],input=cii,capture_output=True,timeout=165,check=True).stdout
        assert pdf.startswith(b"%PDF-")
        d=run("hybrid-control" if delta=="0" else "hybrid-payable-difference",pdf)
        assert d["status"]=="BLOCKED"  # not PDF/A and no complete hybrid proof
        if delta=="1":
            technical(d,True)
            assert "PDF_XML_PAYABLE_DIFFERENT" in d["blockerCodes"]
        else:
            assert "PDF_XML_PAYABLE_DIFFERENT" not in d["blockerCodes"]
    # Exact fixtures from the archived, generated V0.5 hybrid pilot, not invoices from users.
    pins=json.loads((ROOT/'fixtures/sha256.json').read_text())
    cases=[
        ('valid-xrechnung',True,True,None),
        ('valid-facturx-en16931',True,True,None),
        ('visible-amount-conflict',True,False,'PDF_XML_PAYABLE_DIFFERENT'),
        ('visible-bank-conflict',True,False,'HYBRID_VISIBLE_IBAN_UNCLEAR_OR_DIFFERENT'),
        ('metadata-name-conflict',True,False,'HYBRID_XMP_CONFLICT'),
        ('ordinary-pdf-with-xml',False,False,'PDFA_NOT_COMPLIANT'),
        ('duplicate-attachment',None,None,'INPUT_OR_OCR_ERROR'),
        ('no-association',False,False,'HYBRID_CONTAINER_UNSUPPORTED'),
        ('no-xml',None,None,'INPUT_OR_OCR_ERROR'),
        ('ambiguous-amount',True,False,'PDF_XML_PAYABLE_NOT_COMPARABLE'),
    ]
    assert set(pins)=={label+'.pdf' for label,_,_,_ in cases}
    for label,pdfa,hybrid,blocker in cases:
        name=label+'.pdf'; data=(ROOT/'fixtures'/name).read_bytes()
        assert hashlib.sha256(data).hexdigest()==pins[name]
        d=run('archived-'+label,data)
        assert d.get('pdfaAccepted') is pdfa and d.get('hybridMatched') is hybrid,label
        if pdfa is not None:
            technical(d,True)
            assert len(d.get('pdfaReportSha256',''))==64,label
        if blocker:
            assert d['status']=='BLOCKED' and blocker in d['blockerCodes'],label
        else:
            assert d['status']=='READY_FOR_REVIEW' and d['manualVisualConfirmationRequired'] is True,label
    print('All sixteen one-document container checks passed; no release authority.',flush=True)

if __name__=="__main__":
    main()
