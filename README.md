# Mila – Finanzassistent

**Ordnung vor der Buchhaltung.** Mila unterstützt kleine Unternehmen, Selbstständige und die Zusammenarbeit mit Kanzleien dabei, Geschäftsvorgänge, Belege und Rückfragen in einen nachvollziehbaren Zusammenhang zu bringen.

Nicht einfach noch eine Buchhaltungssoftware: Mila sammelt und ordnet Unterlagen, erkennt fehlende Angaben, bereitet Entscheidungen vor und erstellt strukturierte Übergaben. Die fachliche Entscheidung bleibt beim Menschen.

> Entwicklungsstand · Die unten genannten Bereiche sind im Code vorhanden, soweit nicht anders gekennzeichnet. Die produktive Abnahme mit echten Mandantendaten und die vollständige E-Rechnungsvalidierung stehen noch aus.

## Schnellstart – so findest du dich zurecht

1. **Anmelden** – Mila führt dich in den Arbeitsbereich.
2. **Akte wählen oder anlegen** – im oberen Aktenwähler oder über „Akten & Mandanten“.
3. **Vorgang erfassen** – etwa eine E-Mail, einen Anruf, eine Rechnung oder eine andere Unterlage.
4. **Belege hochladen** – Originale bleiben erhalten; Vorschläge zu Bezeichnung, Dokumenttyp und Zuordnung werden geprüft.
5. **Rückfragen klären** – fehlende Informationen am Vorgang ergänzen.
6. **Übergabe vorbereiten** – den Stand prüfen, bestätigen und gegebenenfalls als Paket exportieren.

Die fünf Hauptbereiche **Start**, **Finanzen**, **Dokumente**, **Assistent** und **Profil** findest du auf dem Handy unten, auf dem Desktop links. Auf „Start“ gibt es außerdem direkten Zugang zu den weiteren Werkzeugen.

## Wo ist welche Funktion?

Die Pfade gehören zur Mila-App (z. B. `/sicher` an die Adresse deiner Mila-Installation anhängen). Die Links in der ersten Spalte führen zum jeweiligen Quellcode.

### Tägliche Arbeit

| Bereich | App-Pfad | Was du dort machen kannst |
| --- | --- | --- |
| [Start](app/sicher/page.tsx) | `/sicher` | Einstieg und Übersicht der Arbeitsbereiche |
| [Akten & Mandanten](app/mandanten/page.tsx) | `/mandanten` | Mandanten anlegen, auswählen, Übernahmebestand dokumentieren, Upload-Link erstellen |
| [Eingang](app/eingang/page.tsx) | `/eingang` | Neue Anfragen und Vorgänge erfassen |
| [Vorgänge](app/jetzt/page.tsx) | `/jetzt` | Offene Arbeitsschritte, Unterlagen, Fragen und Übergabebereitschaft sehen |
| [Unterlagen hochladen](app/neue-buchungen/page.tsx) | `/neue-buchungen` | Stapel vorbereiten, PDF-Vorschläge prüfen, Originale einem Vorgang zuordnen und identische Dateiinhalte per SHA-256 erkennen |
| [Dokumente](app/dokumente/page.tsx) | `/dokumente` | Unterlagen der aktiven Akte suchen, einordnen und anzeigen |
| [Mandantenportal](app/mandant-upload/page.tsx) | `/mandant-upload` | Über einen gültigen, vorgangsbezogenen Upload-Link Unterlagen und Antworten entgegennehmen; PDF, Bilder und XML |
| [Rückfragen](app/rueckfragen/page.tsx) | `/rueckfragen` | Fehlende Angaben gezielt klären |
| [Übergaben](app/uebergaben/page.tsx) | `/uebergaben` | Vorbereitete und versionierte Übergabestände ansehen und exportieren |
| [Finanzassistent](app/chat/page.tsx) | `/chat` | Geschäftliche Fragen zu Vorgängen, Belegen und E-Rechnungen stellen; Überblick zur aktiven Akte |
| [Benachrichtigungen](app/benachrichtigungen/page.tsx) | `/benachrichtigungen` | Hinweise zu offenen Vorgängen und Rückfragen |

### Finanz- und Betriebswerkzeuge

