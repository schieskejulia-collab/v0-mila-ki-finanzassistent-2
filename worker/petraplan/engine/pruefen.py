"""PetraPlan local pilot: no server, accounts, API or database writes."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import json
import os
import shutil
import stat
import subprocess
import tempfile
import urllib.request
import zipfile
from xml.sax.saxutils import escape

from backend.ingestion.invoice import project_invoice, run_kosit, decide, read_limited
from backend.ingestion.fachchecks import review_signals, compare_reference, combine_decision

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / "tests" / "invoice-resources.json"
VERSION = "local-pilot-v1.2 / e9c10290 + local review"
LIMIT = 8 * 1024 * 1024
FIELDS = {
    "BT-1":"Rechnungsnummer", "BT-2":"Rechnungsdatum", "BT-5":"Währung",
    "BT-27":"Lieferant", "BT-109":"Netto", "BT-110":"Steuer",
    "BT-112":"Brutto", "BT-115":"Zahlbetrag", "BT-59":"Zahlungsempfänger",
}
STATUS = {"BLOCKED":"GESTOPPT", "READY_FOR_REVIEW":"FACHLICH ZU PRÜFEN"}
FIELD_STATUS = {"observed":"erfasst", "missing":"fehlt", "invalid":"ungültig", "ambiguous":"mehrdeutig", "empty":"leer"}
PDF_STATUS = {"NEEDS_VISUAL_CONFIRMATION":"Betrag gleich, Sichtprüfung offen", "DIFFERENT":"Betrag weicht ab", "NOT_COMPARABLE":"Nicht eindeutig vergleichbar"}


def digest(path):
    with path.open("rb") as f:
        return sha256(f.read()).hexdigest()


def manifest():
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def verify_resources(root):
    m = manifest()
    jar = root / m["validator"]["filename"]
    if not jar.is_file() or jar.is_symlink() or digest(jar) != m["validator"]["sha256"]:
        raise ValueError("KoSIT-JAR fehlt oder Hash weicht ab. Setup erforderlich.")
    config = root / "config"
    if not config.is_dir() or config.is_symlink():
        raise ValueError("KoSIT-Regelverzeichnis fehlt.")
    entries = list(config.rglob("*"))
    if any(p.is_symlink() for p in entries):
        raise ValueError("Symbolischer Link im KoSIT-Regelverzeichnis.")
    expected = {i["path"]:i["sha256"] for i in m["configuration"]["files"]}
    actual = {p.relative_to(config).as_posix():p for p in entries if p.is_file()}
    if actual.keys() != expected.keys():
        raise ValueError("KoSIT-Regeldateisatz unvollständig oder verändert.")
    for name,p in actual.items():
        if digest(p) != expected[name]:
            raise ValueError("KoSIT-Regeldatei verändert: " + name)
    return jar, config / "scenarios.xml"


def setup(root):
    if root.exists():
        verify_resources(root)
        print("Regelstand bereits vollständig und hash-geprüft:", root)
        return
    root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="petraplan-setup-", dir=root.parent) as tmp:
        tmp = Path(tmp)
        m = manifest()
        for key in ("validator","configuration"):
            item = m[key]
            with urllib.request.urlopen(item["url"], timeout=90) as response:
                data = response.read(64 * 1024 * 1024 + 1)
            if len(data) > 64 * 1024 * 1024 or sha256(data).hexdigest() != item["sha256"]:
                raise ValueError("Download nicht hash-identisch: " + key)
            (tmp / item["filename"]).write_bytes(data)
        with zipfile.ZipFile(tmp / m["configuration"]["filename"]) as z:
            dest = tmp / "config"
            for member in z.infolist():
                if not (dest / member.filename).resolve().is_relative_to(dest.resolve()) or stat.S_ISLNK(member.external_attr >> 16):
                    raise ValueError("Unsicherer Archivpfad.")
            z.extractall(dest)
        verify_resources(tmp)
        (tmp / m["configuration"]["filename"]).unlink()
        if root.exists():
            raise ValueError("Ziel wurde inzwischen angelegt; nichts überschrieben.")
        shutil.move(str(tmp),str(root))
    print("Regelstand bereit:",root)


def check(source, resources, out, references=(), verapdf_jar=None):
    r = {"version":VERSION, "timestampUTC":datetime.now(timezone.utc).isoformat(),
         "inputName":source.name, "inputSha256":None, "pdfEvidence":None,
         "technicalEvidence":None, "projection":None, "resourceVerification":False,
         "decision":{"status":"BLOCKED","releaseAllowed":False,"blockers":[]}}
    try:
        data = read_limited(source,LIMIT)
        r["inputSha256"] = sha256(data).hexdigest()
        if data.startswith(b"%PDF-"):
            from backend.ingestion.invoice_pdf import inspect
            xml, pdf = inspect(data)
            r["pdfEvidence"] = pdf
            r["kind"] = "PDF mit eingebetteter CII-XML"
        else:
            xml = data
            r["kind"] = "XML"
        projection = project_invoice(xml)
        r["projection"] = projection
    except Exception as exc:
        r["decision"]["blockers"].append("INPUT_OR_OCR_ERROR: " + str(exc))
        return r
    evidence = None
    extra = []
    if r["pdfEvidence"]:
        from backend.ingestion.hybrid_pdf import check_container, verify_pdfa
        r["hybridEvidence"] = check_container(data,xml,projection,r["pdfEvidence"])
        r["pdfaEvidence"] = verify_pdfa(data,verapdf_jar)
        extra.extend(r["hybridEvidence"]["codes"])
        if not r["pdfaEvidence"]["accepted"]:
            extra.append(r["pdfaEvidence"]["code"])
    try:
        jar, scenarios = verify_resources(resources)
        r["resourceVerification"] = True
        os.environ.setdefault("JAVA_TOOL_OPTIONS", "-XX:ActiveProcessorCount=2 -Xmx512m")
        evidence = run_kosit(xml, projection["sourceSha256"], jar, scenarios, out / "kosit-original.xml")
        r["technicalEvidence"] = evidence
    except Exception as exc:
        extra.append("KOSIT_UNAVAILABLE_OR_FAILED: " + str(exc))
    decision = decide(projection,evidence)
    if r["pdfEvidence"]:
        pdf_status = r["pdfEvidence"]["status"]
        if pdf_status != "NEEDS_VISUAL_CONFIRMATION":
            extra.append("PDF_XML_PAYABLE_" + pdf_status)
        r["manualVisualConfirmationRequired"] = True
    decision["blockers"].extend(extra)
    if decision["blockers"]:
        decision["status"] = "BLOCKED"
    decision["releaseAllowed"] = False
    r["technicalDecision"] = decision
    r["localReview"] = review_signals(xml, projection)
    r["references"] = []
    findings = list(r["localReview"]["findings"])
    for reference_path in references:
        try:
            ref = project_invoice(read_limited(reference_path,LIMIT))
            comparison = compare_reference(projection,ref,reference_path.name)
            if comparison["status"] == "NOT_COMPARABLE":
                comparison["findings"].append({"code":"PP-REFERENCE-NOT-COMPARABLE","severity":"manual_review","message":"Ausgewählte Referenz nicht eindeutig vergleichbar."})
        except Exception as exc:
            comparison = {"reference":reference_path.name,"status":"REFERENCE_ERROR","findings":[{"code":"PP-REFERENCE-ERROR","severity":"manual_review","message":str(exc)}]}
        r["references"].append(comparison)
        findings.extend(comparison["findings"])
    r["decision"] = combine_decision(decision, findings)
    return r


def write_report(r, path):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(name="SmallSafe",fontName="Helvetica",fontSize=9,leading=12,spaceAfter=5,splitLongWords=True))
    styles.add(ParagraphStyle(name="StatusSafe",fontName="Helvetica-Bold",fontSize=16,leading=20,spaceAfter=8,textColor=colors.HexColor("#242c35")))
    s = []
    def p(value,style="SmallSafe"):
        s.append(Paragraph(escape(str(value)),styles[style]))
    def heading(value):
        s.append(Spacer(1,9));p(value,"Heading2")
    def short(value,n=240):
        t=str(value);return t if len(t)<=n else t[:n]+" ... (vollständig in JSON)"
    def table(rows, widths):
        t=Table([[Paragraph(escape(str(x)),styles["SmallSafe"]) for x in row] for row in rows], colWidths=widths,repeatRows=1)
        t.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#e9edf0")),("VALIGN",(0,0),(-1,-1),"TOP"),("LINEBELOW",(0,0),(-1,0),.7,colors.HexColor("#8b949e")),("LINEBELOW",(0,1),(-1,-1),.3,colors.HexColor("#d5dce1")),("LEFTPADDING",(0,0),(-1,-1),7),("RIGHTPADDING",(0,0),(-1,-1),7)]))
        s.append(t)
    p("PetraPlan | E-Rechnungsprüfung","Title")
    p("Technischer Prüfbericht · lokaler Pilot · keine Zahlungs- oder Buchungsfreigabe")
    p(STATUS[r["decision"]["status"]],"StatusSafe")
    p("Datei: "+short(r["inputName"])+" | UTC: "+r["timestampUTC"])
    p("Original SHA-256: "+str(r["inputSha256"] or "nicht ermittelbar"))
    e=r.get("technicalEvidence") or {}
    p("KoSIT: "+ ("akzeptiert (Prüfbelegvertrag erfüllt)" if e.get("accepted") else ("abgelehnt / Nachweis unvollständig" if e else "nicht vollständig ausgeführt")))
    p("Regeldateisatz hash-geprüft: "+("ja" if r["resourceVerification"] else "nein"))
    projection=r.get("projection") or {}
    fields=projection.get("fields",{})
    if fields:
        heading("Ausgelesene Rechnungsfelder (XML)")
        p("Syntax: "+str(projection.get("syntax"))+" | Positionen: "+str(len(projection.get("lines",[]))))
        rows=[["Feld","Originalwert","Befund"]]
        for k,label in FIELDS.items():
            f=fields.get(k,{})
            values=" | ".join(str(v.get("original")) for v in f.get("values",[])) or "-"
            rows.append([label+" ("+k+")",short(values),FIELD_STATUS.get(f.get("status"),f.get("status","-"))])
        table(rows,[153,238,93])
    pdf=r.get("pdfEvidence")
    if pdf:
        heading("PDF/XML-Gegenprobe: nur Zahlbetrag")
        p("XML-Zahlbetrag: "+str(pdf.get("xmlPayable"))+" | OCR-Kandidaten: "+short(json.dumps(pdf.get("candidates"),ensure_ascii=False),350))
        p("Ergebnis: "+PDF_STATUS.get(pdf["status"],pdf["status"])+". Visuelle Kontrolle zwingend; keine Prüfung sämtlicher Sichtfelder.")
        hybrid=r.get("hybridEvidence") or {}
        pdfa=r.get("pdfaEvidence") or {}
        p("Hybrid-Struktur / EUR / IBAN-Sichtvergleich: "+str(hybrid.get("status","nicht geprüft")))
        p("PDF/A-3b (veraPDF): "+("akzeptiert" if pdfa.get("accepted") else str(pdfa.get("code","nicht geprüft"))))
        p("Kein ZUGFeRD-Zertifikat; Sichtprüfung weiterer Felder zwingend.")
    heading("Sperren und Hinweise")
    blockers=r["decision"]["blockers"]
    for b in blockers[:24]:p(short(b,420))
    if len(blockers)>24:p(f"Weitere {len(blockers)-24} Sperren in der JSON-Datei.")
    if not blockers:p("Keine technische Sperre im geprüften Umfang. Fachliche Freigabe weiterhin erforderlich.")
    messages=e.get("messages",[])
    for m in messages[:16]:p(short(str(m.get("level"))+" | "+str(m.get("code"))+" | "+str(m.get("text")),500))
    if len(messages)>16:p(f"Weitere {len(messages)-16} Meldungen im JSON- und Original-KoSIT-Bericht.")
    local = r.get("localReview",{})
    references = r.get("references",[])
    if local or references:
        heading("Zusätzliche lokale Plausibilitätskontrollen")
        p("Keine normative oder wirtschaftliche Entscheidung. Prüfhinweise müssen fachlich geklärt werden.")
        for item in local.get("findings",[]):
            p(short(item["code"]+" | "+item["message"],400))
        for ref in references:
            p(short(ref.get("reference","")+" | "+ref.get("status",""),400))
            for item in ref.get("findings",[]):
                p(short(item["code"]+" | "+item["message"],400))
        if not local.get("findings") and not references:
            p("Keine lokale Auffälligkeit im anwendbaren Prüfbereich; ohne Referenz kein fallübergreifender Vergleich.")
    heading("Prüfumfang und Grenzen")
    p("Originaldatei unverändert. Prüfbeleg an XML-Hash gebunden. Keine Prüfung der tatsächlichen Leistung, Kontoinhaberschaft, steuerlichen Einzelfallrichtigkeit, Peppol-Übertragung oder wirtschaftlicher Dubletten. Kein Konformitätszertifikat. Original und vollständige Nachweise geschützt aufbewahren.")
    p("Basis: PetraPlan-Integrationscommit e9c10290e3c50e88d48ce87e55415eefeedd834a; KoSIT 1.6.3, gepinnte XRechnung-Konfiguration 3.0.2 vom 31.08.2026. Abweichende oder neuere Regelstände erfordern Prüfung.")
    def footer(canvas, doc):
        canvas.setFont("Helvetica",8);canvas.setFillColor(colors.HexColor("#56616c"))
        canvas.drawString(55,30,"PetraPlan | Technischer Prüfbericht");canvas.drawRightString(A4[0]-55,30,str(doc.page))
    SimpleDocTemplate(str(path),pagesize=A4,leftMargin=55,rightMargin=55,topMargin=40,bottomMargin=48).build(s,onFirstPage=footer,onLaterPages=footer)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="cmd",required=True)
    s=sub.add_parser("setup",help="Einmalig öffentliche, hash-gepinnte KoSIT-Ressourcen beziehen")
    s.add_argument("--resources",type=Path,default=ROOT/"resources")
    c=sub.add_parser("check",help="Datei lokal prüfen")
    c.add_argument("file",type=Path)
    c.add_argument("--resources",type=Path,default=ROOT/"resources")
    c.add_argument("--out",type=Path,default=ROOT/"ergebnisse")
    c.add_argument("--verapdf-jar",type=Path,help="Absoluter Pfad zur signaturgeprüften und gepinnten veraPDF-1.28.2-CLI-JAR (bei PDF zwingend)")
    c.add_argument("--reference",type=Path,action="append",default=[],help="Explizit ausgewählte frühere XML-Rechnung zum Vergleich; wiederholbar")
    args=parser.parse_args()
    if args.cmd=="setup":
        setup(args.resources.resolve());return 0
    args.out.mkdir(parents=True,exist_ok=True)
    out=Path(tempfile.mkdtemp(prefix="pruefung-",dir=args.out))
    r=check(args.file,args.resources,out,args.reference,args.verapdf_jar)
    (out/"pruefbericht.json").write_text(json.dumps(r,ensure_ascii=False,indent=2),encoding="utf-8")
    try:
        write_report(r,out/"pruefbericht.pdf")
    except Exception as exc:
        print("PDF-Erstellung fehlgeschlagen; JSON bleibt erhalten:",exc)
        return 2
    print(STATUS[r["decision"]["status"]],out)
    return int(r["decision"]["status"]=="BLOCKED")

if __name__=="__main__":
    raise SystemExit(main())
