# Die CLI

Mit dem Befehl `openfibu` steuerst du deine Buchhaltung aus dem Terminal. Dein Agent kann damit arbeiten, wenn er [MCP](./mcp.md) nicht spricht oder du Befehle lieber magst.

## Bereitlegen

Die CLI gehört nicht zur [Installation](./installieren.md) von OpenFibu. Du lädst sie mit dem Quelltext in einen eigenen Ordner. Dafür brauchst du [Git](https://git-scm.com/downloads) und [Node.js](https://nodejs.org/) ab Version 22.

```sh
git clone https://github.com/vibelabsdotto/openfibu.git openfibu-cli
cd openfibu-cli
node apps/cli/bin/openfibu.js --help
```

Kürzer geht es mit einer Verknüpfung unter macOS und Linux:

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/apps/cli/bin/openfibu.js" ~/.local/bin/openfibu
```

Findet dein Terminal den Befehl nicht, gehört `~/.local/bin` noch in deinen `PATH`. Die Beispiele auf dieser Seite schreiben `openfibu`. Unter Windows setzt du dafür `node` und den Pfad zu `openfibu.js` ein.

Die CLI muss nicht auf demselben Rechner liegen wie OpenFibu. Auf einem anderen Rechner muss OpenFibu über eine [eigene Domain mit HTTPS](./domain-und-https.md) erreichbar sein.

## Anmelden

Du brauchst einen [Token](./tokens-und-rechte.md#token-erstellen) aus **Einstellungen → Benutzer und Zugriff**. Kopiere ihn und melde die CLI an. Mach das selbst, damit der Token nicht im Verlauf deines Agenten auftaucht.

Auf dem Mac:

```sh
pbpaste | openfibu auth login --instance http://localhost:3080 --token-stdin
```

Unter Windows in der PowerShell, im Ordner `openfibu-cli`:

```powershell
Get-Clipboard | node apps/cli/bin/openfibu.js auth login --instance http://localhost:3080 --token-stdin
```

Unter Linux speicherst du den Token in einer Datei, die nur du lesen darfst, und löschst sie danach:

```sh
install -m 600 /dev/null token.txt
nano token.txt
openfibu auth login --instance http://localhost:3080 --token-file token.txt
rm token.txt
```

Mit `--token` geht es auch, dann steht der Token aber im Verlauf deines Terminals. Prüfe zum Schluss die Verbindung:

```sh
openfibu doctor --json
```

| Befehl | Wirkung |
| --- | --- |
| `openfibu auth whoami` | prüft, ob der gespeicherte Token noch gilt |
| `openfibu auth logout` | löscht den Token von diesem Rechner, widerruft ihn aber nicht |
| `openfibu doctor --json` | prüft Verbindung und Token und nennt die Ursache, wenn etwas fehlt |

Adresse und Token liegen in `~/.config/openfibu/`. Außer auf dem eigenen Rechner nimmt die CLI nur Adressen mit `https://` an.

## Den Agenten einweisen

Die CLI enthält eine Anleitung für Agenten. Schreibe diesen Satz zu deinen Regeln in `CLAUDE.md` oder `AGENTS.md`, dann ruft dein Agent sie selbst ab:

```text
Benutze für meine Buchhaltung den Befehl openfibu. Lies zuerst die Ausgabe von: openfibu docs llms
Prüfe vor jedem Schreibbefehl mit --help, welche Angaben er braucht. Gib den Token niemals aus.
```

Weitere Regeln, die sich bewährt haben, stehen unter [Agent verbinden](./agent-verbinden.md#den-agenten-einweisen).

## Mehrere Installationen

Ein Kontext ist ein Name für eine Adresse. Damit wechselst du zwischen Installationen, ohne die Adresse zu tippen.

```sh
openfibu context add laden --url https://buchhaltung.example.com --scope global
openfibu context use laden --scope global
openfibu context show
```

Ein Kontext enthält keinen Token. Du meldest dich an jeder Adresse einmal an.

Gibst du nichts an, sucht die CLI die Adresse in dieser Reihenfolge:

1. `--instance` am Befehl
2. die Umgebungsvariable `ACCOUNTING_INSTANCE`
3. `.accounting/accounting.json` im aktuellen Ordner
4. `~/.config/openfibu/config.json`

Mit `--context laden` wählst du einen Kontext für einen einzelnen Befehl. Zusammen mit `--instance` geht das nicht.

## Hilfe finden

```sh
openfibu invoice add --help
openfibu commands --json
openfibu docs llms
```

- `--help` an einem Befehl zeigt alle Optionen und ein Beispiel. Pflichtangaben sind markiert.
- `commands --json` listet alle Befehle mit Optionen und ob sie lesen oder schreiben.
- `docs llms` gibt die Anleitung für Agenten aus, mit `--full` samt vollständigem Katalog.

Für Vorschläge mit der Tabulatortaste in der Zsh trägst du `source <(openfibu completion zsh)` in deine `~/.zshrc` ein. Für die Bash heißt es `completion bash`.

## Befehle nach Aufgabe

**Überblick**

| Aufgabe | Befehl |
| --- | --- |
| Was ist zu tun? | `openfibu dashboard worklist` |
| Einnahmen und Ausgaben des Jahres | `openfibu dashboard --year 2026` |
| Wer schuldet mir Geld, wem schulde ich etwas? | `openfibu open-items` |
| Offene Termine | `openfibu deadlines --open true` |

**Umsätze und Buchungen**

| Aufgabe | Befehl |
| --- | --- |
| Neue Umsätze von der Bank holen | `openfibu bank sync` |
| Umsätze eines Monats lesen | `openfibu bookings --type bank --from 2026-09-01 --to 2026-09-30` |
| Passende Buchung vorschlagen lassen | `openfibu booking suggest --bank-id <id>` |
| Buchung zum Umsatz als Entwurf anlegen | `openfibu booking entry add <umsatz-id> --amount 119.00` und weitere Angaben |
| Beleg an eine Buchung hängen | `openfibu booking link-doc <id> --document-id <id>` |
| Festgeschriebene Buchung stornieren | `openfibu booking reverse <id> --reason "Falsches Konto"` |
| Konto suchen | `openfibu skr list --search Software` |

**Belege und Rechnungen**

| Aufgabe | Befehl |
| --- | --- |
| Beleg suchen | `openfibu documents --search Hosting` |
| Beleg ablegen | `openfibu document add rechnung.pdf --date 2026-09-03 --counterparty "Muster Hosting" --amount 119.00` |
| Rechnungsentwurf anlegen | `openfibu invoice add` |
| Entwurf als PDF ansehen | `openfibu invoice preview --draft-id <id> --out entwurf.pdf` |
| Rechnung ausstellen, danach unveränderbar | `openfibu invoice finalize <id>` |
| Überfällige Rechnungen | `openfibu reminder overdue` |

**Steuern und Auswertung**

| Aufgabe | Befehl |
| --- | --- |
| Voranmeldung berechnen | `openfibu ustva preview --month 2026-09` |
| Dasselbe für ein Quartal | `openfibu ustva preview --month 2026-Q3` |
| Einnahmenüberschussrechnung | `openfibu euer --year 2026` |
| Gewinn und Verlust | `openfibu report income-statement --from 2026-01-01 --to 2026-12-31` |
| Stand des Jahresabschlusses | `openfibu closing year --year 2026` |

## Ausgabe und Beträge

Mit `--json` bekommst du die Daten so, wie die API sie liefert. Agenten sollten es immer anhängen.

- Beträge gibst du in Euro mit Punkt ein, zum Beispiel `119.00`.
- In der JSON-Ausgabe stehen Beträge in Zehntausendstel Euro. `1190000` sind 119 €. Viele Antworten enthalten zusätzlich ein Feld wie `amount_eur`.
- Listen liefern höchstens 100 Einträge auf einmal. Mit `--page 2` geht es weiter.

## Fehler und Wiederholen

Geht etwas schief, endet der Befehl mit dem Code 1. Mit `--json` steht der Fehler als JSON im Fehlerkanal, die normale Ausgabe bleibt leer:

```json
{
  "error": "bad_request",
  "detail": "Bitte prüfen: email (E-Mail-Adresse erwartet).",
  "status": 400,
  "fields": [{ "field": "email", "message": "E-Mail-Adresse erwartet." }]
}
```

Die CLI wiederholt nichts von selbst. Bricht die Verbindung bei einem Schreibbefehl ab, gehst du so vor:

1. Lies nach, ob der Vorgang angekommen ist, zum Beispiel mit `openfibu invoices --json`.
2. Fehlt er, wiederhole den Befehl mit denselben Angaben und demselben `--idempotency-key`.

Der `--idempotency-key` ist eine Kennung, die du selbst vergibst, am besten eine UUID aus `uuidgen`. Kommt derselbe Auftrag mit derselben Kennung zweimal an, entsteht er trotzdem nur einmal.

`openfibu bank sync` kennt einen eigenen Code: 2 heißt, dass noch etwas offen ist. Meist wartet die Bank auf deine Freigabe, und die gibst du im Browser.

## Siehe auch

- [Fertige Aufträge](./auftraege.md)
- [Tokens und Rechte](./tokens-und-rechte.md)
- [API](./api.md)