| Bereich | App-Pfad | Was du dort machen kannst |
| --- | --- | --- |
| [Finanzübersicht](app/buchungen/page.tsx) | `/buchungen` | Erfasste Einnahmen, Ausgaben und Übersichten |
| [Rechnungen](app/rechnungen/page.tsx) | `/rechnungen` | Vorhandene Rechnungsdokumente überblicken |
| [Verpflichtungen](app/verpflichtungen/page.tsx) | `/verpflichtungen` | Offene Beträge und Fälligkeiten verwalten |
| [Belegscan](components/ui/receipt-upload.tsx) | Aus dem Buchungsformular bzw. beim Upload | PDF oder Belegbild auslesen lassen und Vorschläge kontrollieren |
| [Fahrtenbuch](app/fahrtenbuch/page.tsx) | `/fahrtenbuch` | Fahrten erfassen und betrieblichen bzw. privaten Zweck dokumentieren |
| [Aufmaß](app/aufmass/page.tsx) | `/aufmass` | Flächen und Abzüge berechnen; bestätigte Entwürfe als Vorgang erfassen |
| [CRM](app/crm/page.tsx) | `/crm` | Kontakte, Unternehmen, Kontaktstatus und Wiedervorlagen |
| [Handwerk](app/business/handwerk/page.tsx) | `/business/handwerk` | Mitarbeiterkosten und Kapazitäten kalkulieren |
| [Aufträge](app/business/handwerk/auftraege/page.tsx) | `/business/handwerk/auftraege` | Aufträge und Angebote kalkulieren und verwalten |
| [Inventar](app/business/handwerk/inventar/page.tsx) | `/business/handwerk/inventar` | Betriebsmittel, Bestände und Wartungstermine organisieren |
| [Profil & Datenschutz](app/profil/page.tsx) | `/profil` | Konto und Datenverwaltung; Export- und Löschfunktionen |

CRM, Finanz- und Handwerkswerkzeuge sind vorhandene Zusatzmodule. Ihre vollständige Integration in den Mila-Core-Prozess und die fachliche bzw. produktive Abnahme sind noch offen.

### Mila entdecken und verstehen

| Bereich | App-Pfad | Inhalt |
| --- | --- | --- |
| [Kanzlei-Demo](app/demo/page.tsx) | `/demo` | Beispielbetrieb und fiktiver Vorbereitungsvorgang |
| [Mila Core](app/mila-core/page.tsx) | `/mila-core` | Technischer Arbeitsbereich für Interpretation, Context Memory und Prozessplanung; Demo-Modus bei fehlendem Kontext |
| [Angebot / Pilot](app/angebot/page.tsx) | `/angebot` | Anwendungsfälle und Pilotanfrage |
| [Kontakt](app/kontakt/page.tsx) | `/kontakt` | Support und Kontaktaufnahme |
| [Datenschutz & Sicherheit](app/datenschutz-sicherheit/page.tsx) | `/datenschutz-sicherheit` | Schutzprinzipien und Voraussetzungen vor echten Mandantendaten |

