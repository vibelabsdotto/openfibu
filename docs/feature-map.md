# Feature-Map OpenFibu

Gemeinsames Vokabular für Runtime-Verifikation. Ein Feature gilt als fertig, wenn sein Abnahmekriterium gegen die laufende lokale App (Web 3020, API 3120, Dev-DB 55436) nachgewiesen ist (Screenshot, CLI-Ausgabe oder HTTP-Status). Start siehe `AGENTS.md`, Abschnitt Lokaler Start. Fachbegriffe stehen in `docs/GLOSSARY.md`.

Zugang: **Login** heißt Session im Web, lokal über den Button im Block "Dev-Zugang" auf `/sign-in`. **Token** heißt CLI-Zugriff mit `va_`-Token und Scope (`read`, `write`, `admin`), nur gegen die lokale Instanz. Alle Web-Routen unten außer Abschnitt "Auth" und den Gesundheitsprüfungen leiten ohne Session auf `/sign-in`.

Stand: abgeleitet aus `apps/web/src/routes`, `apps/web/src/components`, `apps/api/src` (Controller) und `apps/cli/lib`. Bei neuen Routen, Tabs oder Controllern diese Datei im selben Zug ändern.

## Web-App (`apps/web`, Paket `@openfibu/web`)

Seitenleiste: Übersicht, Rechnungen, Belege, Umsätze, Buchhaltung, Steuern, Kontakte, je nach Rechtsform Gemeinnützigkeit oder Bereiche, Mitglieder oder Eigentümer, Betrieb; unten Einstellungen (`/settings/company`) und Benutzermenü.

### Übersicht

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Dashboard mit Finanzübersicht, Steuerübersicht, Bankkarten, Rechnungskarten, Arbeitsliste | `/`, `routes/_app.index.tsx`, `components/dashboard/` | Login | `/` zeigt Überschrift "Übersicht"; jede Karte lädt Daten oder eine Fehlermeldung, kein Dauer-Spinner; Werte stimmen mit `openfibu --json dashboard` überein |

### Rechnungen

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Rechnungsliste mit Status-Filter, Jahresfilter, Suche | `/invoices`, Tab Rechnungen, `components/invoices/invoices-page.tsx` | Login | Liste zeigt die Rechnungen des Mandanten; Filter ändert die Zeilenzahl; Zeilenzahl passt zu `openfibu --json invoices` |
| Rechnung anlegen und bearbeiten (Editor, Vorschau, Anhänge, Länder-, Empfänger- und Steuerfelder) | `/invoices`, Drawer, `invoice-editor.tsx`, `invoice-drawer.tsx` | Login, Schreibrecht | Neue Rechnung speichern, Seite neu laden, Rechnung erscheint mit gleichen Beträgen; Vorschau rendert PDF/Ansicht ohne Fehler |
| Text in Einleitung, Zusatztext und Schlusstext hervorheben | Knopf „Hervorheben“, `invoice-fields.tsx`, `lib/highlight.ts`; API `invoices/highlight.ts` | Login, Schreibrecht | Markierte Wörter stehen in der Vorschau fett und rot, im ZUGFeRD-XML ohne Sternchen; `openfibu invoice preview --notes '**Neu**' …` und `invoices.create` über MCP liefern dasselbe |
| Rechnung versenden | Zeilenmenü, `invoice-send-dialog.tsx` | Login, Schreibrecht, E-Mail-Versand nur mit leerem `SES_ACCESS_KEY_ID` lokal prüfen | Dialog öffnet, Pflichtfelder werden validiert; lokal kein echter Versand (Dev-DB enthält echte Kundenadressen) |
| Steuerergänzungen je Rechnung und gesammelt | `tax-supplement-panel.tsx`, `tax-supplement-bulk.tsx` | Login, Schreibrecht | Panel zeigt unterstützte Fälle und fehlende Voraussetzungen; Sammelaktion meldet Ergebnis je Rechnung |
| Angebote (Tab Angebote) | `/invoices`, `quote-editor.tsx` | Login | Angebot anlegen und in der Liste wiederfinden |
| Mahnungen (Tab Überfällig) | `/invoices`, `reminders-tab.tsx`, `reminder-send-dialog.tsx` | Login | Offene Posten erscheinen; Versanddialog öffnet ohne Fehler |
| Rechnungsvorlagen (Tab Vorlagen) | `/invoices`, `templates-tab.tsx`, `invoice-template-form.tsx` | Login | Vorlage speichern und im Editor auswählbar |
| Entfernen und Wiederherstellung | Zeilenmenü, `RemovalRecovery` | Login, Schreibrecht | Die Oberfläche zeigt nur für wiederherstellbare Datensätze die Wiederherstellung an. Endgültiges Löschen verlangt Bestätigung |

