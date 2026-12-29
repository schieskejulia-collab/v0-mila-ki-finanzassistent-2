"""Conservative PDF/A-3B + single CII attachment gate for the local Mila pilot."""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import re
import subprocess
import tempfile

from .invoice import parse_xml
from .kosit_contract import XR, EN

VERSION = "1.28.2"
JAR_SHA256 = "442bf0d7f53f9ce30caa7b4d350ca9b0d86084b8cafe60ed4e6d67778a597c22"
MAX_REPORT = 4 * 1024 * 1024
FX = "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"
PDFAID = "http://www.aiim.org/pdfa/ns/id/"
RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
POLICY = "MILA-PP-HYBRID-PILOT-1"


def field(projection, term):
    f = projection["fields"].get(term, {})
    v = f.get("values", [])
    return v[0].get("original") if f.get("status") == "observed" and len(v) == 1 else None


def german_iban(value):
    if not isinstance(value, str):
        return None
    s = value.replace(" ", "").upper()
    if not re.fullmatch(r"DE[0-9]{20}", s):
        return None
    return s if int(s[4:] + "1314" + s[2:4]) % 97 == 1 else None


def metadata_value(root, namespace, name):
    key = f"{{{namespace}}}{name}"
    values = [n.text for n in root.iter(key)]
    values += [n.attrib[key] for n in root.iter(f"{{{RDF}}}Description") if key in n.attrib]
    return values[0] if len(values) == 1 else None


def check_container(pdf, xml, projection, ocr):
    """Use a second parser for a strict, simple single-attachment subset. No guessing."""
    digest = sha256(pdf).hexdigest()
    result = {"policy": POLICY, "pdfSha256": digest, "xmlSha256": sha256(xml).hexdigest(),
              "attachmentName": ocr.get("attachmentName"), "status": "BLOCKED", "codes": []}
    codes = result["codes"]
    profile = field(projection, "BT-24")
    expected = {XR: ("xrechnung.xml", "XRECHNUNG"), EN: ("factur-x.xml", "EN 16931")}.get(profile)
    if expected is None:
        codes.append("HYBRID_PROFILE_UNSUPPORTED")
    else:
        try:
            from pypdf import PdfReader
            from pypdf.generic import IndirectObject, ArrayObject, DictionaryObject
            reader = PdfReader(BytesIO(pdf), strict=True)
            if reader.is_encrypted:
                raise ValueError("encrypted")
            catalog = reader.trailer["/Root"]
            # The first pilot admits only a flat, one-entry name tree and a matching
            # document-level AF reference. Complex or supplemental attachments stop.
            container = catalog["/Names"]["/EmbeddedFiles"]
            arr = container["/Names"]
            af = catalog["/AF"]
            if ("/Kids" in container or not isinstance(arr, ArrayObject) or len(arr) != 2 or
                not isinstance(af, ArrayObject) or len(af) != 1 or
                not isinstance(arr[1], IndirectObject) or not isinstance(af[0], IndirectObject) or
                (arr[1].idnum,arr[1].generation) != (af[0].idnum,af[0].generation)):
                raise ValueError("attachment name tree / association not unique")
            filespec=arr[1].get_object()
            if (not isinstance(filespec, DictionaryObject) or str(arr[0]) != expected[0] or
                filespec.get("/Type") != "/Filespec" or str(filespec.get("/F")) != expected[0] or
                str(filespec.get("/UF")) != expected[0] or filespec.get("/AFRelationship") != "/Alternative" or
                ocr.get("attachmentName") != expected[0]):
                raise ValueError("attachment metadata mismatch")
            ef=filespec["/EF"]
            if set(ef.keys()) - {"/F","/UF"} or "/F" not in ef:
                raise ValueError("unexpected file specification")
            for key in ef:
                stream=ef[key]
                if (stream.get("/Type") != "/EmbeddedFile" or stream.get("/Subtype") not in {"/text/xml","/application/xml"} or
                    stream.get_data() != xml):
                    raise ValueError("attachment streams disagree")
            # Refuse even a simple second associated file in page/annotation scope.
            for page in reader.pages:
                if "/AF" in page:
                    raise ValueError("page AF unsupported")
                for annotation in page.get("/Annots", []):
                    obj = annotation.get_object()
                    if obj.get("/Subtype") == "/FileAttachment" or "/AF" in obj:
                        raise ValueError("embedded annotation unsupported")
            metadata = catalog["/Metadata"].get_data()
            root = parse_xml(metadata, 512*1024)
            expected_xmp = {"DocumentType": "INVOICE", "DocumentFileName":expected[0],
                            "Version": "1.0", "ConformanceLevel": expected[1]}
            if (metadata_value(root,PDFAID,"part")!="3" or metadata_value(root,PDFAID,"conformance")!="B" or
                any(metadata_value(root,FX,k)!=v for k,v in expected_xmp.items())):
                codes.append("HYBRID_XMP_CONFLICT")
            else:
                result["profile"]=expected[1]
        except Exception:
            codes.append("HYBRID_CONTAINER_UNSUPPORTED")
    # OCR is deliberately limited to explicit EUR payable and one clearly observed DE IBAN.
    # An unrecognized value is NOT silently corrected. No automatic visual confirmation.
    if ocr.get("status")!="NEEDS_VISUAL_CONFIRMATION":
        codes.append("HYBRID_VISIBLE_PAYABLE_UNCLEAR_OR_DIFFERENT")
    candidates=ocr.get("candidates",[])
    if len(candidates)!=1 or candidates[0].get("currency")!="EUR" or field(projection,"BT-5")!="EUR":
        codes.append("HYBRID_VISIBLE_CURRENCY_UNCLEAR_OR_DIFFERENT")
    iban=german_iban(field(projection,"BT-84"))
    observed=ocr.get("ibanCandidates",[])
    if not iban or len(observed)!=1 or german_iban(observed[0].get("iban"))!=iban:
        codes.append("HYBRID_VISIBLE_IBAN_UNCLEAR_OR_DIFFERENT")
    if not codes:
        result["status"]="MATCHED"
    return result


