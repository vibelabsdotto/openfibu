# Fachglossar

Dieses Glossar legt die Begriffe für OpenFibu fest. Es gilt für Produkttexte, API-Dokumentation, Tickets und die Arbeit von Agents. Technische Tabellen- oder Feldnamen ändern diese fachliche Bedeutung nicht. Den konkreten API- und Datenvertrag beschreibt [CONTRACT.md](CONTRACT.md).

## Buchung

Eine Buchung bildet einen Geschäftsvorfall in der Finanzbuchhaltung ab. Sie ist weder eine Datei noch der tatsächliche Zahlungsfluss.

Typische Angaben:

- Buchungsdatum und gegebenenfalls abweichendes Steuerdatum
- Sollkonto und Habenkonto
- Betrag und Währung
- Steuerfall, Steuersatz und gegebenenfalls Vorsteuerabzug
- Buchungstext
- gegebenenfalls Belegnummer
- Verknüpfungen zu Belegen und/oder Banktransaktionen

Beispiel einer Eingangsrechnung:

```text
Softwareaufwand 100 EUR
Vorsteuer       19 EUR
an Verbindlichkeiten 119 EUR
```

Eine Buchung kann mehrere zusammengehörige Journalzeilen benötigen, etwa für Aufwand und Vorsteuer. Diese Zeilen bilden denselben Geschäftsvorfall ab; sie sind keine zusätzlichen Banktransaktionen.

Ein Buchungsentwurf ist noch nicht festgeschrieben. Festschreiben und späteres Stornieren oder Korrigieren sind eigene Schritte. Ein Belegupload oder Bankimport schreibt keine Buchung fest.

## Banktransaktion

Eine Banktransaktion ist eine tatsächliche Bewegung auf einem Bankkonto. Beispiele sind Überweisung, Kundenzahlung, Lastschrift, Kartenzahlung, Bankgebühr, Zinsgutschrift und Rückerstattung.

Typische Angaben:

- Buchungsdatum der Bank
- Wertstellungsdatum
- Betrag und Währung
- Empfänger oder Absender
- IBAN
- Verwendungszweck
- Bankreferenz

Banktransaktionen können über eine Bank-API, Open Banking, Kontoauszüge, CSV, MT940 oder CAMT erfasst werden. Eine vorgemerkte oder lediglich angekündigte Bewegung ist noch keine bestätigte Kontobewegung. Ein Abruf übernimmt eindeutige neue Umsätze direkt. Unklare Umsätze und Kontoauszüge aus Dateien werden erst nach ausdrücklicher Bestätigung übernommen.

Die Banktransaktion belegt zunächst den Geldfluss. Sie bestimmt nicht automatisch den Geschäftsvorfall, das passende Buchungskonto oder die Steuerbehandlung. Der Name eines Zahlungsempfängers ist keine ausreichende Kontierung.

Das Buchungsdatum der Bank und das Datum einer Finanzbuchhaltungsbuchung sind verschiedene Angaben. Wertstellung bezeichnet ebenfalls kein Leistungs- oder Steuerdatum.

## Beleg

Ein Beleg ist der Nachweis oder die Grundlage eines Geschäftsvorfalls. Er kann den Vorgang selbst oder einen Teil davon belegen, zum Beispiel dessen Zahlung.

Typische Belege:

- Eingangsrechnung und Ausgangsrechnung
- Kassenbon und Quittung
- Gutschrift
- Vertrag und Abrechnung
- Reisekostenbeleg und Lohnabrechnung
- Kontoauszug
- Eigenbeleg

Mögliche Formen:

- PDF
- Bild oder Scan
- Papier
- elektronische Rechnung, etwa XRechnung oder ZUGFeRD
- strukturierte Daten, etwa XML
- intern erzeugter Datensatz, etwa eine Ausgangsrechnung

Ein Beleg beantwortet, worauf der Geschäftsvorfall oder der nachgewiesene Teil beruht. Ein Kontoauszug belegt beispielsweise die Kontobewegung. Er ersetzt nicht automatisch die zugehörige Rechnung oder den erforderlichen Nachweis zum Vorsteuerabzug.