### Belege

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Belegliste mit Filter Alle, Nicht verknüpft, Verknüpft und Jahresfilter | `/documents`, `components/documents/documents-page.tsx` | Login | Filter ändert Liste; Zählung passt zu `openfibu --json documents` |
| Beleg hochladen, Vorschau, Details | Drawer, `document-drawer.tsx`, `document-file-field.tsx`, `document-preview.tsx` | Login, Schreibrecht | Upload erscheint in der Liste, Vorschau zeigt die Datei; Download liefert identische Bytes. Gibt es denselben Beleg vielleicht schon (gleiche Datei, Rechnungsnummer oder gleicher Lieferant, Betrag und Tag), steht ein Hinweis mit Link da, gespeichert wird trotzdem |
| Beleg mit Umsatz, Buchung oder Rechnung verknüpfen | `document-linking.tsx` | Login, Schreibrecht | Beleg wechselt nach Verknüpfung in "Verknüpft" und ist am Ziel sichtbar |
| Beleg ohne Bankumsatz buchen | „Buchen“ am Beleg, `document-linking.tsx`, `components/bookkeeping/booking-create-drawer.tsx` | Login, Schreibrecht | Entwurf mit Betrag, Datum und Text vom Beleg; brutto stimmt auf den Cent (etwa 9,99 €); Beleg ist danach verknüpft. Bei EÜR als Einzelunternehmen auch „Selbst ausgelegt“, die Ausgabe steht nach dem Sperren des Monats einmal in der EÜR |
| Beleg löschen | `document-delete.tsx` | Login, Schreibrecht | Beleg verschwindet aus der Liste; Verknüpfungen werden abgelehnt oder aufgelöst mit Meldung |

### Umsätze (Banking)

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Umsatzliste (Tab Umsätze) mit Zeilenmenü und Detail-Drawer | `/transactions`, `components/banking/transactions-page.tsx`, `transaction-drawer.tsx`, `bulk-kontierung-drawer.tsx` | Login | Banktransaktionen mit Betrag, Datum, Status; Drawer öffnet Details. Offene Umsätze lassen sich markieren und mit „Gemeinsam kontieren“ gleich buchen, auf Wunsch mit einem gemeinsamen Beleg. Die Vorschau zeigt Anzahl, Summe, Netto und Steuer; gebucht wird alles oder nichts |
| Kontierung (Buchung aus Umsatz, Steuerfelder) | `kontierung-form.tsx`, `kontierung-tax-fields.tsx` | Login, Schreibrecht | Gebuchter Umsatz erscheint als Buchung unter `/bookkeeping` |
| Umsatz einer Rechnung, einem Eintrag, einer Verbindlichkeit oder einem Zahlungsbeleg zuordnen | `invoice-assign-form.tsx`, `entry-assign-form.tsx`, `liability-settle-form.tsx`, `payment-document-form.tsx` | Login, Schreibrecht | Zuordnung ändert Status der Rechnung bzw. offenen Posten nachvollziehbar |
| Umsätze abrufen (Umsätze und Dashboard) | `bank-sync.tsx`, `POST/GET /v1/banking/sync` | Login, Inhaber, mindestens ein Bankzugang | Ein Klick ruft alle Konten ab, ohne Bankauswahl. Die Liste zeigt jedes Konto gleich, mit Zustand, neuen Umsätzen und Saldo. Danach steht eine Zeile wie „12 neue Umsätze auf 3 Konten“. Wartet eine Bank auf die Banking-App, steht das mit Kontoname da und die übrigen Konten sind fertig. Ein zweiter Klick zeigt den laufenden Abruf, ein erneuter Abruf legt nichts doppelt an. Ohne Bank erscheint „Bank verbinden“ |
| Importe und unklare Umsätze (Tab Bankabruf) | `import-preview.tsx` | Login, Inhaber | Unklare Umsätze eines Abrufs und Vorschauen aus Kontoauszügen. Neue EUR-Umsätze sind vorausgewählt. Duplikate bleiben eingeklappt. Prüffälle brauchen eine einzelne Auswahl. Alle/Keine wirkt auf sichtbare neue Umsätze. Die Suche findet Beträge wie „148,75“ und „1.500,00“. „Vorschau neu laden“ wählt neue Umsätze wieder aus, bewusst abgewählte nicht. Nach dem Rücklesen öffnet sich die Umsatzliste. Ohne Zugang erscheint ein Hinweis |
| Kontoauszug als Datei (Tab Bankabruf) | `statement-upload.tsx`, `POST /v1/banking/imports/file` | Login, Inhaber, Konto mit deutscher IBAN | CAMT.052/053 (XML) bis 10 MB, eine Datei je Upload. Ein unbekanntes Bankkonto wird nach Eingabe eines Namens angelegt. Öffnet dieselbe Importvorschau. Dieselbe Datei noch einmal hochgeladen zeigt nur Duplikate |
| Bankzugänge und Kontenzuordnung (Tab Bankzugänge) | `new-bank-connection.tsx`, `bank-account-mapping.tsx`, `banking-settings.tsx` | Login, Admin | „Bank verbinden“ für alle: Bank wählen, dann nur deren Felder (Bankleitzahl, Adresse, Anmeldename und PIN oder API-Schlüssel). Freigabe und eindeutige IBAN-Zuordnung führen zum Abruf. Jede Verbindung sieht gleich aus und lässt sich umbenennen und trennen. Gibt es kein passendes Fachkonto, ist „Neues Bank-Fachkonto anlegen“ vorausgewählt. Die Bankadresse steht vor der PIN-Eingabe noch einmal da. Änderungen werden über `GET /v1/banking/connections/:id` in der Inhabersitzung bestätigt |

