# PetraPlan Lokal V1.2 – Prüfmaschine mit Bestandsvergleich
Stand 25.12.2026 · technischer Pilot ohne Weboberfläche

Eigenständiges lokales Paket auf Basis des PetraPlan-Integrationscommits e9c10290e3c50e88d48ce87e55415eefeedd834a. Die vier vorhandenen XML/PDF-/KoSIT-Module bleiben unverändert. V1.2 ergänzt lokale Plausibilitätskontrollen (UBL und CII), symmetrischen Bestandsvergleich, Prüfnachweise und lokale Review-Notizen. Kein Vercel, Render, Supabase, Login, Schlüssel oder Rechnungs-API-Aufruf erforderlich. Originaldatenbank, PetraPlanTest und GitHub bleiben unverändert.

## Voraussetzungen (einmalig)
Computer mit Python 3.12+, Java 21 und Tesseract OCR mit Sprachpaket eng. Auf dem iPhone läuft das Python-Paket nicht direkt.
1. `python -m pip install -r requirements.txt`
2. `python pruefen.py setup` – nur der einmalige Bezug öffentlicher, im Repo gepinnter KoSIT-Ressourcen benötigt Netz. Keine Rechnungsübertragung. KoSIT 1.6.3, XRechnung-Konfiguration 3.0.2 vom 31.08.2026, 97 Dateien werden gegen SHA-256 geprüft.

## Bestandsprüfung (lokal, ohne weitere Downloads)
```sh
python bestand.py check "mein-rechnungsordner"
```
Explizit ausgewählter Ordner, nicht rekursiv, 1–100 XML/PDF-Dateien (je maximal 8 MiB, insgesamt maximal 128 MiB). Symbolische Links/Sonderdateien werden verweigert; andere Dateitypen nicht als Rechnung behandelt. `--resources PFAD` wählt eine bereits vorbereitete regelgeprüfte Installation, `--out PFAD` den Ausgabeordner. Nur einen Kundenbestand pro Lauf. Je Lauf eigener Ausgabeordner ohne Überschreiben.

- Technischer Eingangscheck, XML-/PDF-Auswertung, hash-gebundene echte KoSIT-Prüfberichte.
- KoSIT wird einmal je Bestand gestartet; je parsefähiger Rechnung müssen Originalhash, Berichtskontrakt und zugeordnete Einzelentscheidung stimmen. Batch-Exitcode muss der Anzahl der von KoSIT abgelehnten Rechnungen entsprechen; Timeout, fehlende Berichte, abweichende Hashes oder inkonsistenter Exitcode stoppen den betroffenen Lauf. Der Batch-Exitcode ist nicht die PetraPlan-Sperrenanzahl.
- Identische Originaldatei bzw. eingebettete XML, gleiche beobachtete Lieferanten-ID + Rechnungsnummer, unterschiedliche XML-Hashes bzw. Zahlbetrag/Währung: beide Seiten zur Klärung stoppen. Keine eigenmächtige Auswahl eines Originals. Andere Lieferanten oder Rechnungsnummern werden nicht allein aufgrund ähnlicher Beträge als Dublette gewertet; keine automatische wirtschaftliche Duplikatfeststellung bei unterschiedlichen Rechnungsnummern. Eingeschränkte Identitätsabdeckung wird ausdrücklich angezeigt; parsefähige Rechnungen ohne vergleichbare Identität bleiben im Bestand zur manuellen Klärung gestoppt.
- UBL/CII: Fälligkeit vor Rechnung, Lieferdatum mehr als 180 Tage nach Rechnungsausstellung (Pilot-Plausibilitätsgrenze, **keine Normregel**), deutsche USt-IdNr. ISO-7064-Prüfziffer nach normalisierter Schreibweise (keine Existenz-/Inhaberschaftsprüfung). Nicht eindeutig beobachtbare Fälligkeit ist keine bestätigte Plausibilität.
- PDF: nur Zahlbetrags-OCR, keine automatische Sichtbestätigung; keine allgemeine PDF/A- oder ZUGFeRD-Konformitätszusage.
- `Bestandspruefung.pdf`: Übersicht. `bestand.json`: Prüflauf, technische Entscheidungen, Konfliktpaare, Hashes, Abdeckungsstatus. `Cnnn/case.json`: vollständige Fallnachweise. `Cnnn/kosit-original.xml`: Original-Prüfbeleg soweit erzeugt; `kosit-console.log`: Originalprozessprotokoll. Einzelne fehlerhafte Eingaben ohne XML-Projektion werden nachvollziehbar gestoppt.

