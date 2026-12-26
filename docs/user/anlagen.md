# Anlagen und Abschreibung

Kaufst du etwas, das du länger als ein Jahr nutzt, etwa einen Laptop oder eine Maschine, zählt der Preis meist nicht sofort als Ausgabe. Du verteilst ihn über die Nutzungsdauer. Das heißt Abschreibung oder kurz AfA. Hier legst du so ein Anlagegut an, buchst die Abschreibung und dokumentierst den Abgang.

## Was OpenFibu abdeckt

| Methode | Wann sie passt | So wird gerechnet |
| --- | --- | --- |
| **GWG-Sofortabschreibung** | Netto höchstens 800 €, für sich allein nutzbar | Voller Betrag im Jahr des Kaufs |
| **Linear** | Der Normalfall | Jeden Monat gleich viel, ab dem Kaufmonat |
| **Degressiv** | Kauf vom 01.07.2025 bis 31.12.2027 | Am Anfang mehr, später weniger. Höchstens 30 % und höchstens das Dreifache des linearen Satzes, dann Wechsel auf linear |

GWG steht für geringwertiges Wirtschaftsgut. „Für sich allein nutzbar“ ist zum Beispiel ein Bürostuhl. Ein Monitor ist es nicht, weil er einen Computer braucht.

Es geht nur um bewegliche Dinge. Gebäude, Sammelposten und außerordentliche Abschreibungen kann OpenFibu noch nicht. Auch Anlagen, die schon vor OpenFibu in deinen Büchern standen, lassen sich noch nicht mit ihrem Restwert übernehmen. Führe dafür die Liste deiner bisherigen Buchhaltung oder Steuerberatung weiter.

## Voraussetzungen

Bevor du eine Anlage anlegst, muss der Kauf fertig gebucht sein:

1. Der Kauf ist in Euro auf einem Anlagenkonto gebucht. Unterstützt sind die Konten 470, 500 und für GWG 670.
2. Der Originalbeleg hängt an der Buchung.
3. Der Monat des Kaufs ist festgeschrieben, siehe [Monat festschreiben](./monat-festschreiben.md).
4. Der letzte Monat des Geschäftsjahres ist noch offen. Dort landet die Abschreibung.

## Anlage anlegen

### Im Browser

1. Öffne **Buchhaltung** und den Reiter **Anlagen**.
2. Klicke auf **Anlage erfassen**.
3. Wähle unter „Anschaffung wählen“ die Kaufbuchung. Versand, Zoll oder Montage fügst du mit **Nebenkosten hinzufügen** dazu, wenn sie auf demselben Anlagenkonto stehen.
4. Gib einen Namen ein. Die Kategorie schlägt dir eine übliche Nutzungsdauer vor.
5. Wähle Methode und Nutzungsdauer und bestätige die Voraussetzungen.
6. Klicke auf **Plan berechnen**. Du siehst für jedes Jahr Abschreibung und Restwert.
7. Prüf den Plan, setz den Haken und klicke auf **Anlage anlegen**.

Der Kauf wird dabei nicht noch einmal gebucht. Auch die Abschreibung ist damit nur geplant.

### Mit deinem Agenten

> Leg den Laptop vom 15. März 2026 als Anlage an, drei Jahre linear. Zeig mir vorher den Abschreibungsplan.

Dein Agent sucht die Kaufbuchung und die Konten heraus und führt dann aus:

```sh
openfibu asset add --name "Laptop" --acquired-at 2026-03-15 --cost 1800 \
  --method linear --useful-life 3 --booking-id <buchung> --movable-asset true \
  --fixed-asset-coa-id <anlagenkonto> --depreciation-coa-id <afa-konto>
openfibu asset schedule <id>
```

`openfibu asset-categories` listet die Kategorien mit ihrer Nutzungsdauer. Bei GWG kommt `--independently-usable true` dazu.

## Abschreibung buchen

Einmal im Jahr buchst du die Abschreibung. Das geht der Reihe nach, kein Jahr darf fehlen.

1. Öffne die Anlage in der Liste.
2. Klicke auf **AfA 2026 vorbereiten** und prüf den Betrag.
3. Klicke auf **AfA-Entwurf jetzt erzeugen**.
4. Schreib den letzten Monat des Geschäftsjahres fest. Damit ist die Abschreibung endgültig.

```sh
openfibu asset depreciate <id> --year 2026
```

Die Liste zeigt für jede Anlage, was geplant und was gebucht ist. „Offene AfA“ heißt, dass noch ein Jahr fehlt. Steht dort „Abstimmung erforderlich“, passen Anlage und Buchungen nicht zusammen. Öffne die Anlage und lies den Hinweis.

Alle Anlagen eines Jahres mit Anfangswert, Abschreibung und Restwert gibt es so:

```sh
openfibu report asset-register --year 2026
```

## Verkaufen oder ausmustern

Einen Abgang buchst du über deinen Agenten oder die CLI. Im Browser siehst du ihn danach in der Anlage, auslösen kannst du ihn dort nicht.

Ein Abgang lässt sich nicht rückgängig machen. Lass dir deshalb vorher alle Angaben zeigen.

### Ausmustern

> Der alte Laptop ist kaputt und seit dem 30. November 2026 entsorgt. Der Nachweis liegt bei den Belegen. Zeig mir den Restwert und buch den Abgang nach meinem Ja.

```sh
openfibu asset dispose <id> --disposed-at 2026-11-30 --kind scrapping \
  --reason "Defekt, entsorgt" --document-id <beleg> --residual-coa-id <konto-6895>
```

### Verkaufen

Zuerst schreibst du eine normale Rechnung. Damit OpenFibu sie der Anlage zuordnen kann, muss sie so aussehen:

- genau eine Position mit Menge 1
- die Inventarnummer der Anlage im Text
- Rechnungs- und Lieferdatum am Tag des Verkaufs
- 7 oder 19 % Umsatzsteuer, ohne spätere Korrektur

```sh
openfibu asset dispose <id> --disposed-at 2026-11-30 --kind invoiced-sale \
  --reason "Verkauft" --document-id <beleg> --residual-coa-id <konto> \
  --sale-invoice-id <rechnung> --sale-revenue-booking-id <erlösbuchung>
```

Liegt der Verkaufspreis unter dem Restwert, gehört der Restwert auf Konto 6895, sonst auf 4855. OpenFibu prüft das. In beiden Fällen bucht es die Abschreibung bis zum Monat des Abgangs mit. Die Abschreibung der Vorjahre muss schon gebucht sein.

### Was beim Abgang nicht geht

- nur einen Teil einer Anlage verkaufen
- ein Gerät ins Private übernehmen
- ohne Rechnung verkaufen

Gib solche Fälle an deine Steuerberatung. OpenFibu führt die Anlage bis dahin als aktiv weiter.

## Weiter

- [Jahresabschluss](./jahresabschluss.md): prüft, ob alle Käufe und Abschreibungen erfasst sind
- [Belege](./belege.md): den Kaufbeleg an die Buchung hängen
