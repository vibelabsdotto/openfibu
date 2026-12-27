# Deinen Agenten verbinden

Hier bekommt dein Agent einen eigenen Zugang zu deiner Buchhaltung. In Claude Code sind das ein Befehl und eine Anmeldung im Browser.

## Welcher Weg passt

OpenFibu hat einen eingebauten [MCP-Server](./mcp.md). MCP ist der Standard, über den Agenten fremde Programme bedienen. Du musst dafür nichts installieren, dein Agent braucht nur die Adresse.

| Dein Agent | OpenFibu läuft auf deinem Rechner | OpenFibu läuft unter eigener Domain |
| --- | --- | --- |
| Claude Code, Codex und andere auf demselben Rechner | MCP | MCP |
| ChatGPT und Claude im Browser, als App oder am Handy | geht nicht, sie rufen OpenFibu aus dem Internet auf | MCP |
| Agenten ohne MCP, die Befehle ausführen können | [CLI](./cli.md) | [CLI](./cli.md) |

Die Adresse ist `http://localhost:3080/mcp`, mit eigener Domain zum Beispiel `https://buchhaltung.example.com/mcp`. Zum Kopieren steht sie unter **Einstellungen → Benutzer und Zugriff** im Abschnitt „Agents und API-Tokens“.

## Claude Code

```sh
claude mcp add --transport http openfibu http://localhost:3080/mcp
```

Öffne danach in Claude Code `/mcp`, wähle `openfibu` und melde dich an.

## Codex

```sh
codex mcp add openfibu --url http://localhost:3080/mcp
```

Öffnet sich die Anmeldung nicht von selbst, starte sie mit `codex mcp login openfibu`.

## Claude im Browser und als App

Dafür braucht OpenFibu eine [eigene Domain mit HTTPS](./domain-und-https.md).

1. Öffne in Claude [die Konnektoren](https://claude.ai/customize/connectors) und wähle „Add custom connector“. In Team und Enterprise macht das ein Owner in den Einstellungen der Organisation.
2. Trage deine MCP-Adresse ein.
3. Klicke auf „Connect“ und melde dich in OpenFibu an.

## ChatGPT

Auch ChatGPT erreicht OpenFibu nur unter einer [eigenen Domain mit HTTPS](./domain-und-https.md).

1. Öffne in ChatGPT [die Plugins](https://chatgpt.com/plugins), klicke auf das Plus und wähle „Add custom MCP server“. OpenAI nennt das für Business, Enterprise und Edu.
2. Trage Name und MCP-Adresse ein und wähle als Anmeldung „OAuth“.
3. Verbinde und melde dich in OpenFibu an.

## Andere Agenten

Trage die Adresse als MCP-Server vom Typ „Streamable HTTP“ ein. Kann dein Agent keine Anmeldung im Browser öffnen, gib ihm einen [API-Token](./tokens-und-rechte.md) und lass ihn diesen Kopf mitsenden:

```text
Authorization: Bearer <dein-token>
```

## Den Zugriff wählen

Beim Anmelden fragt OpenFibu, was die App darf. Vorausgewählt ist „Lesen und buchen“.

- **Nur lesen:** Dein Agent sieht alles und ändert nichts. Gut für den Anfang.
- **Lesen und buchen:** Dazu legt er Belege ab, bucht und schreibt Rechnungen. Er kann Rechnungen auch ausstellen und senden.
- **Voller Zugriff:** Dazu sperrt er Monate und exportiert. Nur für Inhaber.

Trennen kannst du ihn jederzeit unter **Einstellungen → Benutzer und Zugriff**. Das wirkt sofort. Willst du später eine andere Stufe, verbinde ihn neu.

## Der erste Test, nur lesend

Gib deinem Agenten diesen Auftrag:

```text
Sieh dir in OpenFibu die Übersicht an und sag mir in fünf Sätzen, was in meiner Buchhaltung offen ist. Ändere nichts.
```

Vergleiche seine Antwort mit „Zu erledigen“ auf deiner Übersicht. Stimmt beides überein, ist dein Agent richtig verbunden.

## Den Agenten einweisen

OpenFibu gibt jedem verbundenen Agenten eine kurze Anleitung mit. Deine eigenen Regeln schreibst du in eine Datei, die er beim Start liest. Claude Code liest `CLAUDE.md`, Codex und viele andere lesen `AGENTS.md`.

```text
Du hilfst mir bei meiner Buchhaltung in OpenFibu.

- Lege Buchungen und Rechnungen nur als Entwurf an.
- Stelle keine Rechnung aus, sende keine E-Mail und sperre keinen Monat, außer ich sage es ausdrücklich.
- Erfinde keine Belege, Beträge oder Steuersätze. Fehlt etwas, lass den Punkt offen und frag mich.
- Nenne mir zu jeder Buchung den Beleg und den Grund.
```

In ChatGPT und Claude legst du dafür ein Projekt an und fügst den Text als Anweisung ein.

## Wenn etwas nicht klappt

| Was du siehst | Was du tust |
| --- | --- |
| 401 oder „nicht angemeldet“ | Der Zugang ist abgelaufen oder getrennt. Verbinde neu. |
| Die Anmeldung im Browser öffnet sich nicht | Sie braucht HTTPS oder `localhost`. Im Heimnetz über `http://` geht nur ein API-Token. |
| `insufficient_scope` | Die gewählte Stufe reicht nicht. Verbinde neu und wähle mehr Zugriff. |
| `owner_only` | Das darf nur ein Inhaber. |
| Claude oder ChatGPT erreicht die Adresse nicht | Öffne deine MCP-Adresse im Browser. Richtig ist eine Antwort mit „Nicht angemeldet“. |

## Nächste Schritte

- [Fertige Aufträge für deinen Agenten](./auftraege.md)
- [Was der MCP-Server kann](./mcp.md)
- [Tokens und Rechte](./tokens-und-rechte.md)
