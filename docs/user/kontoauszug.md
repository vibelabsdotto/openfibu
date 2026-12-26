# Kontoauszug als Datei

Wenn deine Bank keinen Abruf anbietet oder alte Umsätze fehlen, lädst du einen Kontoauszug als Datei hoch. OpenFibu zeigt dir vorher, was neu ist, und übernimmt erst nach deinem Klick.

Das geht ohne Bankzugang und ohne weitere Einrichtung auf dem Server. Hochladen kann nur der Inhaber.

## Welche Datei passt

| Format | Geht das? |
| --- | --- |
| CAMT.053 (Tagesauszug, XML) | Ja |
| CAMT.052 (Umsätze des laufenden Tages, XML) | Ja |
| ZIP mit CAMT-Dateien | Nein. Entpacke es und lade die XML-Dateien einzeln hoch. |
| CSV, MT940, PDF | Nein |

CAMT ist das Standardformat der Banken für Kontoauszüge. Du findest es im Online-Banking meist beim Export der Umsätze, oft als „CAMT“, „XML“ oder „ISO 20022“.

Die Datei darf höchstens 10 MB groß sein und genau ein Konto mit deutscher IBAN enthalten. Der PDF-Auszug deiner Bank taugt nicht für den Import. Du kannst ihn als [Beleg](./belege.md) ablegen.

## Auszug hochladen

1. Öffne **Umsätze**, dann den Reiter **Bankabruf**.
2. Wähle unter **Kontoauszug hochladen** deine XML-Datei.
3. Klicke auf **Auszug prüfen**.
4. Kennt OpenFibu die IBAN noch nicht, gib dem Konto einen Namen und klicke auf **Konto anlegen und prüfen**.
5. Die Importvorschau öffnet sich. Bis hierhin ist nichts übernommen.

## Vorschau prüfen und übernehmen

Die Vorschau teilt die Umsätze auf:

- **Neu:** kennt OpenFibu noch nicht. Diese Umsätze sind schon ausgewählt.
- **Bitte prüfen:** hier ist etwas unklar. Diese Umsätze sind nicht ausgewählt.
- **Schon vorhanden:** wird nicht noch einmal angelegt.

1. Sieh dir die Umsätze unter „Bitte prüfen“ an. Der Grund steht jeweils dabei.
2. Wähle einen davon nur aus, wenn er wirklich zusätzlich in deine Buchhaltung gehört.
3. Klicke auf den Knopf mit der Anzahl, zum Beispiel **12 Umsätze übernehmen**.

Willst du nichts übernehmen, klicke auf **Vorschau verwerfen**.

Der Import bucht nichts und markiert keine Rechnung von Hand als bezahlt. Trifft ein neuer Eingang eindeutig eine offene Rechnung, ordnet OpenFibu die Zahlung nach der Übernahme zu. Alles andere bearbeitest du unter [Umsätze](./umsaetze.md).

## Doppelte Umsätze

OpenFibu vergleicht jeden Umsatz mit denen, die auf demselben Konto schon da sind. Überschneiden sich zwei Auszüge oder Auszug und Bankabruf, entsteht deshalb nichts doppelt.

Unter „Bitte prüfen“ landen Umsätze, die OpenFibu nicht sicher einordnen kann:

| Grund | Was meistens dahintersteckt |
| --- | --- |
| Gleiches Datum und gleicher Betrag | Zwei echte, gleich hohe Zahlungen oder derselbe Umsatz aus einer anderen Quelle. Vergleiche mit dem Kontoauszug. |
| Bankreferenz mehrfach oder geändert | Die Bank hat einen Umsatz neu ausgeliefert. |
| Noch nicht gebucht | Die Zahlung ist nur vorgemerkt. Warte auf den nächsten Auszug. |
| Bereits zurückgenommen | Du hast diesen Umsatz früher mit einem Import zurückgenommen. |
| Andere Währung | OpenFibu übernimmt nur Umsätze in Euro. |

## Mit deinem Agenten

Hochladen musst du die Datei selbst im Browser. Dafür gibt es keinen Befehl. Prüfen und übernehmen kann dein Agent:

> Ich habe einen Kontoauszug hochgeladen. Prüf die Vorschau und übernimm die neuen Umsätze. Was unklar ist, zeigst du mir.

```sh
openfibu bank imports
openfibu bank import show --id <import-id>
openfibu bank import commit --id <import-id>
```

Er braucht dafür einen Token des Inhabers. Unklare Umsätze entscheidest du in der Web-App.

## Import zurücknehmen

Hast du die falsche Datei übernommen, nimmst du den ganzen Import zurück:

1. Öffne **Umsätze → Bankabruf** und suche den Import in der Liste **Importe**.
2. Wähle im Menü der Zeile **Import zurücknehmen**.

Einzelne importierte Umsätze lassen sich nicht löschen. Die Datei und der Verlauf bleiben als Nachweis erhalten. Brauchst du doch etwas daraus, öffne den zurückgenommenen Import und klicke beim Umsatz auf **Umsatz wieder aufnehmen**.

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| Die Datei wird nicht angenommen | Prüfe, ob sie auf `.xml` endet und ein CAMT-Auszug ist. |
| „Keine Umsätze in dieser Datei“ | Der Auszug ist leer. Wähle im Online-Banking einen anderen Zeitraum. |
| Bank und Bücher weichen ab | Es fehlt ein Umsatz, einer ist doppelt oder der Anfangsbestand stimmt nicht. Vergleiche den ersten und letzten Tag der Auszüge. |
| Du hast nur CSV oder PDF | Frag deine Bank nach CAMT.053. Sonst richte einen [Bankzugang](./bankzugang-fints.md) ein. |
