# PetraPlan × Mila: eigenständige Prüfbrücke (lokaler Pilot)

## Herkunft

Die beiden folgenden Dateien sind unverändert aus dem gesicherten Benutzerpaket `Mila_V0_9_Integration_Check.zip` (29.12.2026) übernommen, ohne die zugehörigen VA-/Akten-/Storage-Routen:

- `lib/petraplan/petraplan-local-runner.mjs`: Worker-Start, Originalhash, Berichtskontrakt, KoSIT-/PDF-A-Nachweis, bereinigte Befundcodes.
- `lib/petraplan/petraplan-workspace.mjs`: temporärer RAM-Arbeitsbereich auf Linux ohne aktiven Swap.

Kernmotor: V1.2 aus `PetraPlan_Lokal_Pruefmotor_v1_2.zip` (25.12.2026), erweitert um den archivierten V1.3-Hybridmotor aus `Mila_PetraPlan_Hybrid_Sicherheitsgateway_V0_5.zip` (28.12.2026). Nur die vier benötigten Motor-Dateien und zehn ausdrücklich fiktive, hash-gepinnte PDF-Testfälle wurden übernommen, keine VA-/Akten-/Storage-/Freigabe-Logik. Die Python-Quellen und Validatorressourcen werden nicht in Netlify eingebettet.

## Schnittstelle

`POST /api/mila/petraplan/standalone` akzeptiert ausschließlich im ausdrücklich eingeschalteten **lokalen Linux-Entwicklungspilot** eine Datei als rohe Bytes (max. 8 MiB), `Content-Type: application/xml`, `text/xml` oder `application/pdf`, einen gültigen Supabase-Bearer des richtigen Mila-Projekts, sowie `X-Mila-Input-SHA256` als kleingeschriebenen SHA-256 der Originalbytes. Keine Akten-/Mandanten-/Dateipfade, keine Storage- oder Datenbank-Schreiboperation; Eingangsgröße, MIME-/Inhalt, Hash, Berichtskontrakt und Sitzung werden geprüft. Antworten enthalten nur eine reduzierte Befundzusammenfassung und Nachweis-Hashes, keine Originalberichte. Keine Buchung, Zahlung oder Freigabe. Der Audit wird nicht dauerhaft gespeichert.

Die Route bleibt in Produktions-, Vercel- und Netlify-Umgebungen deaktiviert. Sie ist noch nicht mit der gehosteten E-Rechnungs-Oberfläche verbunden. Lokale Aktivierung ist nur für generierte, synthetische Testdateien vorgesehen:

- Node-Umgebung development und `MILA_PETRAPLAN_STANDALONE_LOCAL=1`; Zugriff nur auf Loopback, nicht öffentlich bereitstellen.
- Vertrauenswürdig bereitgestellte, getrennte Engine- und Regelressourcen unter dedizierten absoluten Pfaden; `MILA_PETRAPLAN_ENGINE_ROOT`, `MILA_PETRAPLAN_RESOURCES`.
- Verifizierter Worker-Guard (`MILA_PETRAPLAN_WORKER_GUARD`), Bubblewrap, kein aktiver Swap, RAM-Workspace, /usr/bin/python3, benötigte Python-/Java-/OCR-Abhängigkeiten; ggf. gepinnter veraPDF-JAR (`MILA_PETRAPLAN_VERAPDF_JAR`). Keine unisolierte Fallback-Ausführung in der HTTP-Route.
- Keine Server- oder Dienstschlüssel im Parser-Environment.

**Noch keine betriebliche Freigabe.** Der Bubblewrap-Netzwerknamespace ist in der lokalen Entwicklungsumgebung nicht verfügbar; deshalb bleibt die HTTP-Route dort fail-closed. Der separate Docker-Prüfstand unten umgeht diese Einschränkung nicht durch einen unisolierten Fallback, sondern verwendet eine andere, ausdrücklich begrenzte Laufzeit. Vor einem Hostbetrieb sind die tatsächlichen Isolationseigenschaften, Worker-Grenzen, Ressourcenintegrität, Authentifizierung und Datenschutz separat zu verifizieren. Es wird keine reale Kundenunterlage für diese Tests verwendet.

## Gegenproben