Dateiformat und fachliche Rolle sind getrennt. XML kann eine Rechnung, einen Bankkontoauszug oder etwas anderes enthalten. Eine Datei wird nicht allein durch ihre Endung zur Rechnung. Eine Buchung benötigt umgekehrt nicht zwingend eine PDF-Datei.

## Bankimport-Nachweis

Ein Bankimport-Nachweis ist die gespeicherte Originalquelle eines Bankabrufs oder Imports. Beim Abruf sind das je nach Bank CAMT-XML, MT940-Daten oder die JSON-Antwort der Bank-API. Diese Quelle bleibt mit Prüfsumme, Importlauf und den daraus gelesenen Banktransaktionen verbunden.

Der Nachweis dient der Herkunfts- und Integritätsprüfung. Er ist kein zusätzlich zu kontierender Geschäftsvorfall und keine Eingangsrechnung. Eine Quelldatei kann mehrere Banktransaktionen enthalten. Ein Importlauf kann mehrere Quelldateien enthalten.

Bankimport-Nachweise werden in der Oberfläche von der normalen Belegbearbeitung getrennt dargestellt. Sie bleiben lesbar und herunterladbar. Das Ausblenden aus der normalen Belegliste löscht weder die Quelle noch importierte Banktransaktionen.

Eine Quelle kann bereits während der Importvorschau gespeichert sein. Ihre Existenz bestätigt weder die Übernahme sämtlicher enthaltener Transaktionen noch deren Kontierung oder Festschreibung.

## Dokument und Originaldatei

Ein Dokument ist im technischen Speichermodell ein Datensatz für eine Datei oder dokumentierte Angaben. Die Tabelle `documents` enthält unterschiedliche fachliche Rollen:

- `kind='document'`: gewöhnlicher Belegdatensatz
- `kind='bank_source'`: Originalquelle eines Bankimports
- `kind='invoice_attachment'`: separat verwalteter Rechnungsanhang

Die Originaldatei sind die gespeicherten Bytes. Dateiname, Dokument-ID, Belegnummer und Bankreferenz sind unterschiedliche Identifikatoren.

Die technische Kennung `BANK-<UUID>` eines Bankoriginals ist keine Nummer einer Eingangsrechnung. Sie stammt auch nicht aus dem normalen Belegnummernkreis.

Ein Rechnungsanhang ist nicht automatisch die Rechnung selbst. Eine fehlende PDF-Datei bedeutet umgekehrt nicht, dass kein strukturierter oder intern erzeugter Beleg vorhanden ist.

## Rechnung und offener Posten

Eine Rechnung dokumentiert eine abgerechnete Lieferung oder Leistung. Ihr Beleg, die buchhalterische Erfassung und ihre Zahlung bleiben getrennt.

Ein offener Posten ist eine noch auszugleichende Forderung oder Verbindlichkeit. Er ist keine weitere Datei und keine Banktransaktion. Eine Rechnung kann durch mehrere Teilzahlungen ausgeglichen werden; eine Sammelzahlung kann mehrere Rechnungen betreffen.

Rechnungsbetrag, bereits buchhalterisch realisierter Betrag und Zahlungsstand sind nicht zwangsläufig identisch. Insbesondere Monatsleistungen und Vorauszahlungen verwenden ihren vorhandenen Fachablauf.

## Kontierung, Zuordnung und Festschreibung

**Kontierung** bestimmt die buchhalterische Behandlung, insbesondere Konten, Betrag, Steuerangaben und Buchungstext. Ein Vorschlag ist noch kein gespeicherter oder festgeschriebener Buchungssatz.

