# Mila × PetraPlan: kontrollierter Integrationspilot

Stand: 29.12.2026. Entwicklung auf dem geprüften Mila-main-Stand dba93ecb57b90c95fdf27d4ebfdcb24d9dea3702. Der bestehende Produktbetrieb bleibt unverändert. Kein Deployment, keine Produktionsmigration, keine externen Buchungen oder Zahlungen.

## Umfang

Mila besitzt die Oberfläche, Mandanten, Cases, Dokumente, Authentifizierung und menschliche Entscheidungen. PetraPlan liefert die isolierte technische Rechnungsprüfung und die lokalen Prüf-, Herkunfts-, Geschäftsreferenz-, Dubletten-, Archiv-, Audit- und Übergabe-Gates. Ein vorbereitetes neutrales Paket ist keine Zahlungsfreigabe. Storno/Korrektur bleibt intern; keine externe Stornierung. Die bestehende Legacy-Verarbeitung wird nur während des ausdrücklich lokalen Review-Modus gesperrt.

## Vor der Benutzung

1. Zugriff auf das tatsächlich konfigurierte Mila-Supabase-Projekt bestätigen. Kein Fallback, keine PetraPlanTest-Datenbank. Owner-/Mandanten-/Case-RLS und private Storage-Regeln am realen Schema prüfen.
2. SQL in `mila_schema_migration_REVIEW_ONLY.sql` gegen das autorisierte Schema und Backup prüfen. Nicht blind ausführen. Das reale Schema wurde geprüft und die reine Dokumentversions-Migration am 29.12.2026 auf dem autorisierten Mila-Projekt angewendet: Supabase-Version 20261229201719, mila_petraplan_document_assignment_revision. Nicht erneut anwenden. Vorher wurde eine private gezielte Dokumentdatensicherung mit Integritätsnachweis gespeichert. Vorher-/Nachher-Prüfsummen für bestehende Dokumentfelder, Vorgänge, Storage-Objektmetadaten und Dokument-RLS-Regeln stimmen überein. Kein vollständiger Projekt-Backup im Free-Tarif verifiziert. Bestehende Dokumente starten mit der dokumentbezogenen Revision 1 ohne UPDATE auf Bestand; die Sequenz beginnt bei 2. Die bestehende Sperre für abgeschlossene Vorgänge wird nicht deaktiviert. Prüfen, dass assignment_revision auch nach Datei-/Zuordnungswechsel monoton steigt und nicht direkt gesetzt werden kann; Storage-Konfiguration getrennt ausschließlich über die Supabase Storage-Verwaltung/Storage API ändern: application/xml zur bestehenden MIME-Liste ergänzen, private Einstellung und 10-MB-Limit beibehalten; keine SQL-Schreibzugriffe auf storage.buckets. XML-Upload nur im privaten Bucket.
3. Separaten geeigneten Linux-Host mit root-verwaltetem RAM-Dateisystem ohne Swap, isoliertem Worker, vertrauenswürdigen ausschließlich lesbaren Validator-Ressourcen, KoSIT/veraPDF, Python und den in petraplan-worker/requirements.txt festgelegten Abhängigkeiten vorbereiten. Keine Schutzschranke lockern. Die Validator-Binärdateien sind nicht im Repository enthalten.
4. Lokal am Host `node tools/petraplan-host-preflight.mjs` ausführen. Pfade über MILA_PETRAPLAN_ENGINE_ROOT, MILA_PETRAPLAN_RESOURCES, MILA_PETRAPLAN_WORKER_GUARD, MILA_PETRAPLAN_VERAPDF_JAR und MILA_PETRAPLAN_PYTHON konfigurieren. Nur synthetische Prüffälle. Kein öffentlich erreichbarer Worker.
5. Schlüssel, lokalen geschützten Speicher, unabhängigen Anker/Witness, Archive, verifizierte Geschäftsreferenz und Herkunftsvertrauen gemäß den Runtime-Konfigurationsprüfungen einrichten. Kein Default-Schlüssel, keine automatische Provisionierung. Physisch getrennte Backups und Recovery prüfen.
6. Nur für lokale Abnahme: MILA_PETRAPLAN_LOCAL_PREVIEW=1 und MILA_PETRAPLAN_LOCAL_REVIEW=1 in nicht eingecheckter lokaler Konfiguration. `pnpm dev --hostname 127.0.0.1`; authentifiziert /e-rechnungen öffnen und ausschließlich synthetische Dokumente verwenden. Keine Netlify/Vercel-Freischaltung. Das Ergebnis im echten autorisierten DB-Scope von Upload bis neutralem Paket, inklusive Konflikt, Verweigerung und Wiederanlauf, nachweisen.

## Status und Regression

Der vorherige lokale Abnahmestand hat bereits eine synthetische vollständige CII-Kette, technische reale KoSIT-/veraPDF-Gegenproben und Review-Tests. Der Integrationscode ist separat automatisiert testbar. Die CI verwendet ausschließlich Testdaten und nicht auflösbare Dummy-Konfiguration. Der Zugriff auf das richtige Mila-Supabase-Projekt und die lesende Schema-Inventur sind bestätigt; die reine Dokumentversions-Migration ist angewendet; die XML-MIME-Ergänzung über die Storage-Verwaltung, die strikte Linux-Host-Abnahme und der mobile authentifizierte Test sind noch offene Voraussetzungen. Keine Compliance-Zertifizierung, kein Produktivbetrieb. Keine Fremd-Datenbank verwenden oder Sicherheitsanforderungen umgehen.

## Live-Abnahme 29.12.2026

- SQL-Migration erfolgreich im autorisierten Mila-Projekt registriert; private Revisionssequenz und Trigger vorhanden, kein direkter Zugriff für anon/authenticated, bestehende RLS und Abschluss-Sperre unverändert.
- Kein SQL-Schreibzugriff auf Storage-Metadaten. Der private Bucket client-uploads hat weiterhin seine ursprünglichen MIME-Typen und das 10-MB-Limit. Im Supabase-Dashboard Storage > client-uploads > Bucket-Einstellungen ausschließlich application/xml ergänzen; anschließend den Zustand lesend verifizieren.
- Keine neue Sicherheitswarnung durch die Migration; die vorhandene Auth-Warnung zu kompromittierten Passwörtern blieb unverändert.
- Keine produktive App-Freischaltung oder Deployment.