- Standard: zuerst `python3 worker/petraplan/materialize-engine.py worker/petraplan/engine` (kanonischer Commit und SHA-256-Lock), dann `node --test tests/*.test.mjs` (simulierte Dienste, reale Eingangs-/Vertragsregeln, realer Fail-Closed-Konfigurationspfad).
- Optionales, ausdrücklich lokales synthetisches Regressionsexperiment: `TEST_PETRAPLAN_ROOT=/absoluter/lokaler/motor TEST_PETRAPLAN_PYTHON=/absolutes/python node --test tests/petraplan-standalone.test.mjs`. Der absichtlich unisolierte Testaufruf des Originalmotors ist ausschließlich in der generierten Testfixture enthalten, niemals in der HTTP-Route.
- Gegenprobe 119,00 EUR eingebettetes XML vs. visuell 120,00 EUR erzeugt `PDF_XML_PAYABLE_DIFFERENT`; Kontroll-PDF mit visuell 119,00 EUR erzeugt diese Abweichung nicht. Beide bleiben ohne KoSIT-Regelressourcen BLOCKED, ohne Freigabe.

## Separater Prüfworker: Docker / CI

Unter [`worker/petraplan/`](../worker/petraplan/) liegt der archivierte Prüfmotor v1.3 mit den benötigten Python-Modulen und einer neuen, vom Webserver getrennten Ein-Dokument-Laufzeit. Der Image-Build lädt ausschließlich die festgelegten öffentlichen Validatorressourcen: KoSIT Validator 1.6.3, XRechnung-Konfiguration 2026-08-31; SHA-256 für JAR, Archiv und alle 97 Konfigurationsdateien sind im Manifest gepinnt. Die Regelressourcen werden während der Prüfung erneut auf Integrität geprüft. Zusätzlich installiert der Build veraPDF Greenfield 1.28.2 aus dem offiziellen Installer mit gepinntem ZIP- und JAR-SHA-256 sowie überprüfter OpenPGP-Signatur (Fingerprint 13DD102B4DD69354D12DE5A83184863278B17FE7). Nur die exakt gepinnte Validator-JAR wird in das Laufzeit-Image übernommen.

- Keine Webschnittstelle, kein Datenbankzugriff, kein veröffentlichter Port, keine Zugangsschlüssel und keine Host-Verzeichnisse als Mount.
- Ein Container pro Datei (max. 8 MiB), stdin → bereinigte JSON-Befunde mit Original- und Berichtshashes → Ende. Keine Originaldatei oder vollständigen Originalberichte in der Ausgabe; keine Freigabe.
- Laufzeit ohne Netzwerk, read-only Root, RAM-Arbeitsbereich ohne Swap, nicht-root, keine Linux-Capabilities, NoNewPrivs/Seccomp, 2 GiB RAM, 2 CPUs, 128 Prozesse, Zeitlimit. Der Entrypoint prüft die erforderlichen Eigenschaften vor der Dokumentverarbeitung; fehlender Nachweis führt zur Sperre. Der vertrauenswürdige Host muss die Docker-Startparameter auch tatsächlich durchsetzen.
- Der GitHub-CI-Workflow [`petraplan-worker-proof.yml`](../.github/workflows/petraplan-worker-proof.yml) führt die sechs bisherigen synthetischen/öffentlichen Gegenproben aus: positive UBL und CII, fehlerhafter UBL-Zahlbetrag, defektes XML, passender und abweichender PDF/Zahlbetrag mit unverändertem CII-Anhang. Die beiden einfachen PDF-Beispiele bleiben ohne vollständigen Hybrid-/PDF-A-Nachweis gesperrt. Zehn zusätzliche archivierte fiktive PDF-Gegenproben prüfen zwei positive Profilvarianten (XRechnung und Factur-X EN 16931), sichtbare Zahlbetrags- bzw. IBAN-Abweichung, widersprüchliche XMP-Metadaten, gewöhnliches PDF mit XML, mehrere Anhänge, fehlendes AF, fehlendes XML und mehrdeutigen Zahlbetrag. Der Bericht weist KoSIT, PDF/A und Hybrid-Struktur getrennt aus.
- Nur der CI-Testhost schaltet ggf. seinen Swap ab. Nicht auf einem Produktivsystem ausführen. Tests benötigen Docker, Linux mit cgroup v2 und einen geeigneten Runner ohne Swap; GitHub Actions ist kein dauerhaft erreichbarer Prüfserver.

Lokaler reproduzierbarer Test auf einem eigens dafür vorgesehenen Host, mit öffentlichen Testdateien:

```bash
docker build -f worker/petraplan/Dockerfile -t mila-petraplan-worker:test .
python3 worker/petraplan/proof.py
```

### Nachgewiesener Teststand 31.12.2026

