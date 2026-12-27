---
# Erscheint unter openfibu.io/docs.
slug: index
---

# OpenFibu-Handbuch

OpenFibu ist eine Buchhaltung für Selbstständige, kleine Firmen und Vereine in Deutschland. Du benutzt sie im Browser, dein Agent über MCP oder Befehle. Dieses Handbuch erklärt, wie beides zusammenspielt und wo du was findest.

## So funktioniert OpenFibu

OpenFibu läuft auf deinem eigenen Rechner oder Server. Du öffnest es im Browser, auch auf dem Handy. Dein Agent arbeitet über [MCP](./mcp.md) oder die [CLI](./cli.md) in derselben Buchhaltung und sieht dieselben Belege, Umsätze und Buchungen wie du.

![Du im Browser und dein Agent über MCP oder die CLI arbeiten in derselben OpenFibu-Installation auf deinem Rechner oder Server. OpenFibu holt Umsätze von der Bank. An das Finanzamt gibst du die Werte weiter.](./images/so-funktioniert-es.svg)

### Das Wichtigste vorab

- **Alles beginnt als Entwurf.** Neue Buchungen kannst du ändern, bis du den Monat [festschreibst](./monat-festschreiben.md). Danach korrigierst du mit einer Gegenbuchung, und beide bleiben sichtbar.
- **Vier Dinge, vier Wörter.** Ein [Umsatz](./umsaetze.md) ist eine Bewegung auf deinem Bankkonto. Ein [Beleg](./belege.md) ist die Rechnung oder Quittung dazu. Eine [Buchung](./buchungen.md) sagt, wofür das Geld war. Eine [Rechnung](./rechnungen.md) schreibst du selbst. Mehr dazu unter [Begriffe](./begriffe.md).
- **Dein Agent hat einen eigenen Zugang.** Du bestimmst, ob er nur liest oder auch bucht, und kannst ihm den [Zugang](./tokens-und-rechte.md) jederzeit nehmen.
- **OpenFibu reicht nichts von allein ein.** Es rechnet die Werte aus, die Abgabe machst du. Was sonst noch fehlt, steht unter [Grenzen](./grenzen.md).

## Schnellstart

1. **OpenFibu [installieren](./installieren.md).** Du brauchst Docker und auf Linux und macOS nur einen Befehl.
2. **Dein Unternehmen [einrichten](./einrichten.md).** Rechtsform, Umsatzsteuer, Firmendaten.
3. **Umsätze holen.** Per [FinTS](./bankzugang-fints.md), aus [Vivid](./bankzugang-vivid.md) oder als [Kontoauszug](./kontoauszug.md).
4. **Deinen [Agenten verbinden](./agent-verbinden.md)** und ihm den ersten [Auftrag](./auftraege.md) geben.

---

## Inhaltsverzeichnis

### Erste Schritte

- [Installieren](./installieren.md) — OpenFibu mit einem Befehl starten und das erste Mal anmelden.
- [Einrichten](./einrichten.md) — Rechtsform, Umsatzsteuer, Firmendaten, Bank und Rechnungsnummern festlegen.
- [Agent verbinden](./agent-verbinden.md) — Claude Code, Codex, ChatGPT oder Claude anschließen und einweisen.
- [Häufige Fragen](./faq.md) — Antworten zu Kosten, Daten, Agent, Steuerberatung und Umstieg.

### Alltag

- [Aufträge für deinen Agenten](./auftraege.md) — Aufträge zum Kopieren für Woche, Monatsende, Belege und Rechnungen.
- [Umsätze](./umsaetze.md) — Umsätze abrufen, kontieren, aufteilen und Unklares klären.
- [Belege](./belege.md) — Belege hochladen, verknüpfen und fehlende finden.
- [Buchungen](./buchungen.md) — Ohne Bankumsatz buchen, Steuerfall wählen, stornieren.
- [Monat festschreiben](./monat-festschreiben.md) — Monat prüfen, sperren und bei Bedarf wieder öffnen.

