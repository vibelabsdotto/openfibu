#!/usr/bin/env node
import { run, reportError } from '../lib/run.mjs';

const HELP = `openfibu: Buchhaltung per API

Aufruf: openfibu <befehl> [optionen]
Globale Optionen dürfen vor, zwischen oder nach Befehlen stehen:
  --instance <url>  Instanz für diesen Aufruf
  --context <name>  Benannter Kontext, nicht zusammen mit --instance
  --debug           Sichere Transportdiagnose nur auf stderr
  --timeout-ms <n>   Positive Millisekundenfrist für Requests
  --version         Paketversion, alternativ: version
  --json           API-JSON unverändert auf stdout; Fehler-JSON auf stderr, Exit 1
  --help           Präzise Blatthilfe oder Gruppenübersicht, ohne HTTP

Entdeckung und lokale Kontexte:
  commands --json | docs llms [--full] | completion bash|zsh
  context add <name> --url <url> --scope local|global
  context use <name> --scope local|global | context list | context show [name]
  context remove <name> --scope local|global | doctor --json
  Kontexte speichern nur URLs. doctor liest Health/Tokenstatus, erfindet keine Identität.
  contact list / contact get / contact delete sind Aliase; alte Pluralbefehle bleiben.

Instanz: --instance > ACCOUNTING_INSTANCE > ./.accounting/accounting.json
         > ~/.config/openfibu/config.json
HTTPS erforderlich; lokale Loopback-Instanzen dürfen HTTP verwenden.

Anmeldung:
  auth login --instance <url> --token <va_ + 48 Hex-Zeichen>
  auth whoami | auth logout | config get | config set instance <url> | health
Login prüft Health und Token, speichert Token UND Instanz. Dateien 0600, Ordner 0700.
Benutzer und Tokens mit einem Inhaber-Token mit admin (read zum Lesen, write für Änderungen):
  users | user invite --email <v> [--role member|owner] | user update --id <id>
  invitations | invitation revoke --id <id>
  tokens | token create --name <v> [--scopes <json>] [--expires-in-days <n>] | token revoke --id <id>
  Einladungstoken und neuer API-Token erscheinen genau einmal auf stdout.
  Passwörter und Sessions bleiben im Web; die CLI hat keinen Passwort-Login.
Öffentliche Einladung: user accept-invitation --instance <url> --token <vai_...>
                      --password-file <private-Datei-0600>

Einrichtung:
  setup --display-name <firma> [--legal-name <firma>] [--street <v>] [--city <v>]
        [--bank-name <v>] [--skr-account <n>] [--receipt-prefix B]
  number-ranges list | add | show | update | rm | next | ensure
  asset-categories | asset-category show --id <id>
Setup legt eigene Firma, Kategorien, Bankkonto und getrennte Nummernkreise für
receipt/invoice/quote an. Fachliche Pflichtangaben müssen ergänzt werden.

Buchungen und Originale:
  booking bulk preview|apply | booking cents | booking rounding-difference
  booking add | show | update | rm | post | reverse | entry add | link-doc | unlink-doc
  document add <datei> [--date YYYY-MM-DD] | show | update | rm | download
  documents --archived true | bookings --archived true | invoices --archived true
  rm entfernt zulässige Arbeitsstände aus der aktiven Liste. Originale und Historie
  bleiben im Archiv lesbar. Erfolg erst nach exaktem GET mit archived:true.
  Ausgestellte Rechnungen und festgeschriebene Verwendungen bleiben geschützt.
  Ohne --date verwendet document add das lokale heutige Datum und zeigt es an.
  invoice add | show | update | finalize | payment add | send | pdf | xml
  invoice payment matches [--bank-id <id>]   Bankeingänge gegen offene Rechnungen, schreibfrei
  invoice payment apply-match --bank-id <id>  bucht nur einen eindeutigen Treffer
  period lock --period YYYY-MM | period unlock --period YYYY-MM --reason <v>
  asset depreciate --id <id> --year YYYY
  asset dispose <id> --disposed-at YYYY-MM-DD --kind scrapping|invoiced-sale
      --reason <grund> --document-id <uuid> --residual-coa-id <uuid>
  invoice correction add | invoice refunds | invoice refund add
  Eine Korrektur ist keine Geldrückzahlung. Nachweise und tatsächliche Daten sind Pflicht.

Auswertung und Export:
  report trial-balance | ledger | balance-sheet | income-statement
         statutory-reserve | account-statement | asset-register
  report statements --year YYYY [--layout full]        Bilanz und GuV je Rechtsform
  report capital-accounts --year YYYY [--format csv --out <datei>]
  appropriations --year YYYY | appropriation preview --year YYYY [--distribution <eur>]
  appropriation add | show | reverse   Ergebnis verwenden, erst prüfen, dann buchen
  dashboard | euer | ustva preview --month YYYY-MM | open-items
  deadlines | deadline done | tax vat | tax limits | tax forecast --year YYYY
         Termine, Umsatzsteuer, Grenzen und Steuervorschau nach dem Firmenprofil
  ustva export --month 2026-Q3 --tax-state SN --out <datei.xml> [--allow-drafts]
         ELSTER-XML für Mein ELSTER (XML-Import), schreibfrei, keine Übermittlung
  zm preview --period 2026-Q4 | zm export --period 2026-Q4 --out <datei.csv>
         Zusammenfassende Meldung (sonstige Leistungen, Art S) je USt-IdNr., ELSTER-CSV
  closing year --year YYYY           Geführter Jahresabschluss: offene Punkte, Mappen, nächster Schritt
  closing questions | answer | input | item | proposals | book | file | submit | submissions
  closecalc --year YYYY | closings | closing add | closing show | closing event add
  closing original <id> --document-id <uuid> --out <datei>
  closecalc liest getrennte Berichte, keinen atomaren Paketstand. closing --help erklärt
  jeden Schritt, Entscheidungen und Scopes.
  filings | filing show | filing add | filing event add | filing rm
  Abgabeakten dokumentieren externe Übermittlung, keine ELSTER-/Annahmebestätigung.
  export datev --from YYYY-MM-DD --to YYYY-MM-DD --out <datei>
  export backup --out <datei.json> | export z3 --out <datei.json>
  export db bleibt deaktiviert, HTTP 410. Backups bleiben vollständige JSON-Bundles.
  import wiso <datei> [--commit]     Ohne --commit nur Vorschau.

Beträge bleiben EUR-Dezimalstrings, etwa --amount 19.99 oder --amount 19,99.
Listen: --page --limit bis 100 --sort --order --search --filters <JSON-Array>.
Die CLI reicht diese Optionen weiter. Ob die API sie ausführt, ist separat zu prüfen.
Alle weiteren Befehle und Optionen: <befehl> --help.`;

const argv = process.argv.slice(2);
// `openfibu … | head` closes the pipe early. The command still runs to its end.
for (const stream of [process.stdout, process.stderr])
  stream.on('error', (error) => { if (error.code !== 'EPIPE') throw error; });
run(argv, HELP).catch((error) => reportError(error, argv.some((value) => ['--json', '--json=true', '-j'].includes(value))));
