# Erstbesitzer provisionieren

Dieser Operator-Befehl ist kein öffentlicher HTTP-Endpunkt. Nur ein berechtigter Betreiber mit administrativem Zugriff auf die Zielumgebung darf ihn ausführen. Datenbankmigrationen müssen bereits angewendet sein und der Mandant muss existieren. Der Befehl legt weder Datenbank noch Mandant an und ändert keine Berechtigungen. Öffentliche Registrierung bleibt gesperrt.

## Selbsthost-Paket

Mit [`compose.selfhost.yaml`](../../../../docs/SELF-HOSTING.md) genügt `docker compose run --rm invite`, wahlweise mit E-Mail-Adresse und Name als Argumenten. `first-owner.cli.ts` nimmt den angelegten Mandanten, stellt dieselbe Einladung wie unten aus und zeigt den fertigen Link im Terminal. Gibt es schon einen Benutzer, sagt der Befehl das und ändert nichts. Alles Weitere hier gilt für andere Umgebungen.

## Erstbesitzer per Einladung

Der Modus `invitation` stellt eine einmalige Einladung für einen Mandanten ohne Benutzer aus. Bereits ein Mitglied oder ein deaktiviertes Konto sperrt die Ausstellung und die Einlösung. Eine bereits irgendwo vorhandene E-Mail-Adresse wird ebenfalls abgewiesen. Der Befehl benötigt weder Passwort noch Auth-Secret oder Auth-URL. Er legt keinen temporären Benutzer an.

Aus `apps/api` im installierten Checkout, mit geschützter Ein- und Ausgabe:

```sh
(umask 077; node --import tsx src/auth/provision-owner.cli.ts < /geschuetzt/erstbesitzer-anfrage.json > /geschuetzt/erstbesitzer-einladung.json)
```

Im gebauten API-Paket ist der entsprechende Einstiegspunkt `node dist/src/auth/provision-owner.cli.js`. Es werden keine Argumente akzeptiert. Das JSON-Objekt über stdin muss genau diese Felder enthalten:

| Feld | Wert |
| --- | --- |
| `mode` | Genau `invitation` |
| `databaseUrl` | Exakte PostgreSQL-Verbindung der Zielumgebung mit den geprüften TLS-Optionen |
| `tenantId` | UUID eines vorhandenen Mandanten ohne Benutzer |
| `email` | E-Mail-Adresse des freigegebenen Erstbesitzers, höchstens 320 Zeichen |
| `name` | Exakter Anzeigename, nicht leer, höchstens 100 Zeichen |
| `reason` | Dokumentierte Freigabe/Begründung, nicht leer, höchstens 1000 Zeichen |

Alle Werte sind Strings. Zusätzliche Felder, insbesondere `password`, `authSecret`, `authUrl` oder eine frei wählbare Rolle, sind unzulässig. Es gibt keinen Fallback auf Umgebungsvariablen. Name und Begründung dürfen keine Steuerzeichen enthalten und werden unverändert übernommen. Die E-Mail-Adresse wird in Kleinschreibung gespeichert.

Bei Erfolg enthält stdout genau `id`, `token` und `expires_at`. `id` bezeichnet die Einladung, noch keinen Benutzer. `token` ist ein Bearer-Geheimnis und wird nur einmal ausgegeben. stdout deshalb niemals ins Terminal, in CI-Logs oder in Tickets leiten. Die Ausgabedatei muss außerhalb des Repos in einem geschützten Verzeichnis liegen und Modus `0600` haben. `umask 077` schützt nur neu angelegte Dateien, vorhandene Zieldateien vorher gesondert prüfen. Auch die Eingabe enthält mit `databaseUrl` ein Geheimnis.

Die Einladung läuft 15 Minuten nach dem Datenbankzeitpunkt der Ausstellung ab. `expires_at` ist die genaue UTC-Frist. In `verification` steht nur der SHA-256-Digest unter `invite:...`, zusammen mit dem Payload `kind: 'first-owner'`, fester Rolle `owner`, Mandant, E-Mail-Adresse, Name und Betreiberbegründung. `user.invite_first_owner` dokumentiert die Ausstellung ohne Token oder Digest.

Die Einladung über einen geschützten Kanal zustellen. Der Empfänger setzt sein Passwort im Einladungsformular. Bei einer agentengestützten Einrichtung das Passwort ausschließlich über das echte Browser-Vault-Passwortfeld eingeben lassen, niemals über Chat, Tool-Eingaben, Shell-Historie oder Scripts. Die bestehende Route `POST /v1/users/accept-invitation` erhält unverändert nur `token` und ein Passwort mit 12 bis 128 Zeichen. Name, Rolle, Mandant und Begründung stammen ausschließlich aus der gespeicherten Einladung.

Die Einlösung sperrt den Mandanten und prüft erneut, dass kein Benutzer existiert. Sie prüft die Frist mit der aktuellen Datenbankuhr nach Sperrwartezeiten und vor Abschluss der Transaktion erneut. Tokenverbrauch, Benutzer, Better-Auth-kompatibles Passwortkonto und `user.bootstrap_owner` mit der Betreiberbegründung werden gemeinsam gespeichert oder zurückgerollt. Konkurrierende Einlösungen können nicht mehrere Erstbesitzer anlegen. Andere ausstehende Einladungen werden nicht nebenbei gelöscht, sie scheitern nach der ersten erfolgreichen Einlösung an der Benutzerprüfung.

