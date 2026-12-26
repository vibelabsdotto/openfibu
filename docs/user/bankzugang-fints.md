# Bankzugang über FinTS

FinTS ist die Schnittstelle, über die die meisten deutschen Banken und Sparkassen Kontoumsätze ausliefern. Hier richtest du sie einmal ein, danach holst du alle Umsätze mit einem Klick oder lässt sie von deinem Agenten holen.

OpenFibu liest über FinTS nur. Überweisungen kann es nicht auslösen.

## Was du brauchst

- **Eine Produktnummer für deinen Server.** Sie ist kostenlos und wird einmal beantragt, siehe nächster Abschnitt.
- **Deine Zugangsdaten zum Online-Banking:** Anmeldename und PIN.
- **Dein TAN-Verfahren**, am einfachsten die Freigabe in der Banking-App.
- **Die FinTS-Adresse deiner Bank.** Suche in der Hilfe deiner Bank nach „FinTS PIN/TAN“ oder „HBCI-Server“. Sie beginnt mit `https://` und ist nicht die Adresse der Login-Seite.
- **Ein Konto als Inhaber in OpenFibu.** Andere Benutzer sehen die Umsätze, können aber keine Bank verbinden.

Ob es klappt, hängt auch von deiner Bank ab. Manche bieten FinTS nicht oder nur eingeschränkt an. Dann nimmst du den [Kontoauszug als Datei](./kontoauszug.md). Für Vivid gibt es einen [eigenen Weg](./bankzugang-vivid.md) ohne Produktnummer.

## Produktnummer eintragen

Banken lassen nur Programme zu, die bei der FinTS-Leitstelle registriert sind. Weil du OpenFibu selbst betreibst, registrierst du deine Installation selbst.