### Buchhaltung

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Journal (Tab Buchungen, URL ohne `tab`) | `/bookkeeping`, `components/bookkeeping/journal-tab.tsx`, `journal-drawer.tsx` | Login | Buchungen mit Betrag, Konto, Status; Drawer zeigt Positionen und Belege |
| Buchung anlegen, stornieren, entfernen | `booking-create-drawer.tsx`, `posting-dialog.tsx`, `booking-reverse-drawer.tsx`, `record-removal.tsx` | Login, Schreibrecht | Neue Buchung erscheint im Journal; Storno erzeugt Gegenbuchung statt Änderung. Das Datum ist wählbar, vorgeschlagen ist der Tag der Buchung oder der erste offene Tag danach. Der Storno-Entwurf lässt sich löschen, das Original gilt dann wieder. Mögliche Doppel stehen als Hinweis mit Link auf den anderen Vorgang |
| Monatsübersicht (`?tab=months`) mit Periodensperre | `months-tab.tsx`, `period-lock-dialog.tsx`, `cents-drawer.tsx`, `period-unlock-drawer.tsx` | Login, Admin für Sperren | Gesperrter Monat lehnt Schreiben ab; Entsperren verlangt Grund. Entwürfe mit Bruchteilen eines Cents sind ein Hindernis; „Auf ganze Cent stellen“ zeigt alte und neue Beträge vor dem Speichern. „Rundungsdifferenz buchen“ gleicht Reste aus festgeschriebenen Buchungen aus |
| Anlagen und Abschreibung (`?tab=assets`) | `assets-tab.tsx`, `asset-create-drawer.tsx`, `asset-schedule.tsx` | Login, Schreibrecht | Anlage mit Abschreibungsplan sichtbar; Plan stimmt mit `openfibu --json assets` überein; Kauf und Versand aus mehreren Buchungen ergeben zusammen die Anschaffungskosten, sonst nennt die Meldung beide Beträge |
| Jahresabschluss (`?tab=closing&year=YYYY`) | `annual-closing.tsx`, `annual-forms.tsx`, `closings-section.tsx` | Login, Schreiben Inhaber | Arbeitsliste nennt offene Punkte mit Weg dorthin, auch fehlende Anschriften und Entwürfe; Konten ohne Platz in der E-Bilanz zeigen zuerst wenige passende Positionen; „Alles buchen“ bucht Rückstellung, Steuern und Rücklage in einem Schritt, auch in einen gesperrten Monat mit Grund, und ersetzt veraltete Abschlussbuchungen durch Storno und neue Buchung; Stand festhalten, unterschriebenes PDF und Einreichung je Mappe ablegen; danach ändert sich der Stand nicht mehr. Jede Form mit Bilanz, Unterlagen und Mappen je Form; enden zwei Geschäftsjahre im Jahr, steht eine Auswahl darüber (`ends_on`). Ohne Bilanz (EÜR, Verein und Stiftung mit und ohne Gemeinnützigkeit, WEG) dieselbe Seite mit eigenen Fragen, Ausfüllblatt je Vordruck und ohne Buchungsvorschläge (Ausnahme: von der Bank einbehaltene Steuer bei Verein und Stiftung ohne Gemeinnützigkeit). Ohne Unternehmensprofil nur die Liste der Abschlussstände |
| E-Bilanz (`?tab=closing`, Karte E-Bilanz, „Ansehen und senden“) | `ebilanz-drawer.tsx` | Login, Senden nur Inhaber in der Web-Session | Vorschau zeigt Bilanz, GuV und Konten wie der Abschluss; Datei lässt sich laden; ohne ERiC steht kurz da, was fehlt; Prüfen und Testsendung erzeugen keine Einreichung; echt senden fragt nach und legt Protokoll und Einreichung ab; unklar sperrt weiteres Senden bis zur Klärung |

