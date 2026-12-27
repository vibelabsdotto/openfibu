# Agents über MCP verbinden

OpenFibu hat einen eingebauten MCP-Server unter `<deine-adresse>/mcp`. ChatGPT, Claude, Claude Code, Codex und andere MCP-Clients arbeiten damit in deiner Buchhaltung, ohne dass etwas installiert wird. Es gelten dieselben Rechte, Prüfungen und Sperren wie im Web und in der CLI.

Die Adresse steht zum Kopieren unter Einstellungen → Benutzer und Zugriff → Agents und API-Tokens.

## Welcher Weg passt

| Client | OpenFibu läuft auf deinem Rechner | OpenFibu läuft unter eigener Domain mit HTTPS |
| --- | --- | --- |
| Claude Code, Codex und andere auf demselben Rechner | API-Token, oder anmelden im Browser | API-Token, oder anmelden im Browser |
| Claude (Web, Desktop, Handy), ChatGPT | geht nicht, diese Dienste rufen OpenFibu aus dem Internet auf | anmelden im Browser |

Die Domain richtest du nach [Selbst hosten](SELF-HOSTING.md#eigene-domain-mit-https) ein. Claude verlangt HTTPS auf Port 443.

### Claude

1. Unter [claude.ai/customize/connectors](https://claude.ai/customize/connectors) „Add“ und „Add custom connector“ wählen. In Team und Enterprise macht das ein Owner unter „Organization settings“ → „Connectors“.
2. Die MCP-Adresse eintragen, zum Beispiel `https://buch.example.de/mcp`.
3. Verbinden. OpenFibu öffnet sich, du meldest dich an und wählst den Zugriff.

### ChatGPT

1. Unter [chatgpt.com/plugins](https://chatgpt.com/plugins) auf das Plus und „Add custom MCP server“ klicken. OpenAI nennt das für Business, Enterprise und Edu.
2. Name und MCP-Adresse eintragen, als Anmeldung „OAuth“ wählen.
3. Verbinden, in OpenFibu anmelden und den Zugriff wählen.

### Claude Code

```sh
claude mcp add --transport http openfibu https://buch.example.de/mcp
```

Danach in Claude Code `/mcp` öffnen und anmelden. Mit einem API-Token statt der Anmeldung:

```sh
claude mcp add --transport http openfibu http://localhost:3080/mcp --header "Authorization: Bearer <dein-token>"
```

### Andere Clients

Trage die Adresse als „Streamable HTTP“-Server ein. Kann der Client keine Anmeldung im Browser, sende den API-Token als `Authorization: Bearer <dein-token>`.

## Zugriff wählen und trennen

Beim Verbinden wählst du eine von drei Stufen, ebenso beim Anlegen eines API-Tokens. Über MCP heißt das:

| Stufe | Darf |
| --- | --- |
| Nur lesen | Daten abrufen und auswerten |
| Lesen und buchen | zusätzlich Belege, Rechnungen, Umsätze und Buchungen bearbeiten, auch Rechnungen ausstellen und senden |
| Voller Zugriff | zusätzlich Monate sperren und exportieren, nur für Inhaber |

Mehr Rechte als du selbst hast bekommt eine App nie. Unter Agents und API-Tokens siehst du alle verbundenen Apps. „Trennen“ wirkt sofort. Neu verbinden ersetzt die alte Verbindung derselben App.

Eine Verbindung über den Browser bleibt, bis du sie trennst, dein Passwort zurücksetzt oder das Konto deaktiviert wird. Nutzt die App sie 30 Tage nicht, musst du dich neu anmelden.

## Was der Agent bekommt

Acht Werkzeuge statt eines je Endpunkt. So bleibt die Liste klein, und trotzdem ist fast die ganze Buchhaltung erreichbar:

| Werkzeug | Aufgabe |
| --- | --- |
| `overview` | Unternehmen, Rechte der Verbindung, offene Aufgaben, Termine |
| `search_functions` | Passende Funktion zu Stichworten finden |
| `describe_function` | Angaben, Regeln und nötige Vorprüfung einer Funktion |
| `read` | Lesen, ändert nichts |
| `write` | Entwürfe und Stammdaten anlegen oder ändern |
| `commit` | Verbindliches: festschreiben, ausstellen, senden, Bankumsätze abrufen und übernehmen, stornieren, löschen |
| `upload_file` | Beleg, Kontoauszug, Anhang oder Logo hochladen |
| `download_file` | Rechnungs-PDF, XRechnung, Beleg, CSV oder ELSTER-Datei laden |

`read`, `write` und `commit` sind getrennt, damit dein Client Lesen ohne Nachfrage erlauben und vor `commit` fragen kann. `commit` ist als nicht umkehrbar gekennzeichnet. Ob dein Client nachfragt, stellst du dort ein.

Nur im Web gehen: Benutzer, Einladungen und Tokens verwalten, Banken mit PIN und TAN verbinden, Bankimporte zurücknehmen, die E-Bilanz mit ELSTER-Zertifikat senden und Updates installieren.

### Wiederholen ohne doppelte Buchung

Jeder Aufruf, der etwas ändert, trägt eine `request_id` (UUID). Kommt keine Antwort an, wiederholt der Agent denselben Aufruf mit derselben `request_id` und bekommt das erste Ergebnis. OpenFibu merkt sich das sieben Tage. Eine `request_id` mit anderem Inhalt wird abgelehnt (`request_id_used`). Wurde ein Aufruf unterbrochen und ist sein Ausgang unklar, sagt OpenFibu das (`request_outcome_unknown`), statt ihn noch einmal auszuführen.

### Dateien

Kleine Dateien gehen direkt im Aufruf mit. Für größere bekommt der Agent eine Adresse, die zehn Minuten gilt, nur für diese eine Datei und nur, solange die Verbindung besteht. Grenze ist wie im Web 10 MB je Datei.

Lange Listen kürzt OpenFibu auf etwa 60.000 Zeichen und sagt dazu, wie der Rest zu lesen ist.

## Wenn etwas nicht klappt

| Meldung | Bedeutung |
| --- | --- |
| Client meldet 401 oder „nicht angemeldet“ | Token abgelaufen oder App getrennt. Neu verbinden |
| Keine Anmeldung im Browser möglich | Sie braucht HTTPS oder `localhost`. Im Heimnetz über `http://` geht nur der API-Token |
| `insufficient_scope` | Die Stufe reicht nicht. App neu verbinden und mehr Zugriff wählen |
| `owner_only` | Das darf nur ein Inhaber |
| `wrong_tool` | Der Agent hat das falsche Werkzeug gewählt. Die Antwort nennt das richtige |
| Claude oder ChatGPT erreicht die Adresse nicht | `OPENFIBU_URL` prüfen und `https://buch.example.de/mcp` im Browser öffnen. Richtig ist eine Antwort „Nicht angemeldet“ |

Die technische Beschreibung steht im [Vertrag](CONTRACT.md#mcp).
