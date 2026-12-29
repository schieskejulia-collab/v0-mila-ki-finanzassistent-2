"""Local folder processing and hash-bound human review queue."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
from xml.sax.saxutils import escape

from pruefen import ROOT, LIMIT, verify_resources, digest
from backend.ingestion.invoice import project_invoice, read_limited, parse_xml, read_kosit_report, decide
from backend.ingestion.fachchecks import review_signals,combine_decision
from backend.ingestion.portfolio import compare_portfolio

VERSION="PetraPlan Lokal v1.2"
MAX_FILES=100
MAX_TOTAL=128*1024*1024
MAX_REPORT=32*1024*1024

def now():return datetime.now(timezone.utc).isoformat()

def write_json(path,value):
    raw=json.dumps(value,ensure_ascii=False,indent=2).encode("utf-8")
    with path.open("xb") as f:f.write(raw)
    return sha256(raw).hexdigest()

def select_files(folder):
    if not folder.is_dir() or folder.is_symlink():
        raise ValueError("Lokalen regulären Rechnungsordner auswählen.")
    files=sorted(p for p in folder.iterdir() if p.suffix.lower() in {".xml",".pdf"})
    if not files or len(files)>MAX_FILES:
        raise ValueError("1 bis 100 XML/PDF-Dateien im gewählten Ordner erforderlich.")
    sizes=[]
    for p in files:
        info=p.lstat()
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("Keine symbolischen Links oder Sonderdateien im Rechnungsbestand.")
        if info.st_size>LIMIT:
            raise ValueError(f"{p.name}: Größenlimit überschritten; nichts stillschweigend ausgelassen.")
        sizes.append(info.st_size)
    if sum(sizes)>MAX_TOTAL:
        raise ValueError("Bestand überschreitet 128 MiB; in ausdrücklich getrennte Prüfläufe aufteilen.")
    return files

def stage_case(file, case_id, work):
    c={"id":case_id,"inputName":file.name,"inputSha256":None,"projection":None,"pdfEvidence":None,
       "technicalEvidence":None,"resourceVerification":False,"inputError":None}
    try:
        # Refuse symlinks even if replaced after the inventory check.
        flags=os.O_RDONLY | getattr(os,"O_NOFOLLOW",0) | getattr(os,"O_NONBLOCK",0)
        fd=os.open(file,flags)
        with os.fdopen(fd,"rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):raise ValueError("Eingabe nicht regulär.")
            data=stream.read(LIMIT+1)
        if len(data)>LIMIT:raise ValueError("Eingabe überschreitet 8 MiB.")
        c["inputSha256"]=sha256(data).hexdigest()
        if data.startswith(b"%PDF-"):
            from backend.ingestion.invoice_pdf import inspect
            xml,c["pdfEvidence"]=inspect(data);c["kind"]="PDF/CII"
        else:
            xml=data;c["kind"]="XML"
        c["projection"]=project_invoice(xml)
        c["localReview"]=review_signals(xml,c["projection"])
        p=work/(case_id+".xml")
        p.write_bytes(xml)
        return c,p
    except Exception as exc:
        c["inputError"]=str(exc)
        return c,None

def validate_set(staged,resources,work,out,report_root):
    meta={"attempted":len(staged),"exitCode":None,"complete":False,"error":None}
    if not staged:
        meta["error"]="Keine parsefähige Rechnung."
        return meta
    try:
        jar,scenarios=verify_resources(resources)
        jar,scenarios=jar.resolve(),scenarios.resolve()
        config=parse_xml(read_limited(scenarios,2*1024*1024),2*1024*1024)
        rule_root=scenarios.parent/"resources"
        rule_manifest=[(f.relative_to(rule_root).as_posix(),digest(f)) for f in sorted(rule_root.rglob("*")) if f.is_file()]
        pinned={"validatorJarSha256":digest(jar),"scenariosSha256":digest(scenarios),"ruleResourcesSha256":sha256(json.dumps(rule_manifest,separators=(",",":")).encode()).hexdigest()}
        meta["pinned"]=pinned
        for c,p in staged:c["resourceVerification"]=True
        env=dict(os.environ);env.setdefault("JAVA_TOOL_OPTIONS","-XX:ActiveProcessorCount=2 -Xmx512m")
        cmd=["java","-jar",str(jar),"-s",str(scenarios),"-r",str(scenarios.parent),"-o",str(report_root.resolve()),*[str(p.resolve()) for c,p in staged]]
        with (out/"kosit-console.log").open("xb") as log:
            proc=subprocess.run(cmd,cwd=work,stdout=log,stderr=subprocess.STDOUT,env=env,timeout=min(300,90+5*len(staged)),check=False)
        meta["exitCode"]=proc.returncode
        if not 0<=proc.returncode<=len(staged):
            raise ValueError("Unzulässiger KoSIT-Batch-Exitcode.")
        rejects=0
        for c,p in staged:
            raw=read_limited(report_root/(p.stem+"-report.xml"),MAX_REPORT)
            projection=c["projection"]
            f=projection["fields"]["BT-24"]
            profile=f["values"][0]["original"] if f["status"]=="observed" else None
            e=read_kosit_report(raw,projection["sourceSha256"],syntax=projection["syntax"],profile=profile,configuration=config)
            if e["validatorDecision"] not in {"accept","reject"}:
                raise ValueError("Unbekannte KoSIT-Entscheidung.")
            rejects+=e["validatorDecision"]=="reject"
            e.update(pinned);c["technicalEvidence"]=e
            target=out/c["id"];target.mkdir()
            with (target/"kosit-original.xml").open("xb") as f_out:f_out.write(raw)
        if rejects!=proc.returncode:
            raise ValueError("Batch-Exitcode stimmt nicht mit Zahl abgelehnter Prüfbelege überein.")
        meta["rejections"]=rejects
        meta["complete"]=True
    except Exception as exc:
        meta["error"]=str(exc)
    return meta

def run(folder,resources,out):
    files=select_files(folder)
    out.mkdir(parents=True,exist_ok=True)
    job=Path(tempfile.mkdtemp(prefix="bestand-",dir=out))
    cases=[]
    with tempfile.TemporaryDirectory(prefix="petraplan-stage-") as tmp:
        work=Path(tmp);report_root=work/"reports";report_root.mkdir()
        staged=[]
        for i,file in enumerate(files,start=1):
            c,p=stage_case(file,f"C{i:03d}",work);cases.append(c)
            if p:staged.append((c,p))
        meta=validate_set(staged,resources,work,job,report_root)
    for c in cases:
        p=c.get("projection")
        if c.get("inputError") or p is None:
            d={"status":"BLOCKED","releaseAllowed":False,"blockers":["PP-INPUT-ERROR: "+str(c.get("inputError"))]}
        else:
            d=decide(p,c["technicalEvidence"])
            if not meta["complete"]:
                d["blockers"].append("PP-BATCH-VALIDATOR-INCOMPLETE")
            pdf=c.get("pdfEvidence")
            if pdf:
                c["manualVisualConfirmationRequired"]=True
                if pdf["status"]!="NEEDS_VISUAL_CONFIRMATION":d["blockers"].append("PDF_XML_PAYABLE_"+pdf["status"])
            if d["blockers"]:d["status"]="BLOCKED"
        c["technicalDecision"]=d
        c["localDecision"]=combine_decision(d,c.get("localReview",{}).get("findings",[]))
    portfolio=compare_portfolio(cases)
    all_findings={f["id"]:f for f in portfolio["findings"]}
    for c in cases:
        c["portfolioFindingIds"]=portfolio["byCase"][c["id"]]
        c["identityCoverage"]=portfolio["coverage"][c["id"]]
        portfolio_checks=[all_findings[i] for i in c["portfolioFindingIds"]]
        if c.get("projection") and c["identityCoverage"]=="LIMITED_IDENTITY_COVERAGE":
            portfolio_checks.append({"code":"PP-BATCH-IDENTITY-NOT-COMPARABLE"})
        combined=combine_decision(c["localDecision"],portfolio_checks)
        combined["blockers"]=list(dict.fromkeys(combined["blockers"]))
        c["decision"]=combined
        p=job/c["id"];p.mkdir(exist_ok=True)
        c["caseEvidenceSha256"]=write_json(p/"case.json",c)
    manifest={"version":VERSION,"timestampUTC":now(),"scope":"nur ausgewählter Ordner; keine Historie außerhalb des Bestands",
              "technicalRun":meta,"portfolio":portfolio,"cases":[{k:c.get(k) for k in ("id","inputName","inputSha256","identityCoverage","technicalDecision","localDecision","decision","portfolioFindingIds","caseEvidenceSha256")} for c in cases],
              "counts":{"total":len(cases),"technicalBlocked":sum(c["technicalDecision"]["status"]=="BLOCKED" for c in cases),
                        "blocked":sum(c["decision"]["status"]=="BLOCKED" for c in cases),"reviewReady":sum(c["decision"]["status"]=="READY_FOR_REVIEW" for c in cases),
                        "conflictPairs":len(portfolio["findings"]),"conflictCases":sum(bool(c["portfolioFindingIds"]) for c in cases),"limitedIdentity":sum(c["identityCoverage"]=="LIMITED_IDENTITY_COVERAGE" for c in cases)},
              "releaseAllowed":False}
    write_json(job/"bestand.json",manifest)
    write_batch_pdf(manifest,job/"Bestandspruefung.pdf")
    return job,manifest

def write_batch_pdf(manifest,path):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet,ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate,Paragraph,Table,TableStyle,Spacer
    styles=getSampleStyleSheet();styles.add(ParagraphStyle(name="BatchSmall",fontName="Helvetica",fontSize=9,leading=12,spaceAfter=5,splitLongWords=True))
    s=[]
    def p(value,style="BatchSmall"):s.append(Paragraph(escape(str(value)),styles[style]))
    def heading(value):s.append(Spacer(1,8));p(value,"Heading2")
    def table(rows,widths):
        t=Table([[Paragraph(escape(str(x)),styles["BatchSmall"]) for x in row] for row in rows],colWidths=widths,repeatRows=1)
        t.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#e4e9ec")),("VALIGN",(0,0),(-1,-1),"TOP"),("LINEBELOW",(0,0),(-1,0),.7,colors.HexColor("#9da8ae")),("LINEBELOW",(0,1),(-1,-1),.3,colors.HexColor("#d5dce1"))]));s.append(t)
    p("PetraPlan | Bestandsprüfung","Title")
    c=manifest["counts"];p(f"{c['total']} Dateien | {c['blocked']} gestoppt | {c['reviewReady']} fachlich prüfbereit")
    p(f"{c['conflictPairs']} Verdachtspaare in {c['conflictCases']} Dateien. Keine Zahlungs- oder Buchungsfreigabe.")
    p("KoSIT-Batch vollständig: "+("ja" if manifest["technicalRun"]["complete"] else "nein – technischer Stopp"))
    heading("Rechnungsbestand")
    table([["ID / Datei","Technischer Status","Gesamtergebnis","Konflikte"]]+[[r["id"]+" "+r["inputName"],r["technicalDecision"]["status"],r["decision"]["status"],", ".join(r["portfolioFindingIds"]) or "-"] for r in manifest["cases"]],[187,118,116,63])
    p("Eingeschränkte Identitätsabdeckung: "+(", ".join(r["id"] for r in manifest["cases"] if r["identityCoverage"]=="LIMITED_IDENTITY_COVERAGE") or "keine"))
    heading("Verdachtspaare – beide Seiten offen")
    for f in manifest["portfolio"]["findings"]:
        p(f["id"]+": "+" / ".join(f["fileNames"])+" | "+f["code"])
        p("Rechnungsnummern: "+str(f["numbers"])+" | Beträge: "+str(f["amounts"]))
    if not manifest["portfolio"]["findings"]:p("Kein Konflikt im ausgewählten Vergleichsumfang erkannt.")
    heading("Prüfgrenzen")
    p("Nur explizit ausgewählter lokaler Ordner. Verkäufer- und Käufer-Identitäten beruhen auf Dokumentangaben. Keine automatische wirtschaftliche Dublettenentscheidung, außerhalb des Ordners keine Historie. Unklare Identität ist kein Nachweis der Dublettenfreiheit. Technische und fachliche Sperren bleiben erhalten; alle Freigabeflags sind false.")
    p("Vollständige Hashes, Feldpfade, Prüfgründe und Original-KoSIT-Berichte befinden sich in den JSON-/XML-Nachweisen. Prüfungen sind lokal, ohne Datenbank, Hosting oder Upload.")
    def footer(canvas,doc):
        canvas.setFont("Helvetica",8);canvas.setFillColor(colors.HexColor("#56616c"));canvas.drawString(55,30,"PetraPlan | Bestandsprüfung");canvas.drawRightString(A4[0]-55,30,str(doc.page))
    SimpleDocTemplate(str(path),pagesize=A4,leftMargin=55,rightMargin=55,topMargin=40,bottomMargin=48).build(s,onFirstPage=footer,onLaterPages=footer)

def record_review(job,case_id,reviewer,note):
    if not reviewer.strip() or not note.strip() or len(reviewer)>120 or len(note)>4000:
        raise ValueError("Reviewer und begründete Notiz erforderlich.")
    original=read_limited(job/"bestand.json",MAX_REPORT)
    manifest=json.loads(original)
    matches=[c for c in manifest["cases"] if c["id"]==case_id]
    if len(matches)!=1 or not __import__("re").fullmatch(r"C[0-9]{3}",case_id):
        raise ValueError("Unbekannte Fall-ID.")
    case=matches[0]
    raw=read_limited(job/case_id/"case.json",MAX_REPORT)
    if sha256(raw).hexdigest()!=case["caseEvidenceSha256"]:
        raise ValueError("Fallnachweis verändert; Review verweigert.")
    d=json.loads(raw)
    if d["id"]!=case_id or d["inputSha256"]!=case["inputSha256"]:
        raise ValueError("Fallidentität stimmt nicht.")
    evidence=d.get("technicalEvidence")
    if evidence:
        if sha256(read_limited(job/case_id/"kosit-original.xml",MAX_REPORT)).hexdigest()!=evidence["reportSha256"]:
            raise ValueError("Original-Prüfbeleg verändert; Review verweigert.")
    record={"type":"LOCAL_REVIEW_NOTE_ONLY","timestampUTC":now(),"reviewerSelfDeclared":reviewer.strip(),
            "note":note.strip(),"caseId":case_id,"batchSha256":sha256(original).hexdigest(),
            "caseEvidenceSha256":case["caseEvidenceSha256"],"inputSha256":case["inputSha256"],
            "existingDecision":case["decision"],"releaseAllowed":False,
            "authority":"SELF_DECLARED_LOCAL_NOTE_NOT_AUTHENTICATED_OR_IMMUTABLE"}
    review_dir=job/"review-notes";review_dir.mkdir(exist_ok=True)
    path=review_dir/(case_id+"-"+sha256(json.dumps(record,sort_keys=True).encode()).hexdigest()[:20]+".json")
    write_json(path,record)
    return path

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="cmd",required=True)
    b=sub.add_parser("check",help="Lokalen Ordner mit XML/PDF prüfen")
    b.add_argument("folder",type=Path);b.add_argument("--resources",type=Path,default=ROOT/"resources")
    b.add_argument("--out",type=Path,default=ROOT/"ergebnisse")
    r=sub.add_parser("review-note",help="Begründete, lokale Notiz hinzufügen; keine Freigabe")
    r.add_argument("job",type=Path);r.add_argument("case_id");r.add_argument("--reviewer",required=True);r.add_argument("--note",required=True)
    args=parser.parse_args()
    if args.cmd=="review-note":
        print(record_review(args.job,args.case_id,args.reviewer,args.note));return 0
    job,manifest=run(args.folder,args.resources,args.out)
    print(json.dumps(manifest["counts"],ensure_ascii=False),job)
    return int(manifest["counts"]["blocked"]>0)
if __name__=="__main__":raise SystemExit(main())