### Steuern

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Reiter unter `/reports`: Umsatzsteuer, Termine, Vorschau, Bilanz und GuV, EÜR, Kapitalkonten, Ergebnis verwenden, Z3-Export | `taxes-page.tsx`, `lib/company-form.ts` | Login | Nur Reiter, die zur Unternehmensform passen; ohne Profil Umsatzsteuer, Bilanz und GuV, EÜR, Z3-Export |
| Umsatzsteuervoranmeldung (Tab Umsatzsteuer, Standard) mit Monats- oder Quartalswahl, Prüfung, Abgabe | `/reports`, `components/taxes/ustva-table.tsx`, `ustva-review.tsx`, `ustva-filing.tsx` | Login | Zeitraum wählbar; Tabelle zeigt Kennzahlen; Prüfung nennt fehlende Voraussetzungen; Abgabeakte wird nicht still ersetzt |
| Bilanz und GuV (`?tab=balance`), mit Profil nur bei Bilanz | `balance-section.tsx` | Login | Werte stimmen mit `openfibu --json reports` überein |
| Bilanz und GuV je Rechtsform (`?tab=balance`, mit Profil) | `form-statements.tsx` | Login | Eigenkapital und Texte passen zur Form; Geschäftsjahr und Rumpfjahr stimmen; Aktiva gleich Passiva; Jahre vor dem ersten Stand zeigen die allgemeine Gliederung; Druck zeigt nur den Bericht |
| Kapitalkonten (`?tab=capital`, nur Formen mit Kapital je Person) | `capital-accounts-section.tsx` | Login | Ende eines Jahres ist Anfang des nächsten; CSV gleich `openfibu report capital-accounts` |
| Ergebnis verwenden (`?tab=appropriation`, mit Profil) | `appropriation-section.tsx`, `appropriation-drawer.tsx`, `appropriation-reverse-drawer.tsx` | Login, Buchen nur Inhaber | Prüfen schreibt nichts; geänderte Angaben verlangen neue Prüfung; nach dem Buchen steht das Jahr auf null; Storno nimmt alles zurück |
| EÜR (`?tab=euer`), mit Profil nur ohne Bilanz | `euer-section.tsx` | Login | Summen stimmen mit `openfibu --json` EÜR-Ausgabe überein |
| Umsatzsteuer aus dem Profil: Methode und Zeitraum, Stand der Kleinunternehmer-Grenzen statt Voranmeldung, Hinweis zum Zeitraum | `taxes-page.tsx`, `vat-status.tsx`, `limits.tsx` | Login | Mit Kleinunternehmer-Profil steht der Umsatz gegen 25.000 € und 100.000 € statt der Voranmeldung; ohne Profil bleibt die Annahme Soll/vierteljährlich |
| Termine (`?tab=deadlines`) und Karte „Nächste Termine“ auf `/` | `deadlines.tsx` | Login, Abhaken Inhaber | Liste stimmt mit `openfibu --json deadlines` überein; abgehakter Termin bleibt nach Neuladen erledigt; „Warum?“ nennt den Paragrafen |
| Steuervorschau und Grenzen (`?tab=forecast`) | `forecast-section.tsx`, `limits.tsx` | Login | Werte stimmen mit `openfibu --json tax forecast` und `tax limits` überein; Eingaben ändern nur die Ansicht |
| Zeilen der Anlage EÜR, Anteile je Person, Hinweis zum Jahreswechsel (`?tab=euer`) | `euer-section.tsx` | Login, Profil mit EÜR | Zeilensummen stimmen mit `form` aus `openfibu --json euer` überein; Konten ohne Zeile sind einzeln genannt |
| Z3-Export (`?tab=z3`) | `z3-export-section.tsx` | Login | Export startet und liefert Datei oder maschinenlesbaren Ablehnungsgrund |

### Gemeinnützigkeit

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Bereiche zuordnen (einzeln, gesammelt, Vorschläge) | `/nonprofit`, Tab Bereiche, `components/nonprofit/spheres-tab.tsx` | Login, Verein oder Stiftung (ohne Gemeinnützigkeit drei Bereiche, nur ohne Bilanz) | Zähler „ohne Bereich“ sinkt nach dem Zuordnen; `openfibu sphere bookings` zeigt dieselbe Zahl |
| Bericht je Bereich mit Vorjahr, Vermögen, CSV und PDF, gemeinnützig auch Grenzen | Tab Bericht, `sphere-report-tab.tsx` | Login | Summen stimmen mit `openfibu sphere report`; PDF öffnet |
| Rücklagen und Mittelverwendung | Tab Rücklagen, `reserves-tab.tsx` | Login, Schreiben Inhaber | Freie Rücklage über dem Höchstbetrag wird abgelehnt |
| Spendenbestätigungen | Tab Spenden, `receipts-tab.tsx` | Login, Schreiben Inhaber | Ausstellen vergibt eine Nummer, PDF bleibt gleich, Ungültig machen lässt das Doppel stehen; ohne gültigen Bescheid gesperrt |

