# DATEV-orientiertes Steuerfallmodell

## Umfang und Einführung

Der Buchungsstatus `legacy` ist entfernt. Dieser Vertrag ersetzt das frühere Steuerkategorienmodell für neue Erfassungen nach dem Cutover.

Der Katalog ist kein Versprechen vollständiger Steuerunterstützung. Nicht beauftragte Sonderberechnungen, OSS, ZM, ELSTER und externe DATEV-Abnahme bleiben gesonderte Arbeit. Ein gespeicherter Entwurf darf solche Fälle erfassen, aber nicht still als freigegebenen normalen Inlandsumsatz verbuchen. Die serverseitige Katalogantwort nennt unterstützte Schritte und Blocker.

Der geplante Neuanfang ist ein **separater Operatorvorgang**. Die vorbereitete Migration darf bei vorhandenem betroffenen Finanzbestand nur abbrechen. Sie darf weder löschen noch historische Kategorien in neue Bedeutungen umschreiben. Bereits angewendete Migrationsdateien bleiben erhalten. Die lokale Umsetzung ist keine Freigabe für Datenbankreset, produktive Migration, Push oder Deployment.

Vor einem später freigegebenen Reset sind Originaldaten, Buchungen, Auditspur, Snapshots, Entscheidungen und Abgabeakten mit der zugehörigen Software-/Schemafassung zu archivieren. Die Originalbelege allein ersetzen diese Historie nicht. Ein alter Export ist kein ungeprüft in das neue Modell importierbarer Finanzbestand. Historische Daten werden nicht durch neue Defaultwerte oder neu berechnete Hashes passend gemacht.

## Getrennte Angaben

- `tax_category`: stabile fachliche Fall-ID ohne Prozent im Namen; `null` ist ungeklärt.
- `tax_subcase`: konkreter Unterfall, soweit die Fallgruppe ihn verlangt.
- `tax_rate_status`: `known`, `not-applicable` oder `unknown`.
- `tax_rate`: Prozentwert nur bei `known`; sonst `null`. `known` mit `0` ist ein echter Nullsteuersatz, keine Steuerbefreiung und kein Nicht-Leistungsaustausch.
- `input_tax_deduction`: `deductible`, `not-deductible`, `to-apportion`, `not-applicable` oder `unknown`.
- `input_tax_deduction_percent`: bestätigter abziehbarer Anteil von 0 bis 100, soweit benötigt.
- `input_tax_deduction_basis` und `input_tax_deduction_reason`: bestätigte Grundlage und Begründung für den Teilabzug. Ein unbekannter Anteil wird nicht auf null Prozent reduziert.
- `tax_context`: fallabhängig validierte Angaben, insbesondere `legal_basis`, `supplier_country`, `customer_country`, `origin_country`, `destination_country`, `tax_country`, `vat_id` und `reporting_scheme`.
- `tax_model_version` und `tax_rule_version`: vom Server vergebene Versionen des erfassten Fachfalls. Keine freie Schreibwahl des Clients.
- `posting_kind`: Buchungsrolle, getrennt vom Steuerfall. `payment` ist eine reine Zahlung, nicht die Sammelkategorie für ungeklärte Vorgänge.

Konten, organisatorische Kategorien und ertragsteuerlicher Betriebsausgabenabzug sind weitere getrennte Angaben. Ein ausgewähltes Konto oder eine Kategorie `business` bestätigt keinen Vorsteuerabzug. Die Kombination muss zum Fall, Datum, Steuerprofil und Nachweis passen. Teilweise bestätigte Angaben bleiben ein Entwurf mit Blocker.

## Beträge und aktuell freigegebener Rechenumfang

Bei manuellen steuerpflichtigen Inlandsverkaufs-, Inlandskaufs- und RC-Quellen ist `amount` der Nettobetrag der Hauptbuchungszeile. `tax_amount` ist die dazugehörige gesamte Steuer, vor Begrenzung des Vorsteuerabzugs. Die Festschreibung erzeugt die erforderlichen echten Steuerkomponenten als eigene `manual-tax`-Zeilen mit `tax_source_booking_id`. Der Bankursprung bleibt dagegen die tatsächliche Geldbewegung. Einen Bruttobetrag nicht unverändert als Nettoquelle eingeben.

Zur Festschreibung sind derzeit die abgegrenzten Kernfälle `domestic-sale`, `domestic-purchase`, `rc-incoming-eu-service`, `rc-incoming-foreign-service`, `non-taxable-outside-exchange` (Stammkapital, realisierte Kursdifferenz, Gesellschafter-Verrechnung, Kapital von Inhabern und Gesellschaftern, sonstiger Vorgang ohne Leistungsaustausch), `non-taxable-payroll` (Lohn- und Gehaltsaufwand, Vergütung an Mitunternehmer), `eu-purchase-margin-scheme` (EU-Eingangsrechnung mit Differenzbesteuerung des Lieferers) und `eu-b2b-service` (EU-B2B-Dienstleistung, UStVA Kz 21 und ZM) implementiert. Die konkrete Unterfall-, Satz-, EUR-/Konten-/Nachweis- und Kontextprüfung bleibt verbindlich. Die gegenwärtige Regelversion ist `datev-v1-2026.1`; kein beliebiges Jahr ist damit freigegeben. Weitere Katalogfälle sind als Entwurf erfassbar, nicht automatisch buchbar.

EÜR kann RC mit nichtabziehbarem Anteil noch nicht verlässlich der Geldbewegung zuordnen. Solche Fälle blockieren dort ausdrücklich mit `euer_reverse_charge_non_deductible_cash_allocation_unsupported`. Das ist eine Grenze dieses Berichts, kein fehlender Ausweis der physischen Steuerkomponenten im Journal. DATEV-Ausgabe bleibt insgesamt bis zur gesonderten Abnahme gesperrt.

## Eingangsaufwand ohne Umsatzsteuer mit DATEV-Zuordnung 490

Der bestehende Fall `domestic-purchase` erhält einen ausdrücklich gewählten Weg für Eingangsaufwand, auf den laut bestätigtem Sachverhalt keine Umsatzsteuer entfällt. Es entsteht keine zusätzliche Fall-ID `490` und kein eigener Gebührenworkflow. Der vollständige Aufwandsbetrag steht in `amount`; die Steuerangaben lauten:

```json
{
  "tax_category": "domestic-purchase",
  "tax_subcase": "ordinary",
  "tax_rate_status": "not-applicable",
  "tax_rate": null,
  "tax_amount_eur": "0.00",
  "input_tax_deduction": "not-deductible",
  "posting_kind": "manual"
}
```

Nur diese neue Kombination erhält die serverseitige Regelversion `datev-v1-2026.2`. Bestehende Kombinationen behalten `datev-v1-2026.1`; historische Buchungen, Snapshots und Hashes werden nicht umgeschrieben. Clients übergeben keine eigene Regelversion. Mit Steuerdatum 2027 stempelt der Server für alle Fälle, auch diesen, `datev-v1-2027.1` mit unverändertem Inhalt (siehe CONTRACT.md, Steuerfallmodell).

Die Auswahl bestätigt bewusst keinen Vorsteuerabzug. Sie wird weder aus Konto, Anbietername oder Steuerbetrag null abgeleitet noch automatisch auf bestehende Buchungen angewendet. `known` mit `0` bleibt der davon verschiedene echte Nullsteuersatz. Ein nicht anwendbarer Satz mit positivem Steuerbetrag, abziehbarer oder aufzuteilender Vorsteuer ist keine gültige Kombination dieses Wegs.

Die Buchung verwendet die gewöhnliche Aufwandskontierung gegen ein geeignetes Bank-/Bestandskonto, vorhandene Belege und die gemeinsame Periodensperre. Es werden keine Steuerkomponenten erzeugt und keine UStVA-Kennzahlen befüllt. Ein bereits erfasster Aufwand wird durch seinen späteren Zahlungsausgleich nicht erneut erfasst. Originalprüfung, Audit, Mandantentrennung, Versionsprüfung, Wiederholungsschutz und Korrekturbezüge bleiben erhalten; zusätzliche Antrags- oder Owner-Nachweisformulare sind nicht erforderlich.

Ein Einkauf mit tatsächlich berechneter Umsatzsteuer und nicht abziehbarer Vorsteuer bleibt der vorhandene Weg mit bekanntem Steuersatz und tatsächlichem Steuerbetrag. Reverse Charge bleibt ebenfalls ein eigener Fall, auch ohne Vorsteuerabzug. Reine Kursdifferenzen sind keine inländischen Eingangsleistungen und werden durch diese Erweiterung nicht automatisch umklassifiziert.

DATEV-Schlüssel `490` bedeutet laut Originaltabelle ausdrücklich „ohne Vorsteuerabzug (zur Kennzeichnung von Buchungen, für die bewusst kein Vorsteuerabzug erfolgt)“. Er ist eine Adapterzuordnung, keine Konto- oder Fall-ID und kein allgemeiner Steuerbefreiungsgrund. Das vorhandene Mapping wird genutzt; `support.datev` bleibt bis zur gesonderten DATEV-Abnahme `false`.

## Buchungslebenszyklus

`draft` → `posted` → `reversed`.

Neue manuelle Buchungen beginnen ohne ausdrückliche Festschreibung als `draft`. Die positive Fachprüfung schreibt nichts. Die berechtigte Festschreibungsaktion prüft den aktuellen Stand erneut und bindet ihn an den vorhandenen Fingerprint-/Idempotenzvertrag. Entwürfe bleiben nur im Rahmen ihrer geschützten Ursprungs- und Belegbeziehungen löschbar. Originale und Auditspur werden dadurch nicht vernichtet.

Festgeschriebenes geht nicht zurück auf Entwurf. Korrekturen erzeugen verknüpfte Folgeereignisse, mit unverändertem Original und Regelstand. Der Prüfzustand, die Bankzuordnung, Zahlung, Periodensperre und Meldung sind keine weiteren Buchungsstatus. `legacy` ist kein neuer Lifecycle-Wert. Historische SQL-Migrationen werden nicht wegen dieses Namens gelöscht.

## Katalog und Agent-Vertrag

`GET /v1/bookings/tax-cases` liefert unter den bestehenden Mandanten-/Authentisierungsregeln:

```ts
{
  model_version: 'datev-v1',
  cases: Array<{
    id: string;
    label: string;
    kind: 'transaction' | 'correction';
    subcases: Array<{ id: string; label: string }>;
    allowed_rates: number[];
    input_tax_deductions: string[];
    required_fields: string[];
    support: {
      capture: boolean;
      posting: boolean;
      correction: boolean;
      ustva: boolean;
      datev: boolean;
    };
    blocking_reason: string | null;
    context_defaults?: Record<string, string>;
  }>;
}
```

`context_defaults` nennt Vorschlagswerte für Pflichtangaben im `tax_context`, etwa die Rechtsgrundlage eines Falls. Der Client übernimmt sie ausdrücklich; der Server ergänzt fehlende Angaben nicht selbst.

Der Katalog ersetzt unabhängige Steuerlisten in API, CLI und Web. Ein Supportwert beschreibt den implementierten Weg, nicht die Freigabe eines konkreten Belegs. Konkrete Buchungen brauchen weiterhin die schreibfreie Prüfung. Die statische Route steht vor dynamischen `:id`-Routen.

## Fachliche Grenzen