**Zuordnung** verbindet vorhandene Objekte. Eine Belegverknüpfung erzeugt nicht automatisch eine Buchung. Wird beim Rechnungsausgleich zusätzlich eine Zahlungsbuchung benötigt, muss der Bedienweg diese wirtschaftliche Wirkung ausdrücklich benennen und genau einmal ausführen. Eine bereits erfasste Zahlungsbuchung darf nicht erneut entstehen, nur weil ihr Bankbezug ergänzt wird.

**Festschreibung** übernimmt einen geprüften Buchungsentwurf unveränderbar ins Journal. Historische Buchungen werden über den vorgesehenen Storno- oder Korrekturweg berichtigt, nicht durch heimliches Überschreiben.

## Unternehmensprofil und Beteiligte

**Unternehmensform** (Rechtsform) ist ein Eintrag im Katalog der API mit Eigenschaften wie Register, Kapital, Steuern und Fristen. **Unternehmensprofil** ist der Stand des eigenen Unternehmens ab einem Datum („gilt ab“). Eine Änderung ist ein neuer Stand und deutet frühere Vorgänge nicht um.

**Tätigkeit** (Gewerbe, freier Beruf, Vermögensverwaltung …) ist unabhängig von der Form und entscheidet zum Beispiel über die Gewerbesteuer. **Beteiligte** sind Inhaber, Gesellschafter, Mitglieder, Wohnungseigentümer oder stille Beteiligte. **Vollhafter** haften unbegrenzt, **Kommanditisten** nur mit ihrer Haftsumme. **Rumpfjahr** ist ein Geschäftsjahr mit weniger als zwölf Monaten.

**Einrichtung** ist der geführte Ablauf nach der ersten Anmeldung. Er speichert Unternehmensprofil, Firmenprofil und Beteiligte zusammen. **Firmenprofil** ist der eigene Kontakt mit Name, Anschrift und Steuernummern, der auf Rechnungen steht.

**Mandant** ist ein Unternehmen mit eigenen Daten auf einem Server. **Selbst gehostet** heißt ein Mandant je Server, **gehostet** ein Mandant je Registrierung.

## Jahresabschluss, Stand, Mappe und Einreichung

- **Stand:** festgehaltene Version des Jahresabschlusses mit allen Zahlen, Antworten und Unterlagen. Sie ändert sich nicht mehr. Ändern sich danach Buchungen oder Antworten, gilt sie nicht mehr und eine neue Version ist nötig.
- **E-Bilanz:** Bilanz, GuV und Konten eines Stands als Datei nach der amtlichen Taxonomie. Sie rechnet nicht neu.
- **Testsendung:** Sendung mit Testmerker. Sie gilt beim Finanzamt nicht als Abgabe und erzeugt keine Einreichung.
- **Unklare Sendung:** Niemand weiß, ob die E-Bilanz angekommen ist. Vor der Klärung wird nicht noch einmal gesendet.
- **Besteuerungszeitraum:** die Geschäftsjahre, die zusammen eine Steuererklärung ergeben. Meist eines, bei zwei Geschäftsjahren mit Ende im selben Jahr beide, bei der Auflösung einer Körperschaft bis zu drei Jahre.
- **Rumpfjahr:** Geschäftsjahr mit weniger als zwölf Monaten, zum Beispiel nach der Gründung oder bei einem Wechsel des Geschäftsjahres.
- **Auflösung:** Zeit vom Beschluss, die Firma zu beenden, bis alles verkauft, bezahlt und verteilt ist. Sie beginnt mit einer Eröffnungsbilanz und endet mit der **Schlussbilanz**.
- **Buchungsvorschlag:** berechnete Abschlussbuchung, zum Beispiel Rückstellung, Steuern oder Rücklage. Er ist erst nach Auftrag ein Entwurf und erst nach der Periodensperre festgeschrieben.
- **Abschluss ohne Bilanz:** derselbe geführte Weg für Unternehmen mit EÜR oder einfachen Aufzeichnungen. **Ausfüllblatt** nennt je Vordruck Zeile, Wert und Herkunft; eingetragen wird es in Mein ELSTER.
- **Mappe:** alles, was ein Empfänger braucht, mit Ort, Frist, Zugang und Schritten.
- **Einreichung:** Vermerk, dass eine Mappe außerhalb von OpenFibu abgegeben wurde, mit Datum, Beleg und den eingereichten Dateien. Sie ist keine Bestätigung der Behörde.