### Mitglieder, Eigentümer und öffentliche Hand

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Mitglieder oder Eigentümer mit offenen Beträgen, bei eG Anteile und Geschäftsguthaben | `/members`, `components/members/members-tab.tsx` | Login, Schreiben Inhaber | Neues Mitglied erscheint; offener Betrag passt zu `openfibu members` |
| Beitragslauf und Hausgeld: berechnen, fällig stellen, Zahlung, zurücknehmen | `/members`, Tab Beiträge oder Hausgeld, `fees-tab.tsx` | Login, Schreiben Inhaber | Zahlung erscheint als Buchungsentwurf; Zurücknehmen entfernt ihn |
| Wirtschaftsplan und Jahresabrechnung mit Vermögensbericht | `/members`, bei WEG, `plans-tab.tsx` | Login, Schreiben Inhaber | Summe je Eigentümer gleich Gesamtbetrag; nach dem Beschluss unveränderlich |
| WEG mit Umsatzsteuer für einzelne Eigentümer | `/settings/company` (Umsatzsteuer), `/members`, `plans-tab.tsx`, `fees-tab.tsx` | Login, Schreiben Inhaber | Plan zeigt Umsatzsteuer je Eigentümer und abziehbaren Anteil je Kostenart; bezahlter Betrag bietet „Rechnung (PDF)“; Umsatz steht in der UStVA |
| Betrieb gewerblicher Art | `/public-business`, `components/members/public-business-page.tsx` | Login, nur öffentliche Hand | Ergebnis, Freibetrag und Rest stimmen mit `openfibu public-business` |

### Kontakte und Produkte

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Kontakte (Standard) | `/contacts`, `components/company-data/company-data-page.tsx`, `contact-drawer.tsx` | Login | Kontakt anlegen, speichern, in der Liste finden; stimmt mit `openfibu --json contacts` überein |
| Produkte (`?tab=products`) | `product-drawer.tsx` | Login | Produkt anlegen und im Rechnungseditor wählbar |

### Einstellungen

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Unternehmen: Stammdaten, Logo, Profil | `/settings/company`, `components/company-data/company-profile-settings.tsx`, `editor-logo.tsx` | Login, Admin | Änderung speichern, neu laden, Wert bleibt |
| Unternehmensform ab Datum, Beteiligte | `/settings/company`, `components/company-data/legal-form-settings.tsx` | Login; ändern nur Inhaber | „Änderungen ansehen“ zeigt alt und neu; nach dem Speichern steht ein späterer Stand als „Geplant“ in der Liste; stimmt mit `openfibu company profile` überein |
| Darstellung hell, dunkel oder wie das Gerät | Benutzermenü, `nav-user.tsx`, `lib/theme.ts` | Login, gilt je Browser | Auswahl wirkt sofort und bleibt nach Neuladen |
| Benutzer und Zugriff: Benutzer, Einladungen | `/settings/users`, `components/settings/users-settings.tsx`, `invitations-list.tsx` | Login, Inhaber | Einladung erscheint als offen; Rolle owner oder member sichtbar |
| Bankzugänge mit write-only Zugangsdaten | `/settings/banking`, `banking-settings.tsx`, `bank-credentials-dialog.tsx` | Login, Inhaber; nie per Token | Nach dem Speichern zeigt die Karte "Verschlüsselt gespeichert seit …"; weder Seite noch `GET /v1/banking/connections` enthalten Anmeldename, PIN oder API-Schlüssel; nach dem Löschen steht dort, dass sie fehlen |
| Agents und API-Tokens | `/settings/users`, `components/token-settings.tsx` | Login | MCP-Adresse kopierbar; Token mit Scope und Ablauf anlegen; Klartext nur einmal sichtbar; Widerruf setzt `revokedAt`; verbundene Apps stehen in derselben Liste, „Trennen“ sperrt ihren nächsten Aufruf mit 401 |
| Profil | `/settings/profile`, `components/settings/profile-settings.tsx` | Login | Name und Passwort ändern, Meldung erscheint |
| Updates per Klick, Version und Hinweis in der Seitenleiste | `/settings/updates`, `components/settings/update-settings.tsx`, `components/installed-version.tsx`, `deploy/selfhost/updater.mjs` | Login, Inhaber; im Selbsthost-Paket und überall, wo Docker Compose läuft, der `updater` Docker erreicht und die Compose-Datei auf dem Server liegt | Zeigt Version und neues Release; „Aktualisieren“ sichert, startet neu und lädt die Seite neu; ein Release, das nicht startet, kommt mit alten Daten zurück (`deploy/selfhost/smoke.sh`). Verwaltet Coolify oder ein anderes Programm die Compose-Datei, bleibt sie unverändert und nur die Images wechseln. Ohne Updater stehen dort die installierte Version und der Link zur passenden Anleitung, in Coolify zu `docs/user/coolify.md`; lokal „Selbst gebaute Version“ |

