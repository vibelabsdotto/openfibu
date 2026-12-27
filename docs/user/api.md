# API

Die API ist die Schnittstelle, über die Browser und CLI mit deiner Buchhaltung sprechen. Du brauchst sie, wenn du ein eigenes Programm anbindest. Für einen Agenten sind [MCP](./mcp.md) oder die [CLI](./cli.md) der einfachere Weg.

## Adresse und Anmeldung

Die API liegt unter derselben Adresse wie deine Buchhaltung, mit `/v1` davor:

```text
http://localhost:3080/v1/contacts
https://buchhaltung.example.com/v1/contacts
```

Jede Anfrage braucht einen [Token](./tokens-und-rechte.md) in der Kopfzeile `Authorization`. Lege ihn in eine Umgebungsvariable, damit er nicht in deinen Skripten steht:

```sh
export OPENFIBU_URL=http://localhost:3080
read -rs OPENFIBU_TOKEN && export OPENFIBU_TOKEN
```

Der zweite Befehl wartet auf deine Eingabe. Füge den Token ein und drücke die Eingabetaste.

Zum Lesen reicht das Recht `read`. Alles, was mit `POST`, `PUT`, `PATCH` oder `DELETE` läuft, braucht `write`, auch reine Vorschauen.

## Beispiel: Umsätze lesen

```sh
curl -sS "$OPENFIBU_URL/v1/bookings?type=bank&limit=50" \
  -H "Authorization: Bearer $OPENFIBU_TOKEN"
```

Listen verstehen diese Angaben in der Adresse:

| Angabe | Wirkung |
| --- | --- |
| `page`, `limit` | Seite und Anzahl, höchstens 100 je Seite |
| `sort`, `order` | Sortierfeld und Richtung, `asc` oder `desc` |
| `search` | Textsuche |
| `filters` | Filter als JSON |

Nicht jede Liste kennt alle Angaben. Was sie annimmt, steht im [Vertrag](https://github.com/vibelabsdotto/openfibu/blob/main/docs/CONTRACT.md).

## Beispiel: Kontakt anlegen

```sh
curl -sS -X POST "$OPENFIBU_URL/v1/contacts" \
  -H "Authorization: Bearer $OPENFIBU_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "entity_type": "company",
    "display_name": "Beispiel GmbH",
    "types": ["customer"],
    "addresses": [
      {
        "kind": "billing",
        "street": "Musterstraße 1",
        "zip": "12345",
        "city": "Musterstadt",
        "country": "DE"
      }
    ],
    "idempotency_key": "7d0c1f0e-5a43-4c1b-9c55-2f6f3f0a9b11"
  }'
```

Die Antwort enthält den gespeicherten Kontakt mit seiner `id`. Nimm für `idempotency_key` bei jedem neuen Kontakt eine neue UUID.

## Beträge

Beträge schickst du in Euro mit Punkt, am sichersten als Text: `"19.99"`. Buchungen nehmen nur ganze Cent an. Sonst kommt `amount_not_in_cents` zurück.

In Antworten stehen Beträge als ganze Zahl in Zehntausendstel Euro:

| In der Antwort | Bedeutet |
| --- | --- |
| `10000` | 1,00 € |
| `199900` | 19,99 € |
| `1190000` | 119,00 € |

Viele Antworten enthalten daneben ein lesbares Feld wie `amount_eur`.

## Doppelte Aufträge verhindern

Viele Schreibanfragen nehmen einen `idempotency_key` an, manche verlangen ihn. Das ist eine UUID, die du selbst erzeugst und zusammen mit dem Auftrag aufbewahrst. Bricht die Verbindung ab, schickst du dieselbe Anfrage mit demselben Schlüssel noch einmal:

- **Gleicher Schlüssel, gleicher Inhalt:** Du bekommst den vorhandenen Vorgang zurück. Es entsteht kein zweiter.
- **Gleicher Schlüssel, anderer Inhalt:** Die API antwortet mit `409` und `idempotency_conflict`.
- **Vorgang inzwischen gelöscht:** Bei Kontakten kommt `409` und `idempotency_key_used`.

Gibt es für eine Anfrage keinen Schlüssel, lies nach einem Abbruch zuerst nach, ob sie angekommen ist.

## Fehler

Fehler kommen als flaches JSON. `error` ist ein fester Code für dein Programm, `message` ist für Menschen. Bei falschen Eingaben nennt `fields` die betroffenen Felder.

```json
{
  "error": "bad_request",
  "message": "Bitte prüfen: display_nam (Dieses Feld gibt es nicht).",
  "fields": [{ "field": "display_nam", "message": "Dieses Feld gibt es nicht." }]
}
```

| Status | Bedeutung |
| --- | --- |
| 400 | Die Anfrage ist unvollständig oder falsch aufgebaut. |
| 401 | Der Token fehlt, ist abgelaufen oder widerrufen. |
| 403 | Dem Token fehlt ein Recht: `insufficient_scope`, `owner_only` oder `session_required`. |
| 404 | Den Datensatz gibt es nicht. |
| 409 | Der Auftrag passt nicht zum aktuellen Stand, zum Beispiel weil sich der Datensatz geändert hat. |
| 413 | Die Anfrage ist zu groß. |
| 422 | Die Angaben sind lesbar, aber fachlich nicht zulässig. |
| 429 | Zu viele Anfragen. Erlaubt sind 600 je Minute und Endpunkt. |
| 500 | Fehler in OpenFibu. Den Grund findest du mit `docker compose logs api`. |

## Läuft alles?

```sh
curl -sS "$OPENFIBU_URL/v1/health"
```

Diese Adresse braucht keinen Token.

## Vollständige Beschreibung

- [CONTRACT.md](https://github.com/vibelabsdotto/openfibu/blob/main/docs/CONTRACT.md) beschreibt alle Endpunkte, Felder und Regeln.
- [TAX-MODEL.md](https://github.com/vibelabsdotto/openfibu/blob/main/docs/TAX-MODEL.md) beschreibt die Steuerfälle.
- `openfibu commands --json` zeigt dieselben Funktionen aus Sicht der CLI.