- Inlandsverkauf und Inlandskauf haben jeweils eine Fall-ID, unabhängig vom Steuersatz. Beim Kauf wird der bestätigte Vorsteuerabzug eigenständig berücksichtigt.
- Eingehendes Reverse Charge erzeugt die Steuerschuld und den zulässigen Vorsteueranteil aus demselben Fachvorgang. Beide Komponenten bleiben getrennt nachvollziehbar. Keine zwei frei voneinander unabhängigen `input-rc-*`-Kategorien und keine doppelte Wirkung aus mehreren Reportzeilen.
- `to-apportion` ohne bestätigte Aufteilung sperrt die Festschreibung. Geld bleibt SCALE=4 mit den gemeinsamen ROUND_HALF_UP-Hilfen, keine zweite Browserberechnung.
- § 13b Abs. 2 Nr. 1 bezeichnet Leistungen ausländischer Unternehmer, nicht ausschließlich Drittlandsleistungen. Die konkreten weiteren §-13b-Tatbestände bleiben eigene IDs.
- Technische Gegen-, Steuer-, Monatsleistungs- und AfA-Zeilen dürfen keinen Kapitalunterfall vortäuschen. Ihre Rolle und ihr bestätigter fachlicher Ursprung bestimmen, ob sie selbst eine zusätzliche Steuerwirkung tragen.
- Bankköpfe bleiben Bankursprünge, keine nochmals steuerwirksamen Journalzeilen. Ein ungeklärter Import bleibt ungeklärt. DATEV-/WISO-Originalschlüssel, Funktionen und Quellkontext bleiben erhalten.
- UStVA, Jahres-/Kontenberichte, Export, Fachbackup und Restore dürfen neue Steuerangaben nicht verlieren. Neue Snapshots binden die relevanten Felder. Nicht unterstützte Formate oder Steuerwirkungen scheitern mit konkretem Grund statt auf alte Defaultwerte zurückzufallen.

## Stammkapital

Die Kapitalentstehung wird ausdrücklich als `non-taxable-outside-exchange` mit `tax_subcase: 'share-capital-contribution'` erfasst. Satzstatus und Vorsteuerabzug sind `not-applicable`, der Satz ist `null`, Steuer null. Das ist kein Umsatz zum Nullsteuersatz.

Der abgegrenzte Fall bleibt die vollständig eingeforderte EUR-Bareinlage im SKR04, Soll 1298 an Haben 2900. Die spätere Einzahlung, Soll 1800 an Haben 1298, hat die Rolle `payment`. Der Bankkopf und seine Kontierungszeile dürfen nicht zu zwei Zahlungen werden. Der Ablauf erzeugt weder Umsatz noch Aufwand. Andere Kapital- oder Bilanzfälle brauchen eine eigene ausdrücklich unterstützte Einordnung.

Neue Fälle benötigen keine einmalige Altfall-Klassifikationsentscheidung. Der bekannte produktive Altfall und sein Nachweisfehler werden durch diesen lokalen Modellumbau nicht repariert. Sein Original bleibt bis zu einem gesonderten Vorgang unverändert.

## Realisierte Kursdifferenzen

Wird eine Forderung oder Verbindlichkeit in Fremdwährung in EUR ausgeglichen, weicht der tatsächliche EUR-Betrag vom gebuchten EUR-Betrag des Postens ab. Diese Differenz ist kein Entgelt für eine Leistung, keine Bankgebühr und kein Einkauf. Sie wird als `non-taxable-outside-exchange` mit `tax_subcase: 'realized-exchange-difference'` erfasst. Satzstatus und Vorsteuerabzug sind `not-applicable`, der Satz ist `null`, Steuer null.

- Rolle `manual`, Typ `entry`, EUR, SKR04. Verlust Soll 6880 an Haben Gegenkonto, Gewinn Soll Gegenkonto an Haben 4840. Gegenkonto ist Bank (18xx), Geldtransit 1360, Verrechnung 1460, Verbindlichkeiten 3300 oder ein Personenkonto.
- Bei einer Bankbewegung bleibt die Zahlung des ausgeglichenen Postens ein eigener Bank-Split. Die Kursdifferenz ist ein weiterer Split derselben Bankbewegung. Die Bankzuordnung prüft Richtung und verfügbaren Rest wie bei jedem anderen Split. Ein Gewinn bei einer ausgehenden Zahlung oder ein Verlust bei einem Zahlungseingang läuft gegen die Bankrichtung und wird daher als eigene Buchung gegen das Personen- oder Verbindlichkeitskonto erfasst (z. B. Soll 3300 an Haben 4840), nicht als Bank-Split.
- Negative Beträge brauchen den belegten Stornobezug (`exchange_difference_reversal_reference_required`). Verstöße liefern `invalid_exchange_difference`.
- 4840 und 6880 sind diesem Fall vorbehalten. Jeder andere Steuerfall auf diesen Konten scheitert mit `exchange_difference_account_reserved`. Damit kann eine Kursdifferenz nicht als `domestic-purchase`, Bankgebühr oder Inlandsumsatz erscheinen, und `payment` bleibt auf Bestandskontenpaare begrenzt.
- Die Kursdifferenz erscheint nicht in der UStVA und erzeugt keine Steuerkomponenten. Bilanz und GuV werten die Konten wie jede andere Ertrags-/Aufwandsbuchung.
- Korrektur per Storno (`POST /v1/bookings/:id/reverse`): Die Gegenbuchung trägt den negierten Betrag und `reversal_of` und erfüllt damit die Vorzeichenregel.
- Nicht unterstützt sind die Stichtagsbewertung nach § 256a HGB, Fremdwährungsbankkonten (die Bankzuordnung verlangt dieselbe Währung), SKR03 und der DATEV-Export (wie beim Stammkapital ist `datev` für `non-taxable-outside-exchange` nicht freigegeben).

Die Regeln liegen ausschließlich in der API (`taxCaseIssues` in `apps/api/src/common/tax-cases.ts`): Festschreibung, Kontierungsvorschau, UStVA und EÜR prüfen sie. Die Datenbank hält nach dem Dumb-DB-Modell nur einfache CHECKs. Die frühere Prüfung `bookings_tax_capture_check` ist seit `0063_domestic_purchase_no_vat` entfernt, daher braucht der Unterfall keine Migration.

## Rundungsdifferenzen

Eine Differenz aus Rundung ist kein Entgelt für eine Leistung. Sie wird als `non-taxable-outside-exchange` mit `tax_subcase: 'rounding-difference'` erfasst, etwa wenn die Voranmeldung auf volle Euro oder den Cent rundet und die Umsatzsteuerkonten davon abweichen.