**Kapitalkonto** zeigt, was einer Person am Unternehmen gehört: Einlagen, Entnahmen und Ergebnisanteil. Das **Verrechnungskonto** eines Kommanditisten ist davon getrennt und eine Schuld der Gesellschaft. **Einlage** und **Entnahme** sind keine Umsätze.

**Ergebnisverwendung** ist die Entscheidung, was mit dem Gewinn oder Verlust eines Geschäftsjahres geschieht: Rücklage, Anteile der Gesellschafter, Ausschüttung oder Vortrag. Sie besteht aus mehreren Buchungen und wird nur als Ganzes gebucht und storniert. Der **Beschluss** ist ihr Beleg. Ein Vorschlag ist noch keine Verwendung.

**Termin** ist eine gesetzliche Frist, die aus Profil und Zeitraum folgt. Abhaken ist eine eigene Notiz und keine Übermittlung an ein Amt. **Voranmeldungszeitraum** ist der Monat oder das Vierteljahr der Umsatzsteuervoranmeldung.

**Kleinunternehmer** ist ein Umsatzsteuerstatus nach § 19 UStG und keine Unternehmensform. **Grenze** ist ein Schwellenwert, ab dem eine andere Regel gilt. **Steuervorschau** ist eine Schätzung aus den Buchungen und keine Steuererklärung.

## Gemeinnützigkeit, Mitglieder und WEG

**Einkunftsart** sagt, nach welcher Regel eine Einnahme besteuert wird: Gewerbebetrieb, Kapitalvermögen, Vermietung oder sonstige Einkünfte. Vereine und Stiftungen ohne Gemeinnützigkeit versteuern jede für sich. **Grundstockvermögen** ist das Vermögen, das eine Stiftung dauerhaft behalten muss (§ 83c BGB). **Jahresrechnung** heißt der Rechenschaftsbericht der Stiftung an die Stiftungsaufsicht.

**Bereich** ordnet Einnahmen und Ausgaben gemeinnütziger Organisationen zu: ideeller Bereich, Vermögensverwaltung, Zweckbetrieb oder wirtschaftlicher Geschäftsbetrieb. Vereine und Stiftungen ohne Gemeinnützigkeit haben drei: Mitglieder und Satzung (Stiftung: Stiftungszweck), Vermögensverwaltung und wirtschaftlicher Betrieb. Er ist weder Konto noch Kategorie noch Steuerfall. **Rücklage nach § 62 AO** hält Mittel fest, die nicht zeitnah verwendet werden müssen; sie ist eine Nebenrechnung und keine Buchung.

**Zuwendungsbestätigung** ist die amtliche Spendenquittung. Einmal ausgestellt, bleibt sie unverändert und kann nur **ungültig** werden.

**Beitragslauf** berechnet Beiträge oder Hausgeld für alle Mitglieder oder Eigentümer eines Zeitraums. **Fällig** heißt: Der Betrag ist offen. Erst die Zahlung ist Geldeingang.

**Wirtschaftsplan** legt die Vorschüsse eines Jahres fest, die **Jahresabrechnung** die Abweichung davon: **Nachschuss** oder Guthaben. **Verteilschlüssel** ist der Maßstab je Kostenart. Der **Vermögensbericht** zeigt Erhaltungsrücklage und Vermögen zum Jahresende.

**Eigentümer mit Umsatzsteuer** zahlt sein Hausgeld netto zuzüglich Umsatzsteuer und bekommt eine Rechnung, weil die Gemeinschaft für ihn auf die Steuerbefreiung verzichtet hat. Das ist eine Eigenschaft des Eigentümers, keine Unternehmensform.

## Zusammenspiel

