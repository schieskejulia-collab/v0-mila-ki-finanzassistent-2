# Dauerhafte PetraPlan-Prüfbrücke: Bereitstellung und Live-Abnahme

Ziel: dieselbe geprüfte Brücke dauerhaft als eigener Dienst betreiben, ohne Netlify, Vercel oder die alte VA-Anwendung zum Docker-Host zu machen. Keine Wegwerf-Tunnel. Keine Kundendokumente bis zur ausdrücklichen Abnahme. Dieser Bauplan ist portabel; der Anbieter ist noch nicht gebucht. 

## Architektur

Mila (Netlify) → authentifizierte Serverroute → HTTPS/HMAC → eigener dedizierter Linux-Host → Loopback-Gateway → je Auftrag ein isolierter Docker-Container → signierter Befund zurück. Supabase authentifiziert allein in Mila. Der Worker erhält weder Zugangsdaten zu Supabase noch Daten fremder Mandanten. Der erste Live-Test ist fest auf zwei fiktive PDF-Dateien beschränkt, auf beiden Servern über ihren SHA-256.

## 1. Host auswählen und einrichten

- Dedizierter Linux-VPS (Ubuntu 24.04 LTS empfohlen), mindestens 2 vCPU und 4 GiB RAM, SSD, öffentliche HTTPS-Erreichbarkeit, bevorzugt EU-Region. ARM64 oder x86-64 erst nach erfolgreichem jeweiligen nativen CI-Lauf. Die Oracle-A1-Always-Free-Option ist eine mögliche kostengünstige Lösung; Kapazität, Registrierung/Kartenprüfung und Bedingungen müssen separat geprüft werden. Keine Zusage zu dauerhafter Gratisverfügbarkeit.
- Betriebssystemupdates, SSH ausschließlich über Schlüssel für den Administrator, Firewall auf Anbieter- und Hostebene (SSH nur von autorisierten Quellen, TCP 443 öffentlich, TCP 80 nur wenn ACME-Erneuerung erforderlich). Kein öffentliches Port 8787/2375/2376. Einen DNS-Namen auf die feste öffentliche IP zeigen lassen; nur tatsächlich kontrollierten Namen verwenden.
- Host-Swap dauerhaft deaktivieren (einschließlich ZRAM; Neustart prüfen); Kernel/cgroup v2, Uhrzeitsynchronisation, rootless Docker nach der [offiziellen Anleitung](https://docs.docker.com/engine/security/rootless/) einrichten. Docker- und Node-24-Runtime aus vertrauenswürdigen Paketquellen installieren; der Dienst erwartet /usr/bin/node und /usr/bin/docker. Dedicated Unix-Benutzer `mila-worker`: kein sudo, keine Docker-Gruppe, keine gemeinsam genutzten Home-Verzeichnisse. Kein root-Docker-Fallback; keine TCP-Docker-Sockets. Rootlesskit/subuid/subgid/systemd gemäß Docker-Anleitung. In der User-Service-Cgroup müssen cpu, memory und pids delegiert sein (siehe [Docker-Ressourcenlimits](https://docs.docker.com/engine/security/rootless/tips/#limiting-resources)). Prüfen, nicht umgehen.
- Der Administrator aktiviert `loginctl enable-linger mila-worker`. Als Benutzer `mila-worker` die rootless Docker-Installation durchführen, `systemctl --user enable --now docker.service` ausführen und kontrollieren, dass die Socket-Datei ausschließlich diesem Konto gehört. Gateway startet nicht, wenn cgroup v2, systemd, Rootless, RAM oder Swap-Voraussetzungen fehlen.
- Kein weiterer Dienst oder Kundendatenbestand auf diesem Host. Kein Snapshot/Backup laufender RAM-Daten. Keine Core Dumps; Docker-Jobs ohne persistente Logs. Nginx-Request-Body-Tempfiles liegen nur im RAM. Vor Kundendaten tatsächliche Provider-/Host-Protokollierung und Datenverarbeitung separat prüfen.

## 2. Unveränderlichen Prüfworker bauen

Der Administrator checkt den **geprüften Commit** unter `/opt/mila-petraplan` aus. Quellbaum und Dienstdatei nur administrativ änderbar; rootless Benutzer hat Leserechte. Als `mila-worker`, in diesem Verzeichnis, mit seinem eigenen rootless Docker-Socket:

```bash
export DOCKER_HOST="unix:///run/user/$(id -u)/docker.sock"
docker info
docker build -f worker/petraplan/Dockerfile -t mila-petraplan-worker:verified .
docker image inspect --format '{{.Id}}' mila-petraplan-worker:verified
```

Der Dockerfile bindet die archivierten Validator-Ressourcen an ihre Hashes. Kein Runtime-Netzwerk, keine Host-Mounts. Die Image-ID (nicht der veränderbare Tag) wird im Dienst hinterlegt. Bei Updates neue Image-ID erst nach erneuten Gegenproben einsetzen; vorherige geprüfte Commit-/Image-ID für Rollback dokumentieren. Unvollständige Prüfbelege stoppen automatisch.

## 3. Dauerhafter Gateway und HTTPS

Als Dienstbenutzer `mkdir -p ~/.config/systemd/user ~/.config/mila-petraplan; chmod 700 ~/.config/mila-petraplan`. Installiere die vorhandene Unit [mila-petraplan.service](../worker/petraplan/deploy/mila-petraplan.service) als `~/.config/systemd/user/mila-petraplan.service`. Die Datei `~/.config/mila-petraplan/worker.env` muss Modus 0600 haben; die Werte stammen vom Host und von einer lokalen CSPRNG (z. B. openssl rand -hex 32). Schlüssel nie ins Git, Terminalprotokoll oder Screenshot. Derselbe Schlüssel wird ausschließlich als serverseitiges Netlify-Secret eingetragen.

```dotenv
MILA_WORKER_GATEWAY_ENABLED=1
MILA_WORKER_ROOTLESS=1
MILA_WORKER_MODE=fixture
MILA_WORKER_IMAGE_ID=sha256:<GEPRUEFTE_LOKALE_IMAGE_ID>
MILA_WORKER_KEY=<64_HEX_ZEICHEN>
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now mila-petraplan.service
systemctl --user is-active mila-petraplan.service
```

Als Hostadministrator: Nginx und Certbot installieren. TLS-Zertifikat für den tatsächlichen FQDN ausstellen, Zertifikatserneuerung samt Neustart/Reload testen; HTTP-01 über einen begrenzten ACME-VHost oder DNS-01 mit kontrolliertem DNS, kein allgemeiner HTTP-Dokumentenpfad. [RAM-Tempverzeichnis](../worker/petraplan/deploy/mila-nginx-body.conf) als /etc/tmpfiles.d/mila-nginx-body.conf installieren und `systemd-tmpfiles --create /etc/tmpfiles.d/mila-nginx-body.conf` ausführen. Default-VHost und persistente Zugriffs-/Body-Protokolle auf diesem dedizierten Host entfernen; unbekannte Hostnamen ablehnen. Mit dem Hostnamen aus [render-nginx.sh](../worker/petraplan/deploy/render-nginx.sh) die [Nginx-Vorlage](../worker/petraplan/deploy/nginx.conf.template) erzeugen, anschließend als /etc/nginx/conf.d/mila-petraplan.conf installieren; `nginx -t`, Konfiguration mit `nginx -T` prüfen, Nginx laden. Port 8787 bleibt nur Loopback. Proxy-Limits und RAM-Tempverzeichnis sind Teil der Abnahme. Zertifikatserneuerung und Neustartfähigkeit müssen nachgewiesen sein.

## 4. Echte Host-Abnahme (vor Netlify-Aktivierung)

Extern gegen die tatsächliche HTTPS-Adresse ohne TLS-Ausnahme ausführen: [host-proof.mjs](../worker/petraplan/deploy/host-proof.mjs). Benötigt `MILA_PETRAPLAN_WORKER_URL=https://<FQDN>/v1/check` und geheimen `MILA_WORKER_KEY` in der Umgebung. Ausführung: `node worker/petraplan/deploy/host-proof.mjs`. Es wird ausschließlich synthetischer Inhalt versendet, kein Schlüssel ausgegeben:

- Fehlende Signatur → HTTP 401.
- Korrekt signierter fremder SHA-256 → HTTP 403, kein Parser-Aufruf.
- [valid-xrechnung.pdf](../worker/petraplan/fixtures/valid-xrechnung.pdf) → READY_FOR_REVIEW, KoSIT, PDF/A und geprüfte PDF/XML-Werte bestätigt.
- [visible-amount-conflict.pdf](../worker/petraplan/fixtures/visible-amount-conflict.pdf) → BLOCKED mit PDF_XML_PAYABLE_DIFFERENT, Originalhash und Antwortsignatur gültig.
- Beide Befunde erfordern weiterhin eine menschliche Entscheidung; niemals Freigabe.
- Wiederholung nach Host-Neustart (TLS-Zertifikat/Konfiguration, RAM-Tempdateien, kein Swap, Dienst und Rootless-Daemon automatisch gestartet). Last-/Abbruch-/Replay-Gegenproben durchführen; Container müssen nach dem Lauf verschwunden sein. Rate-Limits, Firewall und Logs von außen prüfen.

## 5. End-to-End-Abnahme über vorhandene Mila-Entwicklungsvorschau

Netlify-Website bleibt dieselbe: [PR #7 Preview](https://deploy-preview-7--gregarious-centaur-08c8e0.netlify.app). Erst nach Host-Abnahme die folgenden Variablen **im Deploy-Preview-Kontext**, ausschließlich serverseitig (Functions), über Netlify setzen. Nicht in Git oder NEXT_PUBLIC_ schreiben.

| Name | Wert |
| --- | --- |
| MILA_PETRAPLAN_REMOTE_ENABLED | 1 |
| MILA_PETRAPLAN_REMOTE_MODE | fixture |
| MILA_PETRAPLAN_NETLIFY_CONTEXT | deploy-preview |
| MILA_PETRAPLAN_WORKER_URL | exakter HTTPS-Endpunkt /v1/check |
| MILA_PETRAPLAN_UI_ORIGIN | exakte HTTPS-Origin der PR-Vorschau |
| MILA_PETRAPLAN_PILOT_UID | ausdrücklich autorisierte UUID im aktiven Mila-Supabase-Projekt |
| MILA_PETRAPLAN_WORKER_KEY | geheimer Host-Schlüssel |

Neuen Preview-Deploy starten; Environment-Werte gelten erst für diesen Deploy. Der Produktionskontext bleibt ausgeschaltet. Auf dem Handy im autorisierten Konto anmelden, E-Rechnung öffnen, beide fiktiven Dateien auswählen und jeweils PetraPlan-Prüfung starten. Erwartung wie unter Schritt 4; fremde Testdatei bleibt für die Remote-Prüfung gesperrt. Abgemeldet, falsches Konto, falsche Origin, kaputte Signatur und Host nicht erreichbar müssen scheitern. Keine KI-Auslesung auf der E-Rechnungsseite in diesem Abnahmemodus. Kein gespeicherter Kundendatensatz, keine alten Akten, kein Payment. Dokumentiere Commit, Image-ID, Deploy-ID, Ergebnis je Fall und Rückkehr nach Neustart – keine Schlüssel oder Dokumentdaten.

## 6. Übergang zum späteren Betrieb

Der Host und die Software bleiben erhalten, keine zweite Implementierung. Live-Abnahme ist noch keine Freigabe für echte Rechnungen. Erst nach geprüfter Datenschutz-/AVV-, Host- und Sicherheitsabnahme, expliziter Pilotfreigabe und Schlüsselrotation: Worker-Mode pilot, Produktionsvariablen mit `MILA_PETRAPLAN_REMOTE_MODE=pilot`, `MILA_PETRAPLAN_NETLIFY_CONTEXT=production` und genau einer autorisierten Pilot-UUID setzen. Frischen Produktionsdeploy prüfen; Preview deaktivieren. Vercel-Integration erst entfernen, wenn das Netlify-Rollback und alle erforderlichen GitHub-Checks bestätigt sind.

**Aktueller Stand:** langlebige Konfiguration und Abnahmeskripte im Repo; kein neuer Host gebucht, keine produktiven Netlify-Variablen geändert. Rootless-Docker auf tatsächlicher Architektur, HTTPS und Mila-Live-E2E werden am eingerichteten Host nachgewiesen. 


## Gemeinsames Image – zweite, getrennt aktivierbare XML-Schnittstelle

Integrationsstand, keine Freigabe zur Produktion. Vor Installation des
Gateway-Dienstes exakt die gepinnte Quelle auf dem dedizierten Host
materialisieren (`python3 worker/petraplan/materialize-engine.py worker/petraplan/engine`),
danach `--verify-only` verwenden. Der systemd-Dienst prüft dies vor jedem Start.
Das Image enthält dieselbe Quelle, und der Launcher verwendet für beide
Modi exakt die konfigurierte unveränderliche Image-ID. Keine zweite Instanz
und keine weiteren Host-Mounts. Die TLS-Proxy-Vorlage beschränkt beide Routen
mit denselben Limits. Ohne `PETRAPLAN_CAPTURE_ENABLED=1` bleibt /v1/capture 404.

Zusätzlich zum vorhandenen Mila-Schlüssel nur für die autorisierte
PetraPlan-Fallaufnahme einen unabhängigen, zufälligen 32-Byte-HMAC-Schlüssel
im Host-Environment konfigurieren: `PETRAPLAN_CAPTURE_KEY`.
Im Fixture-Modus gelten ausschließlich die beiden hash-gepinnten
öffentlichen XML-Fälle 0114-ubl.xml und 0114-uncefact.xml aus dem bestehenden
Manifest; Milas zwei PDF-Fixtures bleiben unverändert. Im Pilotmodus ist
der ursprüngliche Review-Rollen-/Fall-/Datenbank-Gate auf PetraPlans
Serverseite zwingend. Für dessen Functions sind zusätzlich die vier
in PetraPlans shared-invoice-engine.md genannten Shared-Capture-Variablen
nötig. Niemals Schlüssel im Browser oder öffentliche Env-Variablen.

Der XML-Belegpfad liefert die an Originalhash gebundene Projektion und
Original-KoSIT-Berichtbytes, keine Freigabe. Die Vorprüfung liefert nur den
erlaubten Befund. Keine Datenbank im Container oder Gateway. Die PDF-
Fallaufnahme bleibt bewusst gesperrt, bis Original-XML und der vollständige
PDF/A-Nachweis einen persistenten Vertrag besitzen. Kein Fallback in
den alten Parser, wenn der neue Capture-Pfad ausgewählt wurde.
Die bestehende CI prüft beide Modi am selben Image (inklusive
Originalhash, echter KoSIT-Gegenprobe und Negativfällen); die
authentifizierte Live-Abnahme der vorhandenen beiden Projekte bleibt Pflicht.

## Erweiterung 02.01.2027 – Hybrid-Nachweis auf demselben Image

Die obige XML-Beschreibung dokumentiert den vorangegangenen Stand.
Für strikt gebundene PDF-Fallaufnahme sind zusätzlich zur unveränderten
XML-Konfiguration beide separat standardmäßig ausgeschalteten Schalter
erforderlich: am Host `PETRAPLAN_CAPTURE_PDF_ENABLED=1`, auf Petras
Server `PETRAPLAN_SHARED_CAPTURE_PDF_ENABLED=1`. Das bestehende
`PETRAPLAN_PDF_TEST_UPLOADS=1`-Pilotgate bleibt notwendig. Der Host
akzeptiert im Fixture-Modus dann auch die beiden bereits gepinnten
PDF-Fixtures, nicht beliebige PDF-Dateien. Die reine Vorprüfung bleibt
unverändert.

Petra benötigt vor Aktivierung die explizit geprüfte Kandidatenmigration
`20270102090000_invoice_hybrid_pdfa_evidence.sql` im Originalprojekt.
`bridge_capture_hybrid_invoice_case` erzwingt den neuen Vertrag;
ohne Migration schlägt Capture geschlossen fehl. Das bestehende
Nachweisarchiv speichert Original-PDF, eingebettetes Original-XML,
KoSIT- und veraPDF-Bericht; die strenge PDF/A-Variante erlaubt weder
automatische Freigabe noch die alte visuelle Ausnahme. Identische
Wiederholungen behalten die erste Beweiskette. Alle fachlichen und
Berechtigungsgrenzen bleiben erhalten.

Vor Live-Betrieb zusätzlich mit den beiden gepinnten PDF-Fixtures die
authentifizierte Fallaufnahme, Abweisungen bei defekten Rohbelegen,
Original- und Berichthashes im vorhandenen Archiv, Wiederholung,
Leserechte und Freigabeverbot prüfen. Die Kandidatenmigration ist
nicht produktiv angewendet; Hosting, TLS und Netlify sind nicht
live abgenommen. Keine echten Kundendaten für diesen Nachweis.