### Auth und Betrieb

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Anmelden, lokal mit Dev-Zugang | `/sign-in`, `components/dev-login.tsx` | offen | Mit Session leitet `/sign-in` auf `/` um; Dev-Zugang-Block nur im Vite-Dev-Modus |
| Erstbesitzer anlegen | `/bootstrap`, `bootstrap-form.tsx` | offen, nur solange kein Inhaber existiert | Nach Anlage ist die Seite nicht mehr nutzbar. Im Selbsthost-Paket zeigt stattdessen `docker compose run --rm invite` einen Einladungslink ([Anleitung](SELF-HOSTING.md)) |
| Einrichtung: Unternehmensform, Firmenprofil, Steuern, Beteiligte, Buchführung | `/onboarding`, `components/onboarding/onboarding.tsx` | Login, Inhaber | Öffnet sich im leeren Mandanten nach der Anmeldung von selbst, nach „Später“ oder „Fertig“ nicht mehr. Entwurf übersteht Neuladen. „Fertig“ zeigt den gespeicherten Stand. Mandanten mit Daten bekommen nur einen Hinweis auf der Übersicht |
| Eigenes Unternehmen registrieren, E-Mail bestätigen | `/sign-up`, `/confirm-email` | offen, nur mit `HOSTED_SIGN_UP=true` | Ohne Mailversand direkt angemeldet auf `/onboarding`; mit Mailversand erst nach dem Link und dem Passwort |
| Registrierung, Einladung annehmen, Passwort zurücksetzen | `/sign-up`, `/accept-invitation`, `/reset-password` | offen mit Token | Ungültiger Token zeigt klare Fehlermeldung statt leerer Seite. Nach der Annahme ist man angemeldet; ein leerer Mandant landet in `/onboarding` |
| App über OAuth verbinden | `/connect`, `components/connect-form.tsx` | Login, nur aus einer Anfrage an `/api/auth/oauth2/authorize` | Seite nennt App und Ziel der Weiterleitung; ohne Sitzung zuerst `/sign-in`, danach zurück; Zustimmen führt zur App, Ablehnen mit `access_denied` |
| Gesundheitsprüfung | `/health` (Web), `GET :3120/health` (API) | offen | Web 200, `/v1/health` bestätigt API und Datenbank, API `ok:true, db:true` |
| Fehlerseite und unbekannte URL | `components/error-page.tsx`, `routes/__root.tsx` | automatisch | Erzwungener Fehler bietet Wiederholen an. Eine unbekannte URL liefert HTTP 404. |

### Lokaler Prüflauf der Start-Migration am 24.12.2026

Die Bankdialoge wurden ohne externen Bankkontakt mit synthetischen Antworten geprüft. Die übrigen Daten stammen aus der lokalen API. Geprüft mit Chromium bei 1440 und 390 Pixeln, heller und dunkler Darstellung, lokalem Testmandanten und simulierten Fehlerantworten für Web-Abfragen. Die Spalte „Offen“ bezeichnet fehlende Nachweise.