Danach regulär anmelden und Benutzeridentität, Mandant, Rolle sowie `user.bootstrap_owner` im Audit prüfen. Geschützte Übergabedateien nach der Prüfung entfernen. Die Ausgabe des Operator-Befehls allein ist noch kein Nachweis eines angelegten oder angemeldeten Besitzers.

## Bestehender Direktmodus mit Initialpasswort

Der bisherige Aufruf ohne `mode` bleibt erhalten:

```sh
node --import tsx src/auth/provision-owner.cli.ts < /geschuetzt/erstbesitzer.json
```

Alle Eingaben einschließlich Datenbankverbindung, Auth-Secret und Passwort kommen als ein JSON-Objekt über stdin. Eine Secret-Manager-Pipe ist vorzuziehen. Falls eine temporäre Datei nötig ist, außerhalb des Repos auf einem geschützten Datenträger mit Modus `0600` erstellen und nach erfolgreicher Prüfung entfernen. Keine echten Werte in Shell-Historie, Tickets, Logs, Tests oder Versionskontrolle schreiben.

Erforderliche JSON-Felder:

| Feld | Wert |
| --- | --- |
| `databaseUrl` | Exakte PostgreSQL-Verbindung der Zielumgebung mit den geprüften TLS-Optionen |
| `authSecret` | Derselbe sichere Better-Auth-Schlüssel wie im API-Prozess, mindestens 32 Zeichen |
| `authUrl` | Öffentliche Auth-Basis-URL dieser Umgebung |
| `tenantId` | UUID eines vorhandenen Mandanten |
| `email` | E-Mail-Adresse des freigegebenen Erstbesitzers |
| `name` | Anzeigename, höchstens 100 Zeichen |
| `password` | Über geschützten Kanal vereinbartes Initialpasswort, 12 bis 128 Zeichen |
| `reason` | Dokumentierte Freigabe/Begründung, höchstens 1000 Zeichen |

Das JSON darf keine weiteren Felder und kein `mode` enthalten. Ein vorhandener aktiver Besitzer sperrt diese Direktprovisionierung. Benutzer, Better-Auth-Passwortkonto und Audit-Ereignis werden gemeinsam gespeichert. Bei Erfolg schreibt der Befehl nur `id` und `tenantId` auf stdout. Danach regulär anmelden und `user.bootstrap_owner` im Audit des Mandanten prüfen.

## Gemeinsame Grenzen

Beide Modi begrenzen stdin auf 16 KiB. Bei Fehler gibt der Befehl Exitcode 1 und `owner_provisioning_failed` auf stderr aus, niemals SQL- oder Adapterdetails. Er ist kein Wiederherstellungs- oder Passwort-Reset-Befehl. Bei gesperrten Konten gelten die gesonderten administrativen Freigabe- und Wiederherstellungsverfahren.

Zusätzliche Konten erhalten eine zeitlich begrenzte Einladung aus einer aktiven Owner-Session oder per CLI (`openfibu user invite`) mit dem API-Token eines Owners, der `write` und `admin` hat. Die CLI gibt das Einladungstoken genau einmal auf stdout aus; `openfibu invitations` listet offene Einladungen, `openfibu invitation revoke --id <id>` widerruft eine. Diese normalen Einladungen bleiben 24 Stunden gültig und benötigen bei Einlösung weiterhin einen aktiven Besitzer als Einladenden. Einladungen sind Geheimnisse und müssen über einen geschützten Kanal zugestellt werden.

## HTTPS-Sessions nach dem Upgrade

Bei einer HTTPS-Auth-URL heißen Session-Cookies `__Host-vibe-accounting.session_token`. Sie tragen `Secure`, `HttpOnly` und `Path=/`, aber kein `Domain`-Attribut. Das verhindert Kollisionen mit gleichnamigen alten Cookies einer übergeordneten Domain. Web und Auth müssen weiterhin dieselbe öffentliche Origin verwenden. Nach dem Upgrade ist eine neue Anmeldung nötig. Alte domainweite Cookies werden weder übernommen noch gelöscht. Lokale HTTP-Entwicklung behält den bisherigen Cookie-Namen.

## API-Tokens per CLI

Ein Owner-Token mit `write` und `admin` kann mit `openfibu token create` weitere Tokens anlegen, aber nur mit Scopes, die er selbst hat, und nicht länger gültig als er selbst. Ein befristeter Token legt keinen unbefristeten an (`403 token_scope_exceeded` bzw. `token_expiry_exceeded`). Unbefristete Tokens und Tokens mit mehr Rechten entstehen nur in der Web-Session unter `/settings/tokens`. Das Audit (`token.create`, `token.revoke`, `user.*`) nennt bei Token-Aufrufen die `token_id`. Passwörter und Sitzungen lassen sich per CLI nicht ändern.

## Passwort-Reset

Der Reset per Mail-Link setzt das Passwort, löscht alle Sitzungen und widerruft alle API-Tokens des Kontos in einer Transaktion. Scheitert sie, bleibt das alte Passwort gültig und der Link verwendbar. Pro Konto gehen höchstens 3 Reset-Mails je Stunde raus; gezählt wird in der Datenbank, das Limit gilt also auch bei mehreren API-Prozessen.
