# Sicherheit

Sicherheitslücken bitte nicht als öffentliches Issue melden. Nutze stattdessen die private Meldung auf GitHub: **Security → Report a vulnerability**.

Hilfreich sind: betroffene Stelle, Schritte zum Nachstellen, mögliche Auswirkung und der Commit, auf dem du es geprüft hast. Bitte keine echten Bankzugänge, Belege oder Kundendaten mitschicken.

Unterstützt wird der aktuelle Stand von `main`.

## Hinweise für den eigenen Betrieb

- Eigene, zufällige Werte für `BETTER_AUTH_SECRET` und `FINTS_CREDENTIALS_KEY` setzen und nie ins Repository legen.
- API und Datenbank nicht direkt ins Internet stellen. Öffentlich erreichbar ist nur die Web-Adresse über HTTPS.
- Die Migration nutzt eine eigene Datenbankrolle. Die laufende API bekommt nur die eingeschränkte Rolle, siehe [Rollenvertrag](apps/api/src/database/runtime-role-contract.md).
- Datenbank und Originalbelege gemeinsam sichern. Der Z3-Export ist kein Backup.