| Bereich | Lokal nachgewiesen | Offen |
| --- | --- | --- |
| Übersicht | Karten im leeren Mandanten und mit Beispieldaten, Nullsummen im CLI-Dashboard, Fehleranzeigen und Navigation | Auswertung mit festgeschriebenen Geschäftsfällen |
| Rechnungen | Liste, Suche und Zurück, Entwurf mit Anhang, geänderter Zusatztext, 148,75 EUR brutto nach Rücklesen und CLI-Abgleich, PDF-Vorschau, Angebot und Vorlage in ihren Tabs, zweiter Entwurf aus Vorlage, leere Mahnliste | Ausstellen, Versanddialog, Steuerergänzung einzeln und gesammelt, Mahnlauf, Entfernen und Wiederherstellen |
| Belege | PNG-Upload, Vorschau, Verknüpfung am Beleg und an der Rechnung, identischer Download, gesperrtes Löschen bei bestehender Verknüpfung, Suche und CLI-Zählung | Löschen eines unverknüpften Belegs, Verknüpfen mit Umsatz und Buchung |
| Umsätze | Lokale Bankquelle mit 148,75 EUR, Liste und Detailansicht, Filter und Rückkehr. Simulierte FinTS-Antworten für Einrichtung, App-Freigabe, Zuordnung, Import, getrennte Prüffälle und Duplikate, Bereichsauswahl, Tastatur, Filter, Übernahme und Rücklesen | Echter FinTS-Dialog, dauerhaft hinterlegte Zugangsdaten im Browser, Kontierung und Zuordnungen zu offenen Posten |
| Buchhaltung | Getrennter Buchungsentwurf mit 37 EUR, Journal, Detail, fehlender Nachweis, offener Monat mit Entwurf, leere Anlagen- und Abschlussansicht | Festschreibung, Storno, Entfernen, Periodensperre und Entsperrung, Abschreibungsplan und archivierter Abschluss |
| Steuern | UStVA-Monatsansicht, Bilanz, GuV und EÜR ohne festgeschriebene Beträge, lokale CLI-Berichte, Z3-Download | Gefüllte Steuerfälle, Quartalsprüfung und Abgabeakte |
| Kontakte und Produkte | Zwei Kunden und ein Produkt in den Listen, eigener Kontakt getrennt, Kontaktformular, Tabs, Suche und Zurück, Produktauswahl im Rechnungseditor | Keine weiteren Kriterien in der Web-Tabelle |
| Einstellungen | Geändertes Firmentelefon nach Neuladen, Benutzerliste, Inhaber, eigener Profilname nach Neuladen, befristeter Lesetoken per Web-Sitzung, CLI-Abruf und bestätigter Widerruf | Logo, Passwortwechsel und Einladungsversand |
| Auth und Betrieb | Dev-Anmeldung, Abmelden, Schutz ohne Sitzung, Ersteinrichtung bei vorhandenem Inhaber, öffentliche Formulare und ungültige Links, Weiterleitungen, 404, API-Ausfall mit Wiederholen, ungespeicherte Eingaben bei API-Ausfall und Rückkehr in den Tab, abgelaufene Sitzung beim Seitenwechsel, Docker-Healthcheck und Proxy | Erfolgreiche Registrierung, Ersteinrichtung über das Formular, Annahme mit gültigem Einladungslink und Passwort-Reset mit gültigem Link |

## API (`apps/api`, Basis `/v1`)

Gleicher Fachvertrag wie Web und CLI, definiert in `docs/CONTRACT.md`. Abnahme: Endpunkt antwortet mit dem dokumentierten Status und Schema; Schreibaktionen lesen exakt zurück.

| Bereich | Ressourcen (Controller) | Zugang |
| --- | --- | --- |
| Stammdaten | `contacts`, `articles`, `categories`, `number-ranges`, `skr`, `asset-categories` | Token read bzw. write |
| Unternehmen | `legal-forms`, `company-profile`, `company-partners`, `company-setup`, `deadlines`, `company-tax` | Token read, Schreiben Owner-Token write und admin |
| Gemeinnützigkeit | `spheres`, `charitable-reserves`, `donation-receipts` | Token read; Bereiche write, sonst Owner-Token write und admin |
| Mitglieder, WEG, öffentliche Hand | `members`, `fee-runs`, `community-plans`, `public-business` | Token read, Schreiben Owner-Token write und admin |
| Belege und Rechnungen | `documents`, `invoices`, `quotes`, `invoice-templates`, `reminders`, `open-items` | Token read bzw. write |
| Bank | `bank-accounts`, `banking` | Owner-Token read/write für Status, Verbindungen, Sync mit hinterlegten Zugangsdaten, Freigabe-Polling, Importe und Commit; Zugangsdaten, Einrichtung, Kontenzuordnung und TAN nur Web-Session |
| Buchhaltung | `bookings`, `assets`, `periods`, `closings` | Token write, Sperren Admin |
| Steuern und Berichte | `ustva`, `zm`, `euer`, `reports`, `filings`, `export`, `dashboard`, `stats` | Token read |
| Ergebnisverwendung | `appropriations` | Token read, Prüfen und Buchen Owner-Token write und admin |
| Zugriff | `users`, `tokens`, Auth (Better Auth), `GET /health`, `GET /v1` | Session bzw. Token |

## MCP (`apps/api/src/mcp`, Adresse `/mcp`)

Einrichtung in [MCP.md](MCP.md). Zugang: API-Token oder verbundene App.

| Feature | Ort | Abnahmekriterium |
| --- | --- | --- |
| Acht Werkzeuge | `mcp.controller.ts`, `tools.ts` | Ein MCP-Client listet `overview`, `search_functions`, `describe_function`, `read`, `write`, `commit`, `upload_file`, `download_file`; ohne Anmeldung 401 mit `WWW-Authenticate` |
| Funktionskatalog | `operations.ts`, `catalogue.ts` | `operations.spec.ts` schlägt fehl, wenn eine API-Route weder angeboten noch gesperrt ist |
| Beleg bis Festschreibung, Rechnung bis PDF | `mcp.pg.spec.ts` | Beides läuft mit einem echten MCP-Client durch; Zahlen gleich der API |
| Wiederholung | `requests.ts` | Gleiche `request_id` liefert das erste Ergebnis mit `replayed`, kein zweiter Datensatz |
| Anmeldung über OAuth | `oauth.ts`, `oauth.pg.spec.ts` | Registrierung, Zustimmung, Token, Aufruf; nach dem Trennen 401 |

