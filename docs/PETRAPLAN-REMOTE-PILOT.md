# PetraPlan Remote-Pilot – gesperrt bis zur Hostabnahme

## Datenpfad

1. Die E-Rechnungsseite zeigt die zusätzliche Prüfschaltfläche nur mit gültiger, expliziter Produktionskonfiguration. Kein automatischer Dateitransfer. Lokal erkannter Dateityp und Original-SHA-256; Remote-Pilot max. 4 MiB (lokale Vorprüfung bleibt 10 MB).
2. Netlify-Serverroute `/api/mila/petraplan/remote`: exakter HTTPS-Origin, richtiger Mila-Supabase-Login, explizit erlaubte einzelne Pilot-UUID, Dateiinhalt und Hash; prüft Sitzung auch nach Rückkehr. Keine Akten-/Mandanten-/Storage-Zugriffe, kein Supabase-Token beim Worker.
3. Server-zu-Server HTTPS mit HMAC-SHA-256 über Richtung, Route, Zeit, Einmalwert und Originalhash. Kein Redirect, kein unisolierter Ersatzpfad, kein KI-Fallback. 50-s-Transportlimit, ohne automatische Wiederholung.
4. Separater Linux-Host: Loopback-Gateway `127.0.0.1:8787`, hinter einem noch nicht eingerichteten TLS-Reverse-Proxy mit Firewall/Rate-Limit. Signatur, Zeitfenster, Einmalwert, Größen- und Originalhash-Grenze; nur ein aktiver Auftrag. Einmalwert-Schutz im RAM, bei Restart nicht persistent.
5. Ein Container pro Datei mit festem, geprüftem lokalem Image-ID-SHA, `--pull never`, kein Netzwerk, read-only, tmpfs, no-swap, kein persistentes Docker-Logging, nicht-root, CPU/RAM/PID/Timeout-Grenzen, keine Mounts/Secrets. Der Host startet den Worker über feste Argumente; keine Docker-Socket-Freigabe an externe Clients. Hostseitig wird nach dem Lauf das Fehlen des Containers geprüft; bei Fehler kein positives Ergebnis.
6. Nur begrenzte, bereinigte Befundcodes und Hashes, Rückantwort separat an Einmalwert und Originalhash HMAC-gebunden. Keine Originalberichte, keine Originaldateien in der Antwort, kein dauerhaftes Protokoll/Audit. Kein Auftrag zu einer Zahlung oder Buchung.

## Konfiguration – noch nicht setzen, solange der Host nicht abgenommen ist

Netlify ausschließlich serverseitig, ausschließlich Produktionskontext (nicht Deploy Preview): `MILA_PETRAPLAN_REMOTE_ENABLED=1`, `MILA_PETRAPLAN_WORKER_URL=https://<geprüfter-host>/v1/check`, `MILA_PETRAPLAN_UI_ORIGIN=https://<exakte-mila-domain>`, `MILA_PETRAPLAN_PILOT_UID` (autorisierte Supabase-User-UUID), `MILA_PETRAPLAN_WORKER_KEY` (zufällige 32 Bytes als 64 Hex-Zeichen, geheim; gleicher Schlüssel nur am Gateway). Erwartet `NETLIFY=true`, `CONTEXT=production`, `NODE_ENV=production`; bei fehlenden Kontextwerten fail-closed. Kein `NEXT_PUBLIC_` vor dem Schlüssel.

Host: `MILA_WORKER_GATEWAY_ENABLED=1`, `MILA_WORKER_IMAGE_ID=sha256:<lokaler geprüfter Image-ID-Hash>`, `MILA_WORKER_KEY` (selber Schlüssel, nicht ins Image oder Repo). Einstieg `node worker/petraplan/host/server.mjs`. Linux/cgroup v2, kein Swap, 2 CPU und 2 GiB exklusiv für Parser plus Reserve für Host/TLS, fester Docker-Daemon ohne öffentliche Socket-Erreichbarkeit; ein dedizierter Host, keine anderen Kundendienste. Gateway-Docker-Zugriff ist hostprivilegiert: Host-Dienstkonto und Daemon müssen vor Einsatz separat gehärtet, Gateway-/Proxy-Grenze geprüft werden. Keine Deploymentanleitung als Freigabe verstehen.

## Abnahme vor Aktivierung

- Kein frei verfügbarer, bereits autorisierter und getesteter dauerhafter Docker-Host im aktuellen Projekt. Netlify dient weiter der Oberfläche, GitHub Actions ausschließlich synthetischen Testfällen (kein Upload von Kundendokumenten). Keine kostenpflichtigen Dienste oder neuen Accounts angelegt.
- 100 lokale Tests bestanden (Transport- und Authentifizierungs-Gegenproben teilweise mit Mock-Funktionen; keine Behauptung realer Netlify- oder Host-Abnahme). Gesonderter echter Loopback-/Docker-Testworkflow vorbereitet.
- Vor Freischaltung auf einem neu provisionierten Host: Image- und Abhängigkeitsprüfung für tatsächliche Architektur, Host-Härtung, TLS-Domain, Firewall, persistenzfreie Proxy-/Gateway-Logs (auch Request-Body), Timeouts, Last-/Replay-/Fehler-/Abbruchtests; Netlify-Pilot mit synthetischen Dateien durchtesten, Datenschutz-/Auftragsverarbeitungsprüfung. Keine produktiven Unterlagen vor Abnahme. Bis dahin bleibt die neue Prüfschaltfläche verborgen und die öffentliche Route gesperrt.
- PDF/A-3b, KoSIT und konservativer Vergleich unterstützen die menschliche Prüfung. Kein vollständiges ZUGFeRD-Zertifikat, keine Prüfung aller sichtbaren Werte, kein unabhängiger Nachweis der Kontoinhaberschaft. Wenn PDF und XML gemeinsam manipuliert sind, ist eine getrennte Referenz erforderlich.
