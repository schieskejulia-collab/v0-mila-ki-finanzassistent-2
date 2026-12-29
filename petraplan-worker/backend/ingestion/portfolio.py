"""Symmetric, set-scoped invoice comparison; no source is chosen as truth."""
from itertools import combinations

POLICY="petraplan-portfolio-v1"

def _signals(case):
    return (case.get("projection") or {}).get("duplicateSignals") or {}

def _seller(s):
    return {(i["kind"],i["value"]) for i in s.get("seller",{}).get("identifiers",[]) if i.get("kind") and i.get("value")}

def _buyer(s):
    return {(i["kind"],i["value"]) for i in s.get("buyer",{}).get("identifiers",[]) if i.get("kind") and i.get("value")}

def _pair(a,b):
    sa,sb=_signals(a),_signals(b)
    ha,hb=a.get("inputSha256"),b.get("inputSha256")
    xa,xb=(a.get("projection") or {}).get("sourceSha256"),(b.get("projection") or {}).get("sourceSha256")
    common=_seller(sa)&_seller(sb)
    code=None
    if ha and ha==hb:
        code="PP-BATCH-EXACT-FILE"
    elif xa and xa==xb:
        code="PP-BATCH-EXACT-INVOICE-XML"
    elif common and sa.get("number") and sa["number"]==sb.get("number"):
        aa=(sa.get("amount"),sa.get("currency"));ab=(sb.get("amount"),sb.get("currency"))
        code="PP-BATCH-NUMBER-AMOUNT-CONFLICT" if all(v is not None for v in aa+ab) and aa!=ab else "PP-BATCH-SAME-NUMBER-DIFFERENT-XML"
    if not code:
        return None
    return {"code":code,"severity":"manual_review","caseIds":[a["id"],b["id"]],
            "fileNames":[a["inputName"],b["inputName"]],"fileHashes":[ha,hb],"xmlHashes":[xa,xb],
            "numbers":[sa.get("number"),sb.get("number")],
            "amounts":[{"value":s.get("amount"),"currency":s.get("currency")} for s in (sa,sb)],
            "technicalStatuses":[a.get("technicalDecision",{}).get("status"),b.get("technicalDecision",{}).get("status")],
            "authority":"DOCUMENT_CLAIMS_ONLY","message":"Beide Belege fachlich vergleichen. Kein Original und keine wirtschaftliche Dublette automatisch bestimmt."}

def compare_portfolio(cases):
    ids=[c["id"] for c in cases]
    if len(set(ids))!=len(ids):
        raise ValueError("Case IDs must be unique")
    findings=[]
    by_case={i:[] for i in ids}
    for a,b in combinations(sorted(cases,key=lambda c:c["id"]),2):
        hit=_pair(a,b)
        if hit:
            hit["id"]=f"F{len(findings)+1:04d}"
            findings.append(hit)
            for i in hit["caseIds"]:
                by_case[i].append(hit["id"])
    coverage={}
    for c in cases:
        s=_signals(c)
        coverage[c["id"]]="COMPARED_OBSERVED_SUPPLIER_NUMBER" if _seller(s) and s.get("number") else "LIMITED_IDENTITY_COVERAGE"
    return {"policy":POLICY,"scope":"selected local folder only","findings":findings,"byCase":by_case,"coverage":coverage}
