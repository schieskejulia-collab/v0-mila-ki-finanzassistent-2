"""Conservative local review signals; not legal or economic verdicts."""
import re
from datetime import date
from .invoice import parse_xml, NS, project_invoice

POLICY = "petraplan-local-ubl-cii-review-v2"
DELIVERY_DAYS = 180  # pilot heuristic, not a normative invoice rule


def de_vat_checksum(value):
    """ISO 7064 MOD 11,10 for DE + nine digits; not an existence lookup."""
    if not isinstance(value, str) or not re.fullmatch(r"DE[0-9]{9}", value):
        return None
    product = 10
    for char in value[2:-1]:
        product = 2 * (((product + int(char)) % 10) or 10) % 11
    return (11 - product) % 10 == int(value[-1])


def field_date(projection, term):
    field = projection["fields"].get(term, {})
    values = field.get("values", [])
    if field.get("status") != "observed" or len(values) != 1:
        return None
    try:
        return date.fromisoformat(values[0]["isoDate"])
    except (ValueError, KeyError):
        return None


def review_signals(xml, projection):
    syntax=projection["syntax"]
    result = {"policy": POLICY, "scope":"UBL Invoice / CII Invoice", "applicable":syntax in {"UBL","CII"},
              "deliveryThresholdDays":DELIVERY_DAYS, "findings":[]}
    if not result["applicable"]:
        return result
    findings = result["findings"]
    root = parse_xml(xml, 8*1024*1024)
    issue = field_date(projection, "BT-2")
    if syntax=="UBL":
        due_nodes = root.findall("cbc:DueDate",NS)
        pattern = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
    else:
        due_nodes=root.findall("rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradePaymentTerms/ram:DueDateDateTime/udt:DateTimeString",NS)
        pattern=r"[0-9]{8}"
    due = None
    if len(due_nodes)==1 and (syntax=="UBL" or due_nodes[0].get("format")=="102") and re.fullmatch(pattern,due_nodes[0].text or ""):
        try:
            due = date.fromisoformat(due_nodes[0].text)
        except ValueError:
            pass
    result["dueDateCoverage"]="ONE_VALID_DATE" if due is not None else "MISSING_OR_UNCOMPARABLE"
    if issue is not None and due is not None and due < issue:
        findings.append({"code":"PP-DUE-BEFORE-ISSUE","term":"BT-9","issueDate":issue.isoformat(),"dueDate":due.isoformat(),
                         "message":"Fälligkeit vor Rechnungsausstellung; fachlich klären.", "severity":"manual_review"})
    delivery = field_date(projection,"BT-72")
    if issue is not None and delivery is not None and (delivery-issue).days > DELIVERY_DAYS:
        findings.append({"code":"PP-DELIVERY-FAR-AFTER-ISSUE","term":"BT-72","issueDate":issue.isoformat(),
                         "deliveryDate":delivery.isoformat(),"days":(delivery-issue).days,
                         "message":"Lieferdatum mehr als 180 Tage nach Rechnungsausstellung; Pilot-Plausibilitätsgrenze, kein Normverstoß.",
                         "severity":"manual_review"})
    registrations=[]
    if syntax=="UBL":
        for role,term,path in [("seller","BT-31","cac:AccountingSupplierParty/cac:Party/cac:PartyTaxScheme"),
                               ("buyer","BT-48","cac:AccountingCustomerParty/cac:Party/cac:PartyTaxScheme")]:
            for idx,tax in enumerate(root.findall(path,NS),start=1):
                ids=tax.findall("cbc:CompanyID",NS);schemes=tax.findall("cac:TaxScheme/cbc:ID",NS)
                if len(ids)==1 and len(schemes)==1 and schemes[0].text=="VAT":
                    registrations.append((role,term,f"{path}[{idx}]/cbc:CompanyID",ids[0].text or ""))
    else:
        prefix="rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/"
        for role,term,party in [("seller","BT-31","ram:SellerTradeParty"),("buyer","BT-48","ram:BuyerTradeParty")]:
            path=prefix+party+"/ram:SpecifiedTaxRegistration"
            for idx,tax in enumerate(root.findall(path,NS),start=1):
                ids=tax.findall("ram:ID",NS)
                if len(ids)==1 and ids[0].get("schemeID")=="VA":
                    registrations.append((role,term,f"{path}[{idx}]/ram:ID",ids[0].text or ""))
    for role,term,path,raw in registrations:
        normalized=re.sub(r"\s+","",raw).upper()
        if not normalized.startswith("DE"):continue
        valid=de_vat_checksum(normalized)
        if valid is not True:
            findings.append({"code":"PP-DE-VAT-CHECKSUM" if valid is False else "PP-DE-VAT-FORMAT",
                "term":term,"role":role,"path":path,"original":raw,"normalizedForChecksum":normalized,
                "message":"Deutsche USt-IdNr.: Format oder Prüfziffer auffällig. Keine Aussage über Existenz oder Inhaberschaft.",
                "severity":"manual_review"})
    return result


def compare_reference(candidate, reference, reference_name):
    """Same supplier ID + same invoice number => review signal, not duplicate verdict."""
    result = {"reference":reference_name,"referenceSha256":reference.get("sourceSha256"),
              "candidateSha256":candidate.get("sourceSha256"),"status":"NOT_COMPARABLE","findings":[]}
    if not candidate.get("sourceSha256") or not reference.get("sourceSha256"):
        return result
    if candidate["sourceSha256"]==reference["sourceSha256"]:
        result["status"]="EXACT_SOURCE_REPEAT"
        result["findings"].append({"code":"PP-EXACT-SOURCE-REPEAT","term":"BT-1","severity":"manual_review",
                                   "message":"Byte-identische Rechnung bereits als Referenz ausgewählt."})
        return result
    a,b=candidate.get("duplicateSignals",{}),reference.get("duplicateSignals",{})
    def seller_ids(s):
        return {(i["kind"],i["value"]) for i in s.get("seller",{}).get("identifiers",[])
                if i.get("kind") and i.get("value")}
    ids_a,ids_b=seller_ids(a),seller_ids(b)
    if not all([a.get("number"),b.get("number"),ids_a,ids_b]):
        return result
    if not (ids_a & ids_b) or a["number"]!=b["number"]:
        result["status"]="NO_SAME_NUMBER_MATCH"
        return result
    result["status"]="SAME_SUPPLIER_NUMBER_DIFFERENT_SOURCE"
    amounts=(a.get("amount"),b.get("amount"),a.get("currency"),b.get("currency"))
    different_amount=all(v is not None for v in amounts) and (amounts[0],amounts[2])!=(amounts[1],amounts[3])
    result["findings"].append({"code":"PP-DUPLICATE-NUMBER-AMOUNT-CONFLICT" if different_amount else "PP-DUPLICATE-NUMBER-DIFFERENT-SOURCE",
          "term":"BT-1","invoiceNumber":a["number"],"candidateAmount":amounts[0],"candidateCurrency":amounts[2],
          "referenceAmount":amounts[1],"referenceCurrency":amounts[3],
          "severity":"manual_review","message":"Gleiche beobachtete Lieferanten-ID und Rechnungsnummer, aber verschiedene Originalhashes. Revision/Dublette fachlich prüfen."})
    return result


def combine_decision(technical, findings):
    d={**technical,"blockers":list(technical["blockers"]),"releaseAllowed":False}
    for item in findings:
        d["blockers"].append(item["code"])
    if findings:
        d["status"]="BLOCKED"
    return d