Die jeweils aktuelle Entwicklungsvorschau findest du über den Netlify-Check des [Entwurfs-PR #7](https://github.com/schieskejulia-collab/v0-mila-ki-finanzassistent-2/pull/7). Verwende dort nur autorisierte, synthetische Testdaten.

## Was macht Mila anders?

```text
CONNECT → UNDERSTAND → RECONCILE → ASK → ACT → AUDIT
 Eingang    Verstehen     Abgleichen    Rückfrage  Freigabe*  Nachweis
```

*ACT ist in V1 auf freigegebene interne Schritte und kontrollierte Vorbereitung/Exporte begrenzt; keine automatische Buchung, Zahlung oder externe Fachsystemübermittlung.*

Ein Geschäftsvorgang ist mehr als ein einzelner Beleg. Mila verbindet:

- **Intake:** Eingänge und Vorgänge mit einer aktiven Akte.
- **Context Engine & Context Memory:** vorhandenen Kontext einbeziehen und fehlende Angaben sichtbar machen.
- **Dokumentenworkflow:** Originale, Arbeitsvorschläge, Zuordnung und Vollständigkeit unterscheiden.
- **Human-in-the-loop:** Rückfragen, Prüfung und menschliche Entscheidungen statt ungeprüfter KI-Aktionen.
- **Übergabe:** strukturierte Informationen für das bestehende Zielsystem vorbereiten.
- **Provenienz:** Herkunft, Versionen, Prüfbelege und nachvollziehbare Entscheidungen als Ausbauziel.

### E-Rechnungen und die PetraPlan-Brücke

Die XML-Annahme im Mandantenportal ist im Entwicklungsbranch umgesetzt. PDF-Auslesen, XML-Annahme und die fachliche Validierung sind unterschiedliche Schritte.

PetraPlan ist der getrennt entwickelte Prüfmotor: PDF/OCR und eingebettete XML-Daten abgleichen, Widersprüche erkennen und technische Prüfnachweise an die Datei binden. Synthetische lokale Gegenproben haben das Erkennen einer Betragsabweichung gezeigt; ohne geeigneten Validator-Nachweis bleibt die Freigabe gesperrt.

**Offen:** produktive Anbindung des Prüfmotors, vollständige XRechnung-/ZUGFeRD-/KoSIT-Validierung, isolierte Parser-Laufzeit und authentifizierte Ende-zu-Ende-Prüfung. Ein hochgeladenes oder ausgelesenes Dokument ist keine bestätigte normkonforme E-Rechnung.

### Was Mila nicht ist

- Kein Ersatz für DATEV, ERP, DMS, Kanzlei oder Steuerberatung.
- Keine autonome Buchungs-, Zahlungs- oder Freigabemaschine.
- Keine Garantie, dass Vorschläge aus KI, OCR oder PDF-Auslesen fachlich richtig oder vollständig sind.
- Kein bereits abgenommener Produktivdienst: Mandantentrennung, Freigabe und sichere Verarbeitung müssen vor echten Pilotdaten nachgewiesen werden.

## Technische Orientierung

| Bestandteil | Im Repository |
| --- | --- |
| Oberfläche und API | [app/](app/) · Next.js, React, TypeScript, Tailwind |
| Core und Prozessplanung | [lib/mila-core/](lib/mila-core/) |
| Server- und Datenzugriff | [lib/](lib/) · Supabase Auth, Datenbank, Storage |
| Datenbankschema und Policies | [sql/](sql/) · Migrationen müssen separat geprüft und autorisiert werden |
| Lokale Gegenproben | [tests/](tests/) |
| Architekturkonzept | [Mila Core – Process & Legacy Bridge](docs/MILA-CORE-ARCHITECTURE.md) |
| Betrieb und Datenschutz | [Betriebs-Checkliste](DATENSCHUTZ-BETRIEB-CHECKLISTE.md) |
| Historischer Stand | [Mila 4.0, Juli 2026](MILA-4.0-STATUS.md) – nicht die aktuelle Produktbeschreibung |

**Stack:** Next.js 16 · React 19 · TypeScript · Tailwind CSS · Supabase · Groq · Netlify als Zielhosting.

### Lokal prüfen

Mit Node.js 24 und pnpm (Version siehe `package.json`):

```bash
pnpm install --frozen-lockfile
node --test tests/*.test.mjs
```

Die lokalen Tests arbeiten mit fiktiven Daten und simulierten Diensten; sie benötigen keine echten Zugangsschlüssel. Ein vollständiger Build und interaktive Live-Tests sind zusätzliche Abnahmeschritte. Bei autorisierter und isolierter Entwicklung: `pnpm dev`, anschließend `pnpm build`.

Für die App wird eine ausdrücklich autorisierte Konfiguration der richtigen Mila-Supabase-Umgebung benötigt. Keine fremden Projekte verknüpfen, keine Produktivberechtigungen in eine PR-Vorschau übernehmen und keine Geheimnisse ins Repository schreiben. Konfigurationsnamen:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (alternativ `NEXT_PUBLIC_SUPABASE_ANON_KEY`)
- `GROQ_API_KEY` – nur serverseitig
- `SUPABASE_SERVICE_ROLE_KEY` – nur serverseitig, ausschließlich in autorisierten Umgebungen

Beim KI-Scan wird der extrahierte PDF-Text bzw. das aufbereitete Belegbild an Groq gesendet. Der Chat nutzt ausdrücklich eingegebenen Text. Keine echten personenbezogenen oder vertraulichen Mandantenunterlagen verwenden, bevor Freigaben, Datenschutzprüfung, Verträge und Betriebsnachweise vorliegen.

## Roadmap

- [x] Akten- und Vorgangsworkflow als Entwicklungsstand
- [x] Uploads, Rückfragen, vorbereitete Übergaben und geschäftlicher Finanzassistent
- [x] Neutraler JSON-Export als Connector-Grundlage
- [ ] Mandantentrennung und sichere Freigabe im End-to-End-Test nachweisen
- [ ] PetraPlan-Prüfmotor und versionierte E-Rechnungsvalidatoren anbinden
- [ ] Freigaben an Dokumentversionen und Prüfbelege binden
- [ ] Kontrollierte Connector-Schicht und Audit-Nachweise vervollständigen
- [ ] DATEV-Adapter, Voice-Intake, weitere Systeme – noch keine produktiven Integrationen
- [ ] Pilotfreigabe nach Sicherheits-, Datenschutz- und fachlicher Prüfung

## Lizenz

Copyright © Julia Schieske. Alle Rechte vorbehalten.
