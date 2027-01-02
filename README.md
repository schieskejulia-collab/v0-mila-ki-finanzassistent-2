# Mila – Finanzassistent

**Rechnungen und Belege verstehen. Abweichungen erkennen.**

Mila ist ein eigenständiger Finanzassistent mit Schwerpunkt E-Rechnungen und Belege. Login und geeignete Schutzmechanismen wurden aus dem vorherigen Projekt übernommen – nicht der VA-Arbeitsplatz oder sein Finanz-Coach.

> Entwicklungsstand: Dateiformat-Vorprüfung und optionales KI-Auslesen sind von der vollständigen technischen E-Rechnungsvalidierung getrennt. Keine Freigabe zur produktiven Verarbeitung vertraulicher Daten.

## So findest du dich zurecht

Nach der Anmeldung öffnet sich die Startseite. Auf dem Handy sind die fünf Bereiche über die Leiste unten erreichbar, auf größeren Geräten über die Navigation.

| Bereich | App-Pfad | Was geht hier? |
| --- | --- | --- |
| [Start](app/sicher/page.tsx) | `/sicher` | Direkter Einstieg in die Finanzwerkzeuge |
| [E-Rechnung](app/e-rechnung/page.tsx) | `/e-rechnung` | XML oder PDF auswählen; Format-Hinweise und SHA-256-Dateifingerabdruck erhalten. Isolierter XML-/PDF-A-Prüfpilot vorbereitet, online noch gesperrt. |
| [Belege](app/belege/page.tsx) | `/belege` | PDF, JPEG, PNG oder WebP lokal vorprüfen; auf Wunsch KI-Auslesevorschläge erhalten |
| [Assistent](app/chat/page.tsx) | `/chat` | Fragen zu E-Rechnungen, Belegen und Prüfschritten stellen |
| [Profil](app/profil/page.tsx) | `/profil` | Eigenes Konto ansehen, abmelden und Datenschutzinformationen öffnen |

