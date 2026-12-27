# Der MCP-Server

Über MCP bedient dein Agent OpenFibu mit denselben Rechten, Prüfungen und Sperren wie du im Browser. Wie du ihn anschließt, steht unter [Agent verbinden](./agent-verbinden.md).

## Acht Werkzeuge

Statt hunderter Einzelfunktionen sieht dein Agent acht Werkzeuge. Passende Funktionen sucht er sich darüber selbst.

| Werkzeug | Aufgabe |
| --- | --- |
| `overview` | Unternehmen, Rechte der Verbindung, offene Aufgaben, Termine |
| `search_functions` | Passende Funktion zu Stichworten finden |
| `describe_function` | Angaben, Regeln und nötige Vorprüfung einer Funktion |
| `read` | Lesen, ändert nichts |
| `write` | Entwürfe und Stammdaten anlegen oder ändern |
| `commit` | Verbindliches: festschreiben, ausstellen, senden, Umsätze von der Bank holen, stornieren, löschen |
| `upload_file` | Beleg, Kontoauszug, Anhang oder Logo hochladen |
| `download_file` | Rechnung, E-Rechnung, Beleg, CSV oder ELSTER-Datei laden |

## Nur vor Verbindlichem fragen lassen

`read`, `write` und `commit` sind getrennt, damit du sie getrennt freigibst. Erlaube `read` immer, `write` nach Geschmack, und lass deinen Agenten vor `commit` fragen. So arbeitet er zügig, und Verbindliches siehst du vorher.

Ob dein Agent nachfragt, stellst du bei ihm ein. OpenFibu kennzeichnet `commit` als nicht umkehrbar.

## Was nur im Browser geht

- Benutzer, Einladungen und Tokens verwalten
- Banken mit PIN und TAN verbinden
- Kontoauszüge und Bankabrufe zurücknehmen
- Die E-Bilanz mit Zertifikat ans Finanzamt senden
- [Updates](./aktualisieren.md) installieren

## Keine doppelten Buchungen

Jeder Aufruf, der etwas ändert, trägt eine eigene Nummer, die `request_id`. Kommt keine Antwort an, wiederholt dein Agent den Aufruf mit derselben Nummer und bekommt das erste Ergebnis. OpenFibu merkt sich das sieben Tage.

Ist unklar, ob ein unterbrochener Aufruf noch gewirkt hat, sagt OpenFibu das mit `request_outcome_unknown` und führt ihn nicht noch einmal aus. Dein Agent sieht dann zuerst nach.

## Dateien

Eine Datei darf bis zu 10 MB groß sein, wie im Browser. Kleine Dateien schickt dein Agent direkt mit. Für größere bekommt er eine Adresse, die zehn Minuten und nur für diese eine Datei gilt.

## Wie lange eine Verbindung hält

Eine Anmeldung über den Browser gilt, bis du sie trennst, dein Passwort zurücksetzt oder ein Inhaber dein Konto deaktiviert. Benutzt die App sie 30 Tage nicht, meldest du dich neu an. Ein [API-Token](./tokens-und-rechte.md) läuft zu dem Datum ab, das du beim Anlegen gewählt hast.

Alle Verbindungen siehst du unter **Einstellungen → Benutzer und Zugriff** im Abschnitt „Agents und API-Tokens“. „Trennen“ wirkt sofort.

## Fehlermeldungen

| Meldung | Bedeutung |
| --- | --- |
| `insufficient_scope` | Die Stufe reicht nicht. Verbinde neu und wähle mehr Zugriff. |
| `owner_only` | Das darf nur ein Inhaber. |
| `wrong_tool` | Dein Agent hat das falsche Werkzeug gewählt. Die Antwort nennt das richtige. |
| `request_id_used` | Dieselbe Nummer kam mit anderem Inhalt. Dein Agent nimmt eine neue. |

## MCP oder CLI

Beide arbeiten in derselben Buchhaltung und halten sich an dieselben Regeln. MCP braucht keine Installation und geht auch mit ChatGPT und Claude am Handy. Die [CLI](./cli.md) passt, wenn dein Agent im Terminal mit vielen Dateien arbeitet oder du selbst Befehle tippen willst.