- Rolle `manual`, Typ `entry`, EUR, SKR04, Steuerangaben nicht anwendbar. 6300 (Aufwand) oder 4830 (Ertrag) gegen ein Bestandskonto, höchstens 5,00 €. Mehr ist keine Rundung und braucht den passenden Fall.
- Bank- und Kassenkonten sind ausgeschlossen, dort gilt der Kontoauszug oder die Zählung.
- Reste unter einem Cent stammen aus Buchungen, die vor den ganzen Cent entstanden sind. Sie dürfen auf jedem Konto ausgeglichen werden. `GET/POST /v1/bookings/rounding-difference` rechnet und bucht sie für einen offenen Monat.
- Negative Beträge brauchen den Stornobezug (`rounding_difference_reversal_reference_required`). Keine UStVA-Wirkung, kein DATEV-Export.
- Die Grenze von 5,00 € ist eine technische Festlegung, keine gesetzliche.

Der abziehbare Vorsteueranteil wird auf den Cent gerundet, der Rest ist Aufwand. Neue und geänderte Buchungen tragen dafür `tax_context.deduction_rounding: 'cent'` (nur vom Server). Buchungen ohne diese Angabe behalten ihren bisherigen Anteil.

## Gesellschafter, Lohn und Steuerzahlungen

Konten nach DATEV-Kontenrahmen SKR 04 (Art.-Nr. 11175, gültig für 2025): 1307 Forderungen gegen GmbH-Gesellschafter, 3510 Verbindlichkeiten gegenüber Gesellschaftern, 3720 Verbindlichkeiten aus Lohn und Gehalt, 3730 Verbindlichkeiten aus Lohn- und Kirchensteuer, 3740 Verbindlichkeiten im Rahmen der sozialen Sicherheit, 3820 Umsatzsteuer-Vorauszahlungen, 6020 Gehälter, 6024 Geschäftsführergehälter der GmbH-Gesellschafter, 6027 Geschäftsführergehälter, 6110 Gesetzliche soziale Aufwendungen. Fehlen 1307, 3730 oder 6024 im Kontenstamm eines Mandanten, werden sie dort angelegt; die Software legt keine Konten still an.

**Ausgleich über die Bank ist eine reine Zahlung.** `payment` ohne Steuerfall, nicht anwendbare Steuerangaben, Steuer null, Bank (18xx) gegen 1307 bis 1309, 3510 bis 3518, 3500, 3700, 3720, 3730, 3740 oder 3820, für den Verbrauch einer Rückstellung gegen 3070 bis 3099, für Ertragsteuern gegen 1435, 1450, 3035 oder 3040 (Vorauszahlungen laufen ebenfalls über 3035 und 3040, der Abschluss bucht die volle Steuer dagegen), in beide Richtungen. Das deckt Darlehenseinzahlung (Soll Bank an Haben 3510) und Tilgung, die Erstattung einer Auslage des Gesellschafters (Soll 3510 an Haben Bank), eine Bankzahlung für Rechnung des Gesellschafters (Soll 1307 an Haben Bank, als eigener Split derselben Bankbewegung) und seinen Ausgleich (Soll Bank an Haben 1307), die Auszahlung des Nettolohns und die Abführung von Lohnsteuer und Beiträgen (Soll 3720/3730/3740 an Haben Bank) sowie USt-Vorauszahlung und Erstattung (Soll 3820 an Haben Bank bzw. umgekehrt). Die steuerliche Wirkung liegt in der Buchung, die den Posten entstehen ließ, etwa die Auslage als Eingangsleistung gegen 3510; der Ausgleich verändert sie nicht. Andere Steuer- und Vorsteuerkonten bleiben kein Zahlungspartner.

**Gesellschafter-Verrechnung** ohne Bank: `non-taxable-outside-exchange` mit `tax_subcase: 'shareholder-clearing'`, `manual`, Entry, EUR, SKR04, nicht anwendbare Steuerangaben. Zulässig sind zwei verschiedene Gesellschafterkonten (1307 bis 1309, 3510 bis 3518), etwa eine Umbuchung vom Verrechnungskonto 3510 auf ein Darlehen auf 3511, und ein Gesellschafterkonto gegen 3300 oder einen Kreditor, wenn der Gesellschafter eine Rechnung der Gesellschaft bezahlt hat. 3519 (Gewinnausschüttung) gehört nicht dazu. Verstöße `invalid_shareholder_clearing`, negative Beträge ohne Stornobezug `shareholder_clearing_reversal_reference_required`.

**Lohn- und Gehaltsaufwand** ist der eigene Fall `non-taxable-payroll` mit `tax_subcase: 'payroll-accrual'`: Die Arbeitsleistung eines Arbeitnehmers ist kein steuerbarer Umsatz, der Aufwand trägt weder Umsatzsteuer noch Vorsteuer. `manual`, Entry, EUR, SKR04, je Betrag der Gehaltsabrechnung eine Buchung: Soll 6020, 6024 oder 6027 an Haben 3720 (Netto), 3730 (Lohnsteuer mit Solidaritätszuschlag und Kirchensteuer) oder 3740 (Arbeitnehmeranteil); Arbeitgeberanteil Soll 6110 an Haben 3740. Original ist die Gehaltsabrechnung. Ob und in welchem Zweig Sozialversicherungspflicht besteht, insbesondere bei einem beherrschenden Gesellschafter-Geschäftsführer, ist eine Tatsache der Abrechnung und nicht fest eingebaut. Verstöße `invalid_payroll_accrual`, negative Beträge ohne Stornobezug `payroll_reversal_reference_required`.

Keiner dieser Vorgänge erscheint in der UStVA. Nicht unterstützt: Lohnsteuerberechnung (PAP), Beitragsberechnung, Lohnsteuer-Anmeldung über ELSTER, Sachbezüge, Zinsen auf Gesellschafterdarlehen (bei mehr als 25 % Beteiligung DATEV 7317), SKR03 und der DATEV-Export (`datev` bleibt `false`). Die Regeln liegen in `taxCaseIssues`; es gibt keine Migration.

## Abschlussbuchungen

