# PetraPlan Lokal V1.3 – Hybrid-Einzelprüfung (Pilot)
Dies ist die erweiterte lokale Prüfmaschine auf Basis V1.2. Die bestehende Schnittstellen-Versionskennung bleibt zur XML-Kompatibilität unverändert; eine strengere Hybrid-Policy ist separat im JSON sichtbar.
Einrichtung: Python 3.12+, Java 21, Tesseract mit eng; pip install -r requirements.txt; python pruefen.py setup (geprüfte KoSIT-Ressourcen). Installiere zusätzlich die gepinnte veraPDF-Version gemäß Haupt-README.
Einzelprüfung: python pruefen.py check datei.pdf --verapdf-jar /absoluter/pfad/greenfield-apps-1.28.2.jar
XML-Einzelprüfung unverändert: python pruefen.py check datei.xml.
PDF/A-3b, XMP, einzelne CII-XML, OCR-Zahlbetrag/EUR und genau eine erkannte deutsche IBAN werden bei der Einzelprüfung extra geprüft. Keine automatische Sicht- oder Zahlungsfreigabe. Ohne lokalen Validator: BLOCKED. 
bestand.py ist weiterhin die ältere Bestandsprüfung V1.2 und NICHT gleichwertig mit dem V1.3-Hybrid-Sicherheitsweg; nicht als Freigabepfad einsetzen.
Für bestehende CLI-Funktionen und ursprüngliche Grenzen siehe README_V1_2_Archiv.md. Für aktuelle Testergebnisse, Grenzen und Integration siehe Haupt-README.