Es gibt keine verbindliche Reihenfolge für die Erfassung in der Software. Häufig liegt zunächst eine Rechnung vor, später die Zahlung. Die Banktransaktion kann aber auch vor dem zugehörigen Beleg importiert werden.

### Eingangsrechnung mit späterer Zahlung

1. Beleg erfassen: Rechnung über 100 EUR netto, 19 EUR Umsatzsteuer, 119 EUR brutto.
2. Geschäftsvorfall buchen:

   ```text
   Softwareaufwand 100 EUR
   Vorsteuer       19 EUR
   an Verbindlichkeiten 119 EUR
   ```

3. Später Banktransaktion erfassen: 119 EUR Abgang an den Lieferanten.
4. Zahlung zuordnen und die Verbindlichkeit ausgleichen:

   ```text
   Verbindlichkeiten 119 EUR an Bank 119 EUR
   ```

Die Zahlung erzeugt keinen zweiten Softwareaufwand und keine zweite Vorsteuer.

### Sofort bezahlter Aufwand

Beleg: Tankquittung über 59,50 EUR. Banktransaktion: 59,50 EUR Abgang an die Tankstelle.

Bei entsprechend belegtem und unterstütztem Steuerfall kann die Buchung direkt lauten:

```text
Kfz-Aufwand und gegebenenfalls abziehbare Vorsteuer an Bank
```

Ein gesonderter offener Posten über Verbindlichkeiten ist dann nicht zwingend erforderlich. Die Konten- und Steuerentscheidung ergibt sich aus dem tatsächlichen Sachverhalt, nicht allein aus dem Zahlungsempfänger.

### Beziehungen sind nicht strikt 1:1

- Ein Beleg kann mehrere Buchungen begründen.
- Eine Buchung kann mehrere Belege oder Nachweise haben.
- Eine Rechnung kann mehrere Zahlungen haben.
- Eine Banktransaktion kann mehrere Rechnungen bezahlen.
- Eine Buchung kann ohne Banktransaktion existieren, etwa bei einer Abschreibung.
- Ein Bankimport-Nachweis kann mehrere Banktransaktionen enthalten.

Die fachlich flexible Beziehung ist keine Behauptung, dass bereits jeder dieser Bedienwege implementiert ist. Ein noch nicht unterstützter Split oder Zuordnungsweg bleibt ausdrücklich gesperrt, bis sein atomarer Writer und die Abnahme vorliegen.

## Löschung und Aufbewahrung

**Löschen** entfernt einen zulässigen Datensatz physisch. DELETE, `rm` und `delete` bezeichnen denselben Vorgang. Es gibt weder einen gesonderten Purge-Modus noch eine allgemeine Archivierungsaktion. Eine Löschung wird durch das anschließende Nichtvorhandensein derselben ID bestätigt, nicht durch das Verschwinden aus einer Liste.

Festgeschriebene, stornierte und ausgestellte Originale sowie geschützte Verwendungen sperren die Löschung. Auditzeilen mit dem vollständigen Vorherzustand und Akteur bleiben erhalten; Nummernkreise werden nicht zurückgespult. Ein Originalnachweis allein macht einen Buchungsentwurf nicht zur festgeschriebenen Buchung. Beim Löschen eines zulässigen Entwurfs bleiben dessen Belege und die Nachweishistorie erhalten. Ein danach ungenutzter gewöhnlicher Beleg kann gesondert samt Originaldatei gelöscht werden, sofern keine andere geschützte Verwendung vorliegt.

Historische Archivmarkierungen werden nicht rückwirkend umgedeutet oder durch eine Migration vernichtet. Die alten Datensätze bleiben lesbar und im Backup erhalten; es werden keine neuen allgemeinen Archivierungen angeboten. Die Aufbewahrung unveränderlicher Rechnungsoriginale und Abschluss-/Abgabeakten ist davon getrennt.