`non-taxable-outside-exchange` mit Unterfall `closing-entry` ist die Buchung zum Jahresende ohne Umsatz und ohne Bank: Steuern vom Einkommen und Ertrag gegen Steuerrückstellung (3020 bis 3060) oder Erstattung (1434, 1435, 1450), Aufwand gegen Rückstellung (3070 bis 3099), Aufwand gegen aktive Abgrenzung (1900), Erlös gegen passive Abgrenzung (3900) und Rücklagen gegen 7730 bis 7780. Immer `manual`, EUR, Steuer null, mit Eigenbeleg. Andere Kontenpaare lehnt die API mit `invalid_closing_entry` ab. Die Vorschläge des Jahresabschlusses verwenden genau diesen Fall.

Abweichungen zwischen Handels- und Steuerbilanz (§ 60 Abs. 2 EStDV) sind keine Buchungen. Sie stehen als Angabe am Abschluss: Wirkung im Jahr, Wirkung der Vorjahre und Position der Bilanz. Daraus entstehen die Steuerberechnung und die Überleitung in der E-Bilanz.

## Kapital von Inhabern und Gesellschaftern

Geld zwischen dem Unternehmen und seinen Eigentümern ist kein Leistungsaustausch (§ 1 Abs. 1 Nr. 1 UStG). Die Unterfälle von `non-taxable-outside-exchange` stehen in `apps/api/src/common/capital-cases.ts`, sind `manual`/Entry/EUR/SKR04, ohne Steuersatz, Vorsteuer und UStVA-Wirkung. Geld heißt Bank, Kasse, 1360, 1460, 3300 oder Personenkonto.

| Unterfall | Buchung | Angeboten für |
| --- | --- | --- |
| `partner-contribution` | Geld an 2000–2019 oder 2180–2199 | Einzelunternehmen, Personengesellschaften, KGaA |
| `partner-withdrawal` | 2010–2019, 2100–2179, 2200–2349 oder 2500–2579 an Geld | wie oben |
| `limited-partner-contribution` | Geld an 2050–2059 oder 2580–2589 | Formen mit Kommanditisten |
| `capital-reserve-contribution` | Geld oder 1298 an 2920–2928 | Kapitalgesellschaften |
| `cooperative-share` | Geld an 2901–2903, Auszahlung und Umgliederung umgekehrt | Genossenschaften |
| `endowment` | Geld an 2040 oder 2041 | Stiftungen |
| `profit-appropriation` | 7700–7899 gegen Eigenkapital, 2970 an Rücklagen, 3519 und 3760 | nur durch die Ergebnisverwendung |

Die **Vergütung an einen Mitunternehmer** (§ 15 Abs. 1 Satz 1 Nr. 2 EStG) ist `non-taxable-payroll` mit `tax_subcase: 'partner-remuneration'`: Soll 6028 an Kapital- oder Verrechnungskonto, 3645, 3650, 3720, 3730, 3740 oder Geld.

Darlehen, Dividenden und Verrechnungen mit Eigentümern (2020–2029, 2070–2079, 3519, 3635, 3645, 3650, 3760) werden über die Bank als reine Zahlung ausgeglichen.

Ein falsches Paar meldet `invalid_capital_booking`, ein negativer Betrag ohne Stornobezug `capital_reversal_reference_required`. `offered` am Katalog sagt, ob ein Fall zur Unternehmensform passt. Wer einen nicht passenden Fall beim Anlegen oder Ändern wählt, bekommt `400 tax_case_not_available`; die Prüfung vorab nennt denselben Grund als Sperre. Gespeicherte Buchungen mit einem solchen Fall bleiben lesbar und änderbar, solange der Fall selbst gleich bleibt. Ohne Profil gilt die Liste von vorher.

## Beiträge, Spenden, Zuschüsse und Hausgeld

Ein Beitrag, dem keine Leistung an das einzelne Mitglied gegenübersteht, ist nicht umsatzsteuerbar ([§ 1 Abs. 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__1.html)). Dafür gibt es `non-taxable-outside-exchange` mit `tax_subcase: 'member-contribution'`: `manual`, Entry, EUR, SKR04, Soll Bank, Kasse, 1360, 1460 oder Personenkonto an Haben 4090 (Beiträge), 4091 (Spenden), 4092 (Zuschüsse), 4093 (Hausgeld), 4094 (Erhaltungsrücklage) oder 4095 (Sonderumlagen). Zahlt das Mitglied für eine bestimmte Leistung, ist es ein Umsatz. Keine UStVA-Wirkung, Storno nur mit Bezug.

Hat eine WEG für einen Eigentümer auf die Steuerbefreiung verzichtet (§ 9 Abs. 1 UStG), ist sein Hausgeld ein gewöhnlicher steuerpflichtiger Umsatz auf 4400 oder 4300 mit UStVA-Wirkung bei Zahlung. Für alle anderen Eigentümer und für die Erhaltungsrücklage bleibt es bei 4093 und 4094.

## Sonstige nicht steuerbare Vorgänge ohne Leistungsaustausch

Geld, dem keine Leistung gegenübersteht, ist kein Entgelt und damit nicht umsatzsteuerbar ([§ 1 Abs. 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__1.html)): eine Testüberweisung eines Zahlungsdienstleisters zur Verifizierung des Bankkontos, echter Schadensersatz, eine Versicherungsentschädigung oder die Erstattung eines Betrags, der nicht Entgelt für eine Leistung war. Dafür gibt es den Unterfall `non-taxable-outside-exchange` mit `tax_subcase: 'other-non-exchange'`.

Ein Auffangunterfall darf ungeklärte oder steuerbare Vorgänge nicht aus der UStVA entfernen. Deshalb ist er schmal:

