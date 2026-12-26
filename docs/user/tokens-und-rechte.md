# Tokens und Rechte

Hier legst du fest, was dein Agent darf. Jeder Agent bekommt einen eigenen Zugang, den du jederzeit wieder entziehen kannst.

Meldest du deinen Agenten [über MCP im Browser an](./agent-verbinden.md), brauchst du keinen Token. Die drei Stufen gelten dort genauso.

## Was ein Token ist

Ein Token ist ein langer Schlüssel, mit dem sich ein Programm statt mit E-Mail und Passwort anmeldet. Er gehört zu deinem Benutzer und darf nie mehr als du selbst. OpenFibu zeigt ihn einmal beim Erstellen und speichert danach nur eine Prüfsumme.

## Die drei Stufen

| Zugriff in OpenFibu | Rechte in der CLI | Was damit geht |
| --- | --- | --- |
| Nur lesen | `read` | Alles ansehen, auswerten und herunterladen, was nicht dem Inhaber vorbehalten ist |
| Lesen und buchen | `read`, `write` | Dazu Belege ablegen, Buchungen und Rechnungen anlegen, ändern und löschen, Rechnungen ausstellen und senden, Zahlungen zuordnen |
| Voller Zugriff | `read`, `write`, `admin` | Dazu Monate sperren und entsperren, Jahresabschluss bearbeiten, Unternehmensprofil ändern, Benutzer verwalten, Z3-Export laden |

„Voller Zugriff“ kann nur ein Inhaber vergeben.

Für den Alltag reicht „Lesen und buchen“. Zum Kennenlernen, für Auswertungen und für Fragen nimmst du „Nur lesen“.

**Ausstellen und Senden ist in „Lesen und buchen“ enthalten.** OpenFibu trennt das nicht noch einmal. Willst du jede Rechnung selbst ausstellen, schreibe das in die [Anweisung für deinen Agenten](./agent-verbinden.md). Willst du es technisch ausschließen, gib ihm nur Leserechte.

## Token erstellen

**Im Browser**

1. Öffne **Einstellungen → Benutzer und Zugriff**, Abschnitt „Agents und API-Tokens“.
2. Klicke auf „Token erstellen“ und gib ihm einen Namen.
3. Wähle den Zugriff. „Lesen und buchen“ ist vorausgewählt.
4. Lege die Laufzeit fest. Üblich sind 30 Tage, möglich sind 1 bis 90. Mit „Läuft nie ab“ gilt er, bis du ihn widerrufst.
5. Kopiere den Token sofort. Er erscheint nur dieses eine Mal.

**Mit der CLI**

Dafür brauchst du selbst einen Token mit vollem Zugriff:

```sh
openfibu token create --name "Agent Belege" --scopes '["read","write"]' --expires-in-days 14 --json
```

Ohne `--scopes` darf der neue Token nur lesen. Ein Token kann nie einen anderen erzeugen, der mehr darf oder länger gilt als er selbst. Die Ausgabe enthält den neuen Token, also führe den Befehl selbst aus und nicht über deinen Agenten.

## Token widerrufen

Widerrufe einen Token, wenn du einen Agenten nicht mehr benutzt, ein Gerät verlierst oder der Token in einem Chat oder Protokoll gelandet ist.

1. Öffne **Einstellungen → Benutzer und Zugriff**.
2. Suche den Token. „Zuletzt benutzt“ hilft dir, ihn zu erkennen.
3. Klicke auf „Widerrufen“ und bestätige.

Das wirkt sofort und lässt sich nicht rückgängig machen. Mit der CLI geht es so:

```sh
openfibu tokens --json
openfibu token revoke --id <id>
```

Auch diese Vorgänge beenden Tokens:

- Die Laufzeit ist vorbei.
- Du setzt dein Passwort über „Passwort vergessen?“ zurück. Alle deine Tokens werden dabei widerrufen.
- Ein Inhaber deaktiviert deinen Benutzer.

## Was kein Agent allein kann

Diese Dinge gehen mit keinem Token, auch nicht mit vollem Zugriff:

| Vorgang | Wer es macht |
| --- | --- |
| Bankzugang einrichten, Zugangsdaten oder TAN eingeben | Du als Inhaber im Browser |
| E-Bilanz ans Finanzamt senden | Du als Inhaber im Browser, mit Zertifikat und PIN |
| Passwörter ändern | Jeder für sich im Browser |
| Jemanden als Inhaber einladen oder dazu machen | Du als Inhaber im Browser |
| Geld überweisen | Niemand, OpenFibu hat keine solche Funktion |
| Festgeschriebene Buchungen ändern oder löschen | Niemand, es gibt nur die Stornierung mit Grund |

Die Voranmeldung gibst du immer selbst bei ELSTER ab, dem Portal der Finanzverwaltung. Dein Agent kann sie nur vorbereiten.

## Was dein Agent mit vollem Zugriff kann

Mit `admin` darf dein Agent Monate sperren. Damit werden alle Buchungen dieses Monats endgültig. Vergib diese Stufe nur, wenn du das willst, und am besten mit kurzer Laufzeit.

Ohne `admin` sieht er auch die Vorschau zum Sperren nicht. Frage ihn stattdessen nach offenen Punkten, die liest er mit `openfibu dashboard worklist`. Den Monat [schreibst du selbst fest](./monat-festschreiben.md).

## Fehlermeldungen

| Meldung | Bedeutung |
| --- | --- |
| `unauthorized` | Der Token ist ungültig, abgelaufen oder widerrufen. |
| `insufficient_scope` | Dem Token fehlt die nötige Stufe. |
| `owner_only` | Das darf nur ein Inhaber. Dein Benutzer ist Mitglied. |
| `session_required` | Das geht nur im Browser. |
| `token_scope_exceeded` | Der neue Token sollte mehr dürfen als der, mit dem du ihn anlegst. |
| `token_expiry_exceeded` | Der neue Token sollte länger gelten als der, mit dem du ihn anlegst. |

Auch schreibfreie Vorschauen brauchen teilweise `write`, zum Beispiel `openfibu invoice preview`. Fehlt einem Agenten mit Leserecht so eine Vorschau, liegt es daran.

## Siehe auch

- [Deinen Agenten verbinden](./agent-verbinden.md)
- [Benutzer und Rollen](./benutzer.md)
- [API](./api.md)