## CLI (`apps/cli`, Befehl `openfibu`)

| Feature | Ort | Abnahmekriterium |
| --- | --- | --- |
| Lesen und Schreiben aller API-Ressourcen mit `--json` | `bin/openfibu.js`, `lib/*-commands.mjs` | `node apps/cli/bin/openfibu.js --instance http://localhost:3020 --json contacts` liefert JSON; Exit-Code 0 |
| Zusammenfassende Meldung (sonstige Leistungen) | `zm preview`, `zm export`, `lib/extra-commands.mjs` | `openfibu --json zm preview --period 2026-Q4` listet je USt-IdNr. die Summe in vollen Euro mit Kennzeichen 1; die Summe gleicht `ustva preview` Kz 21 desselben Zeitraums |
| Termine, Umsatzsteuer, Grenzen, Steuervorschau | `deadlines`, `deadline done`, `deadline reopen`, `tax vat`, `tax limits`, `tax forecast`, `lib/company-tax-commands.mjs` | `openfibu --json deadlines` liefert je Termin `due_date` und `basis`; `deadline done` erscheint danach unter `done` |
| Kleinunternehmer-Rechnung ausstellen | `invoice add`, `invoice finalize <id> --format zugferd` | Ausgestellte Rechnung hat `document_settings.tax_regime: small_business`, 0 % und den Hinweis auf § 19 UStG; Buchung 10000 an 4185 |
| EU-Reverse-Charge-Rechnung ausstellen | `invoice finalize <id> --format zugferd\|pdf --business-case eu-reverse-charge` | Ausgestellte Rechnung hat `document_settings.tax_regime: reverse_charge_eu`; PDF zeigt beide USt-IdNrn. und „Steuerschuldnerschaft des Leistungsempfängers“; Buchung 10000 an 4336 im Fall `eu-b2b-service`, erscheint in Kz 21 und ZM; fehlende USt-IdNr. liefert `eu_reverse_charge_requirements` und lässt den Entwurf unverändert |
| Abruf aller Bankkonten | `bank sync`, `bank continue`, `bank import commit`, `lib/bank-commands.mjs` | `openfibu --json bank sync` liefert `status` (`completed`, `approval_required`, `action_required`, `running`, `incomplete`, mit `--preview` `preview`), `new`, `duplicate`, `review` und je Konto dieselben Felder. Exit-Code 0 nur, wenn alle Konten fertig sind. Ein erneuter Abruf meldet `new: 0` |
| Gemeinnützigkeit, Mitglieder, WEG | `sphere`, `reserve`, `donation`, `members`, `fee`, `plan`, `public-business` | Je Befehl 409, wenn die Rechtsform nicht passt; Zahlen gleich der Web-Ansicht |
| Befehlskatalog und Diagnose | `commands`, `doctor`, `docs llms`, `config`, `context` | `commands` listet alle Befehle; `doctor` prüft nur `/health` und `/v1/stats` |
| Konfiguration | `~/.config/openfibu/`, `./.accounting/accounting.json`, `ACCOUNTING_INSTANCE` | Lokale Instanz explizit setzen; Prod nie |

## Website (`apps/website`, Paket `@openfibu/website`)

Eigenständig, nicht Teil der Root-Gates. Build: `npm run build --workspace apps/website`, baut das Handbuch aus `apps/docs` mit.

| Feature | Ort | Zugang | Abnahmekriterium |
| --- | --- | --- | --- |
| Landingpage | `/`, `src/pages/index.astro` | offen | Seite lädt ohne Konsolenfehler und ohne seitliches Scrollen; der Ablauf „Du schreibst einen Satz“ und die Screens auf den Handys erscheinen beim Scrollen |
| Installieren | `/installieren` | offen | Fünf Befehle stimmen mit `docs/SELF-HOSTING.md` überein und lassen sich kopieren |
| Rechtsformen | `/euer-einzelunternehmen-gbr`, `/jahresabschluss-ug-gmbh`, `/buchhaltung-verein`, `src/lib/legal-forms.ts` | offen | Jede Seite lädt und verlinkt die beiden anderen |
| Blog-Liste, Beitrag, RSS | `/blog`, `/blog/[slug]`, `/blog/rss.xml`, `content/blog/` | offen | Liste zeigt Beiträge; Beitrag rendert; RSS liefert gültiges XML; das Menü nennt den Blog erst ab dem ersten Beitrag |
| Handbuch | `/docs`, `docs/user/`, `apps/docs` | offen | Jede Seite aus dem Inhaltsverzeichnis lädt; Suche findet „Beleg“; unter `/docs/<seite>.md` liegt der Markdown-Text |

## Legacy