Status READY_FOR_REVIEW = technisch und im gewählten Vergleichsumfang bereit zur fachlichen Prüfung, nicht freigegeben. BLOCKED = technischer oder lokaler manueller Klärungsstopp. Exitcode 0 = kein Stopp; 1 = mindestens ein Stopp. **releaseAllowed bleibt immer false.**

## Einzelprüfung und ausdrücklich ausgewählte Referenz
```sh
python pruefen.py check datei.xml
python pruefen.py check datei.pdf
python pruefen.py check neu.xml --reference vorherige.xml
```
Die ältere Referenzfunktion bleibt nutzbar. Anders als bei der symmetrischen Bestandsprüfung wird hier ein explizit ausgewählter Referenzbeleg vorausgesetzt, ohne dessen wirtschaftliche Richtigkeit zu behaupten.

## Lokale Review-Notiz (keine Freigabe)
```sh
python bestand.py review-note "ergebnisse/bestand-..." C001 --reviewer "Name" --note "Konflikt mit Lieferant klären"
```
Angehängte Notiz mit Zeit, selbst angegebener Person, Bestand-/Fall-/Originalhash und unveränderter Entscheidung. Prüft den internen Fallhash und (wenn vorhanden) den Original-KoSIT-Berichtshash vor dem Schreiben. Alte Berichte bleiben unverändert. Kein Eingriff in Sperren. Kein authentifizierter Benutzer, keine digitale Signatur, kein extern verankerter oder manipulationssicherer Audit Trail; keine Freigabeberechtigung, keine Buchhaltung, keine Zahlung.

## Tests und verbleibende Grenzen
`python -m unittest discover -s tests -p 'test_*.py' -v`.
Der Nachweisordner enthält echte Bestandsläufe und weitere kontrollierte Gegenproben auf Basis öffentlicher gepinnter Muster sowie die vom Benutzer bereitgestellten synthetischen Testrechnungen. Neue Varianten sind unabhängig von der Benutzer-Soll-Liste, aber nicht extern blind abgenommen. Keine Produktiv- oder Mehrmandantenfreigabe. Kein fallübergreifender Vergleich außerhalb des aktuellen Ordners, keine vollständige semantische Dublettensuche bei anderer Nummer, kein automatisches fachliches Testat, keine Peppol-Netzwerkübertragung. Reguläre Gutschriften als UBL CreditNote-Wurzel und sonstige nicht unterstützte Profile bleiben außerhalb des geprüften Umfangs. Der bestehende gehostete Datenbankstand wird nicht geändert. Vor echten Kundenbelegen: sichere Datenverarbeitung und Aufbewahrung, Rollen/Authentifizierung, fachliche Verantwortlichkeit und Regelstandprüfung klären. Ausgaben enthalten Rechnungsdaten; nicht unverschlüsselt synchronisieren.

## Herkunft
- PetraPlan: https://github.com/schieskejulia-collab/petraplan/tree/e9c10290e3c50e88d48ce87e55415eefeedd834a
- KoSIT: https://github.com/itplr-kosit/validator/releases/tag/v1.6.3
- Regeln: https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/tag/v2026-08-31
- KoSIT CLI-Batch-Exitcodes: https://github.com/itplr-kosit/validator/blob/main/docs/cli.md
- Deutsche USt-IdNr.-Prüfziffer: Datenträger-Verordnung Anlage 3 (DIN ISO 7064 MOD 11,10); https://www.haufe.de/id/norm/datentraeger-verordnung-ueber-die-abgabe-zusammenfassender-anlage-3-zu-9-HI1378226.html
- Externe Bibliotheken/Regelressourcen werden nicht mit diesem ZIP weiterverteilt. Der Setup-Befehl lädt die Originale gemäß Manifest.