[GitHub Actions – Lauf 52910965287](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/actions/runs/52910965287) am Code-Commit `2bcefcebd5e0f5b7ec77d0516e7ba7f48f72d202`: **6/6 Gegenproben bestanden**, bei jedem Containerlauf 11/11 erforderliche Isolationsmerkmale bestätigt. Die 91 lokalen Tests bestanden ebenfalls. Im vorangegangenen Testlauf blockierte der Worker wegen nicht lesbarer Regelressourcen; ausschließlich die Lesbarkeit der öffentlich hash-geprüften Ressourcen wurde korrigiert, ohne zusätzliche Laufzeitprivilegien.

| Gegenprobe | KoSIT | Gesamtentscheidung / Beobachtung |
| --- | --- | --- |
| Öffentliches UBL-Beispiel | akzeptiert | BLOCKED (lokale USt-ID-Formatregel) |
| Öffentliches CII-Beispiel | akzeptiert | BLOCKED (lokale USt-ID-Formatregel) |
| UBL mit absichtlich falschem Zahlbetrag | abgelehnt | KOSIT_REJECTED |
| Defektes XML | nicht ausgeführt | INPUT_OR_OCR_ERROR |
| Synthetisches PDF mit passendem CII-Zahlbetrag | XML akzeptiert | BLOCKED (lokale USt-ID-Formatregel), kein Betragswiderspruch |
| Synthetisches PDF mit abweichendem sichtbaren Zahlbetrag und identischem CII-Anhang | XML akzeptiert | BLOCKED, PDF_XML_PAYABLE_DIFFERENT |

Die Ergebnisse belegen den technischen Validatorlauf sowie die gezielte OCR-Zahlbetragsgegenprobe. Sie belegen weder ein gesamthaft positives Ergebnis für eine reale Rechnung noch eine vollständige ZUGFeRD-/PDF-A-Prüfung. Das Image ist nicht als produktiver Dienst eingerichtet. Keine Rechnung aus der Netlify-Oberfläche wird damit verarbeitet.

## Nächster Schritt

Die geschützte, hash- und HMAC-gebundene Schnittstelle samt E-Rechnungsmaske ist vorbereitet, bleibt jedoch deaktiviert. Einen gesonderten dauerhaft verfügbaren Worker-Host mit sicherem Datenpfad abnehmen und erst anschließend den Remote-Pilot explizit freischalten. Kein VA-Arbeitsplatz, keine Mandantenpflicht und kein Schreibzugriff als Voraussetzung.

**Grenze des V1.3-Piloten:** PDF/A-3b plus konservativer Einzelanhang-/XMP-/CII-/OCR-Abgleich (expliziter EUR-Zahlbetrag und eine deutsche IBAN), kein vollständiges ZUGFeRD-Zertifikat und keine Prüfung sämtlicher Sichtfelder. Übereinstimmende, aber gemeinsam manipulierte Bankdaten können ohne unabhängige Referenz nicht erkannt werden. Kein automatischer Zahlungs-, Buchungs- oder Freigabeschritt.

### Erweiterter echter Nachweis V1.3 – 31.12.2026

[GitHub Actions – Lauf 52930106241](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/actions/runs/52930106241), Codecommit `93ff5d9fb631ffc40ac5b42fc2dc1e2d9514040f`: **16/16** Gegenproben bestanden. Der Installer wurde per Signatur und Hash verifiziert; die Laufzeit-JAR wurde erneut gehasht, KoSIT und veraPDF tatsächlich ausgeführt. Alle 11 erforderlichen Isolationsmerkmale jeder Ausführung bestätigt. XRechnung und Factur-X EN 16931 erreichten `READY_FOR_REVIEW` mit akzeptierter PDF/A-3b-Prüfung, gültigem XML-Nachweis und übereinstimmender Hybridstruktur. Abweichender Zahlbetrag oder IBAN, XMP-Konflikt, ungültiges PDF/A, fehlende/mehrere Anhänge, fehlende AF-Zuordnung und mehrdeutiger Betrag wurden blockiert. Keine Freigabe.

Der gemeinsame [CI-Nachweis 52931136465](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/actions/runs/52931136465) am Codecommit `6021bff3bb7a86ea806d642bdcf80edd23b26b0a` bestätigt erneut 16/16 Container-Gegenproben sowie den echten signierten Loopback-/Docker-Gateway-Test. Der nächste Layer ist separat beschrieben: [Remote-Pilot und Aktivierungssperren](PETRAPLAN-REMOTE-PILOT.md).
