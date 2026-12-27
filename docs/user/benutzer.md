# Benutzer

Hier gibst du anderen Personen Zugang, entziehst ihn wieder und hilfst dir bei vergessenen Passwörtern. Jede Person bekommt ein eigenes Konto. Agenten bekommen stattdessen einen [Token](./tokens-und-rechte.md).

## Die zwei Rollen

| Rolle | Was sie darf |
| --- | --- |
| Mitglied | Mit Rechnungen, Belegen, Umsätzen und Buchungen arbeiten |
| Inhaber | Dazu Benutzer verwalten, Banken verbinden und abrufen, Monate sperren, Jahresabschluss bearbeiten, exportieren und [Updates](./aktualisieren.md) installieren |

Das erste Konto ist immer Inhaber. Gib diese Rolle nur Personen, die auch endgültige Schritte machen sollen. Eine Rolle nur zum Lesen gibt es für Personen nicht.

Die Rolle legst du beim Einladen fest. In der Oberfläche lässt sie sich danach nicht ändern. Vergib sie deshalb bewusst.

## Jemanden einladen

**Im Browser**

1. Öffne **Einstellungen → Benutzer und Zugriff**.
2. Klicke auf „Benutzer einladen“.
3. Gib die E-Mail-Adresse ein und wähle die Rolle.
4. Klicke auf „Einladung erstellen“ und kopiere den Einladungslink.
5. Schicke den Link der Person selbst. OpenFibu versendet dafür keine E-Mail.

Der Link gilt 24 Stunden und nur einmal. Er wird nur jetzt angezeigt. Geht er verloren, widerrufe die Einladung unter „Offene Einladungen“ und lade neu ein.

**Mit der CLI**

Dafür brauchst du einen Token mit vollem Zugriff. Einladen kannst du so nur Mitglieder, für Inhaber nimmst du den Browser.

```sh
openfibu user invite --email kollegin@example.com --role member --json
openfibu invitations --json
openfibu invitation revoke --id <id>
```

Damit andere den Link öffnen können, muss OpenFibu für sie erreichbar sein. Dafür brauchst du eine [eigene Domain mit HTTPS](./domain-und-https.md).

## Deine Steuerberatung einladen

Lade sie als Mitglied ein. Sie sieht dann Belege, Umsätze, Buchungen und Auswertungen, kann aber auch Entwürfe anlegen und ändern. Soll sie Monate sperren oder den [Z3-Export](./export.md) selbst laden, braucht sie die Rolle Inhaber. Oft reicht es, wenn du ihr den Export schickst.

## Zugang entziehen

1. Öffne **Einstellungen → Benutzer und Zugriff**.
2. Klicke bei der Person auf „Deaktivieren“ und bestätige.

Sie wird sofort abgemeldet, und ihre API-Tokens werden widerrufen. Ihre Buchungen und die Einträge im Verlauf bleiben erhalten.

Mit „Aktivieren“ kann sie sich später wieder anmelden. Die alten Tokens bleiben widerrufen, sie braucht neue.

Dich selbst und den letzten Inhaber kannst du nicht deaktivieren.

## Dein Passwort ändern

1. Öffne **Einstellungen → Profil**.
2. Gib unter „Passwort ändern“ dein aktuelles und zweimal dein neues Passwort ein. Es braucht 12 bis 128 Zeichen.
3. Lass „Auf allen anderen Geräten abmelden“ eingeschaltet, wenn jemand dein altes Passwort kennen könnte.

Deine E-Mail-Adresse kannst du dort nicht ändern.

## Passwort vergessen

Das geht nur, wenn der [E-Mail-Versand](./e-mail.md) eingerichtet ist. Sonst fehlt der Link bei der Anmeldung.

1. Klicke bei der Anmeldung auf „Passwort vergessen?“.
2. Gib deine E-Mail-Adresse ein und klicke auf „Link anfordern“.
3. Öffne den Link aus der E-Mail. Er gilt eine Stunde und nur einmal.
4. Lege ein neues Passwort fest und klicke auf „Passwort speichern“.

Danach bist du überall abgemeldet, und alle deine Tokens sind widerrufen. Melde auch die CLI deines Agenten mit einem [neuen Token](./agent-verbinden.md) an.

Hast du den Versand noch nicht eingerichtet, hole das nach. Du brauchst dafür nur Zugriff auf die Datei `.env` auf dem Server, keine Anmeldung.

Kommt keine E-Mail an, prüfe den Spam-Ordner. OpenFibu sagt aus Sicherheitsgründen nicht, ob es ein Konto zu der Adresse gibt. In 15 Minuten sind höchstens drei Anfragen möglich.

## Siehe auch

- [Tokens und Rechte](./tokens-und-rechte.md)
- [E-Mail](./e-mail.md)
- [Mehrere Firmen](./faq.md)