- Pflichtangabe `tax_context.reason`: Freitext, mindestens 10 Zeichen, warum kein Leistungsaustausch vorliegt. Ohne sie lehnen Anlegen, Ändern und Bank-Split das Schreiben mit 422 `other_non_exchange_reason_required` ab; ein gespeicherter Stand ohne ausreichende Begründung blockiert Festschreibung und UStVA (`tax_context_required`, `other_non_exchange_reason_too_short`).
- `manual`, Entry, EUR, SKR04, `tax_rate_status: 'not-applicable'`, Satz `null`, `input_tax_deduction: 'not-applicable'`, Steuer null. Kein Vorsteuerabzug, keine `payment`-Rolle.
- Ertrag: Soll Bank (18xx), Geldtransit 1360, Verrechnung 1460 oder Personenkonto an Haben 4830 Sonstige betriebliche Erträge, 4835 Sonstige Erträge betrieblich und regelmäßig, 4837 Sonstige Erträge betriebsfremd, 4839 Sonstige Erträge unregelmäßig oder 4970 Versicherungsentschädigungen und Schadenersatzleistungen. Aufwand: Soll 6300 Sonstige betriebliche Aufwendungen an Haben eines dieser Bestandskonten.
- Ausgeschlossen sind Umsatzerlöse und Erlösschmälerungen (4000-4799), steuerpflichtige sonstige Erträge (4836), Anlagenverkäufe, Zinsen (Entgelt für eine Kreditgewährung), Zuschüsse und Einkaufsaufwand. Ein Einkauf ohne Umsatzsteuer bleibt `domestic-purchase` bzw. Reverse Charge; eine Rückzahlung eines Einkaufspreises ist eine Entgeltminderung. Verstöße `invalid_other_non_exchange`, negative Beträge ohne Stornobezug `other_non_exchange_reversal_reference_required`.
- Keine UStVA-, ZM- oder DATEV-Wirkung; `datev` bleibt wie bei den übrigen Unterfällen `false`.

Die Kontenliste ist bewusst eine Positivliste: Eine Erweiterung (etwa Spenden oder Bußgelder auf eigenen Aufwandskonten) wird ergänzt, nicht aus einem Kontenbereich abgeleitet. Ungeklärte Eingänge bleiben `tax_category: null` und blockieren weiter mit `tax_case_unknown`.

Die Datenbankprüfung `bookings_tax_context_values_check` erlaubt nur bekannte Kontextschlüssel. Die additive, idempotente Migration `0074_tax_context_reason` ergänzt `reason` als Textschlüssel (wie `legal_basis`); jeder bisher gültige Kontext bleibt gültig.

## EU-Eingangsrechnung mit Differenzbesteuerung des Lieferers

Liefert ein Wiederverkäufer aus einem anderen EU-Mitgliedstaat einen Gebrauchtgegenstand, ein Kunstwerk, Sammlungsstück oder eine Antiquität unter der Differenzbesteuerung seines Landes (Rechnungsvermerk etwa „Sonderregelung für Gebrauchtgegenstände“, „Special Scheme - second hand goods“, Art. 313 ff. MwStSystRL), unterliegt der innergemeinschaftliche Erwerb nicht der Umsatzsteuer ([§ 25a Abs. 7 Nr. 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__25a.html)). Die Rechnung weist keine Umsatzsteuer aus; ein Vorsteuerabzug besteht nicht. Das ist weder der steuerpflichtige Erwerb `eu-acquisition` (Erwerbsteuer mit Vorsteuer, Kz 89/61) noch der steuerfreie Erwerb `eu-exempt-acquisition` (§ 4b, Kz 91) und auch nicht die eigene Differenzbesteuerung beim Verkauf `differential-margin`.

Eigener Fall `eu-purchase-margin-scheme` ohne Unterfall: `manual`, Entry, EUR, SKR04, `tax_rate_status: 'not-applicable'`, Satz `null`, Steuer null, `input_tax_deduction: 'not-deductible'`. Pflichtangaben `tax_context.legal_basis` (muss § 25a Abs. 7 Nr. 2 UStG benennen, Katalogvorschlag in `context_defaults`) und `tax_context.supplier_country` (EU-Mitgliedstaat außer DE). Der Bruttobetrag der Rechnung ist der Betrag. Soll Aufwands-, GWG-, Anlage- oder Warenkonto (z. B. 6260 Sofortabschreibung GWG) an Haben Bank (18xx), Geldtransit 1360, Verrechnung 1460, Verbindlichkeiten 3300, Gesellschafter 3510 oder Personenkonto; Steuerkonten sind kein Gegenkonto. Original ist die Rechnung mit dem Vermerk. Verstöße `invalid_eu_purchase_margin_scheme`, `eu_purchase_margin_scheme_supplier_country_invalid`, `eu_purchase_margin_scheme_legal_basis_mismatch`, negative Beträge ohne Stornobezug `eu_purchase_margin_scheme_reversal_reference_required`.

Der Vorgang erzeugt keine Steuerkomponenten und erscheint weder in der UStVA noch in der ZM; die UStVA prüft die Angaben trotzdem und blockiert bei widersprüchlichen Fakten. Bestehende Fälle und Regelversionen bleiben unverändert, der Server stempelt die Regelversion des Steuerdatums. Nicht unterstützt: Aktivierung über die Anlagenbuchhaltung (die Anschaffungskostenprüfung kennt nur Inlandskauf und RC), SKR03 und der DATEV-Export (`datev` bleibt `false`). Die Regeln liegen in `taxCaseIssues`; es gibt keine Migration.

## EU-B2B-Dienstleistung (Kz 21, ZM)