1. Fülle das Formular auf [fints.org](https://www.fints.org/de/hersteller/produktregistrierung) aus. Du bekommst eine Nummer aus Buchstaben und Ziffern, höchstens 25 Zeichen.
2. Trage sie auf deinem Server im Ordner `openfibu` in die Datei `.env` ein:

   ```text
   FINTS_PRODUCT_ID=DEINEPRODUKTNUMMER
   ```

3. Starte OpenFibu neu:

   ```sh
   docker compose up -d --build --wait
   ```

In derselben Datei steht `FINTS_CREDENTIALS_KEY`. Damit verschlüsselt OpenFibu deine Bankzugänge. Die Einrichtung hat den Wert schon erzeugt. Ändere ihn nicht, sonst musst du alle Zugangsdaten neu eintragen.

## Bank verbinden

1. Öffne **Umsätze**, dann den Reiter **Bankzugänge**. Dieselbe Ansicht liegt unter **Einstellungen → Bankzugänge**.
2. Klicke auf **Bank verbinden** und wähle **Bank mit Bankleitzahl**.
3. Trage deine IBAN oder die Bankleitzahl und die FinTS-Adresse der Bank ein. Klicke auf **Weiter**.
4. OpenFibu zeigt dir die Internetadresse, an die deine Zugangsdaten gehen. Vergleiche sie mit den Angaben deiner Bank.
5. Gib Anmeldename und PIN ein und klicke auf **Verbinden**.
6. Bestätige die Anmeldung, wenn deine Bank das verlangt. Wie das geht, steht im nächsten Abschnitt.
7. Wähle die Konten, die OpenFibu abrufen soll. Zur Auswahl stehen nur Konten in Euro.
8. Lege je Konto fest, wo es in der Buchhaltung steht. **Neues Bank-Fachkonto anlegen** ist richtig, wenn du das Konto noch nicht in OpenFibu hast. Die SKR-Kontonummer kannst du leer lassen, dann nimmt OpenFibu die nächste freie ab 1800.
9. Schließe die Einrichtung ab. Über **Weiter zu den Umsätzen** geht es zum ersten Abruf.

Brichst du mittendrin ab, steht der Zugang auf „Einrichtung offen“. Mit **Verbindung fertigstellen** machst du an derselben Stelle weiter.

## Freigabe und TAN

| Was deine Bank verlangt | Was du tust |
| --- | --- |
| Freigabe in der App | Banking-App öffnen und bestätigen. OpenFibu merkt es von selbst. |
| TAN per SMS oder Generator | Die Nummer in das Feld **TAN** eintragen und **TAN senden** klicken. |
| Auswahl des Verfahrens | Unter **TAN-Verfahren** wählen, bei mehreren Geräten auch **Gerät für die Freigabe**. |
| QR-Code oder Grafik zum Abscannen | Das zeigt OpenFibu nicht an. Abbrechen und ein anderes Verfahren wählen. |

Eine Freigabe gilt zehn Minuten. Danach startest du den Abruf neu.

## Umsätze abrufen

Im Browser klickst du auf der Seite **Umsätze** auf **Umsätze abrufen**. Alle verbundenen Konten laufen gleichzeitig. Mehr dazu steht unter [Umsätze](./umsaetze.md).

Mit deinem Agenten:

> Hol die neuen Umsätze von der Bank und sag mir, wenn ich etwas freigeben muss.

```sh
openfibu bank sync
```

Der Agent braucht dafür einen Token des Inhabers mit Schreibrecht. Eine Freigabe in der App bestätigst du selbst, eine TAN gibst du in der Web-App ein. Zugangsdaten bekommt der Agent nie zu sehen.

Der erste Abruf holt 30 Tage. Ältere Umsätze holst du im Abruffenster unter **Ältere Umsätze holen**, bei FinTS bis zu 365 Tage zurück, wenn deine Bank so weit liefert.

OpenFibu ruft nicht von allein ab. Wer das jeden Morgen möchte, lässt den Befehl vom eigenen Zeitplaner oder vom Agenten starten.

## Was OpenFibu speichert

| Angabe | Speicherung |
| --- | --- |
| Anmeldename und PIN | Verschlüsselt in deiner Datenbank. Sie werden nie wieder angezeigt und stehen in keinem Export. |
| TAN | Gar nicht. |
| Antwort der Bank | Im Original mit Prüfsumme, als Nachweis für deine Umsätze. |
| Konten und Umsätze | In deiner Datenbank. |

## Zugang ändern oder trennen

Auf der Karte des Bankzugangs findest du:

- **Zugangsdaten ersetzen:** nach einer neuen PIN.
- **Konten neu auswählen:** wenn ein Konto dazukommt.
- **TAN-Auswahl zurücksetzen:** wenn du das Verfahren oder das Handy gewechselt hast.
- **Verbindung trennen:** löscht die Zugangsdaten. Konten, Umsätze und Originale bleiben.

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| „Bankabruf ist auf diesem Server nicht eingerichtet.“ | `FINTS_PRODUCT_ID` fehlt in der `.env` oder OpenFibu wurde danach nicht neu gestartet. |
| Die Bank lehnt die Anmeldung ab | Prüfe die Zugangsdaten zuerst auf der Seite deiner Bank. OpenFibu versucht es nicht von selbst noch einmal, damit dein Zugang nicht gesperrt wird. |
| Die FinTS-Adresse wird nicht akzeptiert | Du hast vermutlich die Login-Seite eingetragen. Frag deine Bank nach der Adresse für FinTS PIN/TAN. |
| Nach dem Zurückspielen einer Sicherung geht der Abruf nicht | Trage die Zugangsdaten über **Zugangsdaten eintragen** neu ein. |
| Für einen Zeitraum fehlen Umsätze | Die Bank liefert ihn nicht mehr. Lade dafür einen [Kontoauszug](./kontoauszug.md) hoch. |

Die technischen Regeln stehen in [BANKING-FINTS.md](https://github.com/vibelabsdotto/openfibu/blob/main/docs/BANKING-FINTS.md).