def verify_pdfa(pdf, jar):
    """Real pinned veraPDF, forced flavour 3b, one input, exact original report bytes.
    veraPDF does not provide the source SHA in this report format: the wrapper binds
    the privately written and reread exact input and checks report job path/size.
    """
    digest=sha256(pdf).hexdigest()
    first={"validator":"veraPDF","version":VERSION,"profile":"3b","pdfSha256":digest,
           "jarSha256":None,"reportSha256":None,"accepted":False}
    if jar is None:
        return {**first,"code":"PDFA_VALIDATOR_NOT_CONFIGURED"}
    jar=Path(jar)
    if not jar.is_absolute() or jar.is_symlink() or not jar.is_file() or jar.stat().st_size>64*1024*1024:
        return {**first,"code":"PDFA_VALIDATOR_UNAVAILABLE"}
    jar_hash=sha256(jar.read_bytes()).hexdigest()
    if jar_hash!=JAR_SHA256:
        return {**first,"code":"PDFA_VALIDATOR_HASH_MISMATCH"}
    first["jarSha256"]=jar_hash
    try:
        with tempfile.TemporaryDirectory(prefix="petraplan-pdfa-") as tmp:
            src=Path(tmp)/"invoice.pdf"
            src.write_bytes(pdf)
            src.chmod(0o600)
            cmd=["java","-XX:ActiveProcessorCount=2","-Xmx512m","-cp",str(jar),
                 "--add-exports=java.base/sun.security.pkcs=ALL-UNNAMED",
                 "org.verapdf.apps.GreenfieldCliWrapper","-f","3b","--format","xml",
                 "--maxfailuresdisplayed","12",str(src)]
            # Capture only the bounded report file, no invoices over a network.
            raw_path=Path(tmp)/"report.xml"
            with raw_path.open("wb") as out:
                p=subprocess.run(cmd,cwd=tmp,stdout=out,stderr=subprocess.DEVNULL,timeout=45)
            if raw_path.stat().st_size>MAX_REPORT or sha256(src.read_bytes()).hexdigest()!=digest or sha256(jar.read_bytes()).hexdigest()!=jar_hash:
                return {**first,"code":"PDFA_EVIDENCE_MISMATCH"}
            raw=raw_path.read_bytes()
            r=parse_xml(raw,MAX_REPORT)
            builds=r.findall("buildInformation/releaseDetails")
            jobs=r.findall("jobs/job")
            batches=r.findall("batchSummary")
            if r.tag!="report" or len(jobs)!=1 or len(batches)!=1 or {b.get("id"):b.get("version") for b in builds}.get("core")!=VERSION:
                raise ValueError("report job contract")
            job=jobs[0];batch=batches[0]
            vals=job.findall("validationReport");items=job.findall("item")
            if len(vals)!=1 or len(items)!=1 or items[0].findtext("name")!=str(src) or items[0].get("size")!=str(len(pdf)):
                raise ValueError("wrong job")
            val=vals[0];detail=val.find("details");reports=batch.find("validationReports")
            compliant=val.get("isCompliant")
            if (compliant not in {"true","false"} or val.get("jobEndStatus")!="normal" or
                val.get("profileName")!="PDF/A-3B validation profile" or detail is None or reports is None or
                batch.get("totalJobs")!="1" or any(batch.get(k)!="0" for k in ("failedToParse","encrypted","outOfMemory","veraExceptions")) or
                reports.get("failedJobs")!="0" or reports.text.strip()!="1" or
                reports.get("compliant")!=("1" if compliant=="true" else "0") or
                reports.get("nonCompliant")!=("0" if compliant=="true" else "1") or
                (compliant=="true" and (detail.get("failedChecks")!="0" or detail.get("failedRules")!="0" or p.returncode!=0))):
                raise ValueError("invalid result contract")
            accepted=compliant=="true"
            return {**first,"accepted":accepted,"reportSha256":sha256(raw).hexdigest(),
                    "reportBase64":b64encode(raw).decode("ascii"),
                    "code":None if accepted else "PDFA_NOT_COMPLIANT"}
    except Exception:
        return {**first,"code":"PDFA_VALIDATION_FAILED"}
