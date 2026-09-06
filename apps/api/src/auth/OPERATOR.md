# Erstbesitzer provisionieren

Dieser Operator-Befehl ist kein öffentlicher HTTP-Endpunkt. Nur ein berechtigter Betreiber mit administrativem Zugriff auf die Zielumgebung darf ihn ausführen. Datenbankmigrationen müssen bereits angewendet sein und der Mandant muss existieren. Der Befehl legt weder Datenbank noch Mandant an. Ein vorhandener aktiver Besitzer sperrt eine weitere Erstprovisionierung. Benutzer, Better-Auth-Passwortkonto und Audit-Ereignis werden gemeinsam gespeichert.

Aus `apps/api` im installierten Checkout:

```sh
node --import tsx src/auth/provision-owner.cli.ts < /geschuetzt/erstbesitzer.json
```

Im gebauten API-Paket ist der entsprechende Einstiegspunkt `node dist/src/auth/provision-owner.cli.js`. Es werden keine Argumente akzeptiert. Alle Eingaben einschließlich Datenbankverbindung, Auth-Secret und Passwort kommen als ein JSON-Objekt über stdin. Eine Secret-Manager-Pipe ist vorzuziehen. Falls eine temporäre Datei nötig ist, außerhalb des Repos auf einem geschützten Datenträger mit Modus `0600` erstellen und nach erfolgreicher Prüfung entfernen. Keine echten Werte in Shell-Historie, Tickets, Logs, Tests oder Versionskontrolle schreiben.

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

Das JSON darf keine weiteren Felder enthalten und ist auf 16 KiB begrenzt. Bei Erfolg schreibt der Befehl nur `id` und `tenantId` auf stdout. Bei Fehler gibt er Exitcode 1 und `owner_provisioning_failed` auf stderr aus, niemals SQL- oder Adapterdetails. Danach regulär anmelden und `user.bootstrap_owner` im Audit des Mandanten prüfen. Der Befehl ist kein Wiederherstellungs- oder Passwort-Reset-Befehl. Bei gesperrten Konten gelten die gesonderten administrativen Freigabe- und Wiederherstellungsverfahren.

Die Ausführung verlangt nicht, öffentliche Registrierung einzuschalten. Zusätzliche Konten erhalten eine zeitlich begrenzte Einladung aus einer aktiven Owner-Session. Einladungen sind Geheimnisse und müssen über einen geschützten Kanal zugestellt werden.

## HTTPS-Sessions nach dem Upgrade

Bei einer HTTPS-Auth-URL heißen Session-Cookies `__Host-vibe-accounting.session_token`. Sie tragen `Secure`, `HttpOnly` und `Path=/`, aber kein `Domain`-Attribut. Das verhindert Kollisionen mit gleichnamigen alten Cookies für `.vibelabs.to`. Web und Auth müssen weiterhin dieselbe öffentliche Origin verwenden. Nach dem Upgrade ist eine neue Anmeldung nötig. Alte domainweite Cookies werden weder übernommen noch gelöscht. Lokale HTTP-Entwicklung behält den bisherigen Cookie-Namen.