Die aktuelle Entwicklungsvorschau findest du über den Netlify-Check des [Entwurfs-PR #7](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/pull/7). Verwende ausschließlich autorisierte, synthetische Testdaten.

## So funktioniert die Prüfung

1. Datei auswählen (höchstens 10 MB).
2. Dateityp und Dateikopf bzw. XML-Hülle werden im Browser vorgeprüft. Unterstützt sind UTF-8, BOM-/Signatur-erkanntes UTF-16 sowie ausdrücklich deklarierte ISO-8859-1-/Windows-1252-Dateien. Kommentare und Processing Instructions im Prolog werden nicht ausgeführt; DTD/Entity-Definitionen und widersprüchliche oder unbekannte Kodierungen werden weiterhin abgelehnt. Die XML-Deklaration für ASCII-kompatible Kodierungen muss in den ersten 4096 Bytes vollständig lesbar sein. Ein SHA-256-Fingerabdruck identifiziert die unveränderten Originalbytes.
3. Bei PDF oder geeigneten Belegbildern kann der Nutzer ausdrücklich eine KI-Auslesung anfordern. Bei PDF wird extrahierter Text, bei Bildern der Bildinhalt an Groq übermittelt. Bild-Auslesung ist auf 4 MB begrenzt.
4. Ergebnisse sind Hinweise und unverbindliche Vorschläge. Dateien und Prüfergebnisse werden über diese neuen Oberflächen nicht in der alten Datenbank gespeichert.

**Wichtig:** XML-Erkennung ist keine XML-Schema- oder Rechenregelvalidierung; PDF-Erkennung ist kein Nachweis einer ZUGFeRD-Rechnung. Der Fingerabdruck belegt keine inhaltliche Richtigkeit. In dieser Version gibt es keine automatische Buchung, Zahlung oder Freigabe. Der Chat hat keinen direkten Zugriff auf Dateien oder Kontodaten und verarbeitet nur eingegebenen Text.

## Technische Orientierung

| Bestandteil | Im Repository |
| --- | --- |
| Anmeldung | [Login](app/login/page.tsx), [Supabase-Konfiguration](lib/supabase.ts) |
| Sitzungsbezogener Oberflächenzugang | [FinanceAccess](components/finance-access.tsx) |
| Dateivorprüfung | [finance-file-check](lib/finance-file-check.ts), [Prüfoberfläche](components/finance-document-check.tsx) |
| Geschützte Scan-APIs | [Dokument](app/api/mila/scan-document/route.ts), [Beleg](app/api/mila/scan-receipt/route.ts) |
| Finanzassistent | [Chat](components/ui/mila-chat.tsx), [Serverrolle](lib/finance-assistant-role.ts), [API](app/api/chat/route.ts) |
| Abgrenzung alter Oberflächen | [Produkt-Routen](proxy.ts), [Navigation](components/bottom-nav.tsx) |
| Lokaler PetraPlan-Pilot (nicht auf Netlify aktiv) | [Standalone-Prüfbrücke](docs/PETRAPLAN-STANDALONE-PILOT.md) |
| Isolierter Prüfworker / KoSIT + PDF/A-Teststand | [Worker](worker/petraplan/), [CI-Gegenproben](.github/workflows/petraplan-worker-proof.yml) |
| Dauerhafte separate Prüfbrücke (Host noch offen) | [Bereitstellung und Live-Abnahme](docs/PETRAPLAN-DEPLOY.md), [Rootless-Dienst, TLS und Host-Proof](worker/petraplan/deploy/) |
| Sicherer Remote-Pilot (deaktiviert) | [Bereitstellungsgrenzen](docs/PETRAPLAN-REMOTE-PILOT.md), [API](app/api/mila/petraplan/remote/route.ts), [Host-Gateway](worker/petraplan/host/) |
| Gegenproben | [tests/](tests/) |

**Stack:** Next.js 16 · React 19 · TypeScript · Tailwind CSS · Supabase · Groq · Netlify als Zielhosting.

### Schutz und Produktschnitt

- Login, Projektbindung und vorhandene serverseitige Authentifizierungs- und Eingabeprüfungen bleiben erhalten.
- Der neue Finanzbereich lädt keinen globalen Aktenwähler, Mandantenkontext, alten Finanz-Coach oder alte Chatverläufe.
- Die neuen Prüfdaten werden nicht in der alten Datenbank gespeichert; KI-Auslesen und Chat erfordern ausdrücklich eine Anfrage und eine gültige Sitzung.
- VA-Quellcode (u. a. CRM, Mandanten, Aufmaß, Fahrtenbuch, Vorgangseingang, Rückfragen und Übergaben) bleibt als historischer Bestand erhalten. Alte Oberflächen werden nicht als Finanzprodukt angeboten. Die Weiterleitung ist keine API-Autorisierungsgrenze: alte API-Endpunkte und Datenbankobjekte werden in diesem Entwicklungsschritt nicht gelöscht oder verändert.
- Echte Kundenunterlagen erst nach Datenschutz- und Sicherheitsabnahme, nachgewiesener Kontentrennung und geprüfter Betriebsumgebung.

### Lokal prüfen

Mit Node.js 24 und pnpm:

```bash
pnpm install --frozen-lockfile
node --test tests/*.test.mjs
pnpm build
```

Die lokalen Tests nutzen fiktive Daten und simulierte Dienste. Für autorisierte lokale Entwicklung: `pnpm dev`. Konfiguration ausschließlich für das richtige, autorisierte Mila-Projekt:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (alternativ `NEXT_PUBLIC_SUPABASE_ANON_KEY`)
- `GROQ_API_KEY` – nur serverseitig

Keine Geheimnisse ins Repository schreiben. Kein fremdes oder unautorisiertes Datenbankprojekt verbinden.

## Was bereits nachweislich funktioniert (31.12.2026)

- **111/111 lokale Tests** (einschließlich optionalem synthetischen Test mit echtem lokalem Motor und fehlenden Validatorressourcen; ohne diese lokale Konfiguration 110 bestanden, 1 optionaler Test übersprungen). Eingangsgrenzen, Authentifizierung, Originalhash, Signatur, Replay- und Fehlerpfade (teilweise simulierte Dienste). Elf neue Gegenproben zu den Gitar-Hinweisen: zehn schlugen vor der Korrektur fehl und alle bestehen danach. Benachrichtigungsereignisse während laufender Abfragen werden zusammengefasst und nachgeholt; nach SUBSCRIBED wird der Zähler erneut abgeglichen. Der alte VA-Arbeitsplatz bleibt ausgeblendet.
- **16/16 echte Container-Gegenproben**, darunter zwei fiktive PDF/A-3b-Rechnungen mit akzeptiertem KoSIT-Nachweis und übereinstimmenden geprüften Hybridfeldern.
- **Echte signierte Loopback-Anfrage** an den unveränderlichen Docker-Worker erfolgreich: unautorisierte Anfrage abgelehnt, signierte Anfrage verarbeitet, Originalhash und bereinigtes Ergebnis zurück, keine Freigabe.
- [Gemeinsamer CI-Nachweis](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/actions/runs/52931136465) am Codecommit `6021bff3bb7a86ea806d642bdcf80edd23b26b0a`. Netlify-Build der Entwicklungsvorschau erfolgreich. Kein dauerhafter Worker-Host, keine Aktivierung der Onlineprüfung und keine TLS-/Netlify-Ende-zu-Ende-Abnahme.

## Nächste Schritte: PetraPlan-Prüfmotor

- [x] Eigenständige Finanzoberfläche ohne aktiven VA-Arbeitsplatz
- [x] Vier offene Gitar-Befunde zur XML-Hülle und zum Benachrichtigungszähler im Code korrigiert und mit Regressionstests belegt; Bot-Nachprüfung separat.
- [x] Lokale Dateiformat-Vorprüfung, Fingerabdruck, optionales KI-Auslesen
- [x] Vorhandenen PetraPlan-Runner übernommen und eigenständige lokale, geschützte Dateischnittstelle vorbereitet; ausschließlich synthetische Gegenproben
- [x] Getrennten Ein-Dokument-Docker-Worker mit gepinnten KoSIT-Ressourcen, Ressourcenlimits und Fail-Closed-Startprüfung vorbereitet; [echter Docker-/KoSIT-Lauf: sechs von sechs Gegenproben bestanden](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/actions/runs/52910965287)
- [x] Archivierten Hybrid-Prüfmotor V1.3 übernommen, separaten PDF/A-3b-/CII-/OCR-Prüfpfad mit gepinntem veraPDF und zehn fiktiven Gegenproben vorbereitet
- [x] [Echter Hybrid-/PDF-A-Lauf: 16/16 Gegenproben bestanden](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/actions/runs/52930106241), zwei positive PDF-Fälle fachlich zu prüfen; Prüfgrenzen gelten weiter
- [x] Authentifizierten, hash- und HMAC-gebundenen Pilot-Transport sowie E-Rechnung-Oberfläche vorbereitet, standardmäßig deaktiviert
- [x] [Echte signierte Loopback-/Docker-Gegenprobe bestanden](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/actions/runs/52931136465)
- [x] Übernehmbaren dauerhaften Host-Aufbau mit Rootless-Docker, Systemd, TLS-Vorlage und zweifacher synthetischer Abnahme vorbereitet; Preview-Modus erlaubt exakt zwei gepinnte Dateien
- [ ] Geeigneten dauerhaften Worker-Host auswählen, einrichten und härten; Transport über TLS und Netlify mit fiktiven Dateien abnehmen
- [ ] Datenschutz-/Betriebsabnahme, Pilotkonto explizit freischalten; bis dahin keine echten Rechnungen hochladen

Mila erklärt und bereitet vor. Die fachliche Entscheidung bleibt beim Menschen.

## Lizenz

Copyright © Julia Schieske. Alle Rechte vorbehalten.

### Gemeinsame PetraPlan-Engine (Integrationszweig)

Die Engine-Quellen liegen ausschließlich im PetraPlan-Repository. Vor lokalen
Worker-Tests die festgeschriebene Version materialisieren:

    python3 worker/petraplan/materialize-engine.py worker/petraplan/engine
    node --test tests/*.test.mjs

Der Build bezieht dieselben zehn Dateien anhand des exakten Commits und ihrer
SHA-256-Werte; bei Abweichung stoppt er. Der erzeugte Ordner ist kein
eigenständiger Quellstand und darf nicht erneut eingecheckt werden. Der
isolierte Worker, die Signatur-/Replay-Grenze und das Freigabeverbot bleiben
unverändert. Kein Host und keine Onlinefreischaltung durch diese Änderung.


### Gemeinsamer isolierter Worker (XML-Fallaufnahme, Integrationsstand)

Ein Image, zwei fest getrennte Modi: `/v1/check` für Milas reduzierte
Vorprüfung und `/v1/capture` für Petras vorhandene autorisierte XML-Fallaufnahme.
Der zweite Modus verwendet den schon vorhandenen exakten KoSIT-Prüfbeleg des
strengen Runners, keinen weiteren Parser. Unabhängige HMAC-Schlüssel,
eine gemeinsame Verarbeitungssperre, gepinnte Image-ID, unveränderter
Freigabestopp. Kein automatischer Wechsel vom Prüf- zum Fallmodus.
Der Host muss den generierten Quellstand vor dem Start materialisieren und
verifizieren. Capture ist standardmäßig deaktiviert und noch nicht live
abgenommen. Im ursprünglichen XML-Integrationsstand blieb PDF auf die Vorprüfung begrenzt.
Siehe [Host-Abnahme](docs/PETRAPLAN-DEPLOY.md).

### Erweiterung vom 02.01.2027: Hybrid-Fallaufnahme

Der gleiche gepinnte Worker kann jetzt optional auch eine PDF-Datei mit
eingebettetem Rechnungs-XML in Petras bestehende Fallakte überführen. Der
Capture-Modus signiert Original-PDF, exakt extrahiertes Original-XML,
KoSIT- und veraPDF-Bericht mitsamt SHA-256-Nachweis. Die Vorprüfung bleibt
davon unabhängig und gibt keine Rohbelege heraus. PDF-Capture ist
standardmäßig deaktiviert und zusätzlich zur XML-Capture-Freigabe
separat zu aktivieren. Petra benötigt die neue Nachweisspalte und die
strenge RPC der Kandidatenmigration; kein stiller Rückfall auf Altlogik.
Keine Freigabe, kein neuer Host und keine produktive Migration.
