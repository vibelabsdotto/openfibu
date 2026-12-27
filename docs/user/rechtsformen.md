# Rechtsformen

Die Rechtsform bestimmt, welche Berichte, Termine und Steuern für dich gelten. Hier legst du sie fest und siehst, was OpenFibu für welche Form kann.

## Rechtsform festlegen

### Im Browser

1. Öffne **Einstellungen**, **Unternehmen**.
2. Klicke auf **Unternehmensform festlegen**, oder auf **Ändern**, wenn schon eine eingetragen ist.
3. Such deine Form oder wähle sie aus der Liste. Bei **Ich weiß es nicht** helfen dir drei Fragen.
4. Fülle Umsatzsteuer, Finanzamt, Gemeinde mit Hebesatz und Buchführung aus. Der Hebesatz ist der Prozentsatz deiner Gemeinde für die Gewerbesteuer.
5. Beim Ändern: Klicke auf **Änderungen ansehen**, prüf die Liste und speichere.
6. Trage darunter die Beteiligten ein, wenn es mehrere gibt.

### Mit deinem Agenten

> Wir sind eine UG, gegründet am 1. März 2026, mit 1.000 Euro Stammkapital. Richte das Unternehmensprofil ein und zeig mir vorher, was du einträgst.

```sh
openfibu legal-forms
openfibu company profile set --valid-from 2026-03-01 --legal-form ug \
  --activity commercial --founded-on 2026-03-01 --share-capital 1000 --dry-run
```

`--dry-run` zeigt nur die Vorschau. Ohne diese Option wird gespeichert. `openfibu legal-forms` nennt alle Formen mit ihrem Kürzel.

## Was für welche Form geht

„Abschluss“ meint den geführten [Jahresabschluss](./jahresabschluss.md).

### Allein

| Form | Gewinn wird ermittelt mit | Abschluss | E-Bilanz |
| --- | --- | --- | --- |
| Einzelunternehmen | EÜR oder Bilanz | Ja | Bei Bilanz |
| Freiberufler | EÜR oder Bilanz | Ja | Bei Bilanz |
| Eingetragener Kaufmann, eingetragene Kauffrau (e. K.) | Bilanz, unter den Grenzen auch EÜR | Ja | Bei Bilanz |
| Land- und Forstwirt | EÜR oder Bilanz | Nur mit Geschäftsjahr ab Januar oder mit Bilanz | Bei Bilanz |

Deine Einkommensteuer berechnet OpenFibu nicht. Du bekommst die Werte für deine Erklärung.

### Mit Partnern

| Form | Gewinn wird ermittelt mit | Abschluss | E-Bilanz |
| --- | --- | --- | --- |
| GbR, eGbR, sonstige Personengesellschaft | EÜR oder Bilanz | Ja, außer bei reiner Vermögensverwaltung mit EÜR | Bei Bilanz |
| PartG, PartG mbB | EÜR oder Bilanz | Ja | Bei Bilanz |
| OHG, KG, EWIV | Bilanz | Ja | Ja |
| GmbH & Co. KG, UG & Co. KG und ähnliche | Bilanz | Ja | Ja |

Sonder- und Ergänzungsbilanzen, also eigene Bilanzen für einzelne Gesellschafter, erstellt OpenFibu nicht.

### GmbH, UG, AG

| Form | Gewinn wird ermittelt mit | Abschluss | E-Bilanz |
| --- | --- | --- | --- |
| GmbH, UG (haftungsbeschränkt) | Bilanz | Ja | Ja |
| AG, SE | Bilanz | Ja | Ja |
| KGaA und ihre Mischformen | Bilanz | Ja | Nein |

Bei der UG berechnet der Abschluss auch die gesetzliche Rücklage von einem Viertel des Gewinns.

### Verein, Stiftung, Genossenschaft

| Form | Gewinn wird ermittelt mit | Abschluss | E-Bilanz |
| --- | --- | --- | --- |
| Eingetragener Verein, wirtschaftlicher Verein | Aufzeichnungen, EÜR oder Bilanz | Ja | Bei Bilanz, außer für einzelne Betriebe |
| Nicht eingetragener Verein | Wie oben | Ja, außer mit wirtschaftlichem Hauptzweck | Wie oben |
| Rechtsfähige Stiftung | Wie oben | Ja | Wie oben |
| Treuhandstiftung | Wie oben | Nur gemeinnützig oder mit Bilanz | Wie oben |
| Politische Partei | Aufzeichnungen oder EÜR | Nein | Nein |
| Genossenschaft (eG), SCE | Bilanz | Ja | Ja |

Mehr dazu unter [Vereine](./vereine.md).

### Weitere

| Form | Gewinn wird ermittelt mit | Abschluss | E-Bilanz |
| --- | --- | --- | --- |
| Wohnungseigentümergemeinschaft (WEG) | Einnahmen und Ausgaben | Ja, mit Jahresabrechnung und Vermögensbericht | Nicht nötig |
| Betrieb gewerblicher Art, Körperschaft, Stiftung des öffentlichen Rechts | EÜR oder Bilanz | Ja | Nein |
| Zweigniederlassung eines ausländischen Unternehmens | Bilanz oder EÜR | Nur mit Bilanz | Nein |
| Versicherungsverein (VVaG) | Bilanz | Nein | Nein |

Eine WEG führt unter **Eigentümer** ihre Eigentümer mit Anteilen, den Wirtschaftsplan und das Hausgeld.

## Wenn etwas nicht geht

Steht in der Tabelle „Nein“, kannst du trotzdem buchen, Belege ablegen, Rechnungen schreiben und die Umsatzsteuer prüfen. Gib für den Abschluss die Zahlen an deine Steuerberatung, siehe [Export](./export.md). OpenFibu nennt beim Öffnen des Abschlusses den Grund, statt falsche Werte zu zeigen.

## Wechsel und besondere Zustände

Wird aus der UG eine GmbH oder aus dem Kleinunternehmer ein Unternehmen mit Umsatzsteuer, legst du einen neuen Stand an:

1. Klicke unter **Einstellungen**, **Unternehmen** auf **Ändern**.
2. Trage bei „Gilt ab“ den Tag des Wechsels ein. Liegt er in der Zukunft, steht der Stand als „Geplant“ in der Liste.
3. Ändere die Angaben und speichere.

Der frühere Stand bleibt für die Zeit davor gültig. Alte Buchungen und Rechnungen ändern sich nicht.

| Zustand | So trägst du ihn ein |
| --- | --- |
| **In Gründung** | Schalter „Noch nicht eingetragen“, bis das Register dich eingetragen hat |
| **In Auflösung** | Schalter „In Auflösung“, „Gilt ab“ ist der Tag der Auflösung. Der Abschluss geht dann nur mit Bilanz |
| **Gemeinnützig** | Schalter „Gemeinnützig“, bei Vereinen, Stiftungen, GmbHs und anderen |
| **Besteuerung wie eine GmbH** | Nur OHG, KG und ähnliche mit Antrag beim Finanzamt. Keine E-Bilanz aus OpenFibu |

## Beteiligte

Gesellschafter, Partner und Mitglieder trägst du mit Anteil und Einlage ein. OpenFibu verteilt danach den Gewinn und führt die Kapitalkonten.

```sh
openfibu company partners
openfibu company partner add --role shareholder --name "Alex Beispiel" --contribution 1000
```

## Weiter

- [Einrichten](./einrichten.md): die ersten Schritte nach der Installation
- [Termine und Steuervorschau](./termine-und-steuervorschau.md)
- [Grenzen](./grenzen.md)
