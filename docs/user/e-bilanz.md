# E-Bilanz

Wer eine Bilanz aufstellt, schickt sie dem Finanzamt als Datei. Diese Datei heißt E-Bilanz. Hier erzeugst du sie, prüfst sie und bringst sie zum Finanzamt.

Machst du eine [EÜR](./euer.md), brauchst du keine E-Bilanz.

## Was heute geht

| Schritt | Stand |
| --- | --- |
| Datei im amtlichen Format XBRL erzeugen | Geht, für Geschäftsjahre ab 2025 |
| Vorschau und Prüfung auf fehlende Angaben | Geht |
| Direkt aus OpenFibu prüfen und an das Finanzamt senden | Eingebaut, braucht das Programm ERiC auf deinem Server |
| Senden mit dem echten ERiC | **Noch nicht geprüft.** Getestet ist bisher nur mit einem Ersatz |

Die Dateien wurden während der Entwicklung mit einem unabhängigen Prüfprogramm gegen das amtliche Schema und die Rechenregeln geprüft. Ob das Finanzamt eine Sendung aus OpenFibu annimmt, ist damit noch nicht belegt. Nutze beim ersten Mal **Prüfen** und **Test senden**, oder sende die Datei mit einem anderen Programm.

## Datei erzeugen

Die E-Bilanz entsteht aus dem [Jahresabschluss](./jahresabschluss.md). Arbeite ihn zuerst durch.

### Im Browser

1. Öffne **Buchhaltung** und den Reiter **Jahresabschluss**.
2. Geh zum Abschnitt „Einreichen“ und öffne bei „E-Bilanz“ die Vorschau.
3. Lies „Das fehlt noch“. Häufig fehlen Steuernummer, Finanzamt oder die Zuordnung eines Kontos.
4. Vergleiche Bilanz und GuV mit deinem Jahresabschluss.
5. Lade die **Datei (XBRL)** herunter.

Im Gründungsjahr braucht das Finanzamt zusätzlich die Eröffnungsbilanz. Sie steht als eigene Karte daneben.

### Mit deinem Agenten

> Prüf, ob die E-Bilanz für 2026 vollständig ist, und nenn mir, was fehlt.

```sh
openfibu closing ebilanz --year 2026
openfibu closing ebilanz check --year 2026
openfibu closing file --year 2026 --name openfibu-ebilanz-2026.xbrl --out ./ebilanz.xbrl
```

`closing ebilanz` liest die Vorschau. `check` prüft mit ERiC, wenn es eingerichtet ist. Für die Eröffnungsbilanz hängst du bei beiden `--report opening` an. Senden kann dein Agent nicht, das geht nur im Browser als Inhaber.

## Ohne ERiC abgeben

Das ist im Moment der einfachste Weg.

1. Lade die XBRL-Datei herunter.
2. Sende sie mit einem Programm für E-Bilanzen oder gib sie deiner Steuerberatung. Bei GmbH und UG gibt es für 2025 und 2026 zusätzlich Dateien für das Programm myebilanz.
3. Speichere das Übertragungsprotokoll.
4. Öffne im Jahresabschluss bei „E-Bilanz“ den Abschnitt „Mit einem anderen Programm senden“, klicke auf **Einreichung festhalten** und lade es hoch.

## ERiC einrichten

ERiC ist die Programmbibliothek der Finanzverwaltung für ELSTER. OpenFibu darf sie nicht mitliefern, du bekommst sie kostenlos selbst.

Dein Server braucht Linux auf einem x86-64-Prozessor. Auf ARM, etwa einem Raspberry Pi oder günstigen ARM-Servern, läuft ERiC nicht.

1. Registriere dich auf [elster.de/entwickler](https://www.elster.de/entwickler). Du bekommst eine fünfstellige Hersteller-ID und Zugriff auf ERiC.
2. Lade ERiC für Linux x86-64 herunter, ab Version 44, und entpacke es auf dem Server.
3. Mach den Ordner für OpenFibu lesbar:

   ```sh
   chmod -R a+rX /opt/openfibu/eric
   ```

4. Trage beides in die Datei `.env` deiner Installation ein:

   ```text
   ERIC_DIR=/opt/openfibu/eric
   ELSTER_MANUFACTURER_ID=12345
   ```

5. Starte OpenFibu neu:

   ```sh
   docker compose up -d --build --wait
   ```

Fehlt noch etwas, steht der Grund in der Vorschau der E-Bilanz, zum Beispiel „Die Hersteller-ID fehlt“.

## Prüfen und senden

Du brauchst ein ELSTER-Zertifikat (Datei mit der Endung `.pfx`) und dessen PIN. Beides bekommst du in Mein ELSTER. OpenFibu speichert weder Zertifikat noch PIN.

1. Halte im Jahresabschluss den Stand fest und lade das unterschriebene PDF hoch. Vorher sperrt OpenFibu die echte Sendung.
2. Öffne bei „E-Bilanz“ **Ansehen und senden**.
3. Klicke auf **Prüfen**. Dabei wird nichts gesendet.
4. Wähle dein Zertifikat, gib die PIN ein und klicke auf **Test senden**. Ein Test gilt nicht als Abgabe.
5. Klicke auf **An das Finanzamt senden** und bestätige mit **Jetzt senden**. Jeden festgehaltenen Stand kannst du nur einmal senden.

| Ergebnis | Was es heißt |
| --- | --- |
| Angekommen | Fertig. Das Protokoll liegt beim Jahresabschluss |
| Nicht gesendet oder Abgelehnt | Meldung lesen, Fehler beheben, noch einmal senden |
| Unklar, ob sie angekommen ist | **Nicht noch einmal senden.** Frag erst beim Finanzamt nach. Ist nichts da, vermerkst du das mit Grund und kannst neu senden |

## Was nicht unterstützt ist

- KGaA, Personengesellschaften mit der Option zur Körperschaftsteuer und Zweigniederlassungen ausländischer Unternehmen
- einzelne Betriebe einer sonst steuerfreien Körperschaft, etwa der Verkauf im Verein
- eigene Bilanzen einzelner Gesellschafter (Sonder- und Ergänzungsbilanzen)
- abweichende Steuerwerte bei Personengesellschaften
- Geschäftsjahre, für die noch keine amtliche Vorlage hinterlegt ist

In diesen Fällen erstellt deine Steuerberatung die E-Bilanz. Gib ihr Bilanz, GuV und Kontennachweis aus dem Jahresabschluss. Danach wählst du bei der Mappe **Außerhalb erledigen**, sofern OpenFibu das dort anbietet, oder hältst die Einreichung mit dem Protokoll fest.

## Weiter

- [Jahresabschluss](./jahresabschluss.md)
- [Aktualisieren](./aktualisieren.md): neue amtliche Vorlagen kommen mit Updates
- [Technische Einrichtung](https://github.com/vibelabsdotto/openfibu/blob/main/docs/SELF-HOSTING.md)