### Rechnungen

- [Rechnungen](./rechnungen.md) — Rechnungen schreiben, als E-Rechnung ausstellen und senden.
- [Angebote und Mahnungen](./angebote-und-mahnungen.md) — Angebote schreiben, umwandeln und überfällige Kunden mahnen.
- [Zahlungen und Korrekturen](./zahlungen-und-korrekturen.md) — Zahlungen zuordnen, Rechnungen stornieren, Geld zurückzahlen.

### Bank

- [Bankzugang mit FinTS](./bankzugang-fints.md) — Bank über FinTS verbinden, mit Produktnummer und TAN.
- [Bankzugang mit Vivid](./bankzugang-vivid.md) — Vivid-Geschäftskonto per API-Schlüssel verbinden.
- [Kontoauszug hochladen](./kontoauszug.md) — Kontoauszug als CAMT-Datei importieren, ohne Duplikate.

### Steuern und Abschluss

- [Umsatzsteuer](./umsatzsteuer.md) — Voranmeldung prüfen, Zahlen bis zur Buchung verfolgen und an ELSTER übergeben.
- [EÜR](./euer.md) — Einnahmen und Ausgaben des Jahres lesen und in die Anlage EÜR übertragen.
- [Anlagen](./anlagen.md) — Anschaffungen anlegen, Abschreibung buchen und Verkauf oder Entsorgung erfassen.
- [Termine und Steuervorschau](./termine-und-steuervorschau.md) — Steuertermine im Blick behalten, Geld zurücklegen und Umsatzgrenzen prüfen.
- [Jahresabschluss](./jahresabschluss.md) — Schritt für Schritt vom letzten Monat bis zu den Unterlagen fürs Finanzamt.
- [E-Bilanz](./e-bilanz.md) — Datei erzeugen, prüfen und abgeben, mit oder ohne ERiC auf deinem Server.
- [Export](./export.md) — Daten für Betriebsprüfung und Steuerberatung ausgeben.

### Rechtsformen

- [Rechtsformen](./rechtsformen.md) — Welche Rechtsformen es gibt und was OpenFibu für jede kann.
- [Vereine](./vereine.md) — Vier Bereiche, Beiträge, Spendenbestätigungen und Kassenbericht.

### Agent und CLI

- [MCP](./mcp.md) — Was dein Agent über den eingebauten Server kann und wann er dich fragt.
- [CLI](./cli.md) — Anmelden, Hilfe finden und die wichtigsten Befehle nach Aufgabe.
- [Tokens und Rechte](./tokens-und-rechte.md) — Was ein Agent darf, wie lange und wie du den Zugang entziehst.
- [API](./api.md) — Eigene Programme anbinden: Anmeldung, Beträge, Fehler und Beispiele.

### Betrieb

- [Mit Coolify installieren](./coolify.md) — OpenFibu als Dienst in Coolify anlegen, aktualisieren und sichern.
- [Domain und HTTPS](./domain-und-https.md) — OpenFibu unter eigener Adresse verschlüsselt erreichbar machen.
- [Belegspeicher](./belegspeicher.md) — Belege im Docker-Volume, in einem eigenen Ordner oder in einem S3-Bucket ablegen.
- [E-Mail](./e-mail.md) — Rechnungen und Mahnungen über Amazon SES direkt versenden.
- [Aktualisieren](./aktualisieren.md) — Eine neue Version mit einem Klick installieren, ohne Daten zu verlieren.
- [Sichern](./sichern.md) — Datenbank, Belege und Schlüssel sichern und wiederherstellen.
- [Benutzer](./benutzer.md) — Personen einladen, Rollen vergeben und Passwörter zurücksetzen.

### Nachschlagen

- [Grenzen](./grenzen.md) — Was OpenFibu nicht macht und welchen Weg du stattdessen gehst.
- [Begriffe](./begriffe.md) — Wichtige Wörter aus Buchhaltung und Steuern, einfach erklärt.
