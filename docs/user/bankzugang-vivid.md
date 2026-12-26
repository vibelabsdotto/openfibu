# Bankzugang für Vivid

Hier verbindest du dein Geschäftskonto bei Vivid über einen API-Schlüssel. Das ist ein langes Passwort nur für Programme. OpenFibu bekommt damit Lesezugriff auf Konten und Umsätze.

Anders als bei [FinTS](./bankzugang-fints.md) brauchst du keine Produktnummer und keine TAN.

## Was du brauchst

- **Einen bezahlten Tarif bei Vivid.** Der API-Zugang ist im kostenlosen Tarif nicht enthalten.
- **Einen Zugang als Inhaber in OpenFibu.** Andere Benutzer können keine Bank verbinden.
- **Den Schlüssel `FINTS_CREDENTIALS_KEY` auf deinem Server.** Damit verschlüsselt OpenFibu auch den Zugang zu Vivid. Bei der normalen [Installation](./installieren.md) ist er schon gesetzt.

## Schlüssel bei Vivid anlegen

1. Melde dich bei Vivid an und öffne den Bereich „API“.
2. Lege einen Schlüssel an, der Konten und Umsätze lesen darf. Mehr Rechte braucht OpenFibu nicht.
3. Kopiere den Schlüssel sofort. Vivid zeigt ihn nur dieses eine Mal.

Du kannst den Schlüssel bei Vivid auf eine IP-Adresse beschränken. Trage dann die öffentliche Adresse deines OpenFibu-Servers ein, nicht die deines Laptops.

Ein Schlüssel gilt höchstens 180 Tage. Trag dir den Ablauf in den Kalender ein.

## In OpenFibu verbinden

1. Öffne **Umsätze**, dann den Reiter **Bankzugänge**. Dieselbe Ansicht liegt unter **Einstellungen → Bankzugänge**.
2. Klicke auf **Bank verbinden** und wähle **Vivid Business**.
3. Füge den Schlüssel in das Feld **API-Schlüssel** ein und klicke auf **Verbinden**.
4. Wähle die Konten, die OpenFibu abrufen soll. Zur Auswahl stehen nur Konten in Euro.
5. Lege je Konto fest, wo es in der Buchhaltung steht. **Neues Bank-Fachkonto anlegen** ist richtig, wenn du das Konto noch nicht in OpenFibu hast.
6. Schließe die Einrichtung ab. Über **Weiter zu den Umsätzen** geht es zum ersten Abruf.

OpenFibu speichert den Schlüssel verschlüsselt und zeigt ihn nie wieder an. Gib ihn nicht deinem Agenten, er braucht ihn nicht.

## Umsätze abrufen

Im Browser klickst du auf der Seite **Umsätze** auf **Umsätze abrufen**.

Mit deinem Agenten:

> Hol die neuen Umsätze und zeig mir, welche noch unklar sind.

```sh
openfibu bank sync
```

Vivid und alle anderen Banken laufen in einem Abruf zusammen. Einen eigenen Befehl für Vivid gibt es nicht.

Gut zu wissen:

- **Nur gebuchte Umsätze.** Vorgemerkte Zahlungen erscheinen erst, wenn Vivid sie abgeschlossen hat.
- **Nur Euro.** Umsätze in anderen Währungen holt OpenFibu nicht.
- **Höchstens 89 Tage zurück.** Für ältere Umsätze lädst du einen [Kontoauszug](./kontoauszug.md) hoch.
- **Keine doppelten Umsätze.** Die letzten 14 Tage liest OpenFibu jedes Mal neu, damit Nachzügler nicht fehlen. Jeder Umsatz wird trotzdem nur einmal angelegt.

## Schlüssel erneuern

Läuft der Schlüssel ab, schlägt der Abruf fehl. Deine Umsätze bleiben erhalten.

1. Lege bei Vivid einen neuen Schlüssel an.
2. Öffne in OpenFibu **Umsätze → Bankzugänge**.
3. Klicke beim Vivid-Zugang auf **Zugangsdaten ersetzen** und füge den neuen Schlüssel ein.
4. Rufe die Umsätze erneut ab. OpenFibu macht beim letzten Stand weiter.

Hole das innerhalb von 89 Tagen nach, sonst entsteht eine Lücke, die nur ein Kontoauszug schließt.

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| Der Schlüssel wird abgelehnt | Er ist falsch kopiert, gelöscht oder abgelaufen. Lege einen neuen an und nimm **Zugangsdaten ersetzen**. |
| Die IP-Adresse ist nicht erlaubt | Trage bei Vivid die öffentliche Adresse deines Servers ein oder hebe die Beschränkung auf. |
| Es fehlen Rechte | Der Schlüssel muss Konten und Umsätze lesen dürfen. Lege einen neuen mit beiden Rechten an. |
| Der Tarif reicht nicht | Der API-Zugang braucht einen bezahlten Tarif bei Vivid. |
| Die Person hat keinen Zugriff mehr | Der Schlüssel gehört zu jemandem, der bei Vivid nicht mehr berechtigt ist. Lass jemanden mit Zugriff einen neuen anlegen. |
| Zu viele Abfragen | Warte ein paar Minuten und rufe dann erneut ab. |
| Kein passendes Konto gefunden | OpenFibu zeigt nur Konten in Euro, auf die der Schlüssel zugreifen darf. |
