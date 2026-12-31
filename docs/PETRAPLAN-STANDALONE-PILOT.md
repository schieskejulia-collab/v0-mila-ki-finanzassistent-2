# PetraPlan × Mila: eigenständige Prüfbrücke (lokaler Pilot)

## Herkunft

Die beiden folgenden Dateien sind unverändert aus dem gesicherten Benutzerpaket `Mila_V0_9_Integration_Check.zip` (29.12.2026) übernommen, ohne die zugehörigen VA-/Akten-/Storage-Routen:

- `lib/petraplan/petraplan-local-runner.mjs`: Worker-Start, Originalhash, Berichtskontrakt, KoSIT-/PDF-A-Nachweis, bereinigte Befundcodes.
- `lib/petraplan/petraplan-workspace.mjs`: temporärer RAM-Arbeitsbereich auf Linux ohne aktiven Swap.

Kernmotor: `PetraPlan_Lokal_Pruefmotor_v1_2.zip` (25.12.2026), lokaler Pilot auf PetraPlan-Integrationscommit `e9c10290e3c50e88d48ce87e55415eefeedd834a`. Die Python-Quellen und die externen Validatorressourcen werden nicht in Netlify eingebettet. Der archivierte PDF-Parser arbeitet im betrachteten Stand nur mit einer begrenzten CII-Anhang-/Zahlbetrags-OCR-Abdeckung. Sein älteres positives PDF-Format erfüllt den neueren Hybrid-/PDF-A-Berichtskontrakt nicht; die Freigabe zur fachlichen Prüfung bleibt dadurch gesperrt.

## Schnittstelle

`POST /api/mila/petraplan/standalone` akzeptiert ausschließlich im ausdrücklich eingeschalteten **lokalen Linux-Entwicklungspilot** eine Datei als rohe Bytes (max. 8 MiB), `Content-Type: application/xml`, `text/xml` oder `application/pdf`, einen gültigen Supabase-Bearer des richtigen Mila-Projekts, sowie `X-Mila-Input-SHA256` als kleingeschriebenen SHA-256 der Originalbytes. Keine Akten-/Mandanten-/Dateipfade, keine Storage- oder Datenbank-Schreiboperation; Eingangsgröße, MIME-/Inhalt, Hash, Berichtskontrakt und Sitzung werden geprüft. Antworten enthalten nur eine reduzierte Befundzusammenfassung und Nachweis-Hashes, keine Originalberichte. Keine Buchung, Zahlung oder Freigabe. Der Audit wird nicht dauerhaft gespeichert.

Die Route bleibt in Produktions-, Vercel- und Netlify-Umgebungen deaktiviert. Sie ist noch nicht mit der gehosteten E-Rechnungs-Oberfläche verbunden. Lokale Aktivierung ist nur für generierte, synthetische Testdateien vorgesehen:

- Node-Umgebung development und `MILA_PETRAPLAN_STANDALONE_LOCAL=1`; Zugriff nur auf Loopback, nicht öffentlich bereitstellen.
- Vertrauenswürdig bereitgestellte, getrennte Engine- und Regelressourcen unter dedizierten absoluten Pfaden; `MILA_PETRAPLAN_ENGINE_ROOT`, `MILA_PETRAPLAN_RESOURCES`.
- Verifizierter Worker-Guard (`MILA_PETRAPLAN_WORKER_GUARD`), Bubblewrap, kein aktiver Swap, RAM-Workspace, /usr/bin/python3, benötigte Python-/Java-/OCR-Abhängigkeiten; ggf. gepinnter veraPDF-JAR (`MILA_PETRAPLAN_VERAPDF_JAR`). Keine unisolierte Fallback-Ausführung in der HTTP-Route.
- Keine Server- oder Dienstschlüssel im Parser-Environment.

**Noch keine betriebliche Freigabe.** Der geschützte Worker wurde in der aktuellen Testumgebung nicht erfolgreich gestartet (Bubblewrap-Netzwerknamespace nicht verfügbar). Guard-Installation und Ressourcen fehlen; KoSIT wurde nicht neu ausgeführt. Vor einem Hostbetrieb sind die tatsächlichen Isolationseigenschaften, Worker-Grenzen, Ressourcenintegrität, Authentifizierung und Datenschutz separat zu verifizieren. Es wird keine reale Kundenunterlage für diese Tests verwendet.

## Gegenproben

- Standard: `node --test tests/*.test.mjs` (simulierte Dienste, reale Eingangs-/Vertragsregeln, realer Fail-Closed-Konfigurationspfad).
- Optionales, ausdrücklich lokales synthetisches Regressionsexperiment: `TEST_PETRAPLAN_ROOT=/absoluter/lokaler/motor TEST_PETRAPLAN_PYTHON=/absolutes/python node --test tests/petraplan-standalone.test.mjs`. Der absichtlich unisolierte Testaufruf des Originalmotors ist ausschließlich in der generierten Testfixture enthalten, niemals in der HTTP-Route.
- Gegenprobe 119,00 EUR eingebettetes XML vs. visuell 120,00 EUR erzeugt `PDF_XML_PAYABLE_DIFFERENT`; Kontroll-PDF mit visuell 119,00 EUR erzeugt diese Abweichung nicht. Beide bleiben ohne KoSIT-Regelressourcen BLOCKED, ohne Freigabe.

## Nächster Schritt

Eine gesonderte abgesicherte Worker-Laufzeit mit gepinnten Validatoren aufsetzen und abnehmen, anschließend die bestehende E-Rechnungsmaske über eine geschützte, hash-gebundene Schnittstelle verbinden. Kein VA-Arbeitsplatz, keine Mandantenpflicht und kein Schreibzugriff als Voraussetzung.