**Rücknahme eines Fehlimports** entfernt die betroffenen noch nicht geschützten Banktransaktionen aus dem aktiven Importbestand. Sie macht keinen tatsächlichen Geldfluss rückgängig. Zugeordnete ungebuchte Entwürfe werden gelöst und bleiben erhalten; eine solche Rücknahme löscht weder fremde Geschäftsvorfälle noch gemeinsam verwendete Originale. Der Bestätigungsdialog muss diese Auswirkungen benennen. Zurückgenommene Importidentitäten bleiben von tatsächlich neu eingegangenen Banktransaktionen unterscheidbar.

Echte Rechnungs- und Buchungsentwürfe dürfen im geprüften Löschweg gelöscht werden. Ein technischer Wiederholungsschutz oder der Typ `bank_source` allein ist kein Festschreibungsgrund. Bankimport-Nachweise und verwendete Rechnungsanhänge bleiben jedoch als Herkunftsnachweise geschützt. Die Rücknahme eines Imports ist deshalb eine ausdrückliche Fachaktion, kein DELETE.

Festgeschriebene und stornierte Journalhistorie, ausgestellte Rechnungen sowie ihre geschützten Nachweise bleiben im vorgesehenen Storno- oder Korrekturweg. Ein finalisiertes Rechnungsoriginal kann auch ohne zugehörige Journalbuchung existieren. Vorbereitete Abschluss- oder Abgabeakten sind bereits unveränderliche Nachweisstände und nicht löschbar. Eine neue Version darf ihren historischen Vorgänger weiterhin benennen.

Die Prüfung folgt den tatsächlichen Herkunftsbeziehungen. Ein Bankkopf mit technischem Status `draft` kann bereits Quelle festgeschriebener Buchungen sein. Umgekehrt macht ein gemeinsam verwendetes Original nicht automatisch jede andere, ungebuchte Banktransaktion unveränderlich. Maßgeblich ist, ob die konkrete Entfernung einen geschützten Vorgang oder Nachweis berührt.

Die API prüft die Freigabe atomar mit der Entfernung unter den vorhandenen Mandanten-/Journalsperren erneut. Die Oberfläche zeigt die serverseitige Entscheidung und ihren konkreten Sperrgrund. Nach einer unklaren Antwort wird dieselbe ID zurückgelesen, nicht automatisch erneut gelöscht.

Aufbewahrung und Journalstatus sind getrennte Fragen. Ein fehlender Buchungslink oder der Status `draft` gibt aufbewahrungspflichtige Unterlagen nicht zur Vernichtung frei. Geschützte Unterlagen müssen ihren vollständigen Inhalt, Zuordnung, Lesbarkeit und erforderliche Auswertbarkeit behalten.

## Hinweise für Agents und Codeänderungen

- In Fachtexten "Buchung", "Banktransaktion" und "Beleg" entsprechend diesem Glossar verwenden. Den mehrdeutigen Ausdruck "Bankbuchung" durch "Banktransaktion" oder "Zahlungsbuchung" präzisieren.
- Die historische Tabelle `bookings` enthält auch Datensätze mit `type='bank'`. Diese Bankköpfe sind technische Träger einer erfassten Bankquelle, keine bereits festgeschriebenen Finanzbuchhaltungsbuchungen.
- `bookings.type='bank'`, `status='draft'` und ein Beleglink am Bankkopf bedeuten nicht, dass der importierte Umsatz bereits kontiert oder festgeschrieben wurde.
- Bankimport, Belegerfassung, Zuordnung, Kontierung und Festschreibung in UI und API nicht gleichsetzen. Herkunftsnachweis, verfügbarer Bankrest und Journalstatus getrennt darstellen.
- Bestehende Tabellen, IDs, Originale und archivierte Snapshots nicht allein wegen einer Begriffsbereinigung umbenennen oder migrieren. Fachliche Klarheit zuerst in DTOs, Anzeigen und Dokumentation herstellen.
- Unterstützte Beziehungen und Schreibwege am aktuellen [API-Vertrag](CONTRACT.md) und am Code prüfen. Dieses Glossar führt keine neuen Buchungs- oder Steuerregeln ein.