Sonstige Leistungen an Unternehmer in einem anderen EU-Mitgliedstaat sind dort steuerbar ([§ 3a Abs. 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__3a.html)); der Empfänger schuldet die Steuer. In Deutschland erscheinen sie als nicht steuerbare Umsätze in UStVA Kz 21 (§ 18b Satz 1 Nr. 2 UStG) und in der Zusammenfassenden Meldung ([§ 18a UStG](https://www.gesetze-im-internet.de/ustg_1980/__18a.html)).

Fall `eu-b2b-service`, Unterfall `section-18b-no-2`: EUR, `tax_rate_status: 'not-applicable'`, Satz `null`, Steuer null, `input_tax_deduction: 'not-applicable'`. Pflichtkontext `legal_basis` (muss § 3a Abs. 2 UStG nennen), `customer_country` (EU außer DE), `tax_country` (gleich `customer_country`), `vat_id` (USt-IdNr. des Empfängers mit Länderkennzeichen seines Staats, Griechenland `EL`) und `reporting_scheme` (`ustva-zm`, `ustva` wird gleich behandelt). `context_defaults` schlägt Rechtsgrundlage und Meldeweg vor. Konten SKR04 4336 (SKR03 8336) im Haben gegen Bank oder Forderung. Zwei Wege:

- `manual`: Soll Bank/Forderung an 4336, z. B. Auszahlungen eines Plattformbetreibers.
- Ausgestellte Rechnung mit `business_case: 'eu-reverse-charge'` (PDF oder ZUGFeRD): `invoice-revenue` Soll 10000 an 4336 zum Leistungsdatum, `invoice-payment` Bank an 10000 ohne Erlöskonto. Der Kontext kommt aus der USt-IdNr. und dem Land des eingefrorenen Empfängers. Pflichtangaben der Rechnung: USt-IdNr. beider Parteien, Empfänger EU außer DE, alle Positionen 0 % mit Hinweis, Vermerk „Steuerschuldnerschaft des Leistungsempfängers“ (§ 14a Abs. 1 und 5 UStG). ZUGFeRD verwendet Kategorie `AE` mit `VATEX-EU-AE`.

Kz 21 und ZM zählen nur `manual` und `invoice-revenue`, unabhängig von Soll- oder Istversteuerung im Zeitraum der Leistung; Zahlungen begleichen nur die Forderung. Anzahlungen vor Leistungsende (`prepayment_requires_separate_workflow`) sowie Storno, Gutschrift und Rückzahlung solcher Rechnungen (`eu_reverse_charge_correction_unsupported`) sind noch nicht freigegeben. Fehlt die USt-IdNr., blockiert die Berechnung mit `tax_context_required`; bestehende Buchungen werden nicht umgeschrieben. Die ZM leitet sich aus derselben UStVA-Berechnung ab und blockiert, wenn ihre Summe nicht Kz 21 entspricht. Nicht unterstützt: innergemeinschaftliche Lieferungen und Dreiecksgeschäfte in der ZM, Übermittlung an BZSt/ELSTER, DATEV-Export (`datev` bleibt `false`).

## Umsatz als Kleinunternehmer

Umsätze eines Kleinunternehmers im Inland sind steuerfrei ([§ 19 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html)). Fall `small-business-sale`, Unterfall `domestic`: EUR, `tax_rate_status: 'not-applicable'`, Satz `null`, Steuer null, `input_tax_deduction: 'not-applicable'`, Konto SKR04 4185 im Haben gegen Bank oder Forderung. Pflichtkontext sind `legal_basis`, `tax_profile_id` und `tax_profile_valid_from`; `GET /v1/company-tax/vat` liefert sie fertig in `defaults.sale`. `eu-abroad` bleibt gesperrt.

Die ausgestellte Rechnung bucht 10000 an 4185, die Zahlung Bank an 10000. Der Fall erscheint nicht in der Voranmeldung. Ein unbezahltes Dokument kann storniert werden; Gutschrift und Rückzahlung bezahlter Rechnungen sind noch nicht freigegeben (`small_business_refund_unsupported`). Geht Geld vor der Leistung ein, bleibt es als Guthaben auf dem Debitor. Vorsteuer aus Einkäufen ist nicht abziehbar ([§ 15 Abs. 2 Satz 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html)); die Oberfläche schlägt das vor und buchen lässt sich weiterhin jeder Fall.

## Zinsen und Vermietung ohne Umsatzsteuer (Kz 48)

Fall `exempt-sale-without-deduction`: EUR, `manual`, Entry, SKR04, `tax_rate_status: 'not-applicable'`, Satz `null`, Steuer null, `input_tax_deduction: 'not-applicable'`. Pflichtkontext `legal_basis`; `context_defaults` am Unterfall schlägt sie vor.

- `section-4-nos-8-following` (Zinsen, [§ 4 Nr. 8 UStG](https://www.gesetze-im-internet.de/ustg_1980/__4.html)): Geldkonto, 1360, 1460 oder Personenkonto an Haben 7100 bis 7139. Von der Bank einbehaltene Steuer wird zusätzlich gebucht: Soll 7630 oder 7633 an dasselbe Zinskonto. Damit stehen die Zinsen in voller Höhe in den Büchern.
- `section-4-no-12` (Vermietung, § 4 Nr. 12 UStG): Haben 4860 bis 4869.
- `included-in-total-turnover` und `excluded-from-total-turnover` bleiben Entwurf (`tax_subcase_capture_only`).

Verstöße: `invalid_exempt_income`, `exempt_income_legal_basis_mismatch`, negativer Betrag ohne Stornobezug `exempt_income_reversal_reference_required`.

Voranmeldung: [Vordruck USt 1 A 2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf) Zeile 23, Kz 48. `kz48_exempt_basis` und `kz48_rent_basis` (davon Vermietung) stehen nur in Berechnungen, die solche Buchungen enthalten; ältere Stände bleiben unverändert lesbar. Jahreserklärung [USt 2 A 2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-muster-USt-erklaerung-2026.pdf): Zeile 51 (Kz 286) Vermietung, Zeile 52 (Kz 287) Zinsen als Hilfsumsatz. Nicht unterstützt: Zinsen als Hauptgeschäft (Zeile 54, Kz 240), Option zur Steuer nach § 9 UStG, DATEV-Export.

In der Einnahmenüberschussrechnung und in den Bereichen eines Vereins zählt das Paar 7630/7633 an 71xx als Einnahme und als gezahlte Steuer, obwohl kein Geldkonto beteiligt ist.

## DATEV als versionierter Adapter

Interne IDs sind keine BU-Schlüssel. Die Referenz ist die Steuerschlüssel-Tabelle einschließlich Fußnoten im [DATEV-Dokument 0907048](https://wissensplattform.apps.datev.de/help/document/0907048). Quelle und Zielversion gehören zur Zuordnung.

- 101, 102 und 100 unterscheiden Satz-/Schlüsselvarianten desselben gewöhnlichen Inlandsumsatzes.
- 506, 6506 und 9506 unterscheiden den Vorsteuerabzug bei derselben EU-Dienstleistung nach § 13b Abs. 1.
- 285 und 290 bleiben wegen OSS gegenüber UStVA verschiedene Zuordnungen. Eine ähnliche Länder-/Satzkombination beseitigt diesen Unterschied nicht.
- 101, 391 und 396 bleiben verschiedene Berechnungsregeln trotz 19 Prozent und Kz 81. Reiseleistung und Differenzbesteuerung erhalten keine gewöhnliche Netto-mal-Satz-Berechnung.
- Einfuhrumsatzsteuer, Durchschnittssatzvorsteuer, §-15a-Berichtigung, Nachsteuer und §-14c-Fälle können einen Konten-/Funktionsweg statt eines normalen Steuerschlüssels brauchen.
- Historische Mehrdeutigkeiten wie Schlüssel 49 und zusammengesetzte Werte wie 7/0,8 werden nicht geraten. Ohne vollständigen Quellkontext bleibt ein Import blockiert.

Ein Exportmapping ist keine externe DATEV-Abnahme. Unvollständige Melde-/Exportwege bleiben gesperrt. Korrekturereignisse wie § 15a, OSS-Korrektur, Nachsteuer und § 14c werden nicht als gewöhnliche Verkaufsumsätze modelliert.

## Vollständiger Bezeichnungskatalog

Die 52 folgenden Bezeichnungen stammen unverändert aus dem bestätigten Ticket. Die konkreten IDs, Pflichtangaben, Unterfälle und aktuellen Supportgrenzen liefert der Server.

- Steuerpflichtiger Inlandsumsatz
- Eingangsrechnung Inland
- Steuerfreier Umsatz mit Vorsteuerabzugsrecht
- Steuerfreier Umsatz ohne Vorsteuerabzugsrecht
- Kleinunternehmerumsatz
- Innergemeinschaftliche Lieferung
- Innergemeinschaftliche Verbringung eigener Waren
- EU-Fernverkauf von Waren
- Im anderen EU-Land steuerpflichtige Warenlieferung an Abnehmer mit USt-IdNr.
- Im anderen EU-Land steuerpflichtige Dienstleistung
- EU-B2B-Dienstleistung nach § 18b Satz 1 Nr. 2
- Im Inland nicht steuerbarer Auslandsumsatz mit Nettoerfassung
- Innergemeinschaftliches Dreiecksgeschäft
- Steuerpflichtiger innergemeinschaftlicher Erwerb
- Innergemeinschaftlicher Erwerb neuer Fahrzeuge
- Steuerfreier innergemeinschaftlicher Erwerb
- Innergemeinschaftlicher Verbringungserwerb eigener Waren
- Vorsteuer eines anderen EU-Landes
- Einfuhrumsatzsteuer
- Reverse Charge Ausgangsleistung nach § 13b
- Reverse Charge Eingangsleistung: EU-Dienstleistung nach § 13b Abs. 1
- Reverse Charge Eingangsleistung: Leistung ausländischer Unternehmer nach § 13b Abs. 2 Nr. 1
- Reverse Charge Eingangsleistung: Sicherungsübereignete Gegenstände
- Reverse Charge Eingangsleistung: Grundstücksumsätze
- Reverse Charge Eingangsleistung: Bauleistungen
- Reverse Charge Eingangsleistung: Gas/Elektrizität ausländischer Unternehmer
- Reverse Charge Eingangsleistung: Gas/Elektrizität inländischer Unternehmer
- Reverse Charge Eingangsleistung: Emissionszertifikate
- Reverse Charge Eingangsleistung: Altstoffe nach Anlage 3
- Reverse Charge Eingangsleistung: Gebäudereinigung
- Reverse Charge Eingangsleistung: Gold
- Reverse Charge Eingangsleistung: Mobilfunkgeräte, Tablets, Spielekonsolen und integrierte Schaltkreise
- Reverse Charge Eingangsleistung: Gegenstände nach Anlage 4
- Reverse Charge Eingangsleistung: Telekommunikationsleistungen
- Unentgeltliche Entnahme von Gegenständen
- Unentgeltliche Verwendung von Gegenständen
- Unentgeltliche sonstige Leistung
- Unentgeltliche Zuwendung
- Land-/Forstwirtschaft: Ausgangsumsätze bei Pauschalierung mit Regelbesteuerung
- Land-/Forstwirtschaft: Eingangsumsätze bei Pauschalierung mit Regelbesteuerung
- Land-/Forstwirtschaft: Pauschalierung und unrichtig ausgewiesene Umsatzsteuer
- Steuerpflichtige Reiseleistungen nach § 25
- Differenzbesteuerung nach § 25a
- Altteilesteuer auf Ausgangsumsätze
- Vorsteuer auf Altteile
- Steuerschuld bei Auslagerung nach § 13a Abs. 1 Nr. 6
- Vorsteuer nach allgemeinen Durchschnittssätzen
- Vorsteuerberichtigung nach § 15a
- OSS-Meldekorrektur
- Nachsteuer
- Unrichtig oder unberechtigt ausgewiesene Umsatzsteuer
- Nicht umsatzsteuerbarer Vorgang außerhalb eines Leistungsaustauschs

Steuerfreie Umsätze erhalten den konkreten Befreiungstatbestand. Kleinunternehmerfälle unterscheiden Inland und EU-Ausland samt zeitbezogenem Steuerprofil. Innergemeinschaftliche Lieferungen unterscheiden gewöhnliche Waren, neue Fahrzeuge und ausländischen Ursprung; Verbringungen erhalten beide Länderrollen. Dreiecksgeschäfte trennen Erwerb und Weiterlieferung des ersten Abnehmers vom Erwerb des letzten Abnehmers. Bei § 15a bleiben Anlass, Wirtschaftsgut, Bezugsobjekt und Korrekturrichtung erhalten. Nicht alle diese Unterfälle sind zur Festschreibung freigegeben.

## Verifikation und Betriebsgrenze

Für diesen Auftrag sind Build, Typprüfung und Lint vorgesehen. Es werden keine Tests neu angelegt oder ausgeführt und keine Dienste ungefragt gestartet. Ohne laufende lokale API und angewendetes neues Schema gibt es keine vollständige HTTP-/Browser-/PostgreSQL-Abnahme. Ein erfolgreicher Build ist kein Nachweis einer produktiven Migration oder fachlichen Gesamtfreigabe. Die tatsächlichen Ergebnisse und verbleibenden Einführungsblocker gehören in den Umsetzungsbericht.
